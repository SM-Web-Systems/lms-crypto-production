import { randomUUID } from 'node:crypto';
import { db, execute, query, queryOne } from '../config/database.js';
import { signedOutSupportContact } from '../config/supportContact.js';
import { AppError } from '../middleware/errorHandler.js';
import { ErrorCodes } from '../types/index.js';
import { canAccessCourse } from './courseAccessService.js';
import { isSponsorScopedPayment } from './paymentService.js';
import { createPaymentDispute } from './paymentDisputeService.js';
import {
  canAddTicketNote, canAssignTicket, canChangeTicketStatus, canDownloadTicketAttachment, canMoveTicket,
  canRateTicket, canReadTicketMessage, canReplyToTicket, canViewTicket, canWorkAdministrativeQueue,
  canWorkTicket, courseSupportRole, supportActor, type SupportActor, type SupportScope,
} from './supportAccessService.js';
import { getSupportCalendar, supportBusinessMillisecondsBetween, supportDeadline } from './supportBusinessHours.js';
import { firstStaffedSupportLevel } from './supportRoutingService.js';
import { claimSupportHelpSession } from './supportHelpTelemetry.js';
import { enqueueSupportEvent } from './supportNotificationService.js';
import { onSupportTicketEvent } from './crmTicketSync.js';

export const supportStatuses = ['open', 'in_progress', 'waiting_on_user', 'resolved', 'closed'] as const;
export const supportPriorities = ['low', 'normal', 'high', 'urgent'] as const;
export type TicketStatus = typeof supportStatuses[number];
type Priority = typeof supportPriorities[number];
type View = 'own' | 'staff';
type Side = 'requester' | 'staff' | 'system';

type Category = {
  id: string;
  slug: string;
  queue: SupportScope['queue'];
  default_priority: Priority;
  requires_course: number;
  subcategories: string;
  sla_first_response_min: number;
  sla_resolve_min: number | null;
};

export type SupportTicket = SupportScope & {
  id: string;
  number: number;
  requester_id: string | null;
  category_id: string;
  subcategory: string;
  payment_id: string | null;
  help_session_id: string | null;
  channel: 'web' | 'mobile';
  subject: string;
  status: TicketStatus;
  priority: Priority;
  assignee_id: string | null;
  escalation_level: number;
  first_response_due: string;
  resolve_due: string | null;
  resolution_window_minutes: number | null;
  resolution_cycle: number;
  resolution_remaining_ms: number | null;
  first_responded_at: string | null;
  resolved_at: string | null;
  context_json: string;
  created_at: string;
  updated_at: string;
};

type Message = {
  id: string;
  author_id: string | null;
  body: string;
  is_internal_note: number;
  source_queue: SupportScope['queue'];
  source_tenant_id: string | null;
  source_course_id: string | null;
  attachment_name: string | null;
  created_at: string;
};

type Attachment = { name: string; data: Buffer };
type CategorySelection = { categoryId: string; subcategory: string; courseId?: string | null; tenantId?: string | null };
export type NewTicket = CategorySelection & {
  paymentId?: string;
  helpSessionId?: string;
  channel: 'web' | 'mobile';
  subject: string;
  body: string;
  context: Record<string, string>;
  attachment?: Attachment;
};

type EventType = 'billing_history_archived' | 'created' | 'routing_fallback' | 'reply' | 'note' | 'status_changed' | 'assigned' | 'moved' | 'escalated' | 'rated'
  | 'dispute_opened' | 'first_response_breached' | 'resolution_breached';
type SupportEventInput = {
  dedupeKey?: string;
  notify?: boolean;
  type: EventType;
  from?: string | null;
  to?: string | null;
  reason?: string | null;
};

const transitions: Record<TicketStatus, readonly TicketStatus[]> = {
  open: ['in_progress', 'waiting_on_user', 'resolved'],
  in_progress: ['waiting_on_user', 'resolved'],
  waiting_on_user: ['in_progress', 'resolved'],
  resolved: ['closed'],
  closed: [],
};
/** What the person who raised a ticket may do: mark it solved while it is open, then close it once resolved. */
const requesterTransitions: Record<TicketStatus, readonly TicketStatus[]> = {
  open: ['resolved'], in_progress: ['resolved'], waiting_on_user: ['resolved'], resolved: ['closed'], closed: [],
};
const reopenWindow = 7 * 24 * 60 * 60 * 1000;

export function supportInputError(message: string): never {
  throw new AppError(message, 400, ErrorCodes.VALIDATION_ERROR);
}

function denied(): never {
  throw new AppError('Ticket action is not authorized', 403, ErrorCodes.FORBIDDEN);
}

function missing(): never {
  throw new AppError('Ticket or attachment not found', 404, ErrorCodes.NOT_FOUND);
}

function conflict(message: string): never {
  throw new AppError(message, 409, 'CONFLICT');
}

function selectedCategory(input: CategorySelection): Category {
  const category = queryOne<Category>('SELECT * FROM support_categories WHERE id = ? AND deleted_at IS NULL', [input.categoryId]);
  if (!category) return supportInputError('Select an available support category');
  const subcategories: string[] = JSON.parse(category.subcategories);
  if (!subcategories.includes(input.subcategory)) return supportInputError('Select a subcategory from the support category');
  return category;
}

function scopeFor(category: Category, requester: SupportActor, courseId: string | null, tenantId?: string | null): SupportScope {
  if ((category.requires_course || category.queue === 'course') && !courseId) {
    return supportInputError('Select a course for this support category');
  }
  if (courseId) {
    const course = queryOne<{ tenant_id: string | null }>('SELECT tenant_id FROM courses WHERE id = ?', [courseId]);
    if (!course || !canAccessCourse(requester.id, courseId, requester.permissions)) return denied();
    if (tenantId !== undefined && tenantId !== course.tenant_id) return denied();
    return { queue: category.queue, course_id: courseId, tenant_id: course.tenant_id };
  }
  if (tenantId && !requester.tenantIds.has(tenantId)) return denied();
  return { queue: category.queue, course_id: null, tenant_id: tenantId ?? null };
}

function paymentScope(actor: SupportActor, paymentId: string) {
  const payment = queryOne<{ user_id: string; course_id: string; tenant_id: string | null }>(
    `SELECT p.user_id, p.course_id, c.tenant_id FROM payments p JOIN courses c ON c.id = p.course_id WHERE p.id = ?`,
    [paymentId],
  );
  if (!payment) return denied();
  const billingAdmin = canWorkAdministrativeQueue(actor, { queue: 'billing', course_id: payment.course_id, tenant_id: payment.tenant_id });
  if (payment.user_id !== actor.id &&
      !(actor.permissions.has('billing.view_all') && (billingAdmin || isSponsorScopedPayment(actor.id, paymentId)))) return denied();
  return payment;
}

function now(): string {
  return new Date().toISOString();
}

export function recordEvent(ticket: SupportTicket, actorId: string | null, side: Side, event: SupportEventInput, at: string): void {
  const eventId = randomUUID();
  const result = execute(
    `INSERT INTO support_ticket_events (
      id, ticket_id, actor_id, actor_side, type, from_value, to_value, reason, queue, tenant_id, course_id,
      escalation_level, resolution_cycle, first_response_due, resolve_due, dedupe_key, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(dedupe_key) DO NOTHING`,
    [eventId, ticket.id, actorId, side, event.type, event.from ?? null, event.to ?? null, event.reason ?? null,
      ticket.queue, ticket.tenant_id, ticket.course_id, ticket.escalation_level,
      ticket.resolution_cycle, ticket.first_response_due, ticket.resolve_due, event.dedupeKey ?? null, at],
  );
  if (result && event.notify !== false) enqueueSupportEvent(eventId);
  if (result) onSupportTicketEvent(ticket.id, event.type, at);
}

function writeMessage(ticket: SupportTicket, actor: SupportActor, body: string, internal: boolean, at: string, attachment?: Attachment): string {
  const id = randomUUID();
  execute(
    `INSERT INTO support_ticket_messages (
      id, ticket_id, author_id, body, is_internal_note, source_queue, source_tenant_id, source_course_id,
      attachment_name, attachment_data, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ticket.id, actor.id, body, Number(internal), ticket.queue, ticket.tenant_id, ticket.course_id,
      attachment?.name ?? null, attachment?.data ?? null, at],
  );
  return id;
}

function timing(category: Category, at: string) {
  const factor = category.default_priority === 'urgent' ? 0.5 : 1;
  const calendar = getSupportCalendar();
  const window = category.sla_resolve_min === null ? null : category.sla_resolve_min * factor;
  return {
    first_response_due: supportDeadline(new Date(at), category.sla_first_response_min * factor, calendar),
    resolve_due: window === null ? null : supportDeadline(new Date(at), window, calendar),
    resolution_window_minutes: window,
  };
}

export function createSupportTicket(actor: SupportActor, input: NewTicket): SupportTicket {
  return db.transaction(() => {
    if (!actor.permissions.has('support.create')) return denied();
    const category = selectedCategory(input);
    const accessLogin = category.id === 'help-category-access-login' || category.slug === 'access-login';
    if (accessLogin && !signedOutSupportContact().accessLoginEnabled) {
      return conflict('Access and login ticket intake is not available yet');
    }
    if (input.paymentId && category.queue !== 'billing') return supportInputError('Payment links require a billing ticket');
    const payment = input.paymentId ? paymentScope(actor, input.paymentId) : null;
    const scope = scopeFor(category, actor, input.courseId ?? null, input.tenantId);
    if (payment && ((scope.course_id && scope.course_id !== payment.course_id) ||
       (input.tenantId !== undefined && input.tenantId !== payment.tenant_id))) return denied();
    if (payment) {
      scope.course_id = payment.course_id;
      scope.tenant_id = payment.tenant_id;
    }
    if (input.helpSessionId && !claimSupportHelpSession(input.helpSessionId, actor.id, category.id, scope)) {
      return supportInputError('Help session is invalid');
    }

    const route = firstStaffedSupportLevel(scope, 1, actor.id);
    const at = now();
    const number = queryOne<{ number: number }>('SELECT COALESCE(MAX(number), 0) + 1 AS number FROM support_tickets')!.number;
    const ticket: SupportTicket = {
      ...scope, ...timing(category, at), number, id: randomUUID(), requester_id: actor.id, category_id: category.id,
      subcategory: input.subcategory, payment_id: input.paymentId ?? null, help_session_id: input.helpSessionId ?? null,
      channel: input.channel, subject: input.subject, status: 'open', priority: category.default_priority,
      assignee_id: route?.assigneeId ?? null, escalation_level: route?.level ?? 1,
      resolution_cycle: 1, resolution_remaining_ms: null, first_responded_at: null, resolved_at: null, context_json: JSON.stringify(Object.fromEntries(Object.entries(input.context).filter(([key]) =>
        category.queue === 'billing' ? ['transactionReference', 'amount', 'transactionDate'].includes(key)
          : category.queue === 'course' ? ['lessonOrQuiz', 'submissionReference'].includes(key)
          : accessLogin ? key === 'emailUsed'
          : category.slug === 'technical-error' && ['pagePath', 'browser', 'errorId'].includes(key)))), created_at: at, updated_at: at,
    };
    db.prepare(`INSERT INTO support_tickets (
      id, number, requester_id, category_id, subcategory, course_id, tenant_id, payment_id, help_session_id,
      channel, subject, status, priority, queue, assignee_id, escalation_level, first_response_due, resolve_due,
      resolution_window_minutes, resolution_cycle, resolution_remaining_ms,
      first_responded_at, resolved_at, context_json, created_at, updated_at
    ) VALUES (
      @id, @number, @requester_id, @category_id, @subcategory, @course_id, @tenant_id, @payment_id, @help_session_id,
      @channel, @subject, @status, @priority, @queue, @assignee_id, @escalation_level, @first_response_due, @resolve_due,
      @resolution_window_minutes, @resolution_cycle, @resolution_remaining_ms, @first_responded_at, @resolved_at, @context_json, @created_at, @updated_at
    )`).run(ticket);
    const messageId = writeMessage(ticket, actor, input.body, false, at, input.attachment);
    recordEvent(ticket, actor.id, 'requester', { type: 'created', to: messageId }, at);
    if (route?.level !== 1) {
      const reason = route ? 'Earlier routing levels had no eligible staff' : 'No eligible staff at intake';
      recordEvent(ticket, null, 'system', { type: 'routing_fallback', to: ticket.assignee_id, reason }, at);
    }
    return ticket;
  }).immediate();
}

function ticketById(id: string): SupportTicket {
  return queryOne<SupportTicket>('SELECT * FROM support_tickets WHERE id = ?', [id]) ?? missing();
}

function visibleTicket(actor: SupportActor, id: string, view: View): SupportTicket {
  const ticket = ticketById(id);
  return canViewTicket(actor, ticket, view) ? ticket : missing();
}

function ticketDto(ticket: SupportTicket, view: View) {
  return {
    id: ticket.id, number: ticket.number, categoryId: ticket.category_id, subcategory: ticket.subcategory,
    courseId: ticket.course_id, subject: ticket.subject, status: ticket.status, priority: ticket.priority,
    queue: ticket.queue, firstResponseDue: ticket.first_response_due, resolveDue: ticket.resolve_due,
    firstRespondedAt: ticket.first_responded_at, resolvedAt: ticket.resolved_at,
    createdAt: ticket.created_at, updatedAt: ticket.updated_at,
    ...(view === 'staff' ? {
      requesterId: ticket.requester_id, assigneeId: ticket.assignee_id, escalationLevel: ticket.escalation_level,
      ...(ticket.queue === 'billing' ? { paymentId: ticket.payment_id } : {}),
    } : {}),
  };
}

type ListFilters = {
  status?: TicketStatus;
  categoryId?: string;
  courseId?: string;
  priority?: Priority;
  slaRisk?: 'breached' | 'due_soon' | 'on_track';
  before?: number;
};

export function listSupportTickets(actor: SupportActor, view: View, filters: ListFilters) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (view === 'own') {
    if (!actor.permissions.has('support.view_own')) return denied();
    where.push('requester_id = ?');
    params.push(actor.id);
  } else if (!actor.permissions.has('support.course_queue') && !actor.permissions.has('support.system_queue') &&
      !actor.permissions.has('support.manage') && !actor.permissions.has('support.billing_queue')) return denied();
  const { status, categoryId, courseId, priority, slaRisk, before } = filters;
  for (const [column, value] of Object.entries({ status, category_id: categoryId, course_id: courseId, priority, number: before })) {
    if (value === undefined) continue;
    where.push(column + (column === 'number' ? ' < ?' : ' = ?'));
    params.push(value);
  }
  if (slaRisk) {
    const pendingSla = `(status NOT IN ('resolved','closed') AND (
      (first_responded_at IS NULL AND first_response_due <= ?) OR resolve_due <= ?))`;
    const snapshot = Date.now();
    const hour = 60 * 60 * 1000;
    const addSla = (threshold: number, negate: boolean) => {
      where.push((negate ? 'NOT COALESCE(' + pendingSla + ', 0)' : pendingSla));
      const at = new Date(threshold).toISOString();
      params.push(at, at);
    };
    if (slaRisk === 'breached') addSla(snapshot, false);
    if (slaRisk === 'due_soon') {
      addSla(snapshot, true);
      addSla(snapshot + hour, false);
    }
    // Resolved and closed tickets carry no SLA risk, so they are never "on track" either.
    if (slaRisk === 'on_track') {
      addSla(snapshot + hour, true);
      where.push("status NOT IN ('resolved','closed')");
    }
  }

  const base = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const batch = 100;
  const page: SupportTicket[] = [];
  let cursor = Number.MAX_SAFE_INTEGER;
  while (page.length <= 50) {
    const rows = query<SupportTicket>(
      `SELECT * FROM support_tickets${base}${base ? ' AND' : ' WHERE'} number < ? ORDER BY number DESC LIMIT ?`,
      [...params, cursor, batch],
    );
    for (const row of rows) {
      if (canViewTicket(actor, row, view)) page.push(row);
      if (page.length > 50) break;
    }
    if (rows.length < batch) break;
    cursor = rows[rows.length - 1].number;
  }
  return { tickets: page.slice(0, 50).map(row => ticketDto(row, view)), nextBefore: page.length > 50 ? page[49].number : null };
}

function sourceScope(message: Message): SupportScope {
  return { queue: message.source_queue, tenant_id: message.source_tenant_id, course_id: message.source_course_id };
}

export function getSupportTicket(actor: SupportActor, id: string, view: View) {
  const ticket = visibleTicket(actor, id, view);
  const messages = query<Message>(
    `SELECT id, author_id, body, is_internal_note, source_queue, source_tenant_id, source_course_id,
            attachment_name, created_at
     FROM support_ticket_messages WHERE ticket_id = ? ORDER BY created_at, rowid`, [id],
  );
  const rating = view === 'own' ? queryOne<{ score: number }>('SELECT score FROM support_ticket_ratings WHERE ticket_id = ?', [id]) : null;
  const staff = view === 'staff';
  return {
    ...ticketDto(ticket, view), context: JSON.parse(ticket.context_json), rating: rating?.score ?? null,
    actions: {
      reply: ticket.status !== 'closed' && (staff || ticket.status !== 'resolved' || canReopen(ticket, Date.now())),
      rate: !staff && (ticket.status === 'resolved' || ticket.status === 'closed'), note: staff && ticket.status !== 'closed',
      status: staff ? transitions[ticket.status] : requesterTransitions[ticket.status],
      assign: staff && ticket.status !== 'closed' && (canWorkAdministrativeQueue(actor, ticket) ||
        (ticket.queue === 'course' && courseSupportRole(actor, ticket) === 'lecturer')),
      escalate: staff && ticket.escalation_level < 3 && ticket.status !== 'closed' && ticket.status !== 'resolved' &&
        firstStaffedSupportLevel(ticket, ticket.escalation_level + 1, ticket.requester_id) !== null,
      move: staff && ticket.status !== 'closed',
    },
    messages: messages.filter(message => canReadTicketMessage(actor, ticket, sourceScope(message), !!message.is_internal_note, view))
      .map(message => ({
        id: message.id, body: message.body, internal: !!message.is_internal_note, createdAt: message.created_at,
        author: message.author_id === ticket.requester_id ? 'requester' : 'staff',
        ...(staff ? { authorId: message.author_id } : {}),
        attachmentName: message.attachment_name,
      })),
  };
}

export function downloadSupportAttachment(actor: SupportActor, id: string, messageId: string, view: View): Attachment {
  const ticket = visibleTicket(actor, id, view);
  const message = queryOne<Message>(
    'SELECT id, is_internal_note, source_queue, source_tenant_id, source_course_id, attachment_name FROM support_ticket_messages WHERE id = ? AND ticket_id = ?',
    [messageId, id],
  );
  if (!message?.attachment_name ||
    !canDownloadTicketAttachment(actor, ticket, sourceScope(message), !!message.is_internal_note, view)) return missing();
  const attachment = queryOne<{ attachment_data: Buffer }>('SELECT attachment_data FROM support_ticket_messages WHERE id = ?', [messageId]);
  if (!attachment) return missing();
  return { name: message.attachment_name, data: attachment.attachment_data };
}

function canReopen(ticket: SupportTicket, at: number): boolean {
  return !!ticket.resolved_at && at - Date.parse(ticket.resolved_at) <= reopenWindow;
}

function changeStatus(ticket: SupportTicket, actorId: string, side: Side, status: TicketStatus, at: string): SupportTicket {
  const resolvedAt = status === 'resolved' ? at : status === 'closed' ? ticket.resolved_at : null;
  let due = ticket.resolve_due;
  let remaining = ticket.resolution_remaining_ms;
  let cycle = ticket.resolution_cycle;
  const reopening = status === 'in_progress' && ticket.status === 'resolved';
  if (reopening) {
    cycle += 1;
    remaining = null;
    due = ticket.resolution_window_minutes === null ? null : supportDeadline(new Date(at), ticket.resolution_window_minutes);
  } else if (status === 'waiting_on_user' && due && due > at) {
    const businessTime = supportBusinessMillisecondsBetween(new Date(at), new Date(due));
    if (businessTime > 0) {
      remaining = businessTime;
      due = null;
    }
  } else if (ticket.status === 'waiting_on_user' && remaining !== null) {
    if (status === 'in_progress') due = supportDeadline(new Date(at), remaining / 60000);
    remaining = null;
  }
  const updated = { ...ticket, status, resolved_at: resolvedAt, resolve_due: due, resolution_cycle: cycle,
    resolution_remaining_ms: remaining, updated_at: at };
  execute(`UPDATE support_tickets SET status = ?, resolved_at = ?, resolve_due = ?, resolution_cycle = ?,
    resolution_remaining_ms = ?, updated_at = ? WHERE id = ?`, [status, resolvedAt, due, cycle, remaining, at, ticket.id]);
  recordEvent(updated, actorId, side, { type: 'status_changed', from: ticket.status, to: status }, at);
  return updated;
}

export function writeSupportReply(actor: SupportActor, id: string, side: 'requester' | 'staff', body: string, attachment?: Attachment): string {
  return db.transaction(() => {
    let ticket = visibleTicket(actor, id, side === 'staff' ? 'staff' : 'own');
    if (!canReplyToTicket(actor, ticket, side)) return denied();
    if (ticket.status === 'closed') return conflict('This ticket is closed');
    const at = now();
    if (side === 'requester' && ticket.status === 'resolved') {
      if (!canReopen(ticket, Date.parse(at))) return conflict('The reopening period has ended');
      ticket = changeStatus(ticket, actor.id, side, 'in_progress', at);
    } else if (side === 'requester' && ticket.status === 'waiting_on_user') {
      ticket = changeStatus(ticket, actor.id, side, 'in_progress', at);
    }
    const messageId = writeMessage(ticket, actor, body, false, at, attachment);
    const isFirstStaffReply = side === 'staff' && actor.id !== ticket.requester_id && !ticket.first_responded_at;
    execute('UPDATE support_tickets SET updated_at = ?, first_responded_at = ? WHERE id = ?',
      [at, isFirstStaffReply ? at : ticket.first_responded_at, id]);
    recordEvent(ticket, actor.id, side, { type: 'reply', to: messageId }, at);
    return messageId;
  }).immediate();
}

export function writeSupportNote(actor: SupportActor, id: string, body: string, attachment?: Attachment): string {
  return db.transaction(() => {
    const ticket = visibleTicket(actor, id, 'staff');
    if (!canAddTicketNote(actor, ticket)) return denied();
    if (ticket.status === 'closed') return conflict('This ticket is closed');
    const at = now();
    const messageId = writeMessage(ticket, actor, body, true, at, attachment);
    execute('UPDATE support_tickets SET updated_at = ? WHERE id = ?', [at, id]);
    recordEvent(ticket, actor.id, 'staff', { type: 'note', to: messageId }, at);
    return messageId;
  }).immediate();
}

export function openSupportPaymentDispute(actor: SupportActor, id: string, reason: string): string {
  return db.transaction(() => {
    const ticket = visibleTicket(actor, id, 'staff');
    if (ticket.queue !== 'billing' || !actor.permissions.has('billing.waive')) return denied();
    if (!ticket.payment_id) return conflict('This ticket has no linked payment');
    const existing = queryOne<{ id: string }>(`SELECT id FROM disputes WHERE payment_id = ?
      AND status IN ('open', 'under_review') ORDER BY created_at, id LIMIT 1`, [ticket.payment_id]);
    if (existing) return existing.id;
    const dispute = createPaymentDispute(ticket.payment_id, reason, actor.id);
    if (!dispute) return conflict('The linked payment is unavailable');
    recordEvent(ticket, actor.id, 'staff', { type: 'dispute_opened', to: dispute.id }, now());
    return dispute.id;
  })();
}

export function setSupportStatus(actor: SupportActor, id: string, status: TicketStatus): void {
  db.transaction(() => {
    const ticket = visibleTicket(actor, id, 'staff');
    if (!canChangeTicketStatus(actor, ticket)) return denied();
    if (status === ticket.status) return;
    if (!transitions[ticket.status].includes(status)) return conflict('That status transition is unavailable');
    changeStatus(ticket, actor.id, 'staff', status, now());
  }).immediate();
}

export function setRequesterTicketStatus(actor: SupportActor, id: string, status: TicketStatus): void {
  db.transaction(() => {
    const ticket = visibleTicket(actor, id, 'own');
    if (status === ticket.status) return;
    if (!requesterTransitions[ticket.status].includes(status)) return conflict('That status change is unavailable');
    changeStatus(ticket, actor.id, 'requester', status, now());
  }).immediate();
}

export function getAssignableSupportStaff(actor: SupportActor, id: string) {
  const ticket = visibleTicket(actor, id, 'staff');
  const potential = query<{ id: string; name: string }>(
    `SELECT DISTINCT u.id, u.name FROM users u
     WHERE u.id IN (SELECT user_id FROM course_tas WHERE course_id = ?
       UNION SELECT user_id FROM course_lecturers WHERE course_id = ?
       UNION SELECT user_id FROM user_roles WHERE role_id IN ('role_admin', 'role_admin2', 'role_super_admin'))
     ORDER BY u.name, u.id`, [ticket.course_id, ticket.course_id],
  );
  return potential.filter(user => canAssignTicket(actor, ticket, supportActor(user.id)));
}

export function assignSupportTicket(actor: SupportActor, id: string, assigneeId: string): void {
  db.transaction(() => {
    const ticket = visibleTicket(actor, id, 'staff');
    if (!canAssignTicket(actor, ticket, supportActor(assigneeId))) return denied();
    if (ticket.status === 'closed') return conflict('This ticket is closed');
    if (ticket.assignee_id === assigneeId) return;
    const at = now();
    execute('UPDATE support_tickets SET assignee_id = ?, updated_at = ? WHERE id = ?', [assigneeId, at, id]);
    recordEvent(ticket, actor.id, 'staff', { type: 'assigned', from: ticket.assignee_id, to: assigneeId }, at);
  }).immediate();
}

export function escalateSupportTicket(actor: SupportActor, id: string, reason: string): void {
  db.transaction(() => {
    const ticket = visibleTicket(actor, id, 'staff');
    if (!canWorkTicket(actor, ticket)) return denied();
    if (ticket.status === 'closed' || ticket.status === 'resolved') return conflict('This ticket cannot be escalated');
    const route = firstStaffedSupportLevel(ticket, ticket.escalation_level + 1, ticket.requester_id);
    if (!route) return conflict('There is no eligible next escalation level');
    const at = now();
    execute('UPDATE support_tickets SET escalation_level = ?, assignee_id = ?, updated_at = ? WHERE id = ?',
      [route.level, route.assigneeId, at, id]);
    recordEvent({ ...ticket, escalation_level: route.level }, actor.id, 'staff',
      { type: 'escalated', from: String(ticket.escalation_level), to: String(route.level), reason }, at);
  }).immediate();
}

export function moveSupportTicket(actor: SupportActor, id: string, input: CategorySelection): void {
  db.transaction(() => {
    const ticket = visibleTicket(actor, id, 'staff');
    if (ticket.status === 'closed') return conflict('This ticket is closed');
    const category = selectedCategory(input);
    const courseId = input.courseId === undefined ? ticket.course_id : input.courseId;
    const tenantId = input.tenantId === undefined && courseId === ticket.course_id ? ticket.tenant_id : input.tenantId;
    let scope: SupportScope = { queue: category.queue, course_id: ticket.course_id, tenant_id: ticket.tenant_id };
    if (courseId !== ticket.course_id || tenantId !== ticket.tenant_id) {
      if (!ticket.requester_id) return conflict('The requester is unavailable');
      scope = scopeFor(category, supportActor(ticket.requester_id), courseId, tenantId);
    } else if (!courseId && (category.requires_course || category.queue === 'course')) {
      return supportInputError('Select a course for this support category');
    }
    if (!canMoveTicket(actor, ticket, scope)) return denied();
    if (ticket.category_id === category.id && ticket.subcategory === input.subcategory &&
        ticket.course_id === scope.course_id && ticket.tenant_id === scope.tenant_id && ticket.queue === scope.queue) return;

    const leavingBilling = ticket.queue === 'billing' && category.queue !== 'billing';
    const scopeChanged = ticket.tenant_id !== scope.tenant_id || ticket.course_id !== scope.course_id;
    const redact = leavingBilling || scopeChanged;
    const at = now();
    const route = firstStaffedSupportLevel(scope, 1, ticket.requester_id);
    const keepPayment = category.queue === 'billing' && !scopeChanged;
    if (leavingBilling || (ticket.queue === 'billing' && scopeChanged)) {
      recordEvent(ticket, actor.id, 'staff', { type: 'billing_history_archived', from: ticket.category_id, to: category.id,
        reason: JSON.stringify({ subject: ticket.subject, context: JSON.parse(ticket.context_json) }) }, at);
    }
    const updated = {
      ...ticket, ...scope, category_id: category.id, subcategory: input.subcategory,
      subject: redact ? 'Support request #' + ticket.number : ticket.subject, context_json: redact ? '{}' : ticket.context_json,
      priority: category.default_priority, payment_id: keepPayment ? ticket.payment_id : null,
      assignee_id: route?.assigneeId ?? null, escalation_level: route?.level ?? 1, updated_at: at,
    };
    db.prepare(`UPDATE support_tickets SET
      category_id = @category_id, subcategory = @subcategory, course_id = @course_id, tenant_id = @tenant_id,
      subject = @subject, context_json = @context_json, priority = @priority, payment_id = @payment_id,
      queue = @queue, assignee_id = @assignee_id, escalation_level = @escalation_level,
      updated_at = @updated_at
      WHERE id = @id`).run(updated);
    recordEvent(updated, actor.id, 'staff', { type: 'moved', from: ticket.category_id, to: category.id }, at);
    if (route?.level !== 1) {
      recordEvent(updated, null, 'system', { type: 'routing_fallback', to: updated.assignee_id,
        reason: route ? 'Earlier routing levels had no eligible staff' : 'No eligible staff after reclassification' }, at);
    }
  }).immediate();
}

export function rateSupportTicket(actor: SupportActor, id: string, score: number): void {
  db.transaction(() => {
    const ticket = visibleTicket(actor, id, 'own');
    if (!canRateTicket(actor, ticket)) return denied();
    if (ticket.status !== 'resolved' && ticket.status !== 'closed') return conflict('Only a resolved ticket can be rated');
    if (!Number.isInteger(score) || score < 1 || score > 5) return supportInputError('Score must be an integer from 1 to 5');
    const current = queryOne<{ score: number }>('SELECT score FROM support_ticket_ratings WHERE ticket_id = ?', [id]);
    if (current?.score === score) return;
    const at = now();
    execute(`INSERT INTO support_ticket_ratings (ticket_id, requester_id, score, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(ticket_id) DO UPDATE SET score = excluded.score, updated_at = excluded.updated_at`, [id, actor.id, score, at, at]);
    recordEvent(ticket, actor.id, 'requester', { type: 'rated', from: current ? String(current.score) : null, to: String(score) }, at);
  }).immediate();
}
