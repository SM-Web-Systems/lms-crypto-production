import type { Database } from 'better-sqlite3';

/**
 * Per-user disable flag, additive only. An administrator can switch an account off (staff on
 * holiday, internal team on a break, test accounts) and back on again; nothing is deleted and the
 * user's roles are never touched. Safe to run on every startup.
 *
 *   account_status   'active' (default) or 'disabled'
 *   disabled_at      when it was disabled (UTC, SQLite datetime text)
 *   disabled_by      users.id of the administrator who disabled it
 *   disabled_reason  why (required by the API)
 *   disabled_until   optional return date: from then on the account counts as active again
 *   disabled_from    optional later start (a holiday booked ahead); null once the disable is in effect
 */
export const ACCOUNT_STATUS_COLUMNS: Array<[string, string]> = [
  ['account_status', "TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active', 'disabled'))"],
  ['disabled_at', 'TEXT DEFAULT NULL'],
  ['disabled_by', 'TEXT DEFAULT NULL'],
  ['disabled_reason', 'TEXT DEFAULT NULL'],
  ['disabled_until', 'TEXT DEFAULT NULL'],
  ['disabled_from', 'TEXT DEFAULT NULL'],
];

export function ensureAccountStatusColumns(db: Database): void {
  const columns = (db.pragma('table_info(users)') as Array<{ name: string }>).map(c => c.name);
  if (!columns.length) return;
  for (const [name, definition] of ACCOUNT_STATUS_COLUMNS) {
    if (!columns.includes(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${definition}`);
  }
}
