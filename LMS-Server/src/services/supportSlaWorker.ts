import { randomUUID } from 'node:crypto';
import { db, query } from '../config/database.js';
import logger from '../utils/logger.js';
import { acquireLock, releaseLock } from './rewards/rewardSchedulerLock.js';
import { getSupportCalendar, supportDeadline } from './supportBusinessHours.js';
import { firstStaffedSupportLevel } from './supportRoutingService.js';
import { recordEvent, type SupportTicket } from './supportTicketService.js';
import { enqueueSupportDigest } from './supportDigestService.js';

export const supportSlaLock = 'support-sla';
const intervalMs = 15 * 60 * 1000;
const holder = randomUUID();
const active = "('open', 'in_progress', 'waiting_on_user')";
let interval: ReturnType<typeof setInterval> | undefined;

function resolutionBreaches(ticket: SupportTicket, at: string): void {
  const missed = query<{ resolution_cycle: number; resolve_due: string }>(`
    SELECT resolution_cycle, resolve_due FROM support_ticket_events
    WHERE ticket_id = ? AND type = 'status_changed' AND to_value = 'resolved'
      AND created_at > resolve_due AND created_at <= ?
      AND NOT EXISTS (
        SELECT 1 FROM support_ticket_events AS breach
        WHERE breach.ticket_id = support_ticket_events.ticket_id
          AND breach.resolution_cycle = support_ticket_events.resolution_cycle
          AND breach.type = 'resolution_breached'
      )`, [ticket.id, at]);
  if (ticket.resolve_due && ticket.resolve_due < at && !ticket.resolved_at) {
    missed.push({ resolution_cycle: ticket.resolution_cycle, resolve_due: ticket.resolve_due });
  }
  for (const cycle of missed) {
    recordEvent({ ...ticket, ...cycle }, null, 'system', {
      type: 'resolution_breached', dedupeKey: `sla:resolution:${ticket.id}:${cycle.resolution_cycle}`,
    }, at);
  }
}

function firstResponseBreach(ticket: SupportTicket, now: Date, at: string, calendar: ReturnType<typeof getSupportCalendar>): void {
  const terminal = ticket.status === 'closed' || ticket.status === 'resolved';
  const outcomeAt = ticket.first_responded_at ?? (terminal ? ticket.resolved_at ?? ticket.updated_at : at);
  if (ticket.first_response_due >= outcomeAt) return;
  recordEvent(ticket, null, 'system', {
    type: 'first_response_breached', dedupeKey: `sla:response:${ticket.id}`, notify: false,
  }, at);
  if (ticket.first_responded_at || terminal ||
      ticket.category_id === 'help-category-feedback-other') return;
  const route = firstStaffedSupportLevel(ticket, ticket.escalation_level + 1, ticket.requester_id);
  if (!route) return;
  const previous = db.prepare(`
    SELECT created_at FROM support_ticket_events
    WHERE ticket_id = ? AND type IN ('escalated', 'moved') AND queue = ?
      AND course_id IS ? AND tenant_id IS ? AND escalation_level = ?
    ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get(ticket.id, ticket.queue, ticket.course_id, ticket.tenant_id, ticket.escalation_level) as { created_at: string } | undefined;
  const target = db.prepare('SELECT sla_first_response_min FROM support_categories WHERE id = ?')
    .get(ticket.category_id) as { sla_first_response_min: number };
  const minutes = target.sla_first_response_min * (ticket.priority === 'urgent' ? 0.5 : 1);
  if (previous && supportDeadline(new Date(previous.created_at), minutes, calendar) > now.toISOString()) return;

  const scope = JSON.stringify([ticket.queue, ticket.tenant_id, ticket.course_id, route.level]);
  const dedupeKey = `sla:tier:${ticket.id}:${scope}`;
  if (db.prepare('SELECT 1 FROM support_ticket_events WHERE dedupe_key = ?').get(dedupeKey)) return;
  db.prepare('UPDATE support_tickets SET escalation_level = ?, assignee_id = ?, updated_at = ? WHERE id = ?')
    .run(route.level, route.assigneeId, at, ticket.id);
  recordEvent({ ...ticket, escalation_level: route.level, assignee_id: route.assigneeId }, null, 'system', {
    type: 'escalated', from: String(ticket.escalation_level), to: String(route.level), reason: 'first_response_sla', dedupeKey,
  }, at);
}

export function runSupportSla(now = new Date()): boolean {
  if (!acquireLock(supportSlaLock, holder, intervalMs)) return false;
  try {
    const at = now.toISOString();
    const calendar = getSupportCalendar();
    const rows = query<{ id: string }>(`
      SELECT t.id FROM support_tickets AS t
      WHERE (t.first_response_due < ? AND (
        (t.first_responded_at IS NULL AND t.status IN ${active} AND t.escalation_level < 3
          AND t.category_id <> 'help-category-feedback-other')
        OR (COALESCE(t.first_responded_at, CASE WHEN t.status IN ('resolved', 'closed')
          THEN COALESCE(t.resolved_at, t.updated_at) ELSE ? END) > t.first_response_due AND NOT EXISTS (
          SELECT 1 FROM support_ticket_events b WHERE b.dedupe_key = 'sla:response:' || t.id
        ))))
      OR (t.status IN ${active} AND t.resolve_due < ? AND NOT EXISTS (
        SELECT 1 FROM support_ticket_events b WHERE b.dedupe_key = 'sla:resolution:' || t.id || ':' || t.resolution_cycle
      ))
      OR EXISTS (
        SELECT 1 FROM support_ticket_events e
        WHERE e.ticket_id = t.id AND e.type = 'status_changed' AND e.to_value = 'resolved'
          AND e.created_at > e.resolve_due AND e.created_at <= ?
          AND NOT EXISTS (SELECT 1 FROM support_ticket_events b
            WHERE b.dedupe_key = 'sla:resolution:' || t.id || ':' || e.resolution_cycle)
      )
      ORDER BY t.number`, [at, at, at, at]);
    const read = db.prepare('SELECT * FROM support_tickets WHERE id = ?');
    const scan = db.transaction((id: string) => {
      const ticket = read.get(id) as SupportTicket | undefined;
      if (!ticket) return;
      if (ticket.status !== 'closed' || ticket.resolved_at) resolutionBreaches(ticket, at);
      firstResponseBreach(ticket, now, at, calendar);
    });
    for (const row of rows) scan.immediate(row.id);
    return true;
  } finally {
    releaseLock(supportSlaLock, holder);
  }
}

export function startSupportSlaWorker(): void {
  if (interval) return;
  function tick() {
    try {
      const now = new Date();
      if (runSupportSla(now)) enqueueSupportDigest(now);
    } catch (err) {
      logger.error({ err }, 'Support SLA check failed');
    }
  }
  interval = setInterval(tick, intervalMs);
  tick();
}

export function stopSupportSlaWorker(): void {
  if (interval) clearInterval(interval);
  interval = undefined;
}
