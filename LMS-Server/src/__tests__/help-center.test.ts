import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { db } from '../config/database.js';
import { validateDatabase } from '../config/databaseBootstrap.js';
import { helpCenterSchema } from '../config/helpCenterSchema.js';
import { generateToken } from '../config/jwt.js';
import { articles, refreshHelpCenter, seedHelpCenter, seedRevisions } from '../scripts/seedHelpCenter.js';
import logger from '../utils/logger.js';

const api = '/api/v1/help';
const articleSlug = 'cannot-sign-in';
const articleUrl = `${api}/articles/${articleSlug}`;
const searchUrl = `${api}/articles/search`;
const adminArticles = `${api}/admin/articles`;
const adminCategories = `${api}/admin/categories`;
const categoryId = 'help-category-access-login';
const articleId = 'help-article-cannot-sign-in';

function actor(roleId: string): string {
  const id = `test-${roleId}`;
  const email = `${id}@example.invalid`;
  db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES (?, 'Test admin', ?, 'unused', 'admin')").run(id, email);
  db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(id);
  db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(id, roleId);
  return generateToken({ userId: id, email, role: 'admin' });
}

function helpSession() {
  return request(app).post(`${api}/sessions`).expect(201);
}

beforeEach(() => {
  expect(seedHelpCenter(db)).toEqual({ newCategories: 7, newArticles: 37 });
});

describe('Help Centre schema and seed', () => {
  it('upgrades a pre-Help Centre schema to the same definitions as a fresh database', () => {
    const schema = readFileSync(new URL('../../database/schema.sql', import.meta.url), 'utf8');
    const boundary = schema.lastIndexOf('-- Help Centre categories, articles, sessions and per-session votes.');
    expect(boundary).toBeGreaterThan(0);
    const upgrade = new Database(':memory:');
    try {
      upgrade.exec(schema.slice(0, boundary));
      upgrade.exec("INSERT INTO users (id, name, email, password_hash) VALUES ('existing', 'Existing', 'existing@example.invalid', 'unused')");
      const definitions = `SELECT type, name, sql FROM sqlite_master
        WHERE tbl_name IN ('support_categories', 'kb_articles', 'support_help_sessions', 'kb_article_votes')
        ORDER BY type, name`;
      expect(upgrade.prepare(definitions).all()).toEqual([]);
      expect(() => validateDatabase(upgrade)).not.toThrow();
      upgrade.exec(helpCenterSchema);
      expect(seedHelpCenter(upgrade)).toEqual({ newCategories: 7, newArticles: 37 });
      upgrade.exec(helpCenterSchema);
      expect(seedHelpCenter(upgrade)).toEqual({ newCategories: 0, newArticles: 0 });
      const normalized = (database: Database.Database) =>
        (database.prepare(definitions).all() as Array<{ type: string; name: string; sql: string | null }>)
          .map(row => ({ ...row, sql: row.sql?.replace(/\r\n/g, '\n') ?? null }));
      expect(normalized(upgrade)).toEqual(normalized(db));
      expect(() => validateDatabase(upgrade)).not.toThrow();
      expect(upgrade.prepare("SELECT name FROM users WHERE id = 'existing'").get()).toEqual({ name: 'Existing' });
      expect(upgrade.pragma('foreign_key_check')).toEqual([]);
    } finally {
      upgrade.close();
    }
  });

  it('keeps edits, unpublished state, and deletions across seed retries', () => {
    db.prepare("UPDATE support_categories SET slug = 'new-access', name = 'Edited' WHERE id = ?").run(categoryId);
    db.prepare("UPDATE kb_articles SET slug = 'updated-login', title = 'Updated login', published = 0 WHERE id = ?").run(articleId);
    db.prepare("UPDATE kb_articles SET deleted_at = '2026-12-10 12:00:00' WHERE slug = 'reset-password'").run();
    expect(seedHelpCenter(db)).toEqual({ newCategories: 0, newArticles: 0 });
    expect(db.prepare('SELECT slug, name FROM support_categories WHERE id = ?').get(categoryId)).toEqual({ slug: 'new-access', name: 'Edited' });
    expect(db.prepare('SELECT slug, title, published FROM kb_articles WHERE id = ?').get(articleId)).toEqual({ slug: 'updated-login', title: 'Updated login', published: 0 });
    expect(db.prepare("SELECT deleted_at FROM kb_articles WHERE slug = 'reset-password'").get()).toEqual({ deleted_at: '2026-12-10 12:00:00' });
  });
});

describe('Help Centre content refresh', () => {
  const v1 = JSON.parse(readFileSync(new URL('./fixtures/help-center-seed-v1.json', import.meta.url), 'utf8')) as string[][];
  const restoreV1 = () => {
    const update = db.prepare('UPDATE kb_articles SET title = ?, body_md = ?, keywords = ? WHERE id = ?');
    for (const [, slug, title, keywords, body] of v1) update.run(title, body, keywords, `help-article-${slug}`);
    db.prepare("DELETE FROM kb_articles WHERE id NOT IN (" + v1.map(() => '?').join(',') + ")").run(...v1.map(a => `help-article-${a[1]}`));
  };

  it('knows every revision 1 article and keeps the published drafts list explicit', () => {
    expect(v1).toHaveLength(30);
    for (const [, slug] of v1) expect(seedRevisions[slug]).toHaveLength(1);
    expect(articles.filter(a => a.published === false).map(a => a.slug).sort()).toEqual(['github-course-import', 'paid-course-video']);
    expect(new Set(articles.map(a => a.slug)).size).toBe(articles.length);
  });

  it('dry run writes nothing; apply rewrites unedited articles, keeps edited, deleted and unpublished ones, adds new', () => {
    restoreV1();
    db.prepare("UPDATE kb_articles SET body_md = 'Edited by staff' WHERE slug = 'refund'").run();
    db.prepare("UPDATE kb_articles SET deleted_at = '2026-12-10 12:00:00' WHERE slug = 'page-error'").run();
    db.prepare("UPDATE kb_articles SET published = 0 WHERE slug = 'file-upload'").run();
    const before = db.prepare('SELECT id, title, body_md, published FROM kb_articles ORDER BY id').all();
    const dry = refreshHelpCenter(db, { apply: false });
    expect(db.prepare('SELECT id, title, body_md, published FROM kb_articles ORDER BY id').all()).toEqual(before);
    const outcome = (plan: typeof dry.plan, slug: string) => plan.find(p => p.slug === slug)?.outcome;
    expect(outcome(dry.plan, 'refund')).toBe('edited');
    expect(outcome(dry.plan, 'page-error')).toBe('deleted');
    expect(outcome(dry.plan, 'file-upload')).toBe('updated');
    expect(outcome(dry.plan, 'support-screenshot')).toBe('current');
    expect(outcome(dry.plan, 'offline-learning')).toBe('added');

    const applied = refreshHelpCenter(db, { apply: true });
    expect(applied.plan).toEqual(dry.plan);
    expect(applied.newArticles).toBe(7);
    const row = (slug: string) => db.prepare('SELECT title, body_md, published FROM kb_articles WHERE slug = ?').get(slug) as { title: string; body_md: string; published: number };
    const upload = articles.find(a => a.slug === 'file-upload')!;
    expect(row('file-upload')).toEqual({ title: upload.title, body_md: upload.body, published: 0 });
    expect(row('refund').body_md).toBe('Edited by staff');
    expect(row('paid-course-video').published).toBe(0);
    expect(row('signing-out').published).toBe(1);
    expect(refreshHelpCenter(db, { apply: true }).plan.filter(p => p.outcome === 'updated' || p.outcome === 'added')).toEqual([]);
  });
});

describe('Public Help Centre', () => {
  it('returns seven categories and ranks each of the 30 matching titles first', async () => {
    const categories = await request(app).get(`${api}/categories`).expect(200);
    expect(categories.body.data).toHaveLength(7);
    expect(categories.body.data.find((item: { slug: string }) => item.slug === 'course-content')).toMatchObject({ requiresCourse: true });
    expect(categories.body.data[0]).not.toHaveProperty('queue');
    const all = await request(app).get(`${api}/articles`).expect(200);
    expect(all.body.data).toHaveLength(35);
    for (const article of all.body.data) {
      const result = await request(app).get(`${api}/articles`).query({ q: article.title, limit: 1 }).expect(200);
      expect(result.body.data).toEqual([article]);
    }
  });

  it('searches body and keywords with literal LIKE characters, category scope and a limit', async () => {
    const keyword = await request(app).get(`${api}/articles`).query({ q: 'callback', category: 'access-login', limit: 1 }).expect(200);
    expect(keyword.body.data.map((item: { slug: string }) => item.slug)).toEqual(['ammawallet-sso']);
    const body = await request(app).get(`${api}/articles`).query({ q: 'Lower the playback quality' }).expect(200);
    expect(body.body.data.map((item: { slug: string }) => item.slug)).toEqual(['video-buffering']);
    await request(app).get(`${api}/articles`).query({ q: '%' }).expect(200, { success: true, data: [] });
    await request(app).get(`${api}/articles`).query({ limit: 101 }).expect(400);
  });

  it('finds natural phrases by any word, ignoring apostrophes, and ranks title matches first', async () => {
    const slugs = async (q: string) => (await request(app).post(searchUrl).send({ q }).expect(200))
      .body.data.map((item: { slug: string }) => item.slug);
    for (const q of ["video won't play", 'video play', 'wont play', 'Video won\u2019t play']) {
      expect((await slugs(q))[0]).toBe('video-buffering');
    }
    expect(await slugs("cant sign in")).toContain('cannot-sign-in');
    expect(await slugs("can't sign in")).toContain('cannot-sign-in');
    expect(await slugs('zzzqqq xxxyyy')).toEqual([]);
  });

  it('uses the same ranking, filters and literal search for JSON body and legacy GET requests', async () => {
    for (const input of [
      {},
      { q: "I can't sign in" },
      { q: 'callback', category: 'access-login', limit: 1 },
      { q: 'Lower the playback quality' },
      { q: '%' },
    ]) {
      const legacy = await request(app).get(`${api}/articles`).query(input).expect(200);
      await request(app).post(searchUrl).send(input).expect(200, legacy.body).expect('Cache-Control', 'no-store');
    }
    await request(app).get(`${api}/articles`).query({ limit: '01' }).expect(400);
    await request(app).post(searchUrl).query({ q: 'ignored' }).send({ q: '%' })
      .expect(200, { success: true, data: [] });
  });

  it('validates search bodies without including search terms in responses or logs', async () => {
    for (const input of [{ q: [] }, { q: 'a'.repeat(201) }, { category: null }, { limit: '1' }, { limit: 101 }, []]) {
      await request(app).post(searchUrl).send(input).expect(400);
    }

    const marker = 'private-search-marker@example.invalid';
    const info = vi.spyOn(logger, 'info');
    const unexpected = vi.spyOn(logger, 'error');
    try {
      await request(app).post(searchUrl).send({ q: marker }).expect(200);
      const malformed = await request(app).post(searchUrl).set('Content-Type', 'application/json')
        .send(`{"q":"${marker}"`).expect(400);
      expect(malformed.body.error.message).toBe('Provide a valid JSON object');
      expect(info).toHaveBeenCalledWith(expect.objectContaining({
        method: 'POST', path: expect.stringMatching(/^(?:\/api\/v1\/help)?\/articles\/search$/),
      }), expect.any(String));
      expect(JSON.stringify(info.mock.calls)).not.toContain(marker);
      expect(unexpected).not.toHaveBeenCalled();
    } finally {
      info.mockRestore();
      unexpected.mockRestore();
    }
  });

  it('returns rendered, sanitized HTML and excludes unpublished, staff-only and deleted articles', async () => {
    db.prepare('UPDATE kb_articles SET body_md = ? WHERE id = ?')
      .run('**LMS steps**\n\n<img src="/logo.png" onclick="ignored()">\n\n<script type="text/plain">ignored</script>', articleId);
    db.exec(`UPDATE kb_articles SET published = 0 WHERE slug = 'reset-password';
      UPDATE kb_articles SET audience = 'staff' WHERE slug = 'ammawallet-sso';
      UPDATE kb_articles SET deleted_at = '2026-12-10 12:00:00' WHERE slug = 'too-many-attempts';`);
    const detail = await request(app).get(articleUrl).expect(200).expect('Cache-Control', 'no-store');
    expect(detail.body.data.bodyHtml).toContain('<strong>LMS steps</strong>');
    expect(detail.body.data.bodyHtml).not.toMatch(/<script|onclick=/);
    expect(detail.body.data).not.toHaveProperty('bodyMd');
    const list = await request(app).get(`${api}/articles`).query({ category: 'access-login' }).expect(200);
    expect(list.body.data).toHaveLength(5);
    await request(app).post(searchUrl).send({ category: 'access-login' }).expect(200, list.body);
    const session = await helpSession();
    for (const slug of ['reset-password', 'ammawallet-sso', 'too-many-attempts']) {
      await request(app).get(`${api}/articles/${slug}`).expect(404);
      await request(app).post(`${api}/articles/${slug}/vote`).send({ helpful: true, helpSessionId: session.body.data.id }).expect(404);
    }
  });

  it('records views and idempotent votes separately from a session outcome', async () => {
    const first = (await helpSession()).body.data;
    const second = (await helpSession()).body.data;
    expect(first.id).toMatch(/^[a-f0-9-]{36}$/);
    expect(second.id).not.toBe(first.id);
    expect(first.startedAt).toBeTruthy();
    await request(app).get(articleUrl).expect(200);
    await request(app).head(articleUrl).expect(200);
    const post = (helpSessionId: string, helpful: boolean) =>
      request(app).post(`${articleUrl}/vote`).send({ helpSessionId, helpful });
    await post(first.id, true).expect(200, { success: true, data: { helpful: true } });
    await post(first.id, false).expect(200, { success: true, data: { helpful: true } });
    await post(second.id, false).expect(200, { success: true, data: { helpful: false } });
    await post('missing', true).expect(404);
    expect(db.prepare('SELECT views, helpful_yes, helpful_no FROM kb_articles WHERE id = ?').get(articleId))
      .toEqual({ views: 1, helpful_yes: 1, helpful_no: 1 });
    const outcome = db.prepare('SELECT helpful_at FROM support_help_sessions WHERE id = ?');
    expect(outcome.get(first.id)).toEqual({ helpful_at: expect.any(String) });
    expect(outcome.get(second.id)).toEqual({ helpful_at: null });
  });
});

describe('Help Centre administration', () => {
  it('denies unauthenticated users and plain admins, and allows the two privileged tiers', async () => {
    const plain = actor('role_admin');
    await request(app).get(adminArticles).expect(401);
    await request(app).get(adminArticles).auth(plain, { type: 'bearer' }).expect(403);
    await request(app).post(adminArticles).auth(plain, { type: 'bearer' }).send({}).expect(403);
    await request(app).patch(`${adminArticles}/${articleId}`).auth(plain, { type: 'bearer' }).send({ published: false }).expect(403);
    await request(app).delete(`${adminArticles}/${articleId}`).auth(plain, { type: 'bearer' }).expect(403);
    await request(app).get(adminCategories).auth(plain, { type: 'bearer' }).expect(403);
    for (const role of ['role_admin2', 'role_super_admin']) {
      await request(app).get(adminArticles).auth(actor(role), { type: 'bearer' }).expect(200);
    }
  });

  it('creates, validates, edits, publishes, unpublishes and deletes an article', async () => {
    const token = actor('role_admin2');
    const input = { slug: 'new-help', title: 'New help', categoryId, bodyMd: 'Start here.', keywords: 'new' };
    const create = await request(app).post(adminArticles).auth(token, { type: 'bearer' }).send(input).expect(201);
    const url = `${adminArticles}/${create.body.data.id}`;
    const publicUrl = `${api}/articles/new-help`;
    expect(create.body.data).toMatchObject({ published: false, helpfulRate: null, needsReview: false });
    await request(app).post(adminArticles).auth(token, { type: 'bearer' }).send(input).expect(409);
    await request(app).get(publicUrl).expect(404);
    await request(app).patch(url).auth(token, { type: 'bearer' }).send({ published: 'yes' }).expect(400);
    await request(app).patch(url).auth(token, { type: 'bearer' }).send({ title: 'Updated help', published: true, views: 100 }).expect(200);
    expect((await request(app).get(publicUrl).expect(200)).body.data.title).toBe('Updated help');
    expect((await request(app).get(url).auth(token, { type: 'bearer' }).expect(200)).body.data.views).toBe(1);
    await request(app).patch(url).auth(token, { type: 'bearer' }).send({ published: false }).expect(200);
    await request(app).get(publicUrl).expect(404);
    await request(app).delete(url).auth(token, { type: 'bearer' }).expect(204);
    await request(app).get(url).auth(token, { type: 'bearer' }).expect(404);
  });

  it('shows the review threshold and prevents removing a category in use', async () => {
    const token = actor('role_admin2');
    const article = () => request(app).get(`${adminArticles}/${articleId}`).auth(token, { type: 'bearer' }).expect(200);
    const counts = db.prepare('UPDATE kb_articles SET helpful_yes = ?, helpful_no = ? WHERE id = ?');
    counts.run(1, 18, articleId);
    expect((await article()).body.data.needsReview).toBe(false);
    counts.run(10, 10, articleId);
    expect((await article()).body.data.needsReview).toBe(false);
    counts.run(9, 11, articleId);
    expect((await article()).body.data).toMatchObject({ voteCount: 20, helpfulRate: 0.45, needsReview: true });

    await request(app).delete(`${adminCategories}/${categoryId}`).auth(token, { type: 'bearer' }).expect(409);
    const payload = { slug: 'extra', name: 'Extra', requiresCourse: false, subcategories: ['A'], queue: 'system',
      defaultPriority: 'normal', slaFirstResponseMin: 240, slaResolveMin: null };
    const created = await request(app).post(adminCategories).auth(token, { type: 'bearer' }).send(payload).expect(201);
    const categoryUrl = `${adminCategories}/${created.body.data.id}`;
    const updated = await request(app).put(categoryUrl).auth(token, { type: 'bearer' }).send({ ...payload, name: 'Updated' }).expect(200);
    expect(updated.body.data).toMatchObject({ name: 'Updated', slaResolveMin: null });
    await request(app).delete(categoryUrl).auth(token, { type: 'bearer' }).expect(204);
  });
});
