import { randomUUID } from 'node:crypto';
import { execute, query, queryOne } from '../config/database.js';
import { crmConfig } from './crmSigning.js';

/** Event types that change what the CRM mirrors. Internal notes and billing audit rows never reach the CRM. */
const mirroredEvents = new Set([
  'created', 'reply', 'status_changed', 'assigned', 'moved', 'escalated', 'rated', 'routing_fallback',
  'first_response_breached', 'resolution_breached',
]);
const maxBodyBytes = 60_000;

type TicketRow = {
  id: string; number: number; requester_id: string | null; category_id: string; subcategory: string;
  course_id: string | null; channel: 'web' | 'mobile'; subject: string; status: string; priority: string;
  queue: 'course' | 'system' | 'billing'; assignee_id: string | null; first_responded_at: string | null;
  resolved_at: string | null; created_at: string;
};

function frontendBase(): string {
  const configured = (process.env.FRONTEND_URL ?? '').split(',')[0].trim();
  try {
    const base = new URL(configured);
    if ((base.protocol === 'https:' || base.protocol === 'http:') && !base.username && !base.password) return base.origin;
  } catch { /* unconfigured development */ }
  return 'http://localhost:5173';
}

export function supportTicketVersion(ticketId: string): number {
  return queryOne<{ version: number }>('SELECT version FROM support_ticket_versions WHERE ticket_id = ?', [ticketId])?.version ?? 1;
}

function bumpVersion(ticketId: string): number {
  execute(`INSERT INTO support_ticket_versions (ticket_id, version) VALUES (?, 1)
    ON CONFLICT(ticket_id) DO UPDATE SET version = version + 1`, [ticketId]);
  return supportTicketVersion(ticketId);
}

/**
 * The flow 1 body for a ticket as it stands now: whole current state, never internal notes, attachment bytes or
 * payment data. Billing-queue tickets carry only the basic fields with a fixed subject.
 */
export function crmTicketBody(ticketId: string, event: 'ticket.created' | 'ticket.updated', at: string) {
  const ticket = queryOne<TicketRow>('SELECT * FROM support_tickets WHERE id = ?', [ticketId]);
  if (!ticket) return null;
  const requester = ticket.requester_id
    ? queryOne<{ name: string; email: string }>('SELECT name, email FROM users WHERE id = ?', [ticket.requester_id]) : null;
  if (!requester?.email) return null;
  const version = supportTicketVersion(ticket.id);
  const base = frontendBase();
  const category = queryOne<{ slug: string }>('SELECT slug FROM support_categories WHERE id = ?', [ticket.category_id]);
  const course = ticket.course_id
    ? queryOne<{ id: string; title: string }>('SELECT id, title FROM courses WHERE id = ?', [ticket.course_id]) : null;
  const closed = ticket.status === 'closed' ? queryOne<{ created_at: string }>(
    `SELECT created_at FROM support_ticket_events WHERE ticket_id = ? AND type = 'status_changed' AND to_value = 'closed'
     ORDER BY created_at DESC LIMIT 1`, [ticket.id]) : null;
  const missed = !!queryOne(`SELECT 1 FROM support_ticket_events WHERE ticket_id = ?
    AND type IN ('first_response_breached', 'resolution_breached') LIMIT 1`, [ticket.id]);
  const rating = queryOne<{ score: number }>('SELECT score FROM support_ticket_ratings WHERE ticket_id = ?', [ticket.id]);
  const billing = ticket.queue === 'billing';
  const body: Record<string, unknown> = {
    formType: 'lms-ticket',
    event,
    submitterEmail: requester.email,
    submitterName: requester.name,
    submittedAt: at,
    externalSubmissionId: `${ticket.id}:${version}`,
  };
  const state: Record<string, unknown> = {
    id: ticket.id,
    number: ticket.number,
    version,
    url: `${base}/support/queue/${encodeURIComponent(ticket.id)}`,
    category: category?.slug ?? null,
    issue: ticket.subcategory,
    queue: ticket.queue,
    status: ticket.status,
    priority: ticket.priority,
    subject: billing ? 'Billing and payments' : ticket.subject,
    ...(course && ticket.queue === 'course' ? { course: { id: course.id, title: course.title } } : {}),
    channel: ticket.channel,
    createdAt: ticket.created_at,
    firstResponseAt: ticket.first_responded_at,
    resolvedAt: ticket.resolved_at,
    closedAt: closed?.created_at ?? null,
    targetMissed: missed,
    ...(rating ? { rating: rating.score } : {}),
  };
  if (!billing) {
    const assignee = ticket.assignee_id ? queryOne<{ name: string; ammawallet_user_id: string | null }>(
      'SELECT name, ammawallet_user_id FROM users WHERE id = ?', [ticket.assignee_id]) : null;
    state.assignee = assignee ? { ammaSub: assignee.ammawallet_user_id, name: assignee.name } : null;
    // Public messages from non-billing scopes only; a ticket that left billing keeps its billing history private.
    const messages = query<{ id: string; author_id: string | null; author_name: string | null; body: string;
      attachment_name: string | null; created_at: string }>(
      `SELECT m.id, m.author_id, u.name AS author_name, m.body, m.attachment_name, m.created_at
       FROM support_ticket_messages m LEFT JOIN users u ON u.id = m.author_id
       WHERE m.ticket_id = ? AND m.is_internal_note = 0 AND m.source_queue <> 'billing'
       ORDER BY m.created_at, m.rowid`, [ticket.id]);
    const [first, ...rest] = messages;
    state.description = first?.body ?? null;
    let list = rest.map(message => ({
      id: message.id,
      author: message.author_id && message.author_id === ticket.requester_id ? 'learner' : (message.author_name ?? 'Staff'),
      authorRole: message.author_id && message.author_id === ticket.requester_id ? 'learner' : 'staff',
      sentAt: message.created_at,
      body: message.body,
      attachments: message.attachment_name ? [{
        name: message.attachment_name,
        url: `${base}/api/v1/support/tickets/${encodeURIComponent(ticket.id)}/attachments/${encodeURIComponent(message.id)}?view=staff`,
      }] : [],
    }));
    state.messages = list;
    // Keep under the CRM's 64 KB limit: drop the oldest replies first and say so.
    while (list.length && Buffer.byteLength(JSON.stringify({ ...body, ticket: state })) > maxBodyBytes) {
      list = list.slice(1);
      state.messages = list;
      state.messagesTruncated = true;
    }
  }
  body.ticket = state;
  return body;
}

function enqueue(kind: 'lms-ticket' | 'lms-contact', refId: string, body: Record<string, unknown>, at: string) {
  execute(`INSERT INTO crm_outbox (kind, ref_id, idempotency_key, body, next_attempt_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`, [kind, refId, randomUUID(), JSON.stringify(body), at, at]);
}

/** Called inside the ticket write transaction, after the change and its event are written. */
export function onSupportTicketEvent(ticketId: string, eventType: string, at: string): void {
  if (!mirroredEvents.has(eventType)) return;
  bumpVersion(ticketId);
  if (!crmConfig().syncEnabled) return;
  const body = crmTicketBody(ticketId, eventType === 'created' ? 'ticket.created' : 'ticket.updated', at);
  if (body) enqueue('lms-ticket', ticketId, body, at);
}

/** Flow 2: a public contact message. Returns true when it was queued for the CRM. */
export function enqueueCrmContact(contact: { id: string; name: string; email: string; topic: string; message: string }, at: string): boolean {
  if (!crmConfig().syncEnabled) return false;
  enqueue('lms-contact', contact.id, {
    formType: 'lms-contact',
    submitterName: contact.name,
    submitterEmail: contact.email,
    submittedAt: at,
    externalSubmissionId: contact.id,
    sourceUrl: `${frontendBase()}/contact`,
    formData: { topic: contact.topic, message: contact.message },
  }, at);
  return true;
}
