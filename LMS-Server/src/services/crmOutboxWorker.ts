import { randomUUID } from 'node:crypto';
import { execute, query } from '../config/database.js';
import logger from '../utils/logger.js';
import { crmConfig, crmIntakePath, sha256Hex, signCanonical } from './crmSigning.js';
import { isWriterHoldActive } from './writerHold.js';
import { notifySupportContactStaff } from './supportContactService.js';

type OutboxRow = { id: number; kind: string; ref_id: string; idempotency_key: string; body: string; attempts: number; created_at: string };
export type CrmOutboxResult = { sent: number; retried: number; rejected: number; failed: number; skipped?: string };

const minute = 60_000;
const backoff = [minute, 5 * minute, 30 * minute, 120 * minute];
const every6h = 360 * minute;
const giveUpAfter = 3 * 24 * 60 * minute;
const batch = 20; // the CRM allows 30 requests a minute; one batch per minute stays under it
let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

/** The CRM will never take this public message, so fall back to the normal admin notification and email. */
function fallBackToStaff(row: OutboxRow): void {
  if (row.kind !== 'lms-contact') return;
  try {
    notifySupportContactStaff(row.ref_id);
  } catch (err) {
    logger.error({ err, module: 'crm-outbox', outboxId: row.id }, 'Could not notify staff of an undelivered contact message');
  }
}

function retryAt(row: OutboxRow, now: number, immediate: boolean): string | null {
  if (now - Date.parse(row.created_at) >= giveUpAfter) return null;
  const delay = immediate ? 0 : (backoff[row.attempts] ?? every6h);
  return new Date(now + delay).toISOString();
}

/** Sign and post one body to the CRM intake. Exported for tests. */
export async function postToCrm(row: Pick<OutboxRow, 'idempotency_key' | 'body'>): Promise<{ status: number; code?: string; duplicate?: boolean }> {
  const config = crmConfig();
  const headers = {
    timestamp: new Date().toISOString(),
    nonce: randomUUID(),
    idempotencyKey: row.idempotency_key,
    bodySha256: sha256Hex(row.body),
    source: config.intakeSource,
  };
  const response = await fetch(config.intakeUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-SM-Protocol-Version': '1',
      'X-SM-Source': headers.source,
      'X-SM-Timestamp': headers.timestamp,
      'X-SM-Nonce': headers.nonce,
      'Idempotency-Key': headers.idempotencyKey,
      'X-SM-Body-SHA256': headers.bodySha256,
      'X-SM-Signature': signCanonical(config.intakeSecret, crmIntakePath, headers),
    },
    body: row.body,
    signal: AbortSignal.timeout(10_000),
  });
  let parsed: { code?: unknown; duplicate?: unknown } = {};
  try { parsed = await response.json() as typeof parsed; } catch { /* the status alone decides */ }
  return {
    status: response.status,
    code: typeof parsed.code === 'string' ? parsed.code.slice(0, 80) : undefined,
    duplicate: parsed.duplicate === true,
  };
}

export async function processCrmOutbox(now = Date.now()): Promise<CrmOutboxResult> {
  const result: CrmOutboxResult = { sent: 0, retried: 0, rejected: 0, failed: 0 };
  if (!crmConfig().syncEnabled) return { ...result, skipped: 'disabled' };
  if (isWriterHoldActive()) return { ...result, skipped: 'writer_hold' };
  if (running) return { ...result, skipped: 'busy' };
  running = true;
  try {
    const at = new Date(now).toISOString();
    // Recover rows a crashed run left claimed.
    execute(`UPDATE crm_outbox SET status = 'pending' WHERE status = 'sending' AND next_attempt_at < ?`,
      [new Date(now - 10 * minute).toISOString()]);
    const rows = query<OutboxRow>(`SELECT id, kind, ref_id, idempotency_key, body, attempts, created_at FROM crm_outbox
      WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY id LIMIT ?`, [at, batch]);
    for (const row of rows) {
      if (!execute(`UPDATE crm_outbox SET status = 'sending', next_attempt_at = ? WHERE id = ? AND status = 'pending'`, [at, row.id])) continue;
      let outcome: { status: number; code?: string; duplicate?: boolean };
      try {
        outcome = await postToCrm(row);
      } catch (err) {
        outcome = { status: 0, code: err instanceof Error ? err.name : 'network' };
      }
      const { status, code } = outcome;
      if (status === 201 || status === 200) {
        execute(`UPDATE crm_outbox SET status = 'sent', attempts = attempts + 1, sent_at = ?, last_error = NULL WHERE id = ?`, [at, row.id]);
        result.sent += 1;
        continue;
      }
      const error = `HTTP ${status || 'none'}${code ? ' ' + code : ''}`;
      if ([400, 401, 403, 413, 422].includes(status)) {
        execute(`UPDATE crm_outbox SET status = 'rejected', attempts = attempts + 1, last_error = ? WHERE id = ?`, [error, row.id]);
        logger.error({ module: 'crm-outbox', outboxId: row.id, kind: row.kind, status, code }, 'CRM refused a help desk message; not retrying');
        fallBackToStaff(row);
        result.rejected += 1;
        continue;
      }
      // 408 (clock) and 409 (nonce) retry at once with a fresh timestamp and nonce; the rest back off.
      const next = retryAt(row, now, status === 408 || status === 409);
      if (next === null) {
        execute(`UPDATE crm_outbox SET status = 'failed', attempts = attempts + 1, last_error = ? WHERE id = ?`, [error, row.id]);
        logger.error({ module: 'crm-outbox', outboxId: row.id, kind: row.kind, status }, 'CRM delivery gave up after 3 days');
        fallBackToStaff(row);
        result.failed += 1;
      } else {
        execute(`UPDATE crm_outbox SET status = 'pending', attempts = attempts + 1, next_attempt_at = ?, last_error = ? WHERE id = ?`,
          [next, error, row.id]);
        if (status === 408) logger.warn({ module: 'crm-outbox' }, 'CRM said the timestamp was out of range; check the server clock');
        result.retried += 1;
      }
    }
    return result;
  } finally {
    running = false;
  }
}

export function startCrmOutboxWorker(intervalMs = minute): void {
  if (timer || !crmConfig().syncEnabled) return;
  const tick = () => { processCrmOutbox().catch(err => logger.error({ err, module: 'crm-outbox' }, 'CRM outbox run failed')); };
  timer = setInterval(tick, intervalMs);
  tick();
}

export function stopCrmOutboxWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
