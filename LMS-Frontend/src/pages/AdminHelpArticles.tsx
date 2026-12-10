import { useEffect, useRef, useState, type FormEvent } from 'react';
import { helpService, type AdminHelpArticle, type HelpArticleInput, type HelpCategory } from '../services/helpService';
import { getErrorMessage } from '../utils/apiError';

const emptyArticle: HelpArticleInput = {
  title: '', slug: '', categoryId: '', bodyMd: '', keywords: '', audience: 'public', published: false,
};
const fieldClass = 'mt-1 w-full rounded-lg border border-neutral-400 bg-white px-3 py-2';
const buttonClass = 'min-h-11 rounded-lg border border-neutral-400 px-4 font-medium hover:bg-neutral-100 disabled:opacity-60';
const primaryButtonClass = 'min-h-11 rounded-lg bg-primary-dark px-4 font-semibold text-white hover:bg-primary-medium disabled:opacity-60';
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
type Editing = { id?: string; values: HelpArticleInput };

export default function AdminHelpArticles() {
  const [articles, setArticles] = useState<AdminHelpArticle[]>([]);
  const [categories, setCategories] = useState<HelpCategory[]>([]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [reviewOnly, setReviewOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  const editorTitle = useRef<HTMLHeadingElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);

  useEffect(() => {
    if (focusRequest) editorTitle.current?.focus();
  }, [focusRequest]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    Promise.all([helpService.listAdminArticles(controller.signal), helpService.listCategories(controller.signal)])
      .then(([nextArticles, nextCategories]) => {
        setArticles(nextArticles);
        setCategories(nextCategories);
      })
      .catch(cause => { if (!controller.signal.aborted) setLoadError(getErrorMessage(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [retry]);

  function openEditor(article?: AdminHelpArticle, focus = true) {
    if (focus) setFocusRequest(request => request + 1);
    setError('');
    setStatus('');
    setConfirmDelete(false);
    if (article) {
      const { title, slug, categoryId, bodyMd, keywords, audience, published } = article;
      setEditing({ id: article.id, values: { title, slug, categoryId, bodyMd, keywords, audience, published } });
    } else {
      setEditing({ values: { ...emptyArticle, categoryId: categories[0]?.id ?? '' } });
    }
  }

  function change<K extends keyof HelpArticleInput>(key: K, value: HelpArticleInput[K]) {
    setEditing(current => current && { ...current, values: { ...current.values, [key]: value } });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    setSaving(true);
    setError('');
    setStatus('');
    try {
      const saved = editing.id
        ? await helpService.updateArticle(editing.id, editing.values)
        : await helpService.createArticle(editing.values);
      setArticles(current => [...current.filter(article => article.id !== saved.id), saved]
        .sort((a, b) => a.title.localeCompare(b.title) || a.slug.localeCompare(b.slug)));
      openEditor(saved, false);
      setStatus('Article saved.');
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!editing?.id) return;
    const id = editing.id;
    setSaving(true);
    setError('');
    setStatus('');
    try {
      await helpService.deleteArticle(id);
      setArticles(current => current.filter(article => article.id !== id));
      setEditing(null);
      setConfirmDelete(false);
      setStatus('Article deleted.');
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  const visible = articles.filter(article => !reviewOnly || article.needsReview);
  const values = editing?.values;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-bold tracking-tight text-neutral-900">Help articles</h1>
        <button type="button" className={primaryButtonClass} disabled={loading || Boolean(loadError) || !categories.length || saving}
          onClick={() => openEditor()}>New article</button>
      </div>
      {loading && <p role="status">Loading help articles…</p>}
      {loadError && (
        <div className="space-y-2">
          <p role="alert" className="text-red-700">{loadError}</p>
          <button type="button" className={buttonClass} onClick={() => setRetry(value => value + 1)}>Retry loading</button>
        </div>
      )}
      {status && <p role="status" className="text-green-800">{status}</p>}
      {!loading && !loadError && (
        <div className="grid items-start gap-5 xl:grid-cols-2">
          <section aria-label="Article list" className="rounded-xl border border-neutral-200 bg-white">
            <label className="flex min-h-11 cursor-pointer items-center gap-2 px-4 py-2 font-medium">
              <input type="checkbox" checked={reviewOnly} onChange={event => setReviewOnly(event.target.checked)} />
              Needs review
            </label>
            {!visible.length && (
              <p className="border-t border-neutral-200 px-4 py-3 text-neutral-600">
                {reviewOnly ? 'No articles need review.' : 'No articles yet.'}
              </p>
            )}
            <ul className="divide-y divide-neutral-200 border-t border-neutral-200">
              {visible.map(article => (
                <li key={article.id}>
                  <button type="button" disabled={saving} aria-pressed={editing?.id === article.id}
                    onClick={() => openEditor(article)}
                    className="block min-h-14 w-full break-words px-4 py-3 text-left hover:bg-neutral-50 aria-pressed:bg-neutral-100">
                    <span className="block font-semibold text-primary-dark">{article.title}</span>
                    <span className="block text-sm text-neutral-700">
                      {article.published ? 'Published' : 'Draft'} · {article.views} {article.views === 1 ? 'view' : 'views'}
                      {' · '}{article.helpfulRate === null ? 'No votes yet' : `${percent.format(article.helpfulRate)} helpful (${article.voteCount} votes)`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          {values && (
            <section aria-labelledby="help-editor-title" className="rounded-xl border border-neutral-200 bg-white p-4 sm:p-6">
              <h2 id="help-editor-title" ref={editorTitle} tabIndex={-1} className="text-xl font-semibold">{editing?.id ? 'Edit article' : 'New article'}</h2>
              <form onSubmit={event => void save(event)} className="mt-4">
                <fieldset disabled={saving || confirmDelete} className="space-y-4">
                  <label className="block font-medium">Title
                    <input required maxLength={200} className={fieldClass} value={values.title} onChange={event => change('title', event.target.value)} />
                  </label>
                  <label className="block font-medium">Slug
                    <input required maxLength={120} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" className={fieldClass}
                      value={values.slug} onChange={event => change('slug', event.target.value)} aria-describedby="slug-format" />
                  </label>
                  <p id="slug-format" className="text-sm text-neutral-700">Use lowercase letters, numbers and single hyphens.</p>
                  <label className="block font-medium">Category
                    <select required className={fieldClass} value={values.categoryId} onChange={event => change('categoryId', event.target.value)}>
                      <option value="" disabled>Select a category</option>
                      {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
                    </select>
                  </label>
                  <label className="block font-medium">Article body (Markdown)
                    <textarea required maxLength={50000} rows={10} className={fieldClass} value={values.bodyMd}
                      onChange={event => change('bodyMd', event.target.value)} />
                  </label>
                  <label className="block font-medium">Search keywords
                    <input maxLength={1000} className={fieldClass} value={values.keywords} onChange={event => change('keywords', event.target.value)} />
                  </label>
                  <label className="block font-medium">Audience
                    <select className={fieldClass} value={values.audience} onChange={event => change('audience', event.target.value === 'staff' ? 'staff' : 'public')}>
                      <option value="public">Public</option>
                      <option value="staff">Help Centre editors</option>
                    </select>
                  </label>
                  <label className="flex min-h-11 items-center gap-2 font-medium">
                    <input type="checkbox" checked={values.published} onChange={event => change('published', event.target.checked)} />
                    Published
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button className={primaryButtonClass}>Save article</button>
                    {editing?.id && <button type="button" className={buttonClass} onClick={() => setConfirmDelete(true)}>Delete article</button>}
                  </div>
                </fieldset>
              </form>
              {confirmDelete && (
                <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3">
                  <p className="font-medium">Delete this article?</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" className={buttonClass} disabled={saving} onClick={() => void remove()}>Confirm delete</button>
                    <button type="button" className={buttonClass} disabled={saving} onClick={() => setConfirmDelete(false)}>Cancel</button>
                  </div>
                </div>
              )}
              {saving && <p role="status" className="mt-3">Saving changes…</p>}
              {error && <p role="alert" className="mt-3 text-red-700">{error}</p>}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
