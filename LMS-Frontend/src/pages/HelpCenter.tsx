import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useOutletContext } from 'react-router-dom';
import { ArrowRight, BookOpen, CreditCard, FileCheck, HeartHandshake, KeyRound, Search, Settings, UserRound } from 'lucide-react';
import { getOrStartHelpSession, helpService, type HelpArticleSummary, type HelpCategory } from '../services/helpService';
import { getErrorMessage } from '../utils/apiError';
import type { HelpNavigation } from '../components/HelpLayout';
import SupportEntry from '../components/SupportEntry';
import { useAuth } from '../context/useAuth';

const categoryIcons = {
  'account-profile': UserRound,
  'access-login': KeyRound,
  'billing-payments': CreditCard,
  'course-content': BookOpen,
  'feedback-other': HeartHandshake,
  'grades-submissions': FileCheck,
  'technical-error': Settings,
};

export default function HelpCenter() {
  const { query, setQuery, search } = useOutletContext<HelpNavigation>();
  const { user } = useAuth();
  const { state } = useLocation();
  const params = new URLSearchParams(search);
  const category = params.get('category') ?? '';
  const courseId = params.get('courseId');
  const [categories, setCategories] = useState<HelpCategory[]>([]);
  const [articles, setArticles] = useState<HelpArticleSummary[] | null>(null);
  const [categoryError, setCategoryError] = useState('');
  const [searchError, setSearchError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setCategoryError('');
    helpService.listCategories(controller.signal).then(setCategories).catch(error => {
      if (!controller.signal.aborted) setCategoryError(getErrorMessage(error));
    });
    return () => controller.abort();
  }, [retry]);

  useEffect(() => {
    const controller = new AbortController();
    setArticles(null);
    setSearchError('');
    async function searchArticles() {
      let helpSessionId = await getOrStartHelpSession(courseId, user?.id).catch(() => undefined);
      if (helpSessionId && user && !controller.signal.aborted) {
        helpSessionId = await helpService.bindSession(helpSessionId, courseId, controller.signal)
          .then(() => helpSessionId, () => undefined);
      }
      if (controller.signal.aborted) return;
      const articles = await helpService.listArticles({ q: query, category, helpSessionId }, controller.signal);
      if (!controller.signal.aborted) setArticles(articles);
    }
    void searchArticles().catch(error => {
      if (!controller.signal.aborted) setSearchError(getErrorMessage(error));
    });
    return () => controller.abort();
  }, [query, category, courseId, retry, user]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQuery(String(new FormData(event.currentTarget).get('q') ?? '').trim());
  }

  function categoryLink(slug?: string) {
    const next = new URLSearchParams(search);
    if (slug) next.set('category', slug);
    else next.delete('category');
    return { pathname: '/help', search: next.toString() };
  }

  const categoryName = categories.find(item => item.slug === category)?.name;

  return (
    <>
      <div className="bg-primary-dark text-white">
        <div className="mx-auto max-w-6xl px-4 py-10 sm:px-8 sm:py-14">
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Help Centre</h1>
          <form role="search" onSubmit={submitSearch} className="mt-5 max-w-2xl">
            <label htmlFor="help-search" className="mb-2 block font-medium">Search help articles</label>
            <div className="flex flex-wrap gap-2 sm:flex-nowrap">
              <input id="help-search" name="q" type="search" maxLength={200} defaultValue={query}
                className="min-h-11 min-w-0 flex-1 rounded-lg border border-white bg-white px-4 text-neutral-900" />
              <button className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-white px-4 font-semibold hover:bg-white/10">
                <Search size={18} aria-hidden="true" /> Search
              </button>
            </div>
          </form>
        </div>
      </div>
      <div className="mx-auto max-w-6xl space-y-9 px-4 py-8 sm:px-8">
        <section aria-labelledby="help-topics">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 id="help-topics" className="text-xl font-semibold">Browse by topic</h2>
            {category && <Link to={categoryLink()} state={state} className="inline-flex min-h-11 items-center text-primary-dark underline">Clear topic filter</Link>}
          </div>
          {categoryError && <p role="alert" className="text-red-700">{categoryError}</p>}
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {categories.map(item => {
              const Icon = categoryIcons[item.slug as keyof typeof categoryIcons] ?? BookOpen;
              const active = category === item.slug;
              return (
                <li key={item.id}>
                  <Link to={categoryLink(item.slug)} state={state} aria-current={active ? 'true' : undefined}
                    className={`flex min-h-14 items-center gap-3 rounded-lg border px-3 py-2 font-medium hover:border-primary-dark ${active ? 'border-primary-dark bg-neutral-100' : 'border-neutral-200 bg-white'}`}>
                    <Icon size={20} aria-hidden="true" className="shrink-0 text-primary-dark" />
                    {item.name}
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
        <section aria-labelledby="help-results">
          <h2 id="help-results" className="text-xl font-semibold">{query ? 'Search results' : categoryName ?? 'All articles'}</h2>
          {searchError && <p role="alert" className="mt-3 text-red-700">{searchError}</p>}
          {(categoryError || searchError) && <button className="mt-2 min-h-11 text-primary-dark underline" onClick={() => setRetry(value => value + 1)}>Retry loading</button>}
          {!articles && !searchError && <p role="status" className="mt-3">Loading articles…</p>}
          {articles && <p role="status" className="mt-2 text-neutral-700">{articles.length ? `${articles.length} ${articles.length === 1 ? 'article' : 'articles'}` : 'No articles match. Try a different search or topic.'}</p>}
          {articles && articles.length > 0 && (
            <ul className="mt-4 divide-y divide-neutral-200 rounded-lg border border-neutral-200 bg-white">
              {articles.map(article => (
                <li key={article.id}>
                  <Link to={{ pathname: `/help/articles/${article.slug}`, search }} state={state}
                    className="flex min-h-12 items-center justify-between gap-3 px-4 py-2 font-medium text-primary-dark hover:underline">
                    {article.title}<ArrowRight size={18} aria-hidden="true" className="shrink-0" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-6">
            <SupportEntry category={category || undefined} courseId={courseId ?? undefined} />
          </div>
        </section>
      </div>
    </>
  );
}
