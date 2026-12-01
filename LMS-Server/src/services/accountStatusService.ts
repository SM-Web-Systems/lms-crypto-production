/**
 * Account disable / re-enable.
 *
 * An administrator can switch an account off for a while (staff on holiday, the internal team on a
 * break, test accounts that should not be used) so an unmanaged account can't be used to get in.
 * Disabling never deletes anything and never touches the user's roles, so re-enabling gives the
 * same access back.
 *
 * While an account is disabled:
 *   - no new token is issued (password sign-in, AmmaWallet sign-in, mobile code exchange);
 *   - every existing session is revoked at once and any token still held is refused on each request;
 *   - reward claims and payouts to it are refused, and no certificate is minted to it.
 *
 * An optional return date (disabled_until) switches the account back on by itself once it passes,
 * for holidays with a known end. The switch back is recorded in the audit log like a manual one.
 */
import { db, queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { ErrorCodes } from '../types/index.js';
import { auditLog } from './auditService.js';
import { invalidateAuthorization, privilegeLevel, roleLevelsById } from './roleSecurityService.js';

export const MAX_ACCOUNTS_PER_REQUEST = 200;
const MAX_REASON_LENGTH = 500;
const MAX_DISABLE_DAYS = 366;
/** Actor id written to the audit log when a return date switches an account back on. */
export const RETURN_DATE_ACTOR = 'system:return-date';

interface StatusRow {
  account_status: string | null;
  disabled_at: string | null;
  disabled_by: string | null;
  disabled_reason: string | null;
  disabled_until: string | null;
  until_passed: number | null;
}

export interface AccountDisable {
  disabledAt: string | null;
  disabledBy: string | null;
  reason: string | null;
  /** UTC ISO time the account comes back on by itself, or null when it stays off until re-enabled. */
  until: string | null;
}

/** SQLite datetime text ('YYYY-MM-DD HH:MM:SS', UTC) to ISO 8601. */
export function sqliteToIso(value: string | null): string | null {
  if (!value) return null;
  const d = new Date(value.includes('T') ? value : value.replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toSqlite(d: Date): string {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

const STATUS_SQL = `SELECT account_status, disabled_at, disabled_by, disabled_reason, disabled_until,
  CASE WHEN disabled_until IS NOT NULL AND datetime(disabled_until) <= datetime('now') THEN 1 ELSE 0 END AS until_passed
  FROM users WHERE id = ?`;

/**
 * The account's disable record when it is disabled right now, otherwise null. When the return date
 * has passed the account is switched back on here (and audited), so callers never see a stale flag.
 */
export function activeDisable(userId: string): AccountDisable | null {
  const row = queryOne<StatusRow>(STATUS_SQL, [userId]);
  if (!row || row.account_status !== 'disabled') return null;
  if (row.until_passed) {
    reenableAfterReturnDate(userId);
    return null;
  }
  return {
    disabledAt: sqliteToIso(row.disabled_at),
    disabledBy: row.disabled_by,
    reason: row.disabled_reason,
    until: sqliteToIso(row.disabled_until),
  };
}

export function isAccountDisabled(userId: string): boolean {
  return activeDisable(userId) !== null;
}

export function disabledMessage(disable: AccountDisable | null): string {
  const base = 'This account has been switched off by an administrator.';
  if (disable?.until) {
    return `${base} It will be available again from ${disable.until.slice(0, 16).replace('T', ' ')} UTC. Contact your administrator if you need access sooner.`;
  }
  return `${base} Contact your administrator to get access back.`;
}

/** Throws 403 ACCOUNT_DISABLED when the account is disabled. Use before issuing a token or paying out. */
export function assertAccountActive(userId: string): void {
  const disable = activeDisable(userId);
  if (disable) throw new AppError(disabledMessage(disable), 403, ErrorCodes.ACCOUNT_DISABLED);
}

function reenableAfterReturnDate(userId: string): void {
  const changed = db.prepare(
    `UPDATE users SET account_status = 'active', disabled_at = NULL, disabled_by = NULL, disabled_reason = NULL,
       disabled_until = NULL, updated_at = datetime('now')
     WHERE id = ? AND account_status = 'disabled' AND disabled_until IS NOT NULL AND datetime(disabled_until) <= datetime('now')`,
  ).run(userId).changes;
  if (changed) {
    auditLog({ action: 'rbac.account_enabled', actorId: RETURN_DATE_ACTOR, targetId: userId, details: 'reason=return date reached' });
  }
}

/** Account status fields for the admin user directory. Applies passed return dates first. */
export function accountStatusSummaries(userIds: string[]): Map<string, { accountStatus: 'active' | 'disabled'; disabledUntil: string | null; disabledReason: string | null; disabledAt: string | null }> {
  const out = new Map<string, { accountStatus: 'active' | 'disabled'; disabledUntil: string | null; disabledReason: string | null; disabledAt: string | null }>();
  const disabled = db.prepare(
    "SELECT id FROM users WHERE account_status = 'disabled'",
  ).all() as Array<{ id: string }>;
  const disabledIds = new Set(disabled.map(r => r.id));
  for (const id of userIds) {
    if (!disabledIds.has(id)) { out.set(id, { accountStatus: 'active', disabledUntil: null, disabledReason: null, disabledAt: null }); continue; }
    const d = activeDisable(id);
    out.set(id, d
      ? { accountStatus: 'disabled', disabledUntil: d.until, disabledReason: d.reason, disabledAt: d.disabledAt }
      : { accountStatus: 'active', disabledUntil: null, disabledReason: null, disabledAt: null });
  }
  return out;
}

// ── Admin changes ────────────────────────────────────────────────────────────

export type AccountChangeOutcome = 'disabled' | 'updated' | 'enabled' | 'already_active' | 'refused' | 'not_found';
export interface AccountChangeResult { userId: string; name: string | null; outcome: AccountChangeOutcome; message?: string }

function validIds(userIds: unknown): string[] {
  if (!Array.isArray(userIds) || userIds.length === 0) {
    throw new AppError('Choose at least one account.', 400, ErrorCodes.VALIDATION_ERROR);
  }
  if (userIds.some(id => typeof id !== 'string' || id.length === 0 || id.length > 100)) {
    throw new AppError('Each account id must be a non-empty string.', 400, ErrorCodes.VALIDATION_ERROR);
  }
  const unique = [...new Set(userIds as string[])];
  if (unique.length > MAX_ACCOUNTS_PER_REQUEST) {
    throw new AppError(`Change at most ${MAX_ACCOUNTS_PER_REQUEST} accounts at a time.`, 400, ErrorCodes.VALIDATION_ERROR);
  }
  return unique;
}

function validReason(reason: unknown, required: boolean): string | null {
  if (reason === undefined || reason === null || (typeof reason === 'string' && reason.trim() === '')) {
    if (required) throw new AppError('Give a reason for disabling, for example "On leave until 5 January".', 400, ErrorCodes.VALIDATION_ERROR);
    return null;
  }
  if (typeof reason !== 'string') throw new AppError('The reason must be text.', 400, ErrorCodes.VALIDATION_ERROR);
  const trimmed = reason.trim().replace(/\s+/g, ' ');
  if (trimmed.length > MAX_REASON_LENGTH) {
    throw new AppError(`Keep the reason under ${MAX_REASON_LENGTH} characters.`, 400, ErrorCodes.VALIDATION_ERROR);
  }
  return trimmed;
}

/** Optional return date: an ISO 8601 date-time in the future, at most a year ahead. */
export function validUntil(until: unknown, now = Date.now()): Date | null {
  if (until === undefined || until === null || until === '') return null;
  if (typeof until !== 'string' || !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/.test(until)) {
    throw new AppError('The return date must be an ISO date, for example 2027-01-05 or 2027-01-05T07:00:00Z.', 400, ErrorCodes.VALIDATION_ERROR);
  }
  // A bare date means the start of that day, UTC.
  const d = new Date(until.length === 10 ? `${until}T00:00:00Z` : until);
  // Date rolls 2027-02-30 over to 2 March; refuse it instead.
  const [y, m, day] = until.slice(0, 10).split('-').map(Number);
  const calendar = new Date(Date.UTC(y, m - 1, day));
  if (Number.isNaN(d.getTime()) || calendar.getUTCMonth() !== m - 1 || calendar.getUTCDate() !== day) {
    throw new AppError('The return date is not a real date.', 400, ErrorCodes.VALIDATION_ERROR);
  }
  if (d.getTime() <= now) throw new AppError('The return date must be in the future.', 400, ErrorCodes.VALIDATION_ERROR);
  if (d.getTime() > now + MAX_DISABLE_DAYS * 24 * 60 * 60 * 1000) {
    throw new AppError('The return date can be at most a year ahead. Leave it empty to keep the account off until you switch it back on.', 400, ErrorCodes.VALIDATION_ERROR);
  }
  return d;
}

/** Why the actor may not change this account, or null when they may. */
function refusal(actorId: string, actorLevel: number, targetId: string, levels: Map<string, number>): string | null {
  if (actorId === targetId) return "You can't switch off or on your own account.";
  if (privilegeLevel(targetId, levels) >= actorLevel) return 'This account is at or above your level.';
  return null;
}

export function disableAccounts(actorId: string, userIds: unknown, reason: unknown, until: unknown): AccountChangeResult[] {
  const ids = validIds(userIds);
  const why = validReason(reason, true)!;
  const returnAt = validUntil(until);
  return db.transaction(() => {
    const levels = roleLevelsById();
    const actorLevel = privilegeLevel(actorId, levels);
    return ids.map((id): AccountChangeResult => {
      const user = queryOne<{ name: string; account_status: string }>('SELECT name, account_status FROM users WHERE id = ?', [id]);
      if (!user) return { userId: id, name: null, outcome: 'not_found', message: 'No such account.' };
      const refused = refusal(actorId, actorLevel, id, levels);
      if (refused) return { userId: id, name: user.name, outcome: 'refused', message: refused };
      const wasDisabled = user.account_status === 'disabled';
      db.prepare(
        `UPDATE users SET account_status = 'disabled', disabled_at = CASE WHEN account_status = 'disabled' THEN disabled_at ELSE datetime('now') END,
           disabled_by = ?, disabled_reason = ?, disabled_until = ?, updated_at = datetime('now') WHERE id = ?`,
      ).run(actorId, why, returnAt ? toSqlite(returnAt) : null, id);
      // Ends every session now and refuses any token issued before this change.
      invalidateAuthorization(id);
      auditLog({
        action: 'rbac.account_disabled', actorId, targetId: id,
        details: `reason=${why}${returnAt ? ` until=${returnAt.toISOString()}` : ''}${wasDisabled ? ' (details changed)' : ''}`,
      });
      return { userId: id, name: user.name, outcome: wasDisabled ? 'updated' : 'disabled' };
    });
  }).immediate();
}

export function enableAccounts(actorId: string, userIds: unknown, reason: unknown): AccountChangeResult[] {
  const ids = validIds(userIds);
  const why = validReason(reason, false);
  return db.transaction(() => {
    const levels = roleLevelsById();
    const actorLevel = privilegeLevel(actorId, levels);
    return ids.map((id): AccountChangeResult => {
      const user = queryOne<{ name: string; account_status: string }>('SELECT name, account_status FROM users WHERE id = ?', [id]);
      if (!user) return { userId: id, name: null, outcome: 'not_found', message: 'No such account.' };
      if (user.account_status !== 'disabled') return { userId: id, name: user.name, outcome: 'already_active' };
      const refused = refusal(actorId, actorLevel, id, levels);
      if (refused) return { userId: id, name: user.name, outcome: 'refused', message: refused };
      db.prepare(
        `UPDATE users SET account_status = 'active', disabled_at = NULL, disabled_by = NULL, disabled_reason = NULL,
           disabled_until = NULL, updated_at = datetime('now') WHERE id = ?`,
      ).run(id);
      auditLog({ action: 'rbac.account_enabled', actorId, targetId: id, details: why ? `reason=${why}` : undefined });
      return { userId: id, name: user.name, outcome: 'enabled' };
    });
  }).immediate();
}
