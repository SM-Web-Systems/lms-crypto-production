import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { Database } from 'better-sqlite3';
import { articles, categories, seedRevisions } from './helpCenterContent.js';

export { articles, categories, seedRevisions } from './helpCenterContent.js';

const articleId = (slug: string) => `help-article-${slug}`;
export const contentHash = (title: string, body: string) => createHash('sha256').update(`${title}\n\n${body}`).digest('hex');

/** Inserts missing categories and articles. Never changes a row that exists (edited, unpublished or deleted). */
export function seedHelpCenter(db: Database) {
  const insertCategory = db.prepare(`
    INSERT INTO support_categories (id, slug, name, queue, default_priority, requires_course,
      sla_first_response_min, sla_resolve_min, subcategories) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT DO NOTHING
  `);
  const insertArticle = db.prepare(`
    INSERT INTO kb_articles (id, slug, title, body_md, category_id, keywords, published)
    SELECT ?, ?, ?, ?, id, ?, ? FROM support_categories WHERE slug = ? AND deleted_at IS NULL
    ON CONFLICT DO NOTHING
  `);
  const categorySlug = db.prepare('SELECT slug FROM support_categories WHERE id = ?');
  return db.transaction(() => {
    let newCategories = 0;
    let newArticles = 0;
    for (const [slug, name, queue, priority, requiresCourse, first, resolve, subcategories] of categories) {
      newCategories += insertCategory.run(
        `help-category-${slug}`, slug, name, queue, priority, requiresCourse, first, resolve, JSON.stringify(subcategories),
      ).changes;
    }
    for (const { category, slug, title, keywords, body, published = true } of articles) {
      // Prefer the stable seed ID when an editor has renamed the category.
      const target = categorySlug.get(`help-category-${category}`) as { slug: string } | undefined;
      newArticles += insertArticle.run(articleId(slug), slug, title, body, keywords, Number(published), target?.slug ?? category).changes;
    }
    return { newCategories, newArticles };
  }).immediate();
}

export type RefreshOutcome = 'updated' | 'current' | 'edited' | 'deleted' | 'added' | 'missing';
export interface RefreshPlanItem { slug: string; outcome: RefreshOutcome; published: boolean }

/**
 * Brings seeded articles up to the current content revision.
 * - A seeded article nobody has edited (its title and body match an earlier seed revision) gets the new title, body
 *   and keywords. Its slug, category, published flag and counters stay as they are.
 * - An article edited in the Help articles editor, or deleted, is left alone and reported.
 * - Articles new in this revision are added (unpublished drafts stay unpublished).
 * With apply false nothing is written: the result is the plan.
 */
export function refreshHelpCenter(db: Database, { apply }: { apply: boolean }) {
  const find = db.prepare('SELECT title, body_md, deleted_at, published FROM kb_articles WHERE id = ?');
  const update = db.prepare('UPDATE kb_articles SET title = ?, body_md = ?, keywords = ? WHERE id = ? AND deleted_at IS NULL');
  const plan: RefreshPlanItem[] = [];
  const run = () => {
    for (const { slug, title, body, keywords, published = true } of articles) {
      const row = find.get(articleId(slug)) as { title: string; body_md: string; deleted_at: string | null; published: number } | undefined;
      if (!row) { plan.push({ slug, outcome: 'added', published }); continue; }
      const isPublished = row.published === 1;
      if (row.deleted_at) { plan.push({ slug, outcome: 'deleted', published: isPublished }); continue; }
      const current = contentHash(row.title, row.body_md);
      if (current === contentHash(title, body)) { plan.push({ slug, outcome: 'current', published: isPublished }); continue; }
      if (!(seedRevisions[slug] ?? []).includes(current)) { plan.push({ slug, outcome: 'edited', published: isPublished }); continue; }
      if (apply) update.run(title, body, keywords, articleId(slug));
      plan.push({ slug, outcome: 'updated', published: isPublished });
    }
    const seeded = apply ? seedHelpCenter(db) : { newCategories: 0, newArticles: 0 };
    if (apply) {
      // An article whose category was deleted cannot be inserted; report it rather than claim it was added.
      for (const item of plan) if (item.outcome === 'added' && !find.get(articleId(item.slug))) item.outcome = 'missing';
    }
    return { plan, ...seeded };
  };
  return apply ? db.transaction(run).immediate() : run();
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { db, close } = await import('../config/database.js');
  try {
    if (process.argv.includes('--refresh')) {
      const apply = process.argv.includes('--apply');
      const { plan } = refreshHelpCenter(db, { apply });
      for (const { slug, outcome, published } of plan) console.info(`${outcome.padEnd(8)} ${published ? '' : '(draft) '}${slug}`);
      const count = (o: RefreshOutcome) => plan.filter(p => p.outcome === o).length;
      console.info(`${apply ? 'Applied' : 'Dry run (add --apply to write)'}: ${count('updated')} updated, ${count('added')} added, `
        + `${count('current')} already current, ${count('edited')} kept because edited, ${count('deleted')} deleted, ${count('missing')} not added`);
    } else {
      const { newCategories, newArticles } = seedHelpCenter(db);
      console.info(`Help Centre seed added ${newCategories} categories and ${newArticles} articles`);
    }
  } finally {
    close();
  }
}
