import { createHash, randomUUID } from 'node:crypto';
import { db, execute, hashToken, query, queryOne } from '../config/database.js';
import { getUserPermissions } from '../middleware/rbac.js';
import type { JWTPayload } from '../types/index.js';
import { parseFlatSections } from '../utils/courseHelpers.js';
import { canAccessCourse } from './courseAccessService.js';
import { disableInEffectSql } from './accountStatusService.js';
import { approvedMarkdownUrl, renderApprovedMarkdown } from './courseContentService.js';

/** Approved by the product owner on 22 Nov 2026: a saved course stays usable for up to 14 days offline. */
const maxLeaseSeconds = 14 * 86_400;
const maxPackageBytes = 512 * 1024;
/** Extra room for text lessons whose reading is an approved GitHub markdown file (rendered on the server). */
const maxReadingBytes = 1536 * 1024;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export class OfflineLearningError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}

interface CourseRow { id: string; course_code: string; title: string; sections: string }
interface LeaseRow {
  id: string;
  user_id: string;
  course_id: string;
  course_code: string;
  session_hash: string;
  content_version: string;
  issued_at: number;
  expires_at: number;
}
interface ProgressRow {
  itemId: string;
  completedAt: string | null;
  progressPct: number | null;
  lastPositionS: number | null;
}
type Mutation = { leaseId: string; contentVersion: string; idempotencyKey: string; itemId: string } & (
  {kind: 'complete'} | {kind: 'progress'; positionSeconds: number; progressPercent: number}
);

function policy(courseId: string) {
  const seconds = Number(process.env.OFFLINE_LEARNING_TTL_SECONDS);
  const courses = (process.env.OFFLINE_LEARNING_COURSE_IDS ?? '').split(',').map(id => id.trim()).filter(Boolean);
  if (process.env.OFFLINE_LEARNING_ENABLED !== 'true' || !Number.isSafeInteger(seconds)
    || seconds < 60 || seconds > maxLeaseSeconds || courses.length === 0) {
    throw new OfflineLearningError(503, 'OFFLINE_UNAVAILABLE', 'Offline learning is unavailable.');
  }
  if (!courses.includes(courseId)) {
    throw new OfflineLearningError(403, 'OFFLINE_NOT_APPROVED', 'This course is unavailable offline.');
  }
  return seconds * 1000;
}

function currentCourse(actor: JWTPayload, token: string, courseId: string, now: number) {
  const sessionHash = hashToken(token);
  const session = queryOne<{ expiresAt: number; authorizationVersion: number }>(
    `SELECT unixepoch(s.expires_at)*1000 AS expiresAt, u.authorization_version AS authorizationVersion
       FROM active_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.user_id = ? AND s.token_hash = ? AND s.revoked_at IS NULL
        AND COALESCE(u.deletion_status, '') NOT IN ('pending_deletion', 'finalized')
        AND NOT ${disableInEffectSql('u')}
        AND (u.password_changed_at IS NULL OR unixepoch(u.password_changed_at) <= ?)`,
    [actor.userId, sessionHash, actor.iat ?? 0],
  );
  const authExpiresAt = Math.min((actor.exp ?? 0) * 1000, session?.expiresAt ?? 0);
  if (!session || session.authorizationVersion !== (actor.authorizationVersion ?? 0) || authExpiresAt <= now) {
    throw new OfflineLearningError(401, 'UNAUTHORIZED', 'Sign in again to use offline learning.');
  }

  const course = queryOne<CourseRow>(
    `SELECT c.id, c.course_code, c.title, c.sections FROM courses c
     JOIN user_course_codes e ON e.course_code = c.course_code
     WHERE c.id = ? AND e.user_id = ?`, [courseId, actor.userId],
  );
  const permissions = new Set(getUserPermissions(actor.userId));
  if (!course || !canAccessCourse(actor.userId, courseId, permissions, 'enrolled')) {
    throw new OfflineLearningError(403, 'OFFLINE_ACCESS_REVOKED', 'You do not have offline access to this course.');
  }
  const contentVersion = digest(JSON.stringify([course.id, course.course_code, course.title, course.sections]));
  return {course, sessionHash, authExpiresAt, contentVersion};
}

const httpsUrl = (value: unknown) => {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try { return new URL(value.trim()).protocol === 'https:' ? value.trim() : undefined; } catch { return undefined; }
};
const mediaFile = /\.(mp4|m4v|webm|mov|mp3|m4a|aac|ogg|oga|wav)(?:[?#].*)?$/i;
const youtubeIdOf = (value: unknown) => {
  if (typeof value !== 'string') return undefined;
  const raw = value.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;
  return raw.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|shorts\/|live\/|watch\?(?:.*&)?v=))([A-Za-z0-9_-]{11})/)?.[1];
};

/**
 * The file a learner may save for offline playback: the lesson's download link, else a direct media file URL.
 * YouTube stays the player online; this file is only the offline fallback.
 */
function offlineMedia(item: Record<string, unknown>) {
  const download = httpsUrl(item.downloadUrl);
  const direct = httpsUrl(item.url);
  const fileUrl = download ?? (direct && mediaFile.test(new URL(direct).pathname) ? direct : undefined);
  if (!fileUrl) return undefined;
  return {fileUrl, youtubeId: youtubeIdOf(item.youtubeUrl) ?? youtubeIdOf(item.url)};
}

type OfflineItem =
  | {id: string; type: 'text'; title: string; description?: string; information: string}
  | {id: string; type: 'video' | 'audio'; title: string; description?: string; information?: string; fileUrl: string; youtubeId?: string};

/**
 * Rendered readings for text lessons that link to an approved GitHub markdown file (the BVC lessons do).
 * Those lessons have no inline text, so without this they were left out of the package and could not be
 * opened offline. A reading that cannot be loaded is skipped rather than failing the whole save, and
 * readings stop being added once they reach maxReadingBytes.
 */
export async function prepareOfflineReadings(actor: JWTPayload, token: string, courseId: string) {
  policy(courseId);
  const {course} = currentCourse(actor, token, courseId, Date.now());
  const wanted = githubTextLessons(course);
  const readings = new Map<string, string>();
  let bytes = 0;
  for (let start = 0; start < wanted.length; start += 4) {
    const batch = await Promise.all(wanted.slice(start, start + 4).map(({id, rawUrl}) => renderApprovedMarkdown(rawUrl)
      .then(html => ({id, html}), () => null)));
    for (const reading of batch) {
      if (!reading || !reading.html.trim()) continue;
      const size = Buffer.byteLength(reading.html);
      if (bytes + size > maxReadingBytes) continue;
      bytes += size;
      readings.set(reading.id, reading.html);
    }
  }
  return readings;
}

function githubTextLessons(course: CourseRow) {
  return parseFlatSections(course.sections).flatMap(section => Array.isArray(section?.items) ? section.items : [])
    .flatMap(item => {
      if (!item || item.type !== 'text' || typeof item.id !== 'string' || typeof item.url !== 'string') return [];
      const rawUrl = approvedMarkdownUrl(course.id, item.url);
      return rawUrl ? [{id: item.id, rawUrl}] : [];
    });
}

/** Every GitHub-backed text lesson counts as saved when checking which lessons an offline update may name. */
function approvedReadingPlaceholders(course: CourseRow) {
  return new Map(githubTextLessons(course).map(({id}) => [id, 'reading'] as const));
}

function offlineSections(course: CourseRow, readings: ReadonlyMap<string, string>) {
  const sections = parseFlatSections(course.sections).filter(section => section && typeof section.id === 'string'
    && typeof section.title === 'string' && Array.isArray(section.items));
  const counts = new Map<string, number>();
  for (const section of sections) {
    for (const item of section.items) {
      if (item && typeof item.id === 'string') counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
    }
  }
  return sections.map(section => ({
    id: section.id,
    title: section.title,
    items: section.items.flatMap((item): OfflineItem[] => {
      if (!item || typeof item.id !== 'string' || item.id.length === 0 || item.id.length > 200
        || typeof item.title !== 'string' || counts.get(item.id) !== 1) return [];
      const description = typeof item.description === 'string' ? item.description : undefined;
      if (item.type === 'text') {
        // The same order as the online reading: an approved GitHub file first, else the lesson's inline text.
        const information = readings.get(item.id) ?? item.information;
        return typeof information === 'string' && information.trim().length > 0
          ? [{id: item.id, type: 'text', title: item.title, description, information}] : [];
      }
      if (item.type === 'video' || item.type === 'audio') {
        const media = offlineMedia(item as unknown as Record<string, unknown>);
        return media ? [{
          id: item.id, type: item.type, title: item.title, description,
          information: typeof item.information === 'string' ? item.information : undefined, ...media,
        }] : [];
      }
      return [];
    }),
  })).filter(section => section.items.length > 0);
}

const progressFields = 'item_id AS itemId, completed_at AS completedAt, progress_pct AS progressPct, last_position_s AS lastPositionS';

export function issueOfflineLease(
  actor: JWTPayload, token: string, courseId: string, readings: ReadonlyMap<string, string> = new Map(),
) {
  return db.transaction(() => {
    const now = Date.now();
    const ttl = policy(courseId);
    const {course, sessionHash, contentVersion} = currentCourse(actor, token, courseId, now);
    const sections = offlineSections(course, readings);
    if (sections.length === 0) {
      throw new OfflineLearningError(409, 'OFFLINE_NO_CONTENT', 'This course has no lessons that can be saved for offline use.');
    }
    const items = new Set(sections.flatMap(section => section.items.map(item => item.id)));
    const progress = query<ProgressRow>(
      `SELECT ${progressFields} FROM lesson_completions WHERE user_id = ? AND course_id = ?`, [actor.userId, courseId],
    ).filter(row => items.has(row.itemId));
    execute('DELETE FROM offline_learning_leases WHERE expires_at <= ?', [now]);
    execute('DELETE FROM offline_progress_receipts WHERE retain_until <= ?', [now]);
    let lease = queryOne<LeaseRow>(
      `SELECT * FROM offline_learning_leases
       WHERE user_id = ? AND course_id = ? AND content_version = ? ORDER BY issued_at DESC LIMIT 1`,
      [actor.userId, courseId, contentVersion],
    );
    if (lease && lease.issued_at + ttl <= now) {
      execute('DELETE FROM offline_learning_leases WHERE id = ?', [lease.id]);
      lease = null;
    }
    if (!lease) {
      lease = {
        id: randomUUID(), user_id: actor.userId, course_id: course.id, course_code: course.course_code,
        session_hash: sessionHash, content_version: contentVersion, issued_at: now, expires_at: now + ttl,
      };
      execute(`INSERT INTO offline_learning_leases
        (id,user_id,course_id,course_code,session_hash,content_version,issued_at,expires_at) VALUES (?,?,?,?,?,?,?,?)`,
      [lease.id, lease.user_id, lease.course_id, lease.course_code, lease.session_hash, lease.content_version, lease.issued_at, lease.expires_at]);
    }
    const result = {
      leaseId: lease.id,
      contentVersion,
      issuedAt: lease.issued_at,
      serverTime: now,
      expiresAt: Math.min(lease.expires_at, lease.issued_at + ttl),
      course: {id: course.id, title: course.title, sections},
      progress,
    };
    const readingBytes = sections.flatMap(section => section.items)
      .reduce((total, item) => total + (item.type === 'text' && readings.has(item.id) ? Buffer.byteLength(item.information) : 0), 0);
    if (Buffer.byteLength(JSON.stringify(result)) > maxPackageBytes + readingBytes) {
      throw new OfflineLearningError(413, 'OFFLINE_PACKAGE_TOO_LARGE', 'This course exceeds the offline storage limit.');
    }
    return result;
  }).immediate();
}

function parseMutation(value: unknown): Mutation {
  const input = value as Partial<Mutation> | null;
  if (!input || typeof input.leaseId !== 'string' || !uuid.test(input.leaseId)
    || typeof input.contentVersion !== 'string' || !/^[a-f0-9]{64}$/.test(input.contentVersion)
    || typeof input.idempotencyKey !== 'string' || !uuid.test(input.idempotencyKey)
    || typeof input.itemId !== 'string' || input.itemId.length < 1 || input.itemId.length > 200
    || (input.kind !== 'complete' && input.kind !== 'progress')
    || (input.kind === 'progress' && (
      typeof input.positionSeconds !== 'number' || !Number.isSafeInteger(input.positionSeconds) || input.positionSeconds < 0
      || typeof input.progressPercent !== 'number' || !Number.isInteger(input.progressPercent) || input.progressPercent < 0 || input.progressPercent > 100))) {
    throw new OfflineLearningError(400, 'VALIDATION_ERROR', 'Invalid offline progress operation.');
  }
  return {...input, idempotencyKey: input.idempotencyKey.toLowerCase()} as Mutation;
}

function requireLease(actor: JWTPayload, token: string, courseId: string, leaseId: string, now: number) {
  const ttl = policy(courseId);
  // Every call still needs a live, unrevoked sign-in for this learner. The lease belongs to the learner rather
  // than to one sign-in token, so progress saved offline survives the token expiring and the learner signing in again.
  const {course, contentVersion} = currentCourse(actor, token, courseId, now);
  const lease = queryOne<LeaseRow>(
    'SELECT * FROM offline_learning_leases WHERE id = ? AND user_id = ? AND course_id = ?',
    [leaseId, actor.userId, courseId],
  );
  if (!lease) throw new OfflineLearningError(403, 'OFFLINE_LEASE_INVALID', 'This offline lease is unavailable.');
  const expiresAt = Math.min(lease.expires_at, lease.issued_at + ttl);
  if (expiresAt <= now) throw new OfflineLearningError(409, 'OFFLINE_LEASE_EXPIRED', 'This offline lease expired.');
  if (lease.content_version !== contentVersion) {
    throw new OfflineLearningError(409, 'OFFLINE_CONTENT_CHANGED', 'The course changed. Refresh its offline content.');
  }
  return {course, lease, expiresAt};
}

export function inspectOfflineLease(actor: JWTPayload, token: string, courseId: string, leaseId: string) {
  return db.transaction(() => {
    const serverTime = Date.now();
    const {lease, expiresAt} = requireLease(actor, token, courseId, leaseId, serverTime);
    return {leaseId: lease.id, contentVersion: lease.content_version, expiresAt, serverTime};
  })();
}

export function syncOfflineProgress(
  actor: JWTPayload, token: string, courseId: string, raw: unknown,
  apply: (sectionId: string, operation: Mutation) => boolean,
) {
  const operation = parseMutation(raw);
  return db.transaction(() => {
    const {course, lease} = requireLease(actor, token, courseId, operation.leaseId, Date.now());
    if (operation.contentVersion !== lease.content_version) {
      throw new OfflineLearningError(409, 'OFFLINE_CONTENT_CHANGED', 'The course changed. Refresh its offline content.');
    }
    // A GitHub-backed text lesson is in the package without its reading being fetched again here.
    const section = offlineSections(course, approvedReadingPlaceholders(course))
      .find(section => section.items.some(item => item.id === operation.itemId));
    if (!section) {
      throw new OfflineLearningError(403, 'OFFLINE_ITEM_NOT_APPROVED', 'This lesson is unavailable offline.');
    }
    const requestHash = digest(JSON.stringify([lease.id, courseId, operation.itemId, operation.kind,
      operation.kind === 'progress' ? [operation.positionSeconds, operation.progressPercent] : null]));
    const receipt = queryOne<{ request_hash: string }>(
      'SELECT request_hash FROM offline_progress_receipts WHERE user_id = ? AND idempotency_key = ?',
      [actor.userId, operation.idempotencyKey],
    );
    if (receipt && receipt.request_hash !== requestHash) {
      throw new OfflineLearningError(409, 'OFFLINE_OPERATION_CONFLICT', 'This operation ID already belongs to another update.');
    }
    let completed = false;
    if (!receipt) {
      completed = apply(section.id, operation);
      execute('INSERT INTO offline_progress_receipts (user_id,idempotency_key,request_hash,retain_until) VALUES (?,?,?,?)',
        [actor.userId, operation.idempotencyKey, requestHash, lease.expires_at]);
    }
    const progress = queryOne<ProgressRow>(
      `SELECT ${progressFields} FROM lesson_completions WHERE user_id = ? AND course_id = ? AND item_id = ?`,
      [actor.userId, courseId, operation.itemId],
    ) ?? {itemId: operation.itemId, completedAt: null, progressPct: null, lastPositionS: null};
    return {progress, completed, sections: course.sections};
  }).immediate();
}
