import { useEffect, useState } from 'react';
import { Link, Outlet, useLocation, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { getOrStartHelpSession } from '../services/helpService';
import { homeForUser } from '../utils/authorization';

export type HelpNavigation = {
  query: string;
  setQuery: (query: string) => void;
  search: string;
  userId?: string;
};

export default function HelpLayout() {
  const { user, isLoading } = useAuth();
  const userId = user?.id;
  const { pathname, state } = useLocation();
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState(() => params.get('q')?.trim().slice(0, 200) ?? '');
  const navigationParams = new URLSearchParams(params);
  const hasLegacyQuery = navigationParams.has('q');
  navigationParams.delete('q');
  const courseId = navigationParams.get('courseId');
  const search = navigationParams.toString();

  useEffect(() => {
    if (hasLegacyQuery) setParams(search, { replace: true, state });
  }, [hasLegacyQuery, search, setParams, state]);

  useEffect(() => {
    // Keep self-service available if analytics is temporarily unavailable.
    void getOrStartHelpSession(courseId, userId).catch(() => {});
  }, [pathname, courseId, userId]);

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900">
      <a href="#help-main" className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-white focus:p-3">Skip to content</a>
      <header className="border-b border-neutral-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-2 sm:px-8">
          <Link to={{ pathname: '/help', search }} state={state} className="flex min-h-11 items-center gap-2 font-semibold text-primary-dark hover:underline">
            <img src="/logo.png" alt="" className="h-8 w-8 object-contain" />
            SM Web Systems
          </Link>
          {!isLoading && (user
            ? <Link to={homeForUser(user)} className="inline-flex min-h-11 items-center whitespace-nowrap font-medium text-primary-dark hover:underline">Go to LMS</Link>
            : <Link to="/login" className="inline-flex min-h-11 items-center whitespace-nowrap font-medium text-primary-dark hover:underline">Sign in</Link>)}
        </div>
      </header>
      <main id="help-main" tabIndex={-1}><Outlet context={{ query, setQuery, search, userId } satisfies HelpNavigation} /></main>
    </div>
  );
}
