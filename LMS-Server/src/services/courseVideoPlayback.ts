import { db, execute, query, queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { getUserPermissions } from '../middleware/rbac.js';
import { assertAccountActive } from './accountStatusService.js';
import { canAccessCourse } from './courseAccessService.js';
import { protectedStream, videoPlaybackEnabled } from './courseProtectedStream.js';
import { assertCourseVideoWritable, requireCourseVideoScope } from './courseVideoPricing.js';
import { getAuthorizedCourseVideoTarget } from './courseVideoRelease.js';
import { originalStorageKey, privateCourseVideoStore } from './courseVideoStore.js';
import { YOUTUBE_VIDEO_ID } from './courseYouTubeVideos.js';
import { isWriterHoldActive } from './writerHold.js';

interface PlaybackRow {
  itemId: string;
  youtubeId: string | null;
  streamUid: string | null;
  classification: 'core' | 'preview';
  priceMinor: number;
  priceRevision: string;
  tenantId: string | null;
}

type StreamState = 'starting' | 'processing' | 'ready' | 'failed' | 'reconcile';

function playbackRows(courseId: string, itemId?: string): PlaybackRow[] {
  if (!videoPlaybackEnabled()) return [];
  return query<PlaybackRow>(`SELECT v.item_id AS itemId, d.video_id AS youtubeId, s.provider_uid AS streamUid,
    t.classification, p.price_minor AS priceMinor, p.revision AS priceRevision, c.tenant_id AS tenantId
    FROM course_import_videos v JOIN courses c ON c.id = v.course_id
    LEFT JOIN tenants tenant ON tenant.id = c.tenant_id
    JOIN course_video_pricing p ON p.course_id = v.course_id
    JOIN course_video_release_requests r ON r.course_id = v.course_id AND r.price_revision = p.revision AND r.state = 'approved'
    JOIN course_video_release_targets t ON t.request_id = r.id AND t.item_id = v.item_id AND t.source_sha = v.source_sha
    LEFT JOIN course_private_video_streams s ON s.asset_id = v.asset_id AND s.state = 'ready' AND t.destination = 'lms'
    LEFT JOIN course_youtube_deliveries d ON d.request_id = r.id AND d.item_id = v.item_id AND d.destination = t.destination
      AND d.channel_id = t.channel_id AND d.source_fingerprint = t.source_fingerprint
      AND d.state = 'succeeded' AND d.visibility = 'public' AND d.public_possible = 1
    WHERE v.course_id = ? AND (? IS NULL OR v.item_id = ?) AND c.archived_at IS NULL
      AND COALESCE(tenant.status, 'active') = 'active'
      AND ((d.video_id IS NOT NULL AND (p.price_minor = 0 OR t.classification = 'preview')) OR s.provider_uid IS NOT NULL)
      AND (p.price_minor = 0 OR t.classification = 'preview' OR NOT EXISTS (
        SELECT 1 FROM course_youtube_deliveries exposed WHERE exposed.source_fingerprint = t.source_fingerprint AND exposed.public_possible = 1
        UNION ALL SELECT 1 FROM course_video_release_targets exposed WHERE exposed.source_fingerprint = t.source_fingerprint AND exposed.public_exposure = 1
      )) ORDER BY r.updated_at DESC, t.destination = 'platform_youtube' DESC, d.video_id IS NOT NULL DESC, r.id`,
  [courseId, itemId ?? null, itemId ?? null]);
}

export function courseVideosReady(courseId: string): boolean {
  const required = queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM course_import_videos WHERE course_id = ?', [courseId])!.n;
  return required === new Set(playbackRows(courseId).map(row => row.itemId)).size;
}

export function courseHasPaidPlayback(courseId: string): boolean {
  return playbackRows(courseId).some(row => row.priceMinor > 0 && row.classification === 'core' && row.streamUid !== null);
}

export function managedVideoLessons(courseId: string) {
  if (!videoPlaybackEnabled()) return [];
  const ready = new Map<string, PlaybackRow>();
  for (const row of playbackRows(courseId)) if (!ready.has(row.itemId)) ready.set(row.itemId, row);
  return query<{ itemId: string; sectionId: string; title: string; order: number }>(`SELECT item_id AS itemId,
    section_id AS sectionId, title, position AS "order" FROM course_import_videos WHERE course_id = ? ORDER BY section_id, position`,
  [courseId]).map(item => {
    const playback = ready.get(item.itemId);
    return { ...item, ready: !!playback, entitlementRequired: !!playback && playback.priceMinor > 0 && playback.classification === 'core',
      playbackPath: `/courses/${encodeURIComponent(courseId)}/lessons/${encodeURIComponent(item.itemId)}/playback` };
  });
}

function videoUnavailable(): never {
  throw new AppError('This video is not ready for playback', 404, 'COURSE_VIDEO_UNAVAILABLE');
}

export function publicCourseVideo(courseId: string, itemId: string) {
  const course = queryOne<{ approval_status: string }>('SELECT approval_status FROM courses WHERE id = ?', [courseId]);
  if (!course || !['approved', 'published'].includes(course.approval_status)) videoUnavailable();
  const row = playbackRows(courseId, itemId).find(row => row.youtubeId && YOUTUBE_VIDEO_ID.test(row.youtubeId));
  if (!row?.youtubeId) videoUnavailable();
  return { provider: 'youtube' as const, videoId: row.youtubeId };
}

function learnerPlayback(userId: string, courseId: string, itemId: string): PlaybackRow {
  assertAccountActive(userId);
  if (!queryOne("SELECT 1 FROM users WHERE id = ? AND COALESCE(deletion_status, '') NOT IN ('pending_deletion', 'finalized')", [userId])) {
    throw new AppError('The LMS account is unavailable', 403, 'COURSE_VIDEO_SCOPE');
  }
  const permissions = new Set(getUserPermissions(userId));
  const staff = permissions.has('course.manage') && canAccessCourse(userId, courseId, permissions, 'manage');
  if (!staff && !canAccessCourse(userId, courseId, permissions, 'read')) {
    throw new AppError('You do not have access to this course', 403, 'COURSE_VIDEO_SCOPE');
  }
  const course = queryOne<{ approval_status: string }>('SELECT approval_status FROM courses WHERE id = ?', [courseId]);
  if (!course || (!staff && !['approved', 'published'].includes(course.approval_status))) videoUnavailable();
  const row = playbackRows(courseId, itemId)[0];
  if (!row) videoUnavailable();
  if (!staff && row.priceMinor > 0 && row.classification === 'core' && !queryOne(`SELECT 1 FROM course_video_entitlements
    WHERE course_id = ? AND user_id = ? AND tenant_id IS ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
  [courseId, userId, row.tenantId, Date.now()])) {
    throw new AppError('An active paid video entitlement is required', 403, 'COURSE_VIDEO_ENTITLEMENT');
  }
  return row;
}

export async function issueCourseVideoPlayback(userId: string, courseId: string, itemId: string) {
  const row = learnerPlayback(userId, courseId, itemId);
  if (row.youtubeId && YOUTUBE_VIDEO_ID.test(row.youtubeId)) return { provider: 'youtube' as const, videoId: row.youtubeId };
  if (!row.streamUid) videoUnavailable();
  const token = await protectedStream().playback(row.streamUid);
  const current = learnerPlayback(userId, courseId, itemId);
  if (current.streamUid !== row.streamUid || current.priceRevision !== row.priceRevision || current.classification !== row.classification) videoUnavailable();
  return token;
}

export async function prepareCourseVideoStream(actorId: string, courseId: string, requestId: string, body: unknown) {
  const { itemId, confirmed, streamId } = (body ?? {}) as Record<string, unknown>;
  if (typeof itemId !== 'string' || confirmed !== true || (streamId !== undefined && typeof streamId !== 'string')) {
    throw new AppError('Confirm preparation of the selected private lesson', 400, 'COURSE_VIDEO_STREAM_INPUT');
  }
  if (!videoPlaybackEnabled()) videoUnavailable();
  function checkAuthority() {
    const actor = requireCourseVideoScope(actorId, courseId);
    const target = getAuthorizedCourseVideoTarget(courseId, requestId, itemId as string, 'lms');
    if (!actor.canApprove && target.requestedBy !== actorId) {
      throw new AppError('Only the release requester or an authorized publisher can prepare this video', 403, 'COURSE_VIDEO_SCOPE');
    }
    return actor;
  }
  const initialScope = checkAuthority();
  const asset = queryOne<{ id: string; key: string; version: string }>(`SELECT a.id, a.storage_key AS key, a.storage_version AS version
    FROM course_import_videos v JOIN course_video_assets a ON a.id = v.asset_id WHERE v.course_id = ? AND v.item_id = ?`, [courseId, itemId]);
  if (!asset || asset.key !== originalStorageKey(asset.id)) {
    throw new AppError('This video needs a verified private original for LMS streaming', 409, 'COURSE_VIDEO_ORIGINAL');
  }
  const provider = protectedStream();
  const row = db.transaction(() => {
    assertCourseVideoWritable();
    const existing = queryOne<{ state: StreamState; provider_uid: string | null; updated_at: number }>(
      'SELECT state, provider_uid, updated_at FROM course_private_video_streams WHERE asset_id = ?', [asset.id]);
    if (streamId !== undefined && (!existing || !initialScope.canApprove)) {
      throw new AppError('Only a publisher can reconcile a stream already awaiting review', 409, 'COURSE_VIDEO_STREAM_STATE');
    }
    if (existing?.state === 'starting' && existing.updated_at < Date.now() - 120_000) {
      execute("UPDATE course_private_video_streams SET state = 'reconcile' WHERE asset_id = ? AND state = 'starting'", [asset.id]);
      return { ...existing, state: 'reconcile' as const };
    }
    if (!existing) execute("INSERT INTO course_private_video_streams (asset_id, state, updated_at) VALUES (?, 'starting', ?)", [asset.id, Date.now()]);
    return existing;
  }).immediate();
  const recovering = streamId !== undefined && row?.state === 'reconcile' && initialScope.canApprove;
  if (streamId !== undefined && !recovering) {
    throw new AppError('Only a publisher can reconcile a stream already awaiting review', 409, 'COURSE_VIDEO_STREAM_STATE');
  }
  if (row && !row.provider_uid && !recovering) return { itemId, state: row.state };
  try {
    const url = row ? null : await privateCourseVideoStore().signOriginalForIngest(asset.key, asset.version);
    checkAuthority();
    const remote = url ? await provider.ingest(asset.id, url) : await provider.inspect((streamId ?? row?.provider_uid)!);
    if (recovering && remote.meta?.name !== `LMS original ${asset.id}`) {
      throw new AppError('The Stream video does not match this LMS original', 409, 'COURSE_VIDEO_STREAM_STATE');
    }
    const state = remote.requireSignedURLs !== true || remote.status?.state === 'error' ? 'failed'
      : remote.readyToStream === true ? 'ready' : 'processing';
    assertCourseVideoWritable();
    const saved = execute(`UPDATE course_private_video_streams SET provider_uid = ?, state = ?, updated_at = ?
      WHERE asset_id = ? AND (provider_uid IS NULL OR provider_uid = ?)`, [remote.uid, state, Date.now(), asset.id, remote.uid]);
    if (!saved) throw new AppError('The stream state changed. Refresh before continuing', 409, 'COURSE_VIDEO_STREAM_STATE');
    checkAuthority();
    return { itemId, state };
  } catch (error) {
    if (!row && !isWriterHoldActive()) execute("UPDATE course_private_video_streams SET state = 'reconcile' WHERE asset_id = ? AND state = 'starting'", [asset.id]);
    throw error;
  }
}
