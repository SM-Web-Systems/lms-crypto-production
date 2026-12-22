import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { db } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { ErrorCodes, type AuthRequest } from '../types/index.js';
import { supportActor } from '../services/supportAccessService.js';
import { bindSupportHelpSession, recordSupportHelpSearch } from '../services/supportHelpTelemetry.js';
import { renderMarkdownToSafeHtml } from '../utils/markdownProcessor.js';

type Category = {
  id: string;
  slug: string;
  name: string;
  queue: 'course' | 'system' | 'billing';
  default_priority: 'low' | 'normal' | 'high' | 'urgent';
  requires_course: number;
  subcategories: string;
  sla_first_response_min: number;
  sla_resolve_min: number | null;
};
type Article = {
  id: string;
  slug: string;
  title: string;
  category_id: string;
  category_slug: string;
  body_md: string;
  keywords: string;
  audience: 'public' | 'staff';
  published: number;
  helpful_yes: number;
  helpful_no: number;
  views: number;
};

const articles = `FROM kb_articles a JOIN support_categories c ON c.id = a.category_id
  WHERE a.deleted_at IS NULL AND c.deleted_at IS NULL`;
const publicArticles = `${articles} AND a.published = 1 AND a.audience = 'public'`;
const categoryColumns = 'id, slug, name, queue, default_priority, requires_course, subcategories, sla_first_response_min, sla_resolve_min';

function invalid(message: string): never {
  throw new AppError(message, 400, ErrorCodes.VALIDATION_ERROR);
}

function missing(resource: string): never {
  throw new AppError(`${resource} not found`, 404, ErrorCodes.NOT_FOUND);
}

function conflict(message: string): never {
  throw new AppError(message, 409, 'CONFLICT');
}

function requiredText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    return invalid(`${field} must contain between 1 and ${max} characters`);
  }
  return value.trim();
}

function slug(value: unknown): string {
  const text = requiredText(value, 'Slug', 120);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text)) invalid('Slug must use lowercase letters, numbers and hyphens');
  return text;
}

function boolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') return invalid(`${field} must be true or false`);
  return value;
}

function option<T extends string>(value: unknown, field: string, options: readonly T[]): T {
  const selected = options.find(choice => choice === value);
  return selected ?? invalid(`${field} must be one of ${options.join(', ')}`);
}

function minutes(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    return invalid(`${field} must be a positive whole number of business minutes`);
  }
  return value;
}

function body(req: Request): Record<string, unknown> {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return invalid('Provide a JSON object');
  return req.body;
}

function publicCategory(row: Category) {
  return {
    id: row.id, slug: row.slug, name: row.name, requiresCourse: Boolean(row.requires_course),
    subcategories: JSON.parse(row.subcategories) as string[],
  };
}

function adminCategory(row: Category) {
  return {
    ...publicCategory(row), queue: row.queue, defaultPriority: row.default_priority,
    slaFirstResponseMin: row.sla_first_response_min, slaResolveMin: row.sla_resolve_min,
  };
}

function articleSummary(row: Pick<Article, 'id' | 'slug' | 'title' | 'category_id' | 'category_slug'>) {
  return { id: row.id, slug: row.slug, title: row.title, categoryId: row.category_id, categorySlug: row.category_slug };
}

function adminArticle(row: Article) {
  const voteCount = row.helpful_yes + row.helpful_no;
  const helpfulRate = voteCount ? row.helpful_yes / voteCount : null;
  return {
    ...articleSummary(row), bodyMd: row.body_md, keywords: row.keywords, audience: row.audience,
    published: Boolean(row.published), views: row.views, helpfulYes: row.helpful_yes, helpfulNo: row.helpful_no,
    voteCount, helpfulRate, needsReview: voteCount >= 20 && row.helpful_yes * 2 < voteCount,
  };
}

function categoryRows(): Category[] {
  return db.prepare(`SELECT ${categoryColumns} FROM support_categories WHERE deleted_at IS NULL ORDER BY name, slug`).all() as Category[];
}

function findCategory(id: string): Category {
  return db.prepare(`SELECT ${categoryColumns} FROM support_categories WHERE id = ? AND deleted_at IS NULL`).get(id) as Category
    ?? missing('Category');
}

function findArticle(id: string): Article {
  return db.prepare(`SELECT a.*, c.slug AS category_slug ${articles} AND a.id = ?`).get(id) as Article
    ?? missing('Article');
}

function reply(res: Response, data: unknown, status = 200) {
  res.status(status).json({ success: true, data });
}

export function listCategories(_req: Request, res: Response): void {
  reply(res, categoryRows().map(publicCategory));
}

const searchFillerWords = new Set(['the', 'and', 'for', 'with', 'how', 'can', 'does', 'did', 'are', 'was', 'not', 'you', 'its', 'but', 'why', 'what', 'when', 'my', 'me', 'to', 'of', 'in', 'on', 'is', 'it', 'an', 'do']);

function matchingPublicArticles({ q = '', category = '', limit }: Record<string, unknown>) {
  if (typeof q !== 'string' || q.length > 200 || typeof category !== 'string' || category.length > 120) {
    return invalid('Invalid search or category filter');
  }
  if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100)) {
    return invalid('Limit must be between 1 and 100');
  }
  const term = q.trim();
  // Match on any word, ignoring apostrophes (can't = cant, won't = wont) and filler words,
  // and rank articles by how many words they match, title first.
  const fold = (value: string) => value.toLowerCase().replace(/['\u2019\u2018`]/g, '');
  const split = [...new Set(fold(term).split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 1 && !searchFillerWords.has(word)))].slice(0, 8);
  // A query made only of symbols or filler words still searches for the literal text.
  const words = split.length || !term ? split : [fold(term)];
  const params: Record<string, string | number> = { category, term, limit: limit ?? -1 };
  const like = (column: string, index: number) =>
    `(CASE WHEN replace(replace(replace(lower(${column}), '''', ''), char(8217), ''), char(8216), '') LIKE @w${index} ESCAPE '\\' THEN 1 ELSE 0 END)`;
  const scores = words.map((word, index) => {
    params['w' + index] = '%' + word.replace(/[\\%_]/g, '\\$&') + '%';
    return `(3 * ${like('a.title', index)} + 2 * ${like('a.keywords', index)} + ${like('a.body_md', index)})`;
  });
  const score = scores.length ? scores.join(' + ') : '0';
  const rows = db.prepare(`
    SELECT a.id, a.slug, a.title, a.category_id, c.slug AS category_slug, (${score}) AS match_score
    ${publicArticles}
    AND (@category = '' OR c.slug = @category)
    AND (@term = '' OR (${score}) > 0)
    ORDER BY (a.title = @term COLLATE NOCASE) DESC, match_score DESC, a.title COLLATE NOCASE, a.slug
    LIMIT @limit
  `).all(params) as Article[];
  return rows.map(articleSummary);
}

export function listArticles(req: Request, res: Response): void {
  const { q, category, limit } = req.query;
  const numericLimit = typeof limit === 'string' && /^(?:[1-9][0-9]?|100)$/.test(limit) ? Number(limit) : limit;
  reply(res, matchingPublicArticles({ q, category, limit: numericLimit }));
}

export function searchArticles(req: Request, res: Response): void {
  if (!req.is('application/json')) return invalid('Provide a JSON object');
  const input = body(req);
  const results = matchingPublicArticles(input);
  const sessionId = typeof input.helpSessionId === 'string' && input.helpSessionId.length <= 36 ? input.helpSessionId : undefined;
  recordSupportHelpSearch(sessionId, typeof input.category === 'string' ? input.category : '',
    typeof input.q === 'string' ? input.q : '', results.length === 0);
  reply(res, results);
}

export function bindSession(req: AuthRequest, res: Response): void {
  const input = body(req);
  const courseId = input.courseId == null ? null : requiredText(input.courseId, 'Course ID', 120);
  if (!req.user || !bindSupportHelpSession(String(req.params.id), supportActor(req.user.userId), courseId)) {
    throw new AppError('Help session scope is unavailable', 403, ErrorCodes.FORBIDDEN);
  }
  res.sendStatus(204);
}

export function getArticle(req: Request, res: Response): void {
  const row = db.prepare(`SELECT a.*, c.slug AS category_slug ${publicArticles} AND a.slug = ?`).get(req.params.slug) as Article | undefined;
  if (!row) return missing('Article');
  const bodyHtml = renderMarkdownToSafeHtml(row.body_md);
  if (req.method === 'GET') db.prepare('UPDATE kb_articles SET views = views + 1 WHERE id = ?').run(row.id);
  reply(res, { ...articleSummary(row), bodyHtml });
}

export function startSession(_req: Request, res: Response): void {
  const id = randomUUID();
  const session = db.prepare('INSERT INTO support_help_sessions (id) VALUES (?) RETURNING id, started_at AS startedAt').get(id);
  reply(res, session, 201);
}

export function vote(req: Request, res: Response): void {
  const input = body(req);
  const sessionId = requiredText(input.helpSessionId, 'Help session ID', 36);
  const helpful = boolean(input.helpful, 'Helpful');
  const recordedVote = db.transaction(() => {
    const article = db.prepare(`SELECT a.id ${publicArticles} AND a.slug = ?`).get(req.params.slug) as { id: string } | undefined;
    if (!article) return missing('Article');
    if (!db.prepare('SELECT 1 FROM support_help_sessions WHERE id = ?').get(sessionId)) return missing('Help session');
    const inserted = db.prepare(`
      INSERT INTO kb_article_votes (article_id, help_session_id, helpful) VALUES (?, ?, ?)
      ON CONFLICT (article_id, help_session_id) DO NOTHING
    `).run(article.id, sessionId, Number(helpful));
    if (!inserted.changes) {
      const previous = db.prepare('SELECT helpful FROM kb_article_votes WHERE article_id = ? AND help_session_id = ?')
        .get(article.id, sessionId) as { helpful: number };
      return Boolean(previous.helpful);
    }
    db.prepare(`INSERT INTO support_help_vote_times (article_id, session_id, voted_at) VALUES (?, ?, ?)`)
      .run(article.id, sessionId, new Date().toISOString());
    db.prepare('UPDATE kb_articles SET helpful_yes = helpful_yes + ?, helpful_no = helpful_no + ? WHERE id = ?')
      .run(Number(helpful), Number(!helpful), article.id);
    if (helpful) {
      db.prepare("UPDATE support_help_sessions SET helpful_at = datetime('now') WHERE id = ? AND helpful_at IS NULL").run(sessionId);
    }
    return helpful;
  }).immediate();
  reply(res, { helpful: recordedVote });
}

export function listAdminCategories(_req: Request, res: Response): void {
  reply(res, categoryRows().map(adminCategory));
}

export function saveCategory(req: Request, res: Response): void {
  const input = body(req);
  const id = req.params.id ?? randomUUID();
  const categorySlug = slug(input.slug);
  const name = requiredText(input.name, 'Name', 160);
  const queue = option(input.queue, 'Queue', ['course', 'system', 'billing'] as const);
  const priority = option(input.defaultPriority, 'Default priority', ['low', 'normal', 'high', 'urgent'] as const);
  const requiresCourse = boolean(input.requiresCourse, 'Requires course');
  if (requiresCourse !== (queue === 'course')) invalid('Course queues must require a course');
  if (!Array.isArray(input.subcategories) || input.subcategories.length > 30) return invalid('Provide up to 30 subcategories');
  const subcategories = input.subcategories.map(value => requiredText(value, 'Subcategory', 120));
  const first = minutes(input.slaFirstResponseMin, 'First response SLA');
  const resolve = input.slaResolveMin === null ? null : minutes(input.slaResolveMin, 'Resolution SLA');

  const saved = db.transaction(() => {
    if (req.params.id) findCategory(id);
    if (db.prepare('SELECT 1 FROM support_categories WHERE slug = ? AND id <> ?').get(categorySlug, id)) {
      return conflict('A category already uses that slug');
    }
    db.prepare(`
      INSERT INTO support_categories (${categoryColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET slug=excluded.slug, name=excluded.name, queue=excluded.queue,
        default_priority=excluded.default_priority, requires_course=excluded.requires_course, subcategories=excluded.subcategories,
        sla_first_response_min=excluded.sla_first_response_min, sla_resolve_min=excluded.sla_resolve_min
    `).run(id, categorySlug, name, queue, priority, Number(requiresCourse), JSON.stringify(subcategories), first, resolve);
    return adminCategory(findCategory(id));
  }).immediate();
  reply(res, saved, req.params.id ? 200 : 201);
}

export function deleteCategory(req: Request, res: Response): void {
  db.transaction(() => {
    findCategory(req.params.id);
    if (db.prepare('SELECT 1 FROM kb_articles WHERE category_id = ? AND deleted_at IS NULL').get(req.params.id)) {
      return conflict('Move or delete articles in this category before deleting it');
    }
    db.prepare("UPDATE support_categories SET deleted_at = datetime('now') WHERE id = ?").run(req.params.id);
  }).immediate();
  res.status(204).end();
}

export function listAdminArticles(_req: Request, res: Response): void {
  const rows = db.prepare(`SELECT a.*, c.slug AS category_slug ${articles} ORDER BY a.title COLLATE NOCASE, a.slug`).all() as Article[];
  reply(res, rows.map(adminArticle));
}

export function getAdminArticle(req: Request, res: Response): void {
  reply(res, adminArticle(findArticle(req.params.id)));
}

export function saveArticle(req: Request, res: Response): void {
  const changes = body(req);
  const id = req.params.id ?? randomUUID();
  const saved = db.transaction(() => {
    const previous = req.params.id ? adminArticle(findArticle(id)) : { published: false, audience: 'public', keywords: '' };
    const input = { ...previous, ...changes } as Record<string, unknown>;
    const articleSlug = slug(input.slug);
    const title = requiredText(input.title, 'Title', 200);
    const bodyMd = requiredText(input.bodyMd, 'Article body', 50_000);
    const categoryId = requiredText(input.categoryId, 'Category ID', 120);
    const audience = option(input.audience, 'Audience', ['public', 'staff'] as const);
    const published = boolean(input.published, 'Published');
    if (typeof input.keywords !== 'string' || input.keywords.length > 1000) return invalid('Keywords must contain at most 1000 characters');
    findCategory(categoryId);
    if (db.prepare('SELECT 1 FROM kb_articles WHERE slug = ? AND id <> ?').get(articleSlug, id)) {
      return conflict('An article already uses that slug');
    }
    db.prepare(`
      INSERT INTO kb_articles (id, slug, title, body_md, category_id, keywords, audience, published)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET slug=excluded.slug, title=excluded.title, body_md=excluded.body_md,
        category_id=excluded.category_id, keywords=excluded.keywords, audience=excluded.audience, published=excluded.published
    `).run(id, articleSlug, title, bodyMd, categoryId, input.keywords.trim(), audience, Number(published));
    return adminArticle(findArticle(id));
  }).immediate();
  reply(res, saved, req.params.id ? 200 : 201);
}

export function deleteArticle(req: Request, res: Response): void {
  const deleted = db.prepare("UPDATE kb_articles SET deleted_at = datetime('now') WHERE id = ? AND deleted_at IS NULL").run(req.params.id);
  if (!deleted.changes) return missing('Article');
  res.status(204).end();
}
