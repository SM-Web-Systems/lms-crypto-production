/**
 * Account access pause: setting and lifting it (the check side is accountAccess.ts).
 *
 * Who: holders of `user.suspend` (Admin, Extended admin, Super admin), only for accounts below their
 * own level and never their own account, the same boundary as role changes. The last Super admin
 * can't be paused.
 * What: a start (default now), an optional end, and a reason that only administrators see. A pause
 * that starts now also revokes the account's sessions at once; a later start is enforced at that
 * time by the same check. Every change is written to the audit log.
 */
import { db, execute, query, queryOne } from '../config/database.js';
import { hasPermission } from '../middleware/rbac.js';
import { AppError } from '../middleware/errorHandler.js';
import { ErrorCodes } from '../types/index.js';
import { auditLog } from './auditService.js';
import { assertNotLastSuperAdmin, invalidateAuthorization, privilegeLevel, roleLevelsById } from './roleSecurityService.js';

export const MAX_BULK_PAUSE = 200;
const MAX_REASON = 300;

export interface PauseInput {
  from?: unknown;
  until?: unknown;
  reason?: unknown;
}

export interface PauseState {
  status: 'active' | 'paused' | 'scheduled';
  from: string | null;
  until: string | null;
  reason: string | null;
  pausedBy: string | null;
  pausedByName: string | null;
  setAt: string | null;
}

interface PauseRow {
  id: string;
  access_paused_from: string | null;
  access_paused_until: string | null;
  access_paused_reason: string | null;
  access_paused_by: string | null;
  access_paused_set_at: string | null;
}

/** 'YYYY-MM-DD HH:MM:SS' (UTC), the form SQLite's datetime() compares. */
export function toSqlUtc(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function parseTime(value: unknown, field: string): Date {
  const date = typeof value === 'string' && value.trim() ? new Date(value.trim()) : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw new AppError('Validation failed', 400, ErrorCodes.VALIDATION_ERROR, [{ field, message: `${field} must be a date and time` }]);
  }
  return date;
}

/** Status of one stored pause at time `now`. A pause whose end has passed counts as active (lifted). */
function stateOf(row: PauseRow, now = new Date()): PauseState {
  const name = row.access_paused_by
    ? queryOne<{ name: string }>('SELECT name FROM users WHERE id = ?', [row.access_paused_by])?.name ?? null
    : null;
  const at = (s: string) => new Date(s.replace(' ', 'T') + 'Z');
  let status: PauseState['status'] = 'active';
  if (row.access_paused_from) {
    const ended = row.access_paused_until !== null && at(row.access_paused_until) <= now;
    if (!ended) status = at(row.access_paused_from) <= now ? 'paused' : 'scheduled';
  }
  if (status === 'active') return { status, from: null, until: null, reason: null, pausedBy: null, pausedByName: null, setAt: null };
  return {
    status,
    from: row.access_paused_from,
    until: row.access_paused_until,
    reason: row.access_paused_reason,
    pausedBy: row.access_paused_by,
    pausedByName: name,
    setAt: row.access_paused_set_at,
  };
}

const PAUSE_COLUMNS = 'id, access_paused_from, access_paused_until, access_paused_reason, access_paused_by, access_paused_set_at';

function loadRow(userId: string): PauseRow {
  const row = queryOne<PauseRow>(`SELECT ${PAUSE_COLUMNS} FROM users WHERE id = ?`, [userId]);
  if (!row) throw new AppError('User not found', 404, ErrorCodes.NOT_FOUND);
  return row;
}

/** Why the actor can't pause this account, or null if they can. */
function refusal(actorId: string, targetId: string, levels = roleLevelsById()): string | null {
  if (!hasPermission(actorId, 'user.suspend')) return 'You do not have permission to pause accounts.';
  if (actorId === targetId) return 'You cannot pause your own account.';
  if (privilegeLevel(targetId, levels) >= privilegeLevel(actorId, levels)) {
    return 'You can pause only accounts below your administrative level.';
  }
  return null;
}

function assertCanPause(actorId: string, targetId: string, levels = roleLevelsById()): void {
  const reason = refusal(actorId, targetId, levels);
  if (reason) throw new AppError(reason, 403, ErrorCodes.FORBIDDEN);
}

/** Pause state of one account plus whether the caller may change it. */
export function getAccountPause(actorId: string, targetId: string) {
  const row = loadRow(targetId);
  const cannot = refusal(actorId, targetId);
  return { ...stateOf(row), canManage: cannot === null, cannotReason: cannot };
}

/** Pause state for many accounts (directory listing), keyed by user id. Only non-active entries. */
export function pauseStates(userIds: string[]): Map<string, PauseState> {
  const out = new Map<string, PauseState>();
  if (!userIds.length) return out;
  const now = new Date();
  for (let i = 0; i < userIds.length; i += 500) {
    const chunk = userIds.slice(i, i + 500);
    const rows = query<PauseRow>(
      `SELECT ${PAUSE_COLUMNS} FROM users WHERE access_paused_from IS NOT NULL AND id IN (${chunk.map(() => '?').join(',')})`,
      chunk,
    );
    for (const row of rows) {
      const state = stateOf(row, now);
      if (state.status !== 'active') out.set(row.id, state);
    }
  }
  return out;
}

function validate(input: PauseInput, now = new Date()) {
  const from = input.from === undefined || input.from === null || input.from === '' ? now : parseTime(input.from, 'from');
  const until = input.until === undefined || input.until === null || input.until === '' ? null : parseTime(input.until, 'until');
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  const errors: Array<{ field: string; message: string }> = [];
  if (!reason) errors.push({ field: 'reason', message: 'Give a reason, for example "Annual leave".' });
  if (reason.length > MAX_REASON) errors.push({ field: 'reason', message: `Keep the reason under ${MAX_REASON} characters.` });
  if (until && until <= now) errors.push({ field: 'until', message: 'The end must be in the future.' });
  if (until && until <= from) errors.push({ field: 'until', message: 'The end must be after the start.' });
  if (errors.length) throw new AppError('Validation failed', 400, ErrorCodes.VALIDATION_ERROR, errors);
  // A start in the past means "from now".
  const start = from < now ? now : from;
  return { from: toSqlUtc(start), until: until ? toSqlUtc(until) : null, reason, startsNow: start <= now };
}

function applyPause(actorId: string, targetId: string, v: ReturnType<typeof validate>): void {
  assertNotLastSuperAdmin(targetId);
  execute(
    `UPDATE users SET access_paused_from = ?, access_paused_until = ?, access_paused_reason = ?,
       access_paused_by = ?, access_paused_set_at = datetime('now') WHERE id = ?`,
    [v.from, v.until, v.reason, actorId, targetId],
  );
  // Starting now: end every session at once. A later start is refused at that time by authenticate().
  if (v.startsNow) invalidateAuthorization(targetId);
  auditLog({
    action: 'user.access_paused',
    actorId,
    targetId,
    details: JSON.stringify({ from: v.from, until: v.until, reason: v.reason }),
  });
}

/** Pause (or re-schedule) one account. */
export function pauseAccount(actorId: string, targetId: string, input: PauseInput): PauseState {
  return db.transaction(() => {
    loadRow(targetId);
    assertCanPause(actorId, targetId);
    applyPause(actorId, targetId, validate(input));
    return stateOf(loadRow(targetId));
  }).immediate();
}

/** Pause several accounts with the same dates and reason, e.g. a team break. All or nothing. */
export function pauseAccounts(actorId: string, userIds: unknown, input: PauseInput): { paused: number } {
  if (!Array.isArray(userIds) || userIds.length === 0 || userIds.some(id => typeof id !== 'string')) {
    throw new AppError('Validation failed', 400, ErrorCodes.VALIDATION_ERROR, [{ field: 'userIds', message: 'Choose at least one account.' }]);
  }
  const ids = [...new Set(userIds as string[])];
  if (ids.length > MAX_BULK_PAUSE) {
    throw new AppError('Validation failed', 400, ErrorCodes.VALIDATION_ERROR, [{ field: 'userIds', message: `Pause at most ${MAX_BULK_PAUSE} accounts at a time.` }]);
  }
  return db.transaction(() => {
    const v = validate(input);
    const levels = roleLevelsById();
    const refused: string[] = [];
    for (const id of ids) {
      if (!queryOne('SELECT id FROM users WHERE id = ?', [id])) throw new AppError('User not found', 404, ErrorCodes.NOT_FOUND);
      if (refusal(actorId, id, levels)) refused.push(id);
    }
    if (refused.length) {
      throw new AppError(
        `${refused.length} of the chosen accounts can't be paused by you (your own account, or at or above your level). Nothing was changed.`,
        403, ErrorCodes.FORBIDDEN,
      );
    }
    for (const id of ids) applyPause(actorId, id, v);
    return { paused: ids.length };
  }).immediate();
}

/** Lift a pause (or cancel a scheduled one). The person signs in again as normal. */
export function resumeAccount(actorId: string, targetId: string): PauseState {
  return db.transaction(() => {
    const before = loadRow(targetId);
    assertCanPause(actorId, targetId);
    execute(
      `UPDATE users SET access_paused_from = NULL, access_paused_until = NULL, access_paused_reason = NULL,
         access_paused_by = NULL, access_paused_set_at = NULL WHERE id = ?`,
      [targetId],
    );
    if (before.access_paused_from) {
      auditLog({
        action: 'user.access_resumed',
        actorId,
        targetId,
        details: JSON.stringify({ from: before.access_paused_from, until: before.access_paused_until }),
      });
    }
    return stateOf(loadRow(targetId));
  }).immediate();
}
