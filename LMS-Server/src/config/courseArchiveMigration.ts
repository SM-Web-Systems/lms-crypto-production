import type { Database } from 'better-sqlite3';

/**
 * Course archive, additive only. An administrator can archive a course that was suspended or
 * replaced by a newer version, and restore it later. Nothing is deleted: learners who already have
 * the course keep it, and certificates, payments, rewards and public certificate pages keep the
 * original course and its name. Safe to run on every startup.
 *
 *   archived_at            when it was archived (UTC, SQLite datetime text); NULL = not archived
 *   archived_by            users.id of the administrator who archived it
 *   archive_reason         optional note (why)
 *   replaced_by_course_id  optional newer version of this course (checked by the API, no foreign key so
 *                          older databases need no table rebuild; cleared when that course is deleted)
 *   archive_mode           'archived' (learners who have it keep it) or 'suspended' (hidden from them too);
 *                          NULL when the course is open
 */
export const COURSE_ARCHIVE_COLUMNS: Array<[string, string]> = [
  ['archived_at', 'TEXT DEFAULT NULL'],
  ['archived_by', 'TEXT DEFAULT NULL'],
  ['archive_reason', 'TEXT DEFAULT NULL'],
  ['replaced_by_course_id', 'TEXT DEFAULT NULL'],
  ['archive_mode', "TEXT DEFAULT NULL CHECK (archive_mode IS NULL OR archive_mode IN ('archived', 'suspended'))"],
];

export function ensureCourseArchiveColumns(db: Database): void {
  const columns = (db.pragma('table_info(courses)') as Array<{ name: string }>).map(c => c.name);
  if (!columns.length) return;
  for (const [name, definition] of COURSE_ARCHIVE_COLUMNS) {
    if (!columns.includes(name)) db.exec(`ALTER TABLE courses ADD COLUMN ${name} ${definition}`);
  }
}
