import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { courseService } from '../services/courseService';
import { getOrStartHelpSession, helpService, type HelpArticleSummary, type HelpCategory } from '../services/helpService';
import { supportService } from '../services/supportService';
import { lastApiErrorId } from '../services/api';
import { getErrorMessage } from '../utils/apiError';
import type { Course } from '../types/course';

const inputClass = 'mt-1 min-h-11 w-full rounded-lg border border-neutral-400 bg-white px-3 py-2 text-neutral-900';
const primary = 'inline-flex min-h-11 items-center rounded-lg bg-primary-dark px-4 font-medium text-white disabled:opacity-60';
const secondary = 'inline-flex min-h-11 items-center rounded-lg border border-neutral-400 px-4 font-medium text-primary-dark';
type Step = 'category' | 'articles' | 'details' | 'helped';

export default function SupportNew() {
  const [params] = useSearchParams();
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>('category');
  const [categories, setCategories] = useState<HelpCategory[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [categoryId, setCategoryId] = useState('');
  const [subcategory, setSubcategory] = useState('');
  const [courseId, setCourseId] = useState(params.get('courseId') ?? '');
  const [articles, setArticles] = useState<HelpArticleSummary[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [coursesError, setCoursesError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const initialized = useRef(false);
  const preferredCategory = params.get('category');
  const entryArticle = params.get('article');
  const category = categories.find(item => item.id === categoryId);

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError('');
    void Promise.all([
      helpService.listCategories(abort.signal),
      supportService.contact(abort.signal).catch(() => ({ accessLoginEnabled: false })),
    ]).then(([rows, contact]) => {
      if (abort.signal.aborted) return;
      const available = rows.filter(item => item.slug !== 'access-login' || contact.accessLoginEnabled);
      setCategories(available);
      if (!initialized.current) {
        const match = available.find(item => item.slug === preferredCategory || item.id === preferredCategory);
        setCategoryId(match?.id ?? '');
        initialized.current = true;
      }
    }).catch(cause => {
      if (!abort.signal.aborted) setError(getErrorMessage(cause));
    }).finally(() => {
      if (!abort.signal.aborted) setLoading(false);
    });
    return () => abort.abort();
  }, [preferredCategory, retry]);

  useEffect(() => {
    if (!category?.requiresCourse) return;
    let active = true;
    setCoursesError('');
    void courseService.getAll().then(rows => {
      if (active) setCourses(rows);
    }).catch(cause => {
      if (active) setCoursesError(getErrorMessage(cause));
    });
    return () => { active = false; };
  }, [category?.requiresCourse, retry]);

  useEffect(() => {
    if (step !== 'category') heading.current?.focus();
  }, [step]);

  async function suggest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!category || !subcategory || busy) return;
    setBusy(true);
    setError('');
    try {
      const session = await getOrStartHelpSession(courseId || null, user?.id).catch(() => undefined);
      const helpSessionId = session && await helpService.bindSession(session, courseId || null)
        .then(() => session, () => undefined);
      const search = { category: category.slug, limit: 3, helpSessionId };
      const matches = await helpService.listArticles({ ...search, q: subcategory });
      setArticles(matches.length ? matches : await helpService.listArticles(search));
      setStep('articles');
    } catch (cause) {
      setError(getErrorMessage(cause));
      setArticles([]);
      setStep('articles');
    } finally {
      setBusy(false);
    }
  }

  async function solved(article: HelpArticleSummary) {
    setBusy(true);
    setError('');
    try {
      const session = await getOrStartHelpSession(courseId || null, user?.id);
      const recorded = await helpService.vote(article.slug, true, session);
      if (recorded.helpful) setStep('helped');
      else setError('This article was already marked unhelpful for this visit. You can continue to a ticket.');
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!category || busy) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    const context: Record<string, string> = {};
    for (const field of ['lessonOrQuiz', 'submissionReference', 'transactionReference', 'amount', 'transactionDate', 'emailUsed', 'pagePath']) {
      const entry = value(field);
      if (entry) context[field] = field === 'pagePath' ? entry.split(/[?#]/, 1)[0] : entry;
    }
    if (category.slug === 'technical-error') {
      const browser = navigator.userAgent.match(/(Edg|Firefox|Chrome|Version)\/([0-9]+)/)?.slice(1).join(' ');
      if (browser) context.browser = browser;
    }
    setBusy(true);
    setError('');
    try {
      if (category.slug === 'technical-error') {
        const errorId = await lastApiErrorId();
        if (errorId) context.errorId = errorId;
      }
      const helpSessionId = await getOrStartHelpSession(courseId || null, user?.id).catch(() => undefined);
      const file = form.get('attachment');
      const ticket = await supportService.create({
        categoryId, subcategory, subject: value('subject'), body: value('body'),
        courseId: courseId || undefined, paymentId: value('paymentId') || undefined, helpSessionId, context,
      }, file instanceof File && file.size ? file : undefined);
      navigate('/support/tickets/' + encodeURIComponent(ticket.id));
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const source = (location.state as { pagePath?: string } | null)?.pagePath;
  const safeSource = typeof source === 'string' && /^\/(?!\/)/.test(source) ? source.split(/[?#]/, 1)[0] : '';
  return (
    <div className="mx-auto max-w-3xl space-y-5 text-neutral-900">
      <Link className="inline-flex min-h-11 items-center font-medium text-primary-dark underline" to="/support/tickets">My tickets</Link>
      <h1 ref={heading} tabIndex={-1} className="text-3xl font-bold">
        {step === 'helped' ? 'Thanks for your feedback' : step === 'articles' ? 'Try these help articles' : 'Request support'}
      </h1>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
      {loading && <p role="status">Loading support topics…</p>}
      {step === 'category' && !loading && !categories.length && !error && <p>No support topics are available.</p>}
      {step === 'category' && error && !categories.length && <button className={secondary} onClick={() => setRetry(n => n + 1)}>Retry</button>}
      {step === 'category' && categories.length > 0 &&
        <form className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5" onSubmit={suggest}>
          <label className="block font-medium">Category<select className={inputClass} required value={categoryId} onChange={event => {
            setCategoryId(event.target.value); setSubcategory(''); setCourseId(params.get('courseId') ?? '');
          }}><option value="">Choose a category</option>{categories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          {category && <label className="block font-medium">Issue<select className={inputClass} required value={subcategory} onChange={event => setSubcategory(event.target.value)}>
            <option value="">Choose an issue</option>{category.subcategories.map(item => <option key={item}>{item}</option>)}
          </select></label>}
          {category?.requiresCourse && <label className="block font-medium">Course<select className={inputClass} required value={courseId} onChange={event => setCourseId(event.target.value)}>
            <option value="">Choose a course</option>
            {courseId && !courses.some(course => course.id === courseId) && <option value={courseId}>Course from Help Centre</option>}
            {courses.map(course => <option key={course.id} value={course.id}>{course.title}</option>)}
          </select></label>}
          {category?.requiresCourse && coursesError && <p role="alert" className="text-red-800">{coursesError} <button type="button" className="underline" onClick={() => setRetry(n => n + 1)}>Retry courses</button></p>}
          <button className={primary} disabled={busy}>{busy ? 'Finding help…' : 'Find relevant help'}</button>
        </form>}
      {step === 'articles' && <section className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5">
        {articles.length === 0 && <p>No suggested articles are available for this issue.</p>}
        {articles.map(article => <div key={article.id} className="flex flex-wrap items-center gap-3 border-b border-neutral-200 pb-3">
          <a className="flex-1 font-medium text-primary-dark underline" href={'/help/articles/' + encodeURIComponent(article.slug)}
            target="_blank" rel="noreferrer">{article.title}<span className="sr-only"> (opens in a new tab)</span></a>
          <button className={secondary} type="button" disabled={busy} onClick={() => void solved(article)} aria-label={'This helped: ' + article.title}>This helped</button>
        </div>)}
        <div className="flex flex-wrap gap-3">
          <button className={secondary} type="button" onClick={() => { setStep('category'); setError(''); }}>Back</button>
          <button className={primary} type="button" disabled={busy} onClick={() => { setStep('details'); setError(''); }}>Continue to ticket</button>
        </div>
      </section>}
      {step === 'details' && category && <form className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5" onSubmit={submit}>
        <p className="text-neutral-700">{category.name} · {subcategory}</p>
        <label className="block font-medium">Subject<input className={inputClass} name="subject" required maxLength={160} /></label>
        <label className="block font-medium">Describe the issue<textarea className={inputClass} name="body" required maxLength={10000} rows={5} /></label>
        {category.slug === 'course-content' && <label className="block font-medium">Lesson or quiz (optional)<input className={inputClass} name="lessonOrQuiz" maxLength={120} /></label>}
        {category.slug === 'grades-submissions' && <label className="block font-medium">Submission reference (optional)<input className={inputClass} name="submissionReference" maxLength={120} /></label>}
        {category.slug === 'access-login' && <label className="block font-medium">Email used to sign in (optional)<input className={inputClass} name="emailUsed" type="email" maxLength={254} /></label>}
        {category.slug === 'technical-error' && <label className="block font-medium">Page path (optional)<input className={inputClass} name="pagePath" defaultValue={safeSource} maxLength={500} placeholder="/student/course" /></label>}
        {category.slug === 'billing-payments' && <fieldset className="space-y-3">
          <legend className="font-semibold">Payment details (optional)</legend>
          <label className="block">Payment ID<input className={inputClass} name="paymentId" maxLength={200} /></label>
          <label className="block">Transaction reference<input className={inputClass} name="transactionReference" maxLength={120} /></label>
          <label className="block">Amount<input className={inputClass} name="amount" inputMode="decimal" maxLength={40} /></label>
          <label className="block">Date<input className={inputClass} name="transactionDate" type="date" /></label>
        </fieldset>}
        <label className="block font-medium">Attachment (optional)<input className={inputClass} name="attachment" type="file" accept="image/png,image/jpeg,application/pdf" /></label>
        <p className="text-neutral-700">PNG, JPG, or PDF up to 5 MB.</p>
        <div className="flex flex-wrap gap-3">
          <button className={secondary} type="button" onClick={() => { setStep('articles'); setError(''); }}>Back to articles</button>
          <button className={primary} disabled={busy}>{busy ? 'Submitting…' : 'Submit ticket'}</button>
        </div>
      </form>}
      {step === 'helped' && <Link className={secondary} to={entryArticle ? '/help/articles/' + encodeURIComponent(entryArticle) : '/help'}>Return to the Help Centre</Link>}
    </div>
  );
}
