import { db, queryOne } from '../config/database.js';
import { canAccessCourse } from './courseAccessService.js';
import type { SupportActor, SupportScope } from './supportAccessService.js';

type Context = { owner_id: string | null; verified: number; course_id: string | null; tenant_id: string | null };

function sessionContext(id: string) {
  return queryOne<Context>(`SELECT c.owner_id, COALESCE(c.verified, 0) AS verified, c.course_id, c.tenant_id
    FROM support_help_sessions s LEFT JOIN support_help_session_context c ON c.session_id = s.id WHERE s.id = ?`, [id]);
}

export function bindSupportHelpSession(id: string, actor: SupportActor, courseId: string | null): boolean {
  const course = courseId ? queryOne<{ tenant_id: string | null }>('SELECT tenant_id FROM courses WHERE id = ?', [courseId]) : null;
  if (courseId && (!course || !canAccessCourse(actor.id, courseId, actor.permissions))) return false;
  if (!course && actor.tenantIds.size > 1) return false;
  const tenantId = course ? course.tenant_id : ([...actor.tenantIds][0] ?? null);
  return db.transaction(() => {
    const existing = sessionContext(id);
    if (!existing || (existing.verified && (existing.owner_id !== actor.id ||
        existing.course_id !== courseId || existing.tenant_id !== tenantId))) return false;
    db.prepare(`INSERT INTO support_help_session_context (session_id, owner_id, verified, course_id, tenant_id)
      VALUES (?, ?, 1, ?, ?) ON CONFLICT(session_id) DO UPDATE SET
      owner_id = excluded.owner_id, verified = 1, course_id = excluded.course_id, tenant_id = excluded.tenant_id`)
      .run(id, actor.id, courseId, tenantId);
    return true;
  }).immediate();
}

export function claimSupportHelpSession(id: string, requesterId: string, categoryId: string, scope: SupportScope): boolean {
  const existing = sessionContext(id);
  if (!existing || (existing.verified && existing.owner_id !== requesterId)) return false;
  db.prepare(`INSERT INTO support_help_session_context (session_id, owner_id, verified, category_id, course_id, tenant_id)
    VALUES (?, ?, 1, ?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET owner_id = excluded.owner_id, verified = 1,
    category_id = COALESCE(support_help_session_context.category_id, excluded.category_id),
    course_id = excluded.course_id, tenant_id = excluded.tenant_id WHERE support_help_session_context.verified = 0`)
    .run(id, requesterId, categoryId, scope.course_id, scope.tenant_id);
  return true;
}

// Keep only phrases built from a fixed support vocabulary. A regex alone cannot distinguish names from topic words.
const topicWords = new Set(('a about access account add address admin after already amma ammawallet and answer app article assignment audio authenticate ' +
  'back badge billing browser button can cancel cannot certificate change charge checkout class close code completion connect content course dashboard ' +
  'delete deposit device dispute download duplicate email enrolled enrollment error exam expired failed feedback file find forgot forward form grade ' +
  'help how in incorrect invoice issue late lesson link load lock login lost missing mobile my new no not notification of on open page parent password ' +
  'pay payment pending permission pin play profile progress push question quiz receipt recover refund remove renew reply reset resolved retry role ' +
  'save screen search session sign slow sponsor sso status student submission submit support sync technical ticket time timeout to token transaction ' +
  'transfer turn two unable update upgrade upload user verification video view vote waiting wallet web what when where why with wrong').split(' '));

function safeTopicPhrase(search: string): string | null {
  const words = search.trim().toLowerCase().split(/\s+/);
  if (words.length > 10 || words.some(word => !topicWords.has(word))) return null;
  return words.join(' ');
}

export function recordSupportHelpSearch(
  sessionId: string | undefined,
  categorySlug: string,
  search: string,
  empty: boolean,
  now = new Date(),
): void {
  const category = categorySlug
    ? queryOne<{ id: string }>('SELECT id FROM support_categories WHERE slug = ? AND deleted_at IS NULL', [categorySlug])
    : null;
  if (categorySlug && !category) return;
  db.transaction(() => {
    const context = sessionId ? sessionContext(sessionId) : null;
    if (sessionId && context && category) {
      db.prepare(`INSERT INTO support_help_session_context (session_id, category_id) VALUES (?, ?)
        ON CONFLICT(session_id) DO UPDATE SET category_id = excluded.category_id`).run(sessionId, category.id);
    }
    const term = empty ? safeTopicPhrase(search) : null;
    if (!term) return;
    const day = new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString().slice(0, 10);
    db.prepare(`INSERT INTO support_help_search_misses (day, term, category_id, course_id, tenant_id, verified, total)
      VALUES (?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(day, term, category_id, course_id, tenant_id, verified) DO UPDATE SET total = total + 1`)
      .run(day, term, category?.id ?? '', context?.course_id ?? '', context?.tenant_id ?? '', context?.verified ?? 0);
  }).immediate();
}
