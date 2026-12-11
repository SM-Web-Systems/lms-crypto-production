import { useEffect, useState } from 'react';
import { Link, useLocation, useOutletContext, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { getOrStartHelpSession, helpService, type HelpArticleDetail } from '../services/helpService';
import { getErrorMessage } from '../utils/apiError';
import SupportEntry from '../components/SupportEntry';
import DOMPurify from '../utils/purify';
import type { HelpNavigation } from '../components/HelpLayout';

export default function HelpArticle() {
  const { slug = '' } = useParams();
  return <ArticleView key={slug} slug={slug} />;
}

function ArticleView({ slug }: { slug: string }) {
  const { search, userId } = useOutletContext<HelpNavigation>();
  const { state } = useLocation();
  const [article, setArticle] = useState<HelpArticleDetail | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [vote, setVote] = useState<boolean | null>(null);
  const [voting, setVoting] = useState(false);
  const [voteError, setVoteError] = useState('');
  const back = { pathname: '/help', search };

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    helpService.getArticle(slug, controller.signal).then(setArticle).catch(cause => {
      if (!controller.signal.aborted) setError(getErrorMessage(cause));
    });
    return () => controller.abort();
  }, [slug, retry]);

  async function sendVote(helpful: boolean) {
    setVoting(true);
    setVoteError('');
    try {
      const sessionId = await getOrStartHelpSession(new URLSearchParams(search).get('courseId'), userId);
      const result = await helpService.vote(slug, helpful, sessionId);
      setVote(result.helpful);
    } catch (cause) {
      setVoteError(getErrorMessage(cause));
    } finally {
      setVoting(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-7 sm:px-8 sm:py-10">
      <Link to={back} state={state} className="inline-flex min-h-11 items-center gap-2 font-medium text-primary-dark hover:underline">
        <ArrowLeft size={18} aria-hidden="true" /> Help Centre
      </Link>
      {!article && !error && <p role="status" className="mt-4">Loading article…</p>}
      {error && (
        <div className="mt-4">
          <p role="alert" className="text-red-700">{error}</p>
          <button className="mt-2 min-h-11 text-primary-dark underline" onClick={() => setRetry(value => value + 1)}>Retry loading</button>
        </div>
      )}
      {article && (
        <>
          <article className="mt-4 rounded-xl border border-neutral-200 bg-white p-5 sm:p-8">
            <h1 className="mb-6 break-words text-3xl font-bold tracking-tight">{article.title}</h1>
            <div className="lms-markdown-content break-words" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(article.bodyHtml) }} />
          </article>
          <section aria-labelledby="article-feedback" className="mt-6 rounded-xl border border-neutral-200 bg-white p-5 sm:p-8">
            <h2 id="article-feedback" className="text-lg font-semibold">Did this help?</h2>
            {vote === null && (
              <div className="mt-3 flex gap-2">
                {([true, false] as const).map(answer => (
                  <button key={String(answer)} type="button" disabled={voting} onClick={() => void sendVote(answer)}
                    className="min-h-11 rounded-lg border border-neutral-400 px-5 font-medium hover:bg-neutral-50 disabled:opacity-60">
                    {answer ? 'Yes' : 'No'}
                  </button>
                ))}
              </div>
            )}
            {voting && <p role="status" className="mt-3">Saving feedback…</p>}
            {voteError && <p role="alert" className="mt-3 text-red-700">{voteError}</p>}
            {vote !== null && <p role="status" className="mt-3">Thanks for your feedback.</p>}
            {vote === false && (
              <div className="mt-4">
                <SupportEntry category={article.categorySlug} article={slug} courseId={new URLSearchParams(search).get('courseId') ?? undefined} />
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
