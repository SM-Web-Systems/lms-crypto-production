import { db, query, queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { getUserPermissions } from '../middleware/rbac.js';
import { ErrorCodes } from '../types/index.js';
import { auditLog } from './auditService.js';
import { canAccessCourse } from './courseAccessService.js';
import { createNotification } from './notificationService.js';

/**
 * Course archive (user decision 1 Dec 2026): a course that was suspended, or replaced by a newer
 * version, is archived instead of deleted.
 *
 * Archived means: hidden from course pickers and closed to NEW enrolments (admin add, invites,
 * cohort invites, new sponsor cohorts). Learners who already have the course keep it, and
 * certificates, payments, rewards and public certificate pages keep pointing at the same course,
 * with its original name. Restoring reopens it. Every archive and restore is in the audit log.
 *
 * Suspended (user decision 1 Dec 2026) is a stronger archive: the course is also hidden from the
 * learners who have it (course list, content, offline copies), and they see a dashboard note that
 * points to the newer course when one is set. Their certificates and payments are untouched.
 * Either mode can move every enrolled learner onto the newer course in the same step.
 */

export type ArchiveMode = 'archived' | 'suspended';

export const ARCHIVE_REASON_MAX = 500;

export const ARCHIVED_COURSE_MESSAGE = 'This course is archived and does not take new learners.';

export interface CourseArchiveInfo {
  archived: boolean;
  /** 'archived' or 'suspended' while archived; null when open. */
  mode: ArchiveMode | null;
  archivedAt: string | null;
  archivedBy: string | null;
  archivedByName: string | null;
  archiveReason: string | null;
  replacedBy: { id: string; title: string; courseCode: string } | null;
}

/** SQL fragment for "not archived" on a courses row aliased as `alias`. */
export const notArchivedSql = (alias = 'c') => `${alias}.archived_at IS NULL`;

export function isCourseArchived(courseId: string): boolean {
  return !!queryOne('SELECT 1 FROM courses WHERE id = ? AND archived_at IS NOT NULL', [courseId]);
}

/** Refuse a new enrolment into an archived course. Existing learners are never touched. */
export function assertCourseOpenForEnrolment(courseId: string): void {
  if (isCourseArchived(courseId)) throw new AppError(ARCHIVED_COURSE_MESSAGE, 409, ErrorCodes.COURSE_ARCHIVED);
}

/** The course codes in `codes` that belong to archived courses. */
export function archivedCourseCodes(codes: string[]): string[] {
  if (!codes.length) return [];
  return query<{ course_code: string }>(
    `SELECT course_code FROM courses WHERE archived_at IS NOT NULL AND course_code IN (${codes.map(() => '?').join(',')})`,
    codes,
  ).map(r => r.course_code);
}

export function getCourseArchiveInfo(courseId: string): CourseArchiveInfo | null {
  const row = queryOne<{
    archived_at: string | null; archived_by: string | null; archive_reason: string | null; archive_mode: string | null;
    archived_by_name: string | null; replaced_id: string | null; replaced_title: string | null; replaced_code: string | null;
  }>(
    `SELECT c.archived_at, c.archived_by, c.archive_reason, c.archive_mode,
            (SELECT u.name FROM users u WHERE u.id = c.archived_by) AS archived_by_name,
            r.id AS replaced_id, r.title AS replaced_title, r.course_code AS replaced_code
       FROM courses c LEFT JOIN courses r ON r.id = c.replaced_by_course_id
      WHERE c.id = ?`,
    [courseId],
  );
  if (!row) return null;
  return {
    archived: row.archived_at !== null,
    mode: row.archived_at === null ? null : row.archive_mode === 'suspended' ? 'suspended' : 'archived',
    archivedAt: row.archived_at,
    archivedBy: row.archived_by,
    archivedByName: row.archived_by_name,
    archiveReason: row.archive_reason,
    replacedBy: row.replaced_id ? { id: row.replaced_id, title: row.replaced_title ?? '', courseCode: row.replaced_code ?? '' } : null,
  };
}

function cleanReason(reason: unknown): string | null {
  if (reason === undefined || reason === null) return null;
  if (typeof reason !== 'string') throw new AppError('reason must be text', 400, ErrorCodes.VALIDATION_ERROR);
  const trimmed = reason.trim();
  if (trimmed.length > ARCHIVE_REASON_MAX) {
    throw new AppError(`reason must be ${ARCHIVE_REASON_MAX} characters or fewer`, 400, ErrorCodes.VALIDATION_ERROR);
  }
  return trimmed || null;
}

function checkReplacement(actorId: string, courseId: string, replacedByCourseId: unknown): string | null {
  if (replacedByCourseId === undefined || replacedByCourseId === null || replacedByCourseId === '') return null;
  if (typeof replacedByCourseId !== 'string') throw new AppError('replacedByCourseId must be a course id', 400, ErrorCodes.VALIDATION_ERROR);
  if (replacedByCourseId === courseId) {
    throw new AppError('A course cannot be replaced by itself', 400, ErrorCodes.VALIDATION_ERROR);
  }
  const replacement = queryOne<{ id: string; archived_at: string | null }>('SELECT id, archived_at FROM courses WHERE id = ?', [replacedByCourseId]);
  // A course outside the administrator's own scope is reported as missing, so ids from other tenants are not confirmed.
  if (!replacement || !canAccessCourse(actorId, replacement.id, new Set(getUserPermissions(actorId)), 'manage')) {
    throw new AppError('The newer course was not found', 400, ErrorCodes.VALIDATION_ERROR);
  }
  if (replacement.archived_at) throw new AppError('The newer course is archived too. Pick a course that is open.', 400, ErrorCodes.VALIDATION_ERROR);
  return replacement.id;
}

function cleanMode(mode: unknown): ArchiveMode {
  if (mode === undefined || mode === null || mode === '' || mode === 'archived') return 'archived';
  if (mode === 'suspended') return 'suspended';
  throw new AppError("mode must be 'archived' or 'suspended'", 400, ErrorCodes.VALIDATION_ERROR);
}

/**
 * Archive or suspend a course, or update the reason / newer course / mode of one that already is.
 * With grantReplacement, everyone who has this course is also given the newer course in the same step.
 * Returns the archive info after the change, and how many learners were newly given the newer course.
 */
export function archiveCourse(input: {
  actorId: string; courseId: string; reason?: unknown; replacedByCourseId?: unknown; mode?: unknown; grantReplacement?: unknown;
}): CourseArchiveInfo & { grantedCount: number } {
  const { actorId, courseId } = input;
  const course = queryOne<{ id: string; title: string; course_code: string; archived_at: string | null; archive_mode: string | null }>(
    'SELECT id, title, course_code, archived_at, archive_mode FROM courses WHERE id = ?', [courseId],
  );
  if (!course) throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
  const reason = cleanReason(input.reason);
  const mode = cleanMode(input.mode);
  const replacedBy = checkReplacement(actorId, courseId, input.replacedByCourseId);
  if (input.grantReplacement !== undefined && typeof input.grantReplacement !== 'boolean') {
    throw new AppError('grantReplacement must be true or false', 400, ErrorCodes.VALIDATION_ERROR);
  }
  const grant = input.grantReplacement === true;
  if (grant && !replacedBy) {
    throw new AppError('Pick the newer course to give learners access to it', 400, ErrorCodes.VALIDATION_ERROR);
  }
  const replacement = replacedBy
    ? queryOne<{ title: string; course_code: string }>('SELECT title, course_code FROM courses WHERE id = ?', [replacedBy])!
    : null;

  let granted: string[] = [];
  db.transaction(() => {
    if (course.archived_at) {
      db.prepare('UPDATE courses SET archive_reason = ?, replaced_by_course_id = ?, archive_mode = ? WHERE id = ?').run(reason, replacedBy, mode, courseId);
    } else {
      db.prepare("UPDATE courses SET archived_at = datetime('now'), archived_by = ?, archive_reason = ?, replaced_by_course_id = ?, archive_mode = ? WHERE id = ?")
        .run(actorId, reason, replacedBy, mode, courseId);
    }
    // Suspended: copies saved for offline use stop working at once (the course is hidden from its learners).
    if (mode === 'suspended') db.prepare('DELETE FROM offline_learning_leases WHERE course_id = ?').run(courseId);
    if (grant && replacement) {
      granted = (db.prepare(`SELECT o.user_id FROM user_course_codes o
          WHERE o.course_code = ? AND NOT EXISTS (SELECT 1 FROM user_course_codes n WHERE n.user_id = o.user_id AND n.course_code = ?)`)
        .all(course.course_code, replacement.course_code) as Array<{ user_id: string }>).map(r => r.user_id);
      const insert = db.prepare('INSERT OR IGNORE INTO user_course_codes (user_id, course_code) VALUES (?, ?)');
      for (const userId of granted) insert.run(userId, replacement.course_code);
    }
  })();
  auditLog({
    action: course.archived_at ? 'course.archive_updated' : mode === 'suspended' ? 'course.suspended' : 'course.archived',
    actorId,
    targetId: courseId,
    details: JSON.stringify({ title: course.title, mode, reason, replacedByCourseId: replacedBy, ...(grant ? { grantedCount: granted.length } : {}) }),
  });
  if (replacement) {
    for (const userId of granted) {
      createNotification({
        userId,
        type: 'course_enrolled',
        title: 'New course version',
        body: `You now have "${replacement.title}", the newer version of "${course.title}".`,
        link: '/student/course',
      });
    }
  }
  return { ...getCourseArchiveInfo(courseId)!, grantedCount: granted.length };
}

/** A learner's suspended courses, for the dashboard note (with the newer course when one is set). */
export function suspendedCoursesForLearner(userId: string): Array<{ id: string; title: string; replacedBy: { id: string; title: string } | null }> {
  return query<{ id: string; title: string; replaced_id: string | null; replaced_title: string | null }>(
    `SELECT c.id, c.title, r.id AS replaced_id, r.title AS replaced_title
       FROM courses c LEFT JOIN courses r ON r.id = c.replaced_by_course_id
      WHERE c.archive_mode = 'suspended' AND c.archived_at IS NOT NULL
        AND c.course_code IN (SELECT course_code FROM user_course_codes WHERE user_id = ?)
      ORDER BY c.title`,
    [userId],
  ).map(r => ({ id: r.id, title: r.title, replacedBy: r.replaced_id ? { id: r.replaced_id, title: r.replaced_title ?? '' } : null }));
}

/** Restore an archived course: it shows in course pickers again and takes new learners. */
export function restoreCourse(input: { actorId: string; courseId: string }): CourseArchiveInfo {
  const { actorId, courseId } = input;
  const course = queryOne<{ id: string; title: string; archived_at: string | null; archive_reason: string | null }>(
    'SELECT id, title, archived_at, archive_reason FROM courses WHERE id = ?', [courseId],
  );
  if (!course) throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
  if (!course.archived_at) throw new AppError('This course is not archived', 409, ErrorCodes.VALIDATION_ERROR);
  db.prepare('UPDATE courses SET archived_at = NULL, archived_by = NULL, archive_reason = NULL, replaced_by_course_id = NULL, archive_mode = NULL WHERE id = ?').run(courseId);
  auditLog({
    action: 'course.restored',
    actorId,
    targetId: courseId,
    details: JSON.stringify({ title: course.title, archivedAt: course.archived_at, reason: course.archive_reason }),
  });
  return getCourseArchiveInfo(courseId)!;
}

/**
 * Records that must never disappear with a course: issued certificates, certificate applications,
 * payments and sponsor cohorts. Deleting a course that has any of these is refused; archive it instead.
 */
export function courseRecordCounts(courseId: string): { certificates: number; applications: number; payments: number; cohorts: number } {
  const count = (sql: string) => (queryOne<{ n: number }>(sql, [courseId])?.n ?? 0);
  return {
    certificates: count('SELECT COUNT(*) AS n FROM nft_credentials WHERE course_id = ?'),
    applications: count('SELECT COUNT(*) AS n FROM course_nft_applications WHERE course_id = ?'),
    payments: count('SELECT COUNT(*) AS n FROM payments WHERE course_id = ?'),
    cohorts: count('SELECT COUNT(*) AS n FROM sponsor_cohorts WHERE course_id = ?'),
  };
}
