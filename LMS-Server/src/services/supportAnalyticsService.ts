import { db } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { ErrorCodes } from '../types/index.js';
import type { SupportActor } from './supportAccessService.js';

const dayMs = 86_400_000;
const offset = 7_200_000;
const open = "('open', 'in_progress', 'waiting_on_user')";
const tier = `CASE t.queue
  WHEN 'course' THEN CASE t.escalation_level WHEN 1 THEN 'ta' WHEN 2 THEN 'lecturer' ELSE 'admin-2' END
  WHEN 'billing' THEN CASE t.escalation_level WHEN 1 THEN 'admin-2' ELSE 'super-admin' END
  ELSE CASE t.escalation_level WHEN 1 THEN 'admin' WHEN 2 THEN 'admin-2' ELSE 'super-admin' END END`;

export type SupportFilters = {
  from: string;
  to: string;
  start: string;
  end: string;
  category?: string;
  course?: string;
  tenant?: string;
  handler?: string;
  priority?: string;
  roleTier?: string;
};
export type SupportReportAccess = { actor: SupportActor; mine: boolean };

export function supportReportDay(timestamp: number): string {
  return new Date(timestamp + offset).toISOString().slice(0, 10);
}

function badFilter(): never {
  throw new AppError('Invalid support report filter', 400, ErrorCodes.VALIDATION_ERROR);
}

export function supportFilters(query: Record<string, unknown>, now = Date.now()): SupportFilters {
  function filter(key: string): string | undefined {
    const value = query[key];
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !value.length || value.length > 120 || value.trim() !== value) return badFilter();
    return value;
  }
  function date(key: string, fallback: string): string {
    const value = filter(key) ?? fallback;
    const timestamp = Date.parse(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(timestamp) ||
        new Date(timestamp).toISOString().slice(0, 10) !== value) return badFilter();
    return value;
  }
  const to = date('to', supportReportDay(now));
  const from = date('from', supportReportDay(Math.min(now, Date.parse(to)) - 83 * dayMs));
  const priority = filter('priority');
  const roleTier = filter('roleTier');
  if (from > to || (priority && !['low', 'normal', 'high', 'urgent'].includes(priority)) ||
      (roleTier && !['ta', 'lecturer', 'admin', 'admin-2', 'super-admin'].includes(roleTier))) return badFilter();
  return {
    from, to, start: new Date(Date.parse(from) - offset).toISOString(),
    end: new Date(Date.parse(to) + dayMs - offset).toISOString(),
    priority, roleTier, category: filter('category'), course: filter('course'),
    handler: filter('handler'), tenant: filter('tenant'),
  };
}

function authorizedScope(
  access: SupportReportAccess,
  tenantColumn: string,
  courseColumn: string,
  bindings: Record<string, unknown>,
  verified?: string,
): string {
  const { actor, mine } = access;
  if (mine) {
    bindings.actor = actor.id;
    return `EXISTS (SELECT 1 FROM courses assigned_course WHERE assigned_course.id = ${courseColumn} AND assigned_course.tenant_id IS ${tenantColumn}
      AND (${tenantColumn} IS NULL OR EXISTS (SELECT 1 FROM tenant_users tu
        WHERE tu.tenant_id = ${tenantColumn} AND tu.user_id = @actor))
      AND (EXISTS (SELECT 1 FROM course_lecturers a WHERE a.course_id = assigned_course.id AND a.user_id = @actor)
        OR EXISTS (SELECT 1 FROM course_tas a WHERE a.course_id = assigned_course.id AND a.user_id = @actor)))`;
  }
  if (actor.permissions.has('tenant.manage')) return '1 = 1';
  bindings.actor = actor.id;
  return `(${verified ? `${verified} = 1 AND ` : ''}(${tenantColumn} IS NULL OR EXISTS (
    SELECT 1 FROM tenant_users tu WHERE tu.tenant_id = ${tenantColumn}
      AND tu.user_id = @actor AND tu.tenant_role = 'admin')))`;
}

function dimensions(columns: Record<string, string>, filters: SupportFilters, bindings: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [name, value] of Object.entries(filters)) {
    if (!columns[name] || value === undefined) continue;
    bindings[name] = value;
    parts.push(`${columns[name]} = @${name}`);
  }
  return parts.length ? ' AND ' + parts.join(' AND ') : '';
}

type Ticket = {
  course: string | null; courseName: string | null; handler: string | null; handlerName: string | null;
  category: string; channel: string; age: number; active: number; opened: number;
  firstMinutes: number | null; closeMinutes: number | null; firstMet: 0 | 1 | null;
  resolveMet: 0 | 1 | null; resolved: number; reopened: number; score: number | null;
  responseBreaches: number; resolutionBreaches: number;
};

function queueFilter(access: SupportReportAccess): string {
  return access.mine ? " AND t.queue = 'course'" :
    (access.actor.permissions.has('support.billing_queue') ? '' : " AND t.queue <> 'billing'") +
    (access.actor.permissions.has('support.system_queue') ? '' : " AND t.queue <> 'system'");
}

export function supportReportOptions(access: SupportReportAccess) {
  type Option = { id: string; label: string };
  const courseParams: Record<string, unknown> = {};
  const scope = authorizedScope(access, 'c.tenant_id', 'c.id', courseParams);
  const courses = db.prepare(`SELECT c.id, c.title AS label FROM courses c WHERE ${scope} ORDER BY c.title`)
    .all(courseParams) as Option[];
  const categories = db.prepare(`SELECT id, name AS label FROM support_categories WHERE deleted_at IS NULL
    ${access.mine ? "AND queue = 'course'" : ''} ORDER BY name`).all() as Option[];
  if (access.mine) return { courses, categories, tenants: [], handlers: [] };
  const params: Record<string, unknown> = {};
  const tenantScope = authorizedScope(access, 'tenants.id', 'NULL', params);
  const tenants = db.prepare(`SELECT id, name AS label FROM tenants WHERE ${tenantScope} ORDER BY name`).all(params) as Option[];
  const ticketScope = authorizedScope(access, 't.tenant_id', 't.course_id', params);
  const handlers = db.prepare(`SELECT DISTINCT u.id, u.name AS label FROM support_tickets t
    JOIN users u ON u.id = t.assignee_id WHERE ${ticketScope}${queueFilter(access)} ORDER BY label`)
    .all(params) as Option[];
  return { courses, categories, tenants, handlers };
}

function ticketFacts(access: SupportReportAccess, filters: SupportFilters, now: string): Ticket[] {
  const bindings: Record<string, unknown> = { start: filters.start, end: filters.end, now };
  const scope = authorizedScope(access, 't.tenant_id', 't.course_id', bindings);
  const filter = dimensions({
    category: 't.category_id', course: 't.course_id', tenant: 't.tenant_id', handler: 't.assignee_id',
    priority: 't.priority', roleTier: tier,
  }, filters, bindings);
  const queues = queueFilter(access);
  return db.prepare(`
    WITH scoped AS (
      SELECT t.* FROM support_tickets t WHERE t.created_at >= @start AND t.created_at < @end
        AND ${scope}${queues}${filter}
    ), facts AS (
      SELECT t.*, c.title AS courseName, u.name AS handlerName, r.score,
        (SELECT MAX(e.created_at) FROM support_ticket_events e
          WHERE e.ticket_id = t.id AND e.type = 'status_changed' AND e.to_value = 'resolved') AS lastResolution,
        EXISTS (SELECT 1 FROM support_ticket_events e
          WHERE e.ticket_id = t.id AND e.type = 'status_changed' AND e.actor_side = 'requester'
            AND e.from_value = 'resolved' AND e.to_value = 'in_progress') AS reopened,
        (SELECT COUNT(DISTINCT e.resolution_cycle) FROM support_ticket_events e
          WHERE e.ticket_id = t.id AND (e.type = 'resolution_breached' OR
            (e.type = 'status_changed' AND e.to_value = 'resolved' AND e.created_at > e.resolve_due))) AS missedCycles
      FROM scoped t LEFT JOIN courses c ON c.id = t.course_id AND c.tenant_id IS t.tenant_id
        LEFT JOIN users u ON u.id = t.assignee_id LEFT JOIN support_ticket_ratings r ON r.ticket_id = t.id
    )
    SELECT course_id AS course, courseName, assignee_id AS handler, handlerName, category_id AS category, channel,
      ROUND((julianday(@now) - julianday(created_at)) * 86400000) AS age,
      status IN ${open} AS active, CAST(strftime('%s', created_at) AS INTEGER) * 1000 AS opened,
      ROUND((julianday(first_responded_at) - julianday(created_at)) * 1440, 3) AS firstMinutes,
      ROUND((julianday(COALESCE(lastResolution, resolved_at)) - julianday(created_at)) * 1440, 3) AS closeMinutes,
      CASE WHEN first_responded_at IS NOT NULL THEN first_responded_at <= first_response_due
        WHEN COALESCE(resolved_at, @now) > first_response_due THEN 0 END AS firstMet,
      CASE WHEN resolution_window_minutes IS NULL THEN 1 WHEN missedCycles > 0 THEN 0
        WHEN status IN ${open} AND resolve_due < @now THEN 0 WHEN resolved_at IS NOT NULL THEN 1 END AS resolveMet,
      COALESCE(lastResolution, resolved_at) IS NOT NULL AS resolved, reopened, score,
      COALESCE(first_responded_at, resolved_at, @now) > first_response_due AS responseBreaches,
      missedCycles + (status IN ${open} AND resolve_due IS NOT NULL AND resolve_due < @now
        AND NOT EXISTS (SELECT 1 FROM support_ticket_events e WHERE e.ticket_id = facts.id
          AND e.type = 'resolution_breached' AND e.resolution_cycle = facts.resolution_cycle)) AS resolutionBreaches
    FROM facts`).all(bindings) as Ticket[];
}

function sessionFacts(access: SupportReportAccess, filters: SupportFilters) {
  if (filters.handler || filters.priority || filters.roleTier) return { deflection: null, articles: null };
  const bindings: Record<string, unknown> = { start: filters.start, end: filters.end };
  const scope = authorizedScope(access, 'c.tenant_id', 'c.course_id', bindings, 'c.verified');
  const filter = dimensions({ category: 'c.category_id', course: 'c.course_id', tenant: 'c.tenant_id' }, filters, bindings);
  const sessions = db.prepare(`
    SELECT COUNT(*) AS total,
      COUNT(CASE WHEN s.helpful_at IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM support_tickets t WHERE t.help_session_id = s.id) THEN 1 END) AS deflected
    FROM support_help_sessions s LEFT JOIN support_help_session_context c ON c.session_id = s.id
    WHERE julianday(s.started_at) >= julianday(@start) AND julianday(s.started_at) < julianday(@end)
      AND ${scope}${filter}`).get(bindings) as { total: number; deflected: number };
  const articleFilter = dimensions({ category: 'a.category_id', course: 'c.course_id', tenant: 'c.tenant_id' }, filters, bindings);
  const articles = db.prepare(`
    SELECT a.id, a.title AS label, COUNT(*) AS votes, SUM(v.helpful) AS helpful,
      ROUND(100.0 * SUM(v.helpful) / COUNT(*), 2) AS helpfulRate
    FROM kb_article_votes v JOIN kb_articles a ON a.id = v.article_id
      JOIN support_help_sessions s ON s.id = v.help_session_id
      LEFT JOIN support_help_session_context c ON c.session_id = s.id
      LEFT JOIN support_help_vote_times vt ON vt.article_id = v.article_id AND vt.session_id = s.id
    WHERE a.audience = 'public' AND a.published = 1 AND a.deleted_at IS NULL
      AND julianday(COALESCE(vt.voted_at, s.started_at)) >= julianday(@start)
      AND julianday(COALESCE(vt.voted_at, s.started_at)) < julianday(@end)
      AND ${scope}${articleFilter}
    GROUP BY a.id ORDER BY helpfulRate, votes DESC, a.title LIMIT 10`).all(bindings) as Array<{
      id: string; label: string; votes: number; helpful: number; helpfulRate: number;
    }>;
  return { deflection: { ...sessions, rate: percent(sessions.deflected, sessions.total) }, articles };
}

function percent(numerator: number, denominator: number): number | null {
  return denominator ? Math.round(10000 * numerator / denominator) / 100 : null;
}

function percentile(values: number[], fraction: number): number | null {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const rank = (sorted.length - 1) * fraction;
  const index = Math.floor(rank);
  return Math.round(100 * (sorted[index] + (sorted[Math.ceil(rank)] - sorted[index]) * (rank - index))) / 100;
}

function durations(tickets: Ticket[], field: 'firstMinutes' | 'closeMinutes') {
  const values = tickets.flatMap(ticket => ticket[field] === null ? [] : [ticket[field]]);
  return { median: percentile(values, 0.5), p90: percentile(values, 0.9), count: values.length };
}

function slowest(tickets: Ticket[], field: 'course' | 'handler') {
  const groups = new Map<string, { label: string; times: number[] }>();
  for (const ticket of tickets) {
    const id = ticket[field];
    const label = field === 'course' ? ticket.courseName : ticket.handlerName;
    if (!id || !label || ticket.closeMinutes === null) continue;
    const group = groups.get(id) ?? { label, times: [] };
    group.times.push(ticket.closeMinutes);
    groups.set(id, group);
  }
  return [...groups].map(([id, group]) => ({
    id, label: group.label, count: group.times.length, medianMinutes: percentile(group.times, 0.5)!,
  })).sort((a, b) => b.medianMinutes - a.medianMinutes || a.label.localeCompare(b.label)).slice(0, 10);
}

export function supportReport(access: SupportReportAccess, filters: SupportFilters, now = new Date()) {
  const tickets = ticketFacts(access, filters, now.toISOString());
  const eligible = tickets.filter(t => t.firstMet === 0 || t.resolveMet === 0 || (t.firstMet === 1 && t.resolveMet === 1));
  const rated = tickets.filter(t => t.score !== null);
  const backlog = { underOneDay: 0, oneToThreeDays: 0, overThreeDays: 0 };
  const byDay = new Map<string, { date: string; category: string; channel: string; count: number }>();
  const byCategory = new Map<string, number>();
  const weekEnd = Date.parse(filters.to);
  const latestMonday = weekEnd - ((new Date(weekEnd).getUTCDay() + 6) % 7) * dayMs;
  const firstMonday = latestMonday - 77 * dayMs;
  const weekly = Array.from({ length: 12 }, (_, i) => ({
    week: supportReportDay(firstMonday + i * 7 * dayMs), count: 0,
  }));
  for (const ticket of tickets) {
    if (ticket.active) {
      if (ticket.age < dayMs) backlog.underOneDay++;
      else if (ticket.age <= 3 * dayMs) backlog.oneToThreeDays++;
      else backlog.overThreeDays++;
    }
    const date = supportReportDay(ticket.opened);
    const week = Math.floor((Date.parse(date) - firstMonday) / (7 * dayMs));
    if (week >= 0 && week < weekly.length) weekly[week].count++;
    const key = JSON.stringify([date, ticket.category, ticket.channel]);
    const series = byDay.get(key) ?? { date, category: ticket.category, channel: ticket.channel, count: 0 };
    series.count++;
    byDay.set(key, series);
    byCategory.set(ticket.category, (byCategory.get(ticket.category) ?? 0) + 1);
  }
  const sessions = sessionFacts(access, filters);
  return {
    from: filters.from, to: filters.to, total: tickets.length,
    firstResponse: durations(tickets, 'firstMinutes'), timeToClose: durations(tickets, 'closeMinutes'),
    slaCompliance: percent(eligible.filter(t => t.firstMet === 1 && t.resolveMet === 1).length, eligible.length),
    csat: percent(rated.filter(t => t.score! >= 4).length, rated.length),
    reopenRate: percent(tickets.filter(t => t.reopened).length, tickets.filter(t => t.resolved).length),
    responseBreaches: tickets.reduce((n, t) => n + t.responseBreaches, 0),
    resolutionBreaches: tickets.reduce((n, t) => n + t.resolutionBreaches, 0),
    backlog, ...sessions, weekly, daily: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)),
    byCategory: [...byCategory].map(([category, count]) => ({ category, count })),
    courses: slowest(tickets, 'course'), handlers: slowest(tickets, 'handler'),
  };
}

export function supportSearchMisses(access: SupportReportAccess, filters: SupportFilters) {
  if (filters.handler || filters.priority || filters.roleTier) return null;
  const bindings: Record<string, unknown> = { from: filters.from, to: filters.to };
  const scope = authorizedScope(access, "NULLIF(m.tenant_id, '')", "NULLIF(m.course_id, '')", bindings, 'm.verified');
  const filter = dimensions({ category: 'm.category_id', course: 'm.course_id', tenant: 'm.tenant_id' }, filters, bindings);
  return db.prepare(`SELECT m.term, SUM(m.total) AS count FROM support_help_search_misses m
    WHERE m.day BETWEEN @from AND @to AND ${scope}${filter} GROUP BY m.term ORDER BY count DESC, m.term LIMIT 10`)
    .all(bindings) as Array<{ term: string; count: number }>;
}

export type SupportReport = ReturnType<typeof supportReport>;
