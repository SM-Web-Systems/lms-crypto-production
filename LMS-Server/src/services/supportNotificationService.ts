import { db, queryOne } from '../config/database.js';
import {
  canViewTicket, canWorkTicket, eligibleSupportUser, supportActor,
  type SupportScope,
} from './supportAccessService.js';
import { supportQueueRecipients } from './supportRoutingService.js';
import { createNotification } from './notificationService.js';
import { insertOutboxEntry } from './emailService.js';
import { renderTemplate } from './emailTemplateService.js';
import {
  supportContactEmailCanBeDelivered, supportContactNotificationCanBeDelivered, supportContactType,
} from './supportContactService.js';

export const supportNotificationType = 'support_ticket';
export const supportDigestType = 'support_weekly_digest';

type Event = SupportScope & {
  id: string;
  ticket_id: string;
  actor_id: string | null;
  actor_side: 'staff' | 'requester' | 'system';
  type: string;
  to_value: string | null;
  escalation_level: number;
};

type Ticket = SupportScope & { requester_id: string | null; assignee_id: string | null; priority: string; number: number; category_id: string };

function readContext(eventId: string) {
  const event = queryOne<Event>('SELECT * FROM support_ticket_events WHERE id = ?', [eventId]);
  if (!event) return null;
  const ticket = queryOne<Ticket>('SELECT * FROM support_tickets WHERE id = ?', [event.ticket_id]);
  return ticket ? { event, ticket } : null;
}

function messageFor(event: Event) {
  if (event.type === 'created') return { audience: 'staff', body: 'A new support request is available.' } as const;
  if (event.type === 'reply') {
    const audience = event.actor_side === 'requester' ? 'staff' : 'own';
    return { audience, body: 'A support ticket has a new reply.' } as const;
  }
  if (event.type === 'status_changed' && event.actor_side === 'requester') {
    // Reopening is announced by the reply that causes it; only a requester's own resolve or close needs a notice.
    if (event.to_value === 'resolved') return { audience: 'staff', body: 'The requester marked a support ticket as solved.' } as const;
    if (event.to_value === 'closed') return { audience: 'staff', body: 'The requester closed a support ticket.' } as const;
    return null;
  }
  if (event.type === 'status_changed') {
    return { audience: 'own', body: event.to_value === 'resolved'
      ? 'A support ticket was resolved. You can rate the support you received.'
      : 'A support ticket has a status update.' } as const;
  }
  if (['escalated', 'first_response_breached', 'resolution_breached'].includes(event.type)) {
    return { audience: 'staff', body: 'A support ticket requires attention.' } as const;
  }
  return null;
}

const eventLabels: Record<string, string> = {
  created: 'New request', reply: 'New reply', status_changed: 'Status update',
  escalated: 'Needs attention', first_response_breached: 'Needs attention', resolution_breached: 'Needs attention',
};

/**
 * "[#12] Technical error – New reply". The ticket's own subject is deliberately left out: it is requester text, and
 * these emails stay generic by design. The category name is admin-defined; billing tickets stay unspecific.
 */
export function supportEmailSubject(ticket: Ticket, event: Event, resolved: boolean): string {
  const category = ticket.queue === 'billing' ? null : queryOne<{ name: string }>(
    'SELECT name FROM support_categories WHERE id = ?', [ticket.category_id],
  )?.name;
  const label = resolved ? 'Resolved' : eventLabels[event.type] ?? 'Update';
  const clean = (category ?? 'Support request').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `[#${ticket.number}] ${clean} \u2013 ${label}`;
}

function canDeliver(event: Event, ticket: Ticket, userId: string): boolean {
  const message = messageFor(event);
  if (!message || userId === event.actor_id || !eligibleSupportUser(userId)) return false;
  const actor = supportActor(userId);
  if (message.audience === 'own') return canViewTicket(actor, ticket, 'own');
  return userId !== ticket.requester_id && canWorkTicket(actor, event) && canWorkTicket(actor, ticket);
}

function ticketUrl(link: string): string {
  const configured = (process.env.FRONTEND_URL ?? '').split(',')[0].trim();
  try {
    const base = new URL(configured);
    if ((base.protocol === 'https:' || base.protocol === 'http:') && !base.username && !base.password) {
      return new URL(link, base.origin).href;
    }
  } catch { /* the normal local URL also supports unconfigured development */ }
  return new URL(link, 'http://localhost:5173').href;
}

/** Enqueue notifications with the checked event transaction. This never calls an external provider. */
export function enqueueSupportEvent(eventId: string): void {
  db.transaction(() => {
    const context = readContext(eventId);
    if (!context) return;
    const { event, ticket } = context;
    const message = messageFor(event);
    if (!message) return;
    const resolved = message.audience === 'own' && event.type === 'status_changed' && event.to_value === 'resolved';
    const recipients = message.audience === 'own' ? [ticket.requester_id] : [
      ...supportQueueRecipients(event, event.escalation_level, ticket.requester_id),
      ticket.assignee_id,
    ];
    if (event.type === 'created' && ticket.priority === 'urgent') {
      const levels = event.queue === 'course' ? [3] : [1, 2, 3];
      for (const level of levels) recipients.push(...supportQueueRecipients(event, level, ticket.requester_id));
    }
    const link = (message.audience === 'staff' ? '/support/queue/' : '/support/tickets/')
      + encodeURIComponent(event.ticket_id) + (resolved ? '?rate=1' : '');
    const reserve = db.prepare(`INSERT INTO support_event_deliveries (event_id, user_id)
      VALUES (?, ?) ON CONFLICT(event_id, user_id) DO NOTHING`);
    const save = db.prepare(`UPDATE support_event_deliveries SET notification_id = ?, email_outbox_id = ?
      WHERE event_id = ? AND user_id = ?`);
    const title = resolved ? 'Support ticket resolved' : 'Support ticket update';
    const url = ticketUrl(link);
    const template = renderTemplate(resolved ? 'support-ticket-resolved' : 'support-ticket-update', {
      message: message.body, ticketUrl: url,
    });
    const emailSubject = supportEmailSubject(ticket, event, resolved);
    const openLabel = `Open ticket #${ticket.number}`;
    const html = (template?.html ?? `<p>${message.body}</p><p>Sign in to the LMS to view this update.</p>`)
      .replace('>Open the LMS Help Centre</a>', `>${openLabel}</a>`);
    for (const userId of new Set(recipients)) {
      if (!userId || !canDeliver(event, ticket, userId) || !reserve.run(event.id, userId).changes) continue;
      const user = queryOne<{ email: string }>('SELECT email FROM users WHERE id = ?', [userId]);
      const notificationId = createNotification({ userId, type: supportNotificationType, title, body: message.body, link });
      const emailId = user?.email ? insertOutboxEntry(
        supportNotificationType, user.email, emailSubject, html, `support:${event.id}:${userId}`,
      ) : null;
      save.run(notificationId, emailId, event.id, userId);
    }
  }).immediate();
}

type Delivery = { event_id: string; user_id: string };

function deliveryStillAllowed(row: Delivery | null): boolean {
  const context = row && readContext(row.event_id);
  return !!(row && context && canDeliver(context.event, context.ticket, row.user_id));
}

export function supportNotificationCanBeDelivered(notificationId: string, notificationType: string): boolean {
  if (notificationType === supportContactType) return supportContactNotificationCanBeDelivered(notificationId);
  if (notificationType !== supportNotificationType) return true;
  return deliveryStillAllowed(queryOne<Delivery>(
    'SELECT event_id, user_id FROM support_event_deliveries WHERE notification_id = ?', [notificationId],
  ));
}

export function supportEmailCanBeDelivered(emailOutboxId: number, emailType: string, recipient: string): boolean {
  if (emailType === supportDigestType) {
    const user = queryOne<{ id: string; idempotency_key: string | null }>(
      'SELECT u.id, e.idempotency_key FROM email_outbox e JOIN users u ON u.email = e.recipient WHERE e.id = ? AND u.email = ?',
      [emailOutboxId, recipient],
    );
    if (!user || !user.idempotency_key?.endsWith(':' + user.id) || !eligibleSupportUser(user.id)) return false;
    const actor = supportActor(user.id);
    return actor.adminTier === 'super-admin' && actor.permissions.has('support.manage') && actor.permissions.has('tenant.manage');
  }
  if (emailType === supportContactType) return supportContactEmailCanBeDelivered(recipient);
  if (emailType !== supportNotificationType) return true;
  return deliveryStillAllowed(queryOne<Delivery>(
    `SELECT d.event_id, d.user_id FROM support_event_deliveries d JOIN users u ON u.id = d.user_id
     WHERE d.email_outbox_id = ? AND u.email = ?`, [emailOutboxId, recipient],
  ));
}
