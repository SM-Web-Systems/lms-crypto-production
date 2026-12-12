import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { db, execute, query, queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { assertCourseVideoWritable, requireCourseVideoScope } from './courseVideoPricing.js';
import { getAuthorizedCourseVideoTarget, reserveCourseVideoPublicExposure } from './courseVideoRelease.js';
import { originalStorageKey, privateCourseVideoStore } from './courseVideoStore.js';
import { YOUTUBE_WRITE_SCOPE, courseYouTubeConfig, youtubeDeliveryEnabled } from './courseYouTubeOAuth.js';
import { authorizeYouTubeRelease } from './courseYouTubeReleaseAccess.js';
import { CourseYouTubeVideos, YOUTUBE_UPLOAD_CHUNK, YOUTUBE_VIDEO_ID, type YouTubeVideoMetadata } from './courseYouTubeVideos.js';
import { isWriterHoldActive } from './writerHold.js';
import logger from '../utils/logger.js';

type Destination = 'platform_youtube' | 'creator_youtube';
type State = 'queued' | 'running' | 'succeeded' | 'failed' | 'reconcile';
const LEASE_MS = 120_000;
const MAX_JOB_AGE_MS = 24 * 60 * 60_000;
const MAX_FAILURES = 12;
let timer: ReturnType<typeof setInterval> | undefined;
let running: Promise<void> | undefined;
let stopping = false;

interface Job {
  id: string;
  course_id: string;
  request_id: string;
  item_id: string;
  destination: Destination;
  channel_id: string;
  generation: string;
  source_fingerprint: string;
  visibility: 'public' | 'private';
  metadata: string;
  explicit_video_id: string | null;
  video_id: string | null;
  state: State;
  lease: string;
  failures: number;
  created_at: number;
  message: string | null;
}

interface Artifact { owner_job_id: string; video_id: string | null; sealed_session: string | null; final_chunk_started: number }
interface Source { youtubeId: string | null; assetId: string | null; key: string | null; version: string | null; byteLength: number | null }

function ensureEnabled() {
  if (!youtubeDeliveryEnabled()) throw new AppError('YouTube delivery is unavailable', 404, 'COURSE_YOUTUBE_DISABLED');
}

function userError(message: string): never {
  throw new AppError(message, 400, 'COURSE_YOUTUBE_DELIVERY_INPUT');
}

function mismatch(message: string): never {
  throw new AppError(message, 409, 'COURSE_YOUTUBE_DELIVERY_CONFLICT');
}

function reconcile(): never {
  throw new AppError('YouTube may have completed the upload. Verify it in YouTube Studio before retrying', 409, 'COURSE_YOUTUBE_RECONCILE');
}

function getSource(courseId: string, itemId: string): Source {
  const source = queryOne<Source>(`SELECT v.youtube_video_id AS youtubeId, v.asset_id AS assetId, a.storage_key AS key,
    a.storage_version AS version, a.byte_length AS byteLength FROM course_import_videos v JOIN courses c ON c.id = v.course_id
    LEFT JOIN course_video_assets a ON a.id = v.asset_id WHERE v.course_id = ? AND v.item_id = ?`, [courseId, itemId]);
  if (!source) mismatch('The video is no longer in this course revision');
  return source;
}

function metadataFrom(value: unknown): YouTubeVideoMetadata | null {
  if (value === undefined) return null;
  const { title, description, categoryId, madeForKids } = (value ?? {}) as Record<string, unknown>;
  if (typeof title !== 'string' || !title.trim() || [...title].length > 100 || /[<>]/.test(title)
    || typeof description !== 'string' || Buffer.byteLength(description, 'utf8') > 5000 || /[<>]/.test(description)
    || typeof categoryId !== 'string' || !/^\d{1,3}$/.test(categoryId) || typeof madeForKids !== 'boolean') {
    userError('Enter a title, description, category, and audience setting for the YouTube upload');
  }
  return { title: title.trim(), description, categoryId, madeForKids };
}

function view(job: Job) {
  return { id: job.id, itemId: job.item_id, destination: job.destination, channelId: job.channel_id,
    visibility: job.visibility, state: job.state, videoId: job.state === 'succeeded' ? job.video_id : null, message: job.message };
}

export function youtubeDeliveries(actorId: string, courseId: string, requestId: string) {
  requireCourseVideoScope(actorId, courseId);
  return query<Job>('SELECT * FROM course_youtube_deliveries WHERE course_id = ? AND request_id = ? ORDER BY item_id, destination',
    [courseId, requestId]).map(view);
}

export async function enqueueYouTubeDelivery(actorId: string, courseId: string, requestId: string, input: unknown) {
  ensureEnabled();
  const { itemId, destination, confirmed, existingVideoId, metadata } = (input ?? {}) as Record<string, unknown>;
  if (typeof itemId !== 'string' || (destination !== 'platform_youtube' && destination !== 'creator_youtube') || confirmed !== true
    || (existingVideoId !== undefined && (typeof existingVideoId !== 'string' || !YOUTUBE_VIDEO_ID.test(existingVideoId)))) {
    userError('Confirm the exact video and YouTube destination');
  }
  const canDispatch = () => {
    const scope = requireCourseVideoScope(actorId, courseId);
    const target = getAuthorizedCourseVideoTarget(courseId, requestId, itemId, destination);
    if (!scope.canApprove && target.requestedBy !== actorId) {
      throw new AppError('Only the release requester or an authorized publisher can start delivery', 403, 'COURSE_YOUTUBE_SCOPE');
    }
    return target;
  };
  canDispatch();
  const parsedMetadata = metadataFrom(metadata);
  const target = await authorizeYouTubeRelease(courseId, requestId, itemId, destination);
  if (!target.scopes.includes(YOUTUBE_WRITE_SCOPE)) {
    throw new AppError('Reconnect the selected channel with YouTube delivery permission', 403, 'COURSE_YOUTUBE_WRITE_CONSENT');
  }
  return db.transaction(() => {
    assertCourseVideoWritable();
    const current = canDispatch();
    if (!current.channelId || !current.visibility || current.channelId !== target.channelId) mismatch('The YouTube destination changed');
    const source = getSource(courseId, itemId);
    if (source.youtubeId && existingVideoId && source.youtubeId !== existingVideoId) mismatch('Use the YouTube video declared in the course');
    const explicit = source.youtubeId ?? existingVideoId ?? null;
    if (!explicit && (!source.assetId || !parsedMetadata)) userError('Select an existing video or provide upload metadata for the private original');
    const serialized = JSON.stringify(parsedMetadata);
    const previous = queryOne<Job>('SELECT * FROM course_youtube_deliveries WHERE request_id = ? AND item_id = ? AND destination = ?',
      [requestId, itemId, destination]);
    if (previous) {
      if (previous.state === 'reconcile' && typeof existingVideoId === 'string' && requireCourseVideoScope(actorId, courseId).canApprove) {
        execute(`UPDATE course_youtube_deliveries SET state = 'queued', generation = ?, explicit_video_id = ?, failures = 0,
          ready_at = ?, created_at = ?, message = NULL WHERE id = ?`, [target.generation, existingVideoId, Date.now(), Date.now(), previous.id]);
        return view({ ...previous, state: 'queued', message: null });
      }
      if (previous.explicit_video_id !== explicit || (previous.metadata !== serialized && !(explicit && parsedMetadata === null))) {
        mismatch('Create a new release for changed upload details');
      }
      if (previous.state !== 'failed') return view(previous);
      execute(`UPDATE course_youtube_deliveries SET state = 'queued', generation = ?, failures = 0, ready_at = ?, created_at = ?, message = NULL
        WHERE id = ?`, [target.generation, Date.now(), Date.now(), previous.id]);
      return view({ ...previous, state: 'queued', message: null });
    }
    const id = randomUUID();
    const now = Date.now();
    execute(`INSERT INTO course_youtube_deliveries
      (id, course_id, request_id, item_id, destination, channel_id, generation, source_fingerprint, classification, visibility,
        metadata, explicit_video_id, state, ready_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
    [id, courseId, requestId, itemId, destination, current.channelId, target.generation, current.sourceFingerprint,
      current.classification, current.visibility, serialized, explicit, now, now]);
    return view(queryOne<Job>('SELECT * FROM course_youtube_deliveries WHERE id = ?', [id])!);
  }).immediate();
}

function claim(): Job | null {
  const now = Date.now();
  return queryOne<Job>(`UPDATE course_youtube_deliveries SET state = 'running', lease = ?, lease_expires_at = ?, message = NULL
    WHERE id = (SELECT id FROM course_youtube_deliveries WHERE (state = 'queued' AND ready_at <= ?)
      OR (state = 'running' AND lease_expires_at <= ?) ORDER BY ready_at, created_at LIMIT 1) RETURNING *`,
  [randomUUID(), now + LEASE_MS, now, now]);
}

function renew(job: Job): void {
  assertCourseVideoWritable();
  if (stopping) throw new AppError('YouTube delivery is shutting down', 503, 'COURSE_YOUTUBE_PAUSED');
  const renewed = execute(`UPDATE course_youtube_deliveries SET lease_expires_at = ? WHERE id = ? AND lease = ?
    AND state = 'running' AND lease_expires_at > ?`, [Date.now() + LEASE_MS, job.id, job.lease, Date.now()]);
  if (!renewed) throw new AppError('YouTube delivery lease expired', 503, 'COURSE_YOUTUBE_LEASE');
}

function wait(job: Job, ms: number): void {
  execute(`UPDATE course_youtube_deliveries SET state = 'queued', ready_at = ?, failures = 0, lease = NULL, lease_expires_at = NULL
    WHERE id = ? AND lease = ?`, [Date.now() + ms, job.id, job.lease]);
}

async function authorizedProvider(job: Job) {
  ensureEnabled();
  const release = await authorizeYouTubeRelease(job.course_id, job.request_id, job.item_id, job.destination, job.generation);
  if (release.channelId !== job.channel_id || release.sourceFingerprint !== job.source_fingerprint || release.visibility !== job.visibility) {
    mismatch('The approval no longer matches this delivery');
  }
  if (!release.scopes.includes(YOUTUBE_WRITE_SCOPE)) mismatch('YouTube delivery permission was removed');
  renew(job);
  return new CourseYouTubeVideos(release.accessToken);
}

function findArtifact(job: Job): Artifact | null {
  return queryOne<Artifact>('SELECT * FROM course_youtube_artifacts WHERE channel_id = ? AND source_fingerprint = ?',
    [job.channel_id, job.source_fingerprint]);
}

function claimArtifact(job: Job): Artifact {
  return db.transaction(() => {
    renew(job);
    const existing = findArtifact(job);
    if (existing?.video_id || existing?.owner_job_id === job.id) return existing;
    if (existing) {
      const owner = queryOne<{ state: State }>('SELECT state FROM course_youtube_deliveries WHERE id = ?', [existing.owner_job_id]);
      if (owner?.state === 'queued' || owner?.state === 'running') {
        throw new AppError('Another delivery is processing the same source on this channel', 503, 'COURSE_YOUTUBE_BUSY');
      }
      if (existing.final_chunk_started) reconcile();
      execute(`UPDATE course_youtube_artifacts SET owner_job_id = ?, sealed_session = NULL
        WHERE channel_id = ? AND source_fingerprint = ?`, [job.id, job.channel_id, job.source_fingerprint]);
    } else execute('INSERT INTO course_youtube_artifacts (channel_id, source_fingerprint, owner_job_id) VALUES (?, ?, ?)',
      [job.channel_id, job.source_fingerprint, job.id]);
    return findArtifact(job)!;
  }).immediate();
}

function encryptSession(job: Job, session: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', courseYouTubeConfig().key, iv).setAAD(Buffer.from(`youtube-upload:${job.id}`));
  const encrypted = Buffer.concat([cipher.update(session), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}

function decryptSession(job: Job, sealed: string): string {
  try {
    const bytes = Buffer.from(sealed, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', courseYouTubeConfig().key, bytes.subarray(0, 12))
      .setAAD(Buffer.from(`youtube-upload:${job.id}`)).setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString();
  } catch { return reconcile(); }
}

function recordArtifact(job: Job, videoId: string): void {
  db.transaction(() => {
    renew(job);
    const previous = findArtifact(job);
    if (previous?.video_id && previous.video_id !== videoId) reconcile();
    if (previous?.owner_job_id === job.id) execute(`UPDATE course_youtube_artifacts SET video_id = ?, sealed_session = NULL
      WHERE channel_id = ? AND source_fingerprint = ? AND owner_job_id = ?`, [videoId, job.channel_id, job.source_fingerprint, job.id]);
    execute('UPDATE course_youtube_deliveries SET video_id = ? WHERE id = ? AND lease = ?', [videoId, job.id, job.lease]);
  }).immediate();
}

async function uploadStep(job: Job, artifact: Artifact, provider: CourseYouTubeVideos): Promise<void> {
  const source = getSource(job.course_id, job.item_id);
  const metadata = JSON.parse(job.metadata) as YouTubeVideoMetadata | null;
  if (!source.assetId || source.key !== originalStorageKey(source.assetId) || !source.version || !source.byteLength || !metadata) {
    mismatch('Provide a verified private original and upload details for this channel');
  }
  if (!artifact.sealed_session) {
    if (artifact.final_chunk_started) reconcile();
    const session = await provider.begin(metadata, source.byteLength);
    renew(job);
    execute(`UPDATE course_youtube_artifacts SET sealed_session = ? WHERE channel_id = ? AND source_fingerprint = ? AND owner_job_id = ?`,
      [encryptSession(job, session), job.channel_id, job.source_fingerprint, job.id]);
    wait(job, 0);
    return;
  }
  const session = decryptSession(job, artifact.sealed_session);
  const progress = await provider.progress(session, source.byteLength);
  if (progress.state === 'complete') {
    recordArtifact(job, progress.videoId);
    wait(job, 0);
    return;
  }
  if (progress.state === 'expired') {
    if (artifact.final_chunk_started) reconcile();
    renew(job);
    execute(`UPDATE course_youtube_artifacts SET sealed_session = NULL WHERE channel_id = ? AND source_fingerprint = ? AND owner_job_id = ?`,
      [job.channel_id, job.source_fingerprint, job.id]);
    wait(job, 0);
    return;
  }
  if (progress.nextByte === source.byteLength) {
    wait(job, 10_000);
    return;
  }
  const offset = progress.nextByte;
  const length = Math.min(YOUTUBE_UPLOAD_CHUNK, source.byteLength - offset);
  const data = await privateCourseVideoStore().readUploadChunk(source.key, source.version, offset, length, source.byteLength);
  const writer = await authorizedProvider(job);
  if (offset + length === source.byteLength) execute(`UPDATE course_youtube_artifacts SET final_chunk_started = 1
    WHERE channel_id = ? AND source_fingerprint = ? AND owner_job_id = ?`, [job.channel_id, job.source_fingerprint, job.id]);
  const result = await writer.progress(session, source.byteLength, { offset, data });
  if (result.state === 'complete') recordArtifact(job, result.videoId);
  if (result.state === 'expired' && offset + length === source.byteLength) reconcile();
  wait(job, 0);
}

async function deliver(job: Job) {
  if (Date.now() - job.created_at > MAX_JOB_AGE_MS) {
    const artifact = findArtifact(job);
    if (artifact?.final_chunk_started && !artifact.video_id) reconcile();
    mismatch('Delivery did not finish in time. Check the channel and retry');
  }
  const provider = await authorizedProvider(job);
  const artifact = claimArtifact(job);
  if (artifact.video_id && job.explicit_video_id && artifact.video_id !== job.explicit_video_id) {
    mismatch('This source already has a different verified YouTube video on the selected channel');
  }
  const id = artifact.video_id ?? job.explicit_video_id;
  if (!id) {
    await uploadStep(job, artifact, provider);
    return;
  }
  const video = await provider.lookup(id);
  if (!video && artifact.final_chunk_started) { wait(job, 30_000); return; }
  if (!video || video.snippet?.channelId !== job.channel_id) mismatch('The existing video could not be verified on this channel');
  if (video.status?.uploadStatus === 'uploaded') { wait(job, 30_000); return; }
  if (video.status?.uploadStatus !== 'processed' || video.status.publishAt) mismatch('The video is unavailable or has an existing publication schedule');
  if (job.visibility === 'private' && video.status.privacyStatus !== 'private') {
    if (video.status.privacyStatus === 'public') {
      renew(job);
      execute('UPDATE course_youtube_deliveries SET public_possible = 1 WHERE id = ? AND lease = ?', [job.id, job.lease]);
    }
    mismatch('The existing video is not private. Review its visibility in YouTube Studio');
  }
  if (job.visibility === 'public' && (!video.status.embeddable || !['private', 'public'].includes(video.status.privacyStatus ?? ''))) {
    mismatch('The video cannot be released with the selected public playback settings');
  }
  recordArtifact(job, id);
  if (job.visibility === 'public') {
    const writer = await authorizedProvider(job);
    db.transaction(() => {
      renew(job);
      reserveCourseVideoPublicExposure(job.course_id, job.request_id, job.item_id, job.destination);
      execute('UPDATE course_youtube_deliveries SET public_possible = 1 WHERE id = ? AND lease = ?', [job.id, job.lease]);
    }).immediate();
    if (video.status.privacyStatus === 'private') {
      await writer.makePublic(video);
      wait(job, 10_000);
      return;
    }
  }
  getAuthorizedCourseVideoTarget(job.course_id, job.request_id, job.item_id, job.destination);
  renew(job);
  execute(`UPDATE course_youtube_deliveries SET state = 'succeeded', lease = NULL, lease_expires_at = NULL
    WHERE id = ? AND lease = ?`, [job.id, job.lease]);
}

export async function runNextYouTubeDelivery(): Promise<void> {
  if (!youtubeDeliveryEnabled() || stopping || isWriterHoldActive()) return;
  const job = claim();
  if (!job) return;
  try { await deliver(job); }
  catch (error) {
    if (isWriterHoldActive() || stopping) return;
    const known = error instanceof AppError;
    const failures = job.failures + 1;
    const retry = failures < MAX_FAILURES && (!known || [429, 503].includes(error.statusCode));
    const artifact = findArtifact(job);
    const unresolvedFinal = artifact?.owner_job_id === job.id && artifact.final_chunk_started && !artifact.video_id;
    const state = retry ? 'queued' : unresolvedFinal || (known && error.code === 'COURSE_YOUTUBE_RECONCILE') ? 'reconcile' : 'failed';
    const delay = known && error.statusCode === 429 ? 60 * 60_000 : Math.min(30_000 * 2 ** job.failures, 30 * 60_000);
    execute(`UPDATE course_youtube_deliveries SET state = ?, failures = ?, ready_at = ?, lease = NULL, lease_expires_at = NULL,
      message = ? WHERE id = ? AND lease = ?`, [state, failures, Date.now() + delay,
      state === 'reconcile' ? 'Confirm the video in YouTube Studio before retrying'
        : known ? error.message : 'The YouTube delivery could not be completed', job.id, job.lease]);
    logger.warn({ jobId: job.id, state, code: known ? error.code : 'unexpected' }, 'YouTube delivery stopped or will retry');
  }
}

export function startYouTubeDeliveryWorker() {
  if (timer || !youtubeDeliveryEnabled()) return;
  stopping = false;
  timer = setInterval(() => {
    if (!running) running = runNextYouTubeDelivery().catch(() => logger.error('YouTube delivery worker failed to claim a job'))
      .finally(() => { running = undefined; });
  }, 2_000);
  timer.unref();
}

export async function stopYouTubeDeliveryWorker() {
  stopping = true;
  if (timer) clearInterval(timer);
  timer = undefined;
  await running;
}
