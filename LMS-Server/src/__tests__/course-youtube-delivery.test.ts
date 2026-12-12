import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { db } from '../config/database.js';
import { setCourseVideoPrice } from '../services/courseVideoPricing.js';
import { decideCourseVideoRelease, getAuthorizedCourseVideoTarget, requestCourseVideoRelease } from '../services/courseVideoRelease.js';
import { CourseVideoStore, originalStorageKey } from '../services/courseVideoStore.js';
import { runNextYouTubeDelivery } from '../services/courseYouTubeDelivery.js';
import { YOUTUBE_WRITE_SCOPE } from '../services/courseYouTubeOAuth.js';
import { makeToken } from './helpers/auth.js';

vi.mock('../services/courseYouTubeReleaseAccess.js', async () => ({
  authorizeYouTubeRelease: async (...args: Parameters<typeof getAuthorizedCourseVideoTarget>) => ({
    ...getAuthorizedCourseVideoTarget(...args), generation: 'fixture-generation',
    accessToken: 'fixture-access', scopes: [YOUTUBE_WRITE_SCOPE],
  }),
}));

const channelId = `UC${'A'.repeat(22)}`;
const creatorChannelId = `UC${'C'.repeat(22)}`;
const sourceSha = 'a'.repeat(40);
const videoId = 'fixture_001';
const session = 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=fixture-session';
const bytes = new Uint8Array([1, 2, 3, 4, 5, 6]);
const metadata = { title: 'Synthetic video', description: 'Synthetic course preview', categoryId: '27', madeForKids: false };

function actor(admin = false) {
  const id = randomUUID();
  const email = `${id}@example.invalid`;
  const role = admin ? 'admin' : 'lecturer';
  db.prepare('INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)').run(id, 'Fixture', email, 'test', role);
  if (admin) db.prepare("INSERT INTO user_roles (user_id, role_id) VALUES (?, 'role_super_admin')").run(id);
  return { id, auth: { Authorization: `Bearer ${makeToken({ userId: id, email, role })}` } };
}

function fixture({ original, visibility, both = false }: { original: boolean; visibility: 'private' | 'public'; both?: boolean }) {
  const creator = actor();
  const publisher = actor(true);
  const courseId = randomUUID();
  const itemId = randomUUID();
  const requestId = randomUUID();
  const assetId = original ? randomUUID() : null;
  db.prepare('INSERT INTO courses (id, title, course_code) VALUES (?, ?, ?)').run(courseId, 'Fixture course', courseId);
  db.prepare('INSERT INTO course_lecturers (course_id, user_id) VALUES (?, ?)').run(courseId, creator.id);
  if (assetId) db.prepare(`INSERT INTO course_video_assets
    (id, owner_id, storage_key, storage_version, sha256, byte_length, verified_at) VALUES (?, ?, ?, 'v1', ?, ?, ?)`)
    .run(assetId, creator.id, originalStorageKey(assetId), '1'.repeat(64), bytes.length, Date.now());
  db.prepare(`INSERT INTO course_import_videos
    (course_id, item_id, section_id, lesson_key, title, position, source_sha, youtube_video_id, asset_id)
    VALUES (?, ?, ?, 'fixture', 'Fixture video', 1, ?, ?, ?)`).run(courseId, itemId, randomUUID(), sourceSha,
    original ? null : videoId, assetId);
  const price = setCourseVideoPrice(creator.id, courseId, { priceMinor: 0, currency: 'ZAR', expectedRevision: null });
  const destinations = [{ destination: 'platform_youtube', channelId, visibility }];
  if (both) destinations.push({ destination: 'creator_youtube', channelId: creatorChannelId, visibility });
  requestCourseVideoRelease(creator.id, courseId, { requestId, priceRevision: price.revision, rightsConfirmed: true,
    videos: [{ itemId, sourceSha, classification: 'core', destinations }] });
  decideCourseVideoRelease(publisher.id, courseId, requestId, 'approved');
  const url = `/api/v1/courses/${courseId}/video-release/requests/${requestId}/youtube`;
  const enqueue = (confirmed = true) => request(app).post(url).set(creator.auth)
    .send({ itemId, destination: 'platform_youtube', confirmed, ...(original && { metadata }) });
  const result = async () => (await request(app).get(url).set(creator.auth).expect(200)).body.data[0];
  return { enqueue, result, assetId, courseId, requestId, creator, publisher, url, itemId };
}

describe('YouTube course video delivery', () => {
  let initializations: number;
  let chunks: number;
  let publicWrites: number;
  let lostFinal: boolean;
  let expiredAfterFinal: boolean;
  let acknowledged: boolean;
  let privacy: 'private' | 'public';
  let returnedChannel: string;

  beforeEach(() => {
    initializations = chunks = publicWrites = 0;
    lostFinal = expiredAfterFinal = acknowledged = false;
    privacy = 'private';
    returnedChannel = channelId;
    for (const [key, value] of Object.entries({ GITHUB_COURSE_VIDEO_ENABLED: 'true', COURSE_YOUTUBE_ENABLED: 'true',
      COURSE_YOUTUBE_DELIVERY_ENABLED: 'true', COURSE_YOUTUBE_CLIENT_ID: 'fixture', COURSE_YOUTUBE_CLIENT_SECRET: 'test',
      COURSE_YOUTUBE_CALLBACK_URL: 'http://localhost:3001/api/v1/auth/youtube/callback', FRONTEND_URL: 'http://localhost:5173',
      COURSE_YOUTUBE_TOKEN_KEY: Buffer.alloc(32, 9).toString('base64'), COURSE_VIDEO_AWS_REGION: 'us-east-1',
      COURSE_VIDEO_AWS_BUCKET: 'synthetic', COURSE_VIDEO_AWS_ACCOUNT_ID: '123456789012' })) vi.stubEnv(key, value);
    vi.spyOn(CourseVideoStore.prototype, 'readUploadChunk').mockResolvedValue(bytes);
    vi.stubGlobal('fetch', async (input: URL, init: RequestInit = {}) => {
      const url = new URL(input);
      if (url.pathname === '/youtube/v3/videos' && init.method === 'PUT') {
        publicWrites++;
        expect(JSON.parse(String(init.body)).status.privacyStatus).toBe('public');
        const reserved = db.prepare('SELECT public_possible FROM course_youtube_deliveries').get();
        expect(reserved).toEqual({ public_possible: 1 });
        privacy = 'public';
        return Response.json({ id: videoId });
      }
      if (url.pathname === '/youtube/v3/videos') return Response.json({ items: [{ id: url.searchParams.get('id'),
        snippet: { channelId: returnedChannel }, status: { uploadStatus: 'processed', privacyStatus: privacy, embeddable: true } }] });
      if (init.method === 'POST') {
        initializations++;
        expect(JSON.parse(String(init.body))).toMatchObject({ snippet: { title: metadata.title },
          status: { privacyStatus: 'private', selfDeclaredMadeForKids: false } });
        return new Response(null, { headers: { Location: session } });
      }
      const range = new Headers(init.headers).get('Content-Range');
      if (range === `bytes */${bytes.length}`) {
        if (acknowledged && expiredAfterFinal) return new Response(null, { status: 404 });
        return acknowledged ? Response.json({ id: videoId }) : new Response(null, { status: 308 });
      }
      expect(range).toBe(`bytes 0-${bytes.length - 1}/${bytes.length}`);
      chunks++;
      acknowledged = true;
      if (lostFinal) { lostFinal = false; throw new Error('Synthetic lost response'); }
      return Response.json({ id: videoId });
    });
  });

  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('requires delivery confirmation and reuses an exact existing video without uploading bytes', async () => {
    privacy = 'public';
    const first = fixture({ original: false, visibility: 'public' });
    await first.enqueue(false).expect(400);
    const queued = (await first.enqueue().expect(202)).body.data;
    expect((await first.enqueue().expect(202)).body.data.id).toBe(queued.id);
    await runNextYouTubeDelivery();
    expect(await first.result()).toMatchObject({ state: 'succeeded', videoId });
    expect([initializations, chunks, publicWrites]).toEqual([0, 0, 0]);
  });

  it('recovers a lost final response from the same encrypted session and reuses the delivery for the exact source', async () => {
    const first = fixture({ original: true, visibility: 'private' });
    await first.enqueue().expect(202);
    await runNextYouTubeDelivery();
    expect(db.prepare('SELECT sealed_session FROM course_youtube_artifacts').get()).not.toEqual({ sealed_session: session });
    lostFinal = true;
    await runNextYouTubeDelivery();
    expect(await first.result()).toMatchObject({ state: 'queued', videoId: null });
    db.prepare('UPDATE course_youtube_deliveries SET ready_at = 0').run();
    await runNextYouTubeDelivery();
    await runNextYouTubeDelivery();
    expect(await first.result()).toMatchObject({ state: 'succeeded', videoId, visibility: 'private' });
    expect(CourseVideoStore.prototype.readUploadChunk).toHaveBeenCalledWith(originalStorageKey(first.assetId!), 'v1', 0, bytes.length, bytes.length);
    const second = fixture({ original: true, visibility: 'private' });
    await second.enqueue().expect(202);
    await runNextYouTubeDelivery();
    expect(await second.result()).toMatchObject({ state: 'succeeded', videoId });
    expect([initializations, chunks, publicWrites]).toEqual([1, 1, 0]);
  });

  it('stops for reconciliation if the session expires after the last request might have completed', async () => {
    const first = fixture({ original: true, visibility: 'private' });
    await first.enqueue().expect(202);
    await runNextYouTubeDelivery();
    lostFinal = expiredAfterFinal = true;
    await runNextYouTubeDelivery();
    db.prepare('UPDATE course_youtube_deliveries SET ready_at = 0').run();
    await runNextYouTubeDelivery();
    expect(await first.result()).toMatchObject({ state: 'reconcile', videoId: null });
    expect((await first.enqueue().expect(202)).body.data.state).toBe('reconcile');
    expect([initializations, chunks]).toEqual([1, 1]);
    const resolution = { itemId: first.itemId, destination: 'platform_youtube', confirmed: true, existingVideoId: videoId };
    await request(app).post(first.url).set(first.creator.auth).send(resolution).expect(409);
    await request(app).post(first.url).set(first.publisher.auth).send(resolution).expect(202);
    await request(app).post(first.url).set(first.publisher.auth).send(resolution).expect(202);
    await runNextYouTubeDelivery();
    expect(await first.result()).toMatchObject({ state: 'succeeded', videoId });
    expect([initializations, chunks]).toEqual([1, 1]);
  });

  it('publishes a processed private upload only after checked approval and confirms visibility afterward', async () => {
    const first = fixture({ original: true, visibility: 'public' });
    await first.enqueue().expect(202);
    await runNextYouTubeDelivery();
    await runNextYouTubeDelivery();
    expect(publicWrites).toBe(0);
    await runNextYouTubeDelivery();
    expect(publicWrites).toBe(1);
    expect((await first.result()).state).toBe('queued');
    db.prepare('UPDATE course_youtube_deliveries SET ready_at = 0').run();
    await runNextYouTubeDelivery();
    expect(await first.result()).toMatchObject({ state: 'succeeded', videoId, visibility: 'public' });
    expect(publicWrites).toBe(1);
  });

  it('leaves an existing video alone when it is on another channel or already public under a private approval', async () => {
    const foreign = fixture({ original: false, visibility: 'private' });
    returnedChannel = `UC${'B'.repeat(22)}`;
    await foreign.enqueue().expect(202);
    await runNextYouTubeDelivery();
    expect(await foreign.result()).toMatchObject({ state: 'failed', message: expect.stringContaining('could not be verified') });
    returnedChannel = channelId;
    privacy = 'public';
    const publicSource = fixture({ original: false, visibility: 'private' });
    await publicSource.enqueue().expect(202);
    await runNextYouTubeDelivery();
    expect(await publicSource.result()).toMatchObject({ state: 'failed', message: expect.stringContaining('not private') });
    expect([initializations, chunks, publicWrites]).toEqual([0, 0, 0]);
  });

  it('does not promote a private upload after the creator withdraws approval', async () => {
    const first = fixture({ original: true, visibility: 'public' });
    await first.enqueue().expect(202);
    await runNextYouTubeDelivery();
    await runNextYouTubeDelivery();
    decideCourseVideoRelease(first.creator.id, first.courseId, first.requestId, 'revoked');
    await runNextYouTubeDelivery();
    expect(await first.result()).toMatchObject({ state: 'failed', videoId: null });
    expect([initializations, chunks, publicWrites]).toEqual([1, 1, 0]);
  });

  it('tracks SM Web Systems and creator channel deliveries independently', async () => {
    const first = fixture({ original: true, visibility: 'private', both: true });
    const secondId = 'fixture_002';
    const dispatch = (destination: string, id: string) => request(app).post(first.url).set(first.creator.auth)
      .send({ itemId: first.itemId, destination, confirmed: true, existingVideoId: id }).expect(202);
    await dispatch('platform_youtube', videoId);
    await runNextYouTubeDelivery();
    returnedChannel = creatorChannelId;
    await dispatch('creator_youtube', secondId);
    await runNextYouTubeDelivery();
    const result = (await request(app).get(first.url).set(first.creator.auth).expect(200)).body.data;
    expect(result).toMatchObject([
      { destination: 'creator_youtube', channelId: creatorChannelId, state: 'succeeded', videoId: secondId },
      { destination: 'platform_youtube', channelId, state: 'succeeded', videoId },
    ]);
    expect([initializations, chunks, publicWrites]).toEqual([0, 0, 0]);
  });
});
