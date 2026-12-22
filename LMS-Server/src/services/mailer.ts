/**
 * Shared SMTP transports.
 *
 * The mail server accepts at most 5 submissions per second per IP and drops the connection when that is exceeded,
 * so every send in this process goes through a pooled transport with one connection and a send rate below that
 * limit. Two transports keep urgent mail (sign-in, password reset, invitations) from queueing behind a burst of
 * helpdesk notifications; their rates add up to 4 per second.
 *
 * The limit is per process. A second API process sending at the same time would add its own allowance.
 */
import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

const URGENT_PER_SECOND = 2;
const BULK_PER_SECOND = 2;
// The mail server closes a session after 10 messages (452 4.4.5), so recycle each connection well before that.
const MESSAGES_PER_CONNECTION = 8;

function create(rateLimit: number): Transporter {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT ?? '587', 10),
    secure: false,       // STARTTLS upgrade on port 587
    requireTLS: true,    // abort if server doesn't offer STARTTLS
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    tls: { servername: 'mail.smwebsystems.com' }, // FIND-027-01: proper TLS validation (CRM pattern)
    pool: true,
    maxConnections: 1,
    maxMessages: MESSAGES_PER_CONNECTION,
    rateDelta: 1000,
    rateLimit,
  });
}

let urgent: Transporter | undefined;
let bulk: Transporter | undefined;

/** Transport for sign-in, enrollment and other mail a person is waiting on. Null when SMTP is not configured. */
export function urgentTransport(): Transporter | null {
  if (!process.env.SMTP_HOST) return null;
  urgent ??= create(URGENT_PER_SECOND);
  return urgent;
}

/** Transport for the outbox worker (helpdesk notifications, digests). Null when SMTP is not configured. */
export function bulkTransport(): Transporter | null {
  if (!process.env.SMTP_HOST) return null;
  bulk ??= create(BULK_PER_SECOND);
  return bulk;
}

export const mailRates = { urgent: URGENT_PER_SECOND, bulk: BULK_PER_SECOND, messagesPerConnection: MESSAGES_PER_CONNECTION };
