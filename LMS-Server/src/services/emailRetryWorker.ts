/**
 * Email retry worker — processes failed outbox entries with exponential backoff.
 *
 * FIND-027-02: Durable email delivery for the LMS. Failed emails are retried
 * up to max_retries times (default 3) with a 5-minute cool-down between attempts.
 * After exhausting retries the entry is marked 'abandoned'.
 */

import { isWriterHoldActive } from './writerHold.js';
import logger from '../utils/logger.js';
import { supportDigestType, supportEmailCanBeDelivered, supportNotificationType } from './supportNotificationService.js';
import { supportContactType } from './supportContactService.js';
import { bulkTransport } from './mailer.js';

export interface RetryResult {
  retried: number;
  succeeded: number;
  abandoned: number;
  skipped?: 'writer_hold';
}

interface OutboxEntry {
  id: number;
  email_type: string;
  recipient: string;
  subject: string;
  html_body: string;
  status: 'pending' | 'failed' | 'sending';
  last_attempt_at: string | null;
  retry_count: number;
  max_retries: number;
}

/** A temporary refusal, such as 452 "too many messages in this session" or a dropped connection, says nothing about the email. */
const temporaryCodes = new Set(['ECONNECTION', 'ESOCKET', 'ETIMEDOUT', 'ECONNRESET', 'EDNS']);
export function isTemporarySmtpFailure(err: unknown): boolean {
  const { responseCode, code } = (err ?? {}) as { responseCode?: unknown; code?: unknown };
  return (typeof responseCode === 'number' && responseCode >= 400 && responseCode < 500) ||
    (typeof code === 'string' && temporaryCodes.has(code));
}
/** Temporary refusals do not use up a retry, but nothing is retried forever. */
const giveUpAfterHours = 24;

let timer: ReturnType<typeof setInterval> | null = null;

export async function processEmailRetryQueue(): Promise<RetryResult> {
  if (isWriterHoldActive()) return { retried: 0, succeeded: 0, abandoned: 0, skipped: 'writer_hold' };

  // Lazy import to avoid circular init at module load
  const { db } = await import('../config/database.js');
  const result: RetryResult = { retried: 0, succeeded: 0, abandoned: 0 };

  const entries = db.prepare(`
    SELECT id, email_type, recipient, subject, html_body, status, last_attempt_at, retry_count, max_retries
    FROM email_outbox
    WHERE retry_count < max_retries
      AND (
        (status = 'failed' AND (last_attempt_at IS NULL OR last_attempt_at < datetime('now', '-5 minutes')))
        OR (email_type IN (?, ?, ?) AND (
          status = 'pending' OR (status = 'sending' AND last_attempt_at < datetime('now', '-20 minutes'))
        ))
      )
  `).all(supportNotificationType, supportDigestType, supportContactType) as OutboxEntry[];

  if (entries.length === 0) return result;

  // Shared, rate-limited transport; null when SMTP is not configured, so there is nothing to retry.
  const transporter = bulkTransport();
  if (!transporter) return result;

  const FROM_ADDRESS = process.env.EMAIL_FROM ?? 'LMS <onboarding@example.com>';

  for (const entry of entries) {
    // Claim: optimistic lock to prevent duplicate processing
    const claimed = db.prepare(`
      UPDATE email_outbox
      SET status = 'sending', last_attempt_at = datetime('now')
      WHERE id = ? AND status = ? AND retry_count = ? AND last_attempt_at IS ?
    `).run(entry.id, entry.status, entry.retry_count, entry.last_attempt_at);

    if (claimed.changes === 0) continue;

    if (!supportEmailCanBeDelivered(entry.id, entry.email_type, entry.recipient)) {
      db.prepare("UPDATE email_outbox SET status = 'abandoned', abandoned_at = datetime('now'), error_message = 'recipient_inactive' WHERE id = ?").run(entry.id);
      result.abandoned++;
      continue;
    }
    result.retried++;

    try {
      await transporter.sendMail({
        from: FROM_ADDRESS,
        to: entry.recipient,
        subject: entry.subject,
        html: entry.html_body,
      });

      db.prepare(`
        UPDATE email_outbox
        SET status = 'sent', retry_count = retry_count + 1, last_attempt_at = datetime('now')
        WHERE id = ?
      `).run(entry.id);
      result.succeeded++;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      if (isTemporarySmtpFailure(err)) {
        // Keep the retry budget for real failures. Give up only when the email has waited a day, and stop this run
        // so the rest of the queue is not thrown at a server that just asked us to slow down.
        const expired = db.prepare(
          `SELECT 1 FROM email_outbox WHERE id = ? AND created_at < datetime('now', '-${giveUpAfterHours} hours')`,
        ).get(entry.id);
        if (expired) {
          db.prepare(`UPDATE email_outbox SET status = 'abandoned', last_attempt_at = datetime('now'),
            abandoned_at = datetime('now'), error_message = ? WHERE id = ?`).run(message, entry.id);
          result.abandoned++;
        } else {
          db.prepare(`UPDATE email_outbox SET status = 'failed', last_attempt_at = datetime('now'), error_message = ?
            WHERE id = ?`).run(message, entry.id);
        }
        logger.warn({ module: 'emailRetryWorker', err: message }, 'Mail server refused temporarily; will try again later');
        break;
      }
      const newRetryCount = entry.retry_count + 1;

      if (newRetryCount >= entry.max_retries) {
        db.prepare(`
          UPDATE email_outbox
          SET status = 'abandoned', retry_count = ?, last_attempt_at = datetime('now'),
              abandoned_at = datetime('now'), error_message = ?
          WHERE id = ?
        `).run(newRetryCount, message, entry.id);
        result.abandoned++;
      } else {
        db.prepare(`
          UPDATE email_outbox
          SET status = 'failed', retry_count = ?, last_attempt_at = datetime('now'), error_message = ?
          WHERE id = ?
        `).run(newRetryCount, message, entry.id);
      }
    }
  }

  return result;
}

export function startEmailRetryWorker(intervalMs: number = 300_000): void {
  if (timer) return;
  logger.info({ module: 'emailRetryWorker', intervalSec: intervalMs / 1000 }, 'Email retry worker started');

  timer = setInterval(async () => {
    try {
      const result = await processEmailRetryQueue();
      if (result.retried > 0) {
        logger.info(
          { module: 'emailRetryWorker', ...result },
          `Processed ${result.retried} emails: ${result.succeeded} succeeded, ${result.abandoned} abandoned`,
        );
      }
    } catch (err) {
      logger.error({ module: 'emailRetryWorker', err }, 'Email retry worker error');
    }
  }, intervalMs);
  timer.unref();
}

export function stopEmailRetryWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
    logger.info({ module: 'emailRetryWorker' }, 'Email retry worker stopped');
  }
}
