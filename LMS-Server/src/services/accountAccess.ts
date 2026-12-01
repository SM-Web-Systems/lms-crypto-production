/**
 * Account access pause: the check side.
 *
 * An administrator can pause an account, for example while a staff member is on holiday or the
 * internal team is on a break, so an unattended account can't be used to get in. A pause has a
 * start (now or a later date) and an optional end; access comes back by itself at the end.
 * While a pause is in effect the account can't sign in (password or AmmaWallet), every existing
 * session is refused, and no push notifications are sent to it. Nothing else about the account
 * changes: roles, courses, certificates and wallet stay as they are.
 *
 * Times are stored as SQLite UTC datetimes ('YYYY-MM-DD HH:MM:SS') so they compare with datetime('now').
 * This file only reads; changes go through accountAccessService.ts.
 */
import { queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';

export const ACCOUNT_PAUSED_CODE = 'ACCOUNT_PAUSED';

/** SQL that is true while a pause is in effect for users row `alias`. */
export function pauseActiveSql(alias = 'u'): string {
  return `(${alias}.access_paused_from IS NOT NULL AND datetime(${alias}.access_paused_from) <= datetime('now')`
    + ` AND (${alias}.access_paused_until IS NULL OR datetime(${alias}.access_paused_until) > datetime('now')))`;
}

export interface AccountPause {
  from: string;
  until: string | null;
  reason: string | null;
}

/** The pause in effect right now for this user, or null. */
export function activePause(userId: string): AccountPause | null {
  const row = queryOne<{ from_at: string; until_at: string | null; reason: string | null }>(
    `SELECT u.access_paused_from AS from_at, u.access_paused_until AS until_at, u.access_paused_reason AS reason
       FROM users u WHERE u.id = ? AND ${pauseActiveSql('u')}`,
    [userId],
  );
  return row ? { from: row.from_at, until: row.until_at, reason: row.reason } : null;
}

/** Message shown to the paused person. The reason is for administrators and is not shown. */
export function pausedMessage(pause: AccountPause): string {
  const until = pause.until ? ` until ${pause.until.slice(0, 16)} UTC` : '';
  return `Access to this account is paused${until}. Contact your LMS administrator if you need it sooner.`;
}

/** Throws when the account is paused. Used wherever a new session would be issued. */
export function assertNotPaused(userId: string): void {
  const pause = activePause(userId);
  if (pause) throw new AppError(pausedMessage(pause), 403, ACCOUNT_PAUSED_CODE);
}
