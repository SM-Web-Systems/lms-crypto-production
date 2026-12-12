import { createHash } from 'node:crypto';
import { db, execute, query, queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { auditLog } from './auditService.js';
import {
  VIDEO_RELEASE_ID, assertCourseVideoWritable, getCourseVideoPrice, requireCourseVideoScope,
} from './courseVideoPricing.js';
import { PRICING_CURRENCIES } from './paymentService.js';

type Destination = 'lms' | 'platform_youtube' | 'creator_youtube';
type Classification = 'core' | 'preview';
type Visibility = 'private' | 'public';
type Decision = 'approved' | 'rejected' | 'revoked';

interface ReleaseTarget {
  itemId: string;
  sourceSha: string;
  classification: Classification;
  destination: Destination;
  channelId: string | null;
  visibility: Visibility | null;
}

interface StoredTarget extends ReleaseTarget { sourceFingerprint: string; publicExposure: number }
interface ReleaseRequest {
  id: string;
  state: 'pending' | Decision;
  priceRevision: string;
  priceMinor: number;
  currency: string;
  intentDigest: string;
  rightsConfirmed: number;
  requestedBy: string | null;
  reviewedBy: string | null;
  createdAt: number;
  updatedAt: number;
}

const REQUEST_COLUMNS = `id, state, price_revision AS priceRevision, price_minor AS priceMinor, currency,
  intent_digest AS intentDigest, rights_confirmed AS rightsConfirmed, requested_by AS requestedBy,
  reviewed_by AS reviewedBy, created_at AS createdAt, updated_at AS updatedAt`;

function invalidRelease(message: string): never {
  throw new AppError(message, 400, 'COURSE_VIDEO_RELEASE_INPUT');
}

function conflict(message: string, code = 'COURSE_VIDEO_RELEASE_STALE'): never {
  throw new AppError(message, 409, code);
}

function record(value: unknown): Record<string, unknown> {
  return (value ?? {}) as Record<string, unknown>;
}

function parseTarget(value: unknown, item: Omit<ReleaseTarget, 'destination' | 'channelId' | 'visibility'>): ReleaseTarget {
  const { destination, channelId, visibility } = record(value);
  if (destination === 'lms' && channelId === undefined && visibility === undefined) {
    return { ...item, destination, channelId: null, visibility: null };
  }
  if ((destination !== 'platform_youtube' && destination !== 'creator_youtube')
    || typeof channelId !== 'string' || !/^UC[A-Za-z0-9_-]{22}$/.test(channelId)
    || (visibility !== 'private' && visibility !== 'public')) {
    invalidRelease('Choose a valid YouTube channel and private or public visibility');
  }
  return { ...item, destination, channelId, visibility };
}

function parseRelease(value: unknown) {
  const { requestId, priceRevision, videos, rightsConfirmed } = record(value);
  if (typeof requestId !== 'string' || !VIDEO_RELEASE_ID.test(requestId)
    || typeof priceRevision !== 'string' || !VIDEO_RELEASE_ID.test(priceRevision)
    || !Array.isArray(videos) || videos.length < 1 || videos.length > 100 || typeof rightsConfirmed !== 'boolean') {
    invalidRelease('Specify a release ID, price revision, rights confirmation, and one to 100 videos');
  }
  const itemIds = new Set<string>();
  const targets: ReleaseTarget[] = [];
  for (const value of videos) {
    const { itemId, sourceSha, classification, destinations } = record(value);
    if (typeof itemId !== 'string' || !/^[0-9a-f-]{36}$/.test(itemId) || itemIds.has(itemId)
      || typeof sourceSha !== 'string' || !/^[0-9a-f]{40}$/.test(sourceSha)
      || (classification !== 'core' && classification !== 'preview')
      || !Array.isArray(destinations) || destinations.length < 1 || destinations.length > 3) {
      invalidRelease('Specify each video once with its revision, classification and destinations');
    }
    itemIds.add(itemId);
    const selections = destinations.map(target => parseTarget(target, { itemId, sourceSha, classification }));
    const distinctDestinations = new Set(selections.map(target => target.destination));
    const channels = selections.flatMap(target => target.channelId ? [target.channelId] : []);
    if (distinctDestinations.size !== selections.length || new Set(channels).size !== channels.length) {
      invalidRelease('Choose each destination and YouTube channel at most once per video');
    }
    targets.push(...selections);
  }
  if (!rightsConfirmed && targets.some(target => target.destination !== 'lms')) {
    invalidRelease('Confirm the right to distribute this content to every selected YouTube channel');
  }
  targets.sort((a, b) => a.itemId.localeCompare(b.itemId) || a.destination.localeCompare(b.destination));
  const digest = createHash('sha256').update(JSON.stringify({ priceRevision, rightsConfirmed, targets })).digest('hex');
  return { requestId, priceRevision, rightsConfirmed, targets, digest };
}

function loadTargets(requestId: string): StoredTarget[] {
  return query<StoredTarget>(`SELECT item_id AS itemId, source_sha AS sourceSha, source_fingerprint AS sourceFingerprint,
    classification, destination, channel_id AS channelId, visibility, public_exposure AS publicExposure
    FROM course_video_release_targets WHERE request_id = ? ORDER BY item_id, destination`, [requestId]);
}

function releaseView(request: ReleaseRequest, targets: StoredTarget[]) {
  const { id, state, priceRevision, priceMinor, currency, requestedBy, reviewedBy, createdAt, updatedAt } = request;
  return { id, state, priceRevision, priceMinor, currency, requestedBy, reviewedBy, createdAt, updatedAt,
    targets: targets.map(({ itemId, sourceSha, classification, destination, channelId, visibility, publicExposure }) => ({
      itemId, sourceSha, classification, destination, channelId, visibility, publicExposure: publicExposure === 1,
    })) };
}

function loadRequest(courseId: string, requestId: string): ReleaseRequest | null {
  return queryOne<ReleaseRequest>(`SELECT ${REQUEST_COLUMNS} FROM course_video_release_requests WHERE course_id = ? AND id = ?`,
    [courseId, requestId]);
}

function validateTargets(courseId: string, priceMinor: number, targets: readonly ReleaseTarget[]): string[] {
  return targets.map(target => {
    const source = queryOne<{ sourceSha: string; originalSha: string | null; youtubeId: string | null }>(`SELECT
      v.source_sha AS sourceSha, a.sha256 AS originalSha, v.youtube_video_id AS youtubeId
      FROM course_import_videos v LEFT JOIN course_video_assets a ON a.id = v.asset_id
      WHERE v.course_id = ? AND v.item_id = ?`, [courseId, target.itemId]);
    if (!source || source.sourceSha !== target.sourceSha || (!source.originalSha && !source.youtubeId)) {
      conflict('The video revision changed. Review it before requesting release');
    }
    const fingerprint = source.originalSha ? `sha256:${source.originalSha}` : `youtube:${source.youtubeId}`;
    if (priceMinor > 0 && target.classification === 'core') {
      if (target.destination !== 'lms' || !source.originalSha) {
        conflict('A paid core video requires a private original and LMS playback', 'COURSE_VIDEO_PAID_CORE');
      }
      if (queryOne(`SELECT 1 FROM course_video_release_targets WHERE source_fingerprint = ? AND public_exposure = 1
        UNION ALL SELECT 1 FROM course_youtube_deliveries WHERE source_fingerprint = ? AND public_possible = 1 LIMIT 1`,
      [fingerprint, fingerprint])) {
        conflict('This file has a public release. Confirm withdrawal before using it as paid core content', 'COURSE_VIDEO_PUBLIC_EXPOSURE');
      }
    }
    return fingerprint;
  });
}

function validateCurrentRequest(courseId: string, request: ReleaseRequest, targets: StoredTarget[]): void {
  if (!request.requestedBy || getCourseVideoPrice(courseId)?.revision !== request.priceRevision || targets.length === 0) {
    conflict('The request has changed. Review the current price and videos, then request release again');
  }
  requireCourseVideoScope(request.requestedBy, courseId);
  const fingerprints = validateTargets(courseId, request.priceMinor, targets);
  if (targets.some((target, index) => target.sourceFingerprint !== fingerprints[index])) {
    conflict('A source file changed. Review it before requesting release');
  }
}

export function courseVideoReleaseOverview(actorId: string, courseId: string) {
  const { canApprove } = requireCourseVideoScope(actorId, courseId);
  const videos = query(`SELECT item_id AS itemId, title, section_id AS sectionId, position, source_sha AS sourceSha,
    asset_id IS NOT NULL AS hasOriginal FROM course_import_videos WHERE course_id = ? ORDER BY section_id, position`, [courseId]);
  const requests = query<ReleaseRequest>(`SELECT ${REQUEST_COLUMNS} FROM course_video_release_requests
    WHERE course_id = ? ORDER BY created_at DESC, id DESC LIMIT 25`, [courseId]);
  return { canApprove, price: getCourseVideoPrice(courseId), currencies: PRICING_CURRENCIES, videos,
    requests: requests.map(request => releaseView(request, loadTargets(request.id))) };
}

export function requestCourseVideoRelease(actorId: string, courseId: string, input: unknown) {
  const intent = parseRelease(input);
  return db.transaction(() => {
    assertCourseVideoWritable();
    const { tenantId } = requireCourseVideoScope(actorId, courseId);
    const existing = queryOne<ReleaseRequest & { courseId: string }>(`SELECT ${REQUEST_COLUMNS}, course_id AS courseId
      FROM course_video_release_requests WHERE id = ?`, [intent.requestId]);
    if (existing) {
      if (existing.courseId !== courseId || existing.requestedBy !== actorId || existing.intentDigest !== intent.digest) {
        conflict('Use a new release request ID for changed selections', 'COURSE_VIDEO_REQUEST_ID');
      }
      return releaseView(existing, loadTargets(existing.id));
    }
    const price = getCourseVideoPrice(courseId);
    if (!price || price.revision !== intent.priceRevision) conflict('Confirm the current course price before requesting release');
    const fingerprints = validateTargets(courseId, price.priceMinor, intent.targets);
    const now = Date.now();
    execute(`INSERT INTO course_video_release_requests
      (id, course_id, price_revision, price_minor, currency, intent_digest, rights_confirmed, state, requested_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`, [intent.requestId, courseId, price.revision, price.priceMinor,
      price.currency, intent.digest, Number(intent.rightsConfirmed), actorId, now, now]);
    intent.targets.forEach((target, index) => execute(`INSERT INTO course_video_release_targets
      (request_id, item_id, source_sha, source_fingerprint, classification, destination, channel_id, visibility)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [intent.requestId, target.itemId, target.sourceSha, fingerprints[index],
      target.classification, target.destination, target.channelId, target.visibility]));
    auditLog({ action: 'course_video.release_requested', actorId, targetId: courseId,
      details: JSON.stringify({ tenantId, requestId: intent.requestId, priceRevision: price.revision, targets: intent.targets }) });
    return releaseView(loadRequest(courseId, intent.requestId)!, loadTargets(intent.requestId));
  }).immediate();
}

export function decideCourseVideoRelease(actorId: string, courseId: string, requestId: string, decision: Decision) {
  return db.transaction(() => {
    assertCourseVideoWritable();
    const { tenantId, canApprove } = requireCourseVideoScope(actorId, courseId);
    const request = loadRequest(courseId, requestId);
    if (!request) throw new AppError('Release request not found', 404, 'COURSE_VIDEO_UNAVAILABLE');
    if (!canApprove && !(decision === 'revoked' && request.requestedBy === actorId)) {
      throw new AppError('Publishing approval requires an extended or super administrator with course scope', 403, 'COURSE_VIDEO_SCOPE');
    }
    const targets = loadTargets(requestId);
    if (request.state === decision) return releaseView(request, targets);
    if (!(request.state === 'pending' || (request.state === 'approved' && decision === 'revoked'))) {
      conflict('The request was already reviewed. Create a new request to change it');
    }
    if (decision === 'approved') validateCurrentRequest(courseId, request, targets);
    execute(`UPDATE course_video_release_requests SET state = ?, updated_at = ?,
      reviewed_by = CASE WHEN ? = 'revoked' THEN reviewed_by ELSE ? END WHERE id = ?`,
    [decision, Date.now(), decision, actorId, requestId]);
    auditLog({ action: `course_video.release_${decision}`, actorId, targetId: courseId,
      details: JSON.stringify({ tenantId, requestId, priceRevision: request.priceRevision }) });
    return releaseView(loadRequest(courseId, requestId)!, targets);
  }).immediate();
}

export function getAuthorizedCourseVideoTarget(courseId: string, requestId: string, itemId: string, destination: Destination) {
  assertCourseVideoWritable();
  const request = loadRequest(courseId, requestId);
  if (!request || request.state !== 'approved' || !request.reviewedBy
    || !requireCourseVideoScope(request.reviewedBy, courseId).canApprove) {
    conflict('The video release approval is unavailable');
  }
  const targets = loadTargets(requestId);
  validateCurrentRequest(courseId, request, targets);
  const target = targets.find(item => item.itemId === itemId && item.destination === destination);
  if (!target || (destination !== 'lms' && (!target.channelId || request.rightsConfirmed !== 1))) {
    conflict('The exact video and destination were not approved');
  }
  if (destination !== 'lms' && queryOne(`SELECT 1 FROM course_video_release_targets t
    JOIN course_video_release_requests r ON r.id = t.request_id
    JOIN course_video_pricing p ON p.course_id = r.course_id AND p.revision = r.price_revision
    JOIN course_import_videos v ON v.course_id = r.course_id AND v.item_id = t.item_id AND v.source_sha = t.source_sha
    WHERE t.source_fingerprint = ? AND t.classification = 'core' AND r.state = 'approved' AND p.price_minor > 0 LIMIT 1`,
  [target.sourceFingerprint])) {
    conflict('This file is approved as paid core content and must stay in the LMS', 'COURSE_VIDEO_PAID_CORE');
  }
  return { ...target, requestId, priceRevision: request.priceRevision, approvedBy: request.reviewedBy,
    requestedBy: request.requestedBy };
}

// Reserve exposure before a remote public write. The same SQLite write lock protects pricing.
export function reserveCourseVideoPublicExposure(courseId: string, requestId: string, itemId: string, destination: Destination) {
  return db.transaction(() => {
    const target = getAuthorizedCourseVideoTarget(courseId, requestId, itemId, destination);
    if (target.visibility !== 'public') conflict('Public visibility was not approved for this destination');
    const reserved = execute(`UPDATE course_video_release_targets SET public_exposure = 1
      WHERE request_id = ? AND item_id = ? AND destination = ? AND public_exposure = 0`, [requestId, itemId, destination]);
    if (reserved) auditLog({ action: 'course_video.public_exposure_reserved', actorId: target.approvedBy, targetId: courseId,
      details: JSON.stringify({ requestId, itemId, destination, channelId: target.channelId, priceRevision: target.priceRevision }) });
    return { ...target, publicExposure: 1 };
  }).immediate();
}
