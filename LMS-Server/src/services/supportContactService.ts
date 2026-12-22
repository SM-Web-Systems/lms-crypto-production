import { v4 as uuidv4 } from 'uuid';
import { db, query, queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { ErrorCodes } from '../types/index.js';
import { canWorkAdministrativeQueue, eligibleSupportUser, supportActor, type SupportScope } from './supportAccessService.js';
import { supportQueueRecipients } from './supportRoutingService.js';
import { createNotification } from './notificationService.js';
import { insertOutboxEntry } from './emailService.js';
import { renderTemplate } from './emailTemplateService.js';
import { enqueueCrmContact } from './crmTicketSync.js';

export const supportContactType = 'support_contact';
export const supportContactTopics = [
  'access-login', 'technical-error', 'account-profile', 'billing-payments', 'feedback-other',
] as const;
export type SupportContactTopic = typeof supportContactTopics[number];

const systemScope: SupportScope = { queue: 'system', course_id: null, tenant_id: null };
const staffLink = '/support/contact-requests';

export type SupportContactRequest = {
  id: string;
  name: string;
  email: string;
  topic: SupportContactTopic;
  message: string;
  status: 'open' | 'handled';
  createdAt: string;
  handledAt: string | null;
  handledBy: string | null;
};

type Row = {
  id: string; name: string; email: string; topic: SupportContactTopic; message: string;
  status: 'open' | 'handled'; created_at: string; handled_at: string | null; handled_by_name: string | null;
};

function invalid(message: string): never {
  throw new AppError(message, 400, ErrorCodes.VALIDATION_ERROR);
}

function text(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== 'string') return invalid(label + ' is required');
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) {
    return invalid(label + ' is invalid');
  }
  return trimmed;
}

/** Validate the public form. Unknown fields are ignored; the spam trap is checked by the caller. */
export function parseSupportContact(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid('Provide a request body');
  const fields = body as Record<string, unknown>;
  const email = text(fields.email, 'Email', 3, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return invalid('Email is invalid');
  const topic = supportContactTopics.find(entry => entry === fields.topic) ?? invalid('Topic is invalid');
  return {
    name: text(fields.name, 'Name', 1, 100).replace(/\s+/g, ' '),
    email,
    topic,
    message: text(fields.message, 'Message', 10, 4000),
  };
}

/** Everyone who currently works the system support queue (administrator tiers with support.system_queue). */
function contactStaff(): string[] {
  const ids = new Set<string>();
  for (const level of [1, 2, 3]) for (const id of supportQueueRecipients(systemScope, level, null)) ids.add(id);
  return [...ids];
}

export function canHandleSupportContact(userId: string, permissions?: Set<string>): boolean {
  return eligibleSupportUser(userId) && canWorkAdministrativeQueue(supportActor(userId, permissions), systemScope);
}

function staffUrl(): string {
  const configured = (process.env.FRONTEND_URL ?? '').split(',')[0].trim();
  try {
    const base = new URL(configured);
    if ((base.protocol === 'https:' || base.protocol === 'http:') && !base.username && !base.password) {
      return new URL(staffLink, base.origin).href;
    }
  } catch { /* unconfigured development falls back to the local web app */ }
  return new URL(staffLink, 'http://localhost:5173').href;
}

/**
 * Tell everyone who works the system queue that a signed-out message is waiting. Safe to call twice for one message:
 * each person's email is keyed to the message, so they are never emailed twice. External text never contains the
 * sender's name, address or message.
 */
export function notifySupportContactStaff(id: string): void {
  const body = 'A new signed-out support request is waiting. Sign in to the LMS to read it.';
  const template = renderTemplate('support-ticket-update', { message: body, ticketUrl: staffUrl() });
  const title = 'New support request';
  for (const userId of contactStaff()) {
    const user = queryOne<{ email: string }>('SELECT email FROM users WHERE id = ?', [userId]);
    const key = `support-contact:${id}:${userId}`;
    if (queryOne('SELECT 1 FROM email_outbox WHERE idempotency_key = ?', [key])) continue;
    createNotification({ userId, type: supportContactType, title, body, link: staffLink });
    if (user?.email) {
      insertOutboxEntry(supportContactType, user.email, template?.subject ?? title,
        template?.html ?? `<p>${body}</p>`, key);
    }
  }
}

/** Store a signed-out contact request and notify system-queue staff in the same transaction. */
export function createSupportContact(input: ReturnType<typeof parseSupportContact>): { id: string } {
  const id = uuidv4();
  db.transaction(() => {
    db.prepare(`INSERT INTO support_contact_requests (id, name, email, topic, message)
      VALUES (?, ?, ?, ?, ?)`).run(id, input.name, input.email, input.topic, input.message);
    // Once the CRM answers public messages (flow 2), staff work them there; emailing admins too would double-answer.
    // If the CRM later refuses or gives up on the message, the outbox worker calls notifySupportContactStaff instead.
    if (enqueueCrmContact({ id, ...input }, new Date().toISOString())) return;
    notifySupportContactStaff(id);
  }).immediate();
  return { id };
}

export function listSupportContacts(status: 'open' | 'handled' | 'all'): SupportContactRequest[] {
  const rows = query<Row>(`SELECT r.id, r.name, r.email, r.topic, r.message, r.status, r.created_at, r.handled_at,
      u.name AS handled_by_name
    FROM support_contact_requests r LEFT JOIN users u ON u.id = r.handled_by
    WHERE (? = 'all' OR r.status = ?)
    ORDER BY r.created_at DESC, r.id DESC LIMIT 200`, [status, status]);
  return rows.map(row => ({
    id: row.id, name: row.name, email: row.email, topic: row.topic, message: row.message, status: row.status,
    createdAt: row.created_at, handledAt: row.handled_at, handledBy: row.handled_by_name,
  }));
}

export function setSupportContactStatus(id: string, status: 'open' | 'handled', actorId: string): void {
  const result = db.prepare(`UPDATE support_contact_requests
    SET status = ?, handled_at = CASE WHEN ? = 'handled' THEN datetime('now') END,
        handled_by = CASE WHEN ? = 'handled' THEN ? END
    WHERE id = ?`).run(status, status, status, actorId, id);
  if (!result.changes) throw new AppError('Contact request not found', 404, ErrorCodes.NOT_FOUND);
}

/** Push and email delivery re-check that the recipient still works the system queue. */
export function supportContactNotificationCanBeDelivered(notificationId: string): boolean {
  const row = queryOne<{ user_id: string }>('SELECT user_id FROM notifications WHERE id = ?', [notificationId]);
  return !!row && canHandleSupportContact(row.user_id);
}

export function supportContactEmailCanBeDelivered(recipient: string): boolean {
  const user = queryOne<{ id: string }>('SELECT id FROM users WHERE email = ?', [recipient]);
  return !!user && canHandleSupportContact(user.id);
}
