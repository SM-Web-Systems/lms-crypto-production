import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { supportService } from '../services/supportService';
import { hasCapability } from '../utils/authorization';

/** Carry the Help Centre category to the contact page so its topic is preselected. */
function withTopic(href: string, category?: string): string {
  if (!category) return href;
  try {
    const url = new URL(href);
    url.searchParams.set('topic', category);
    return url.href;
  } catch {
    return href;
  }
}

export default function SupportEntry({ category, courseId, article }: {
  category?: string; courseId?: string; article?: string;
}) {
  const { state } = useLocation();
  const { user, isLoading } = useAuth();
  const accessLogin = category === 'access-login';
  const [contact, setContact] = useState<{ signedOutUrl: string | null; accessLoginEnabled: boolean }>();
  const needsContact = !user || accessLogin;

  useEffect(() => {
    if (isLoading || !needsContact) return;
    const abort = new AbortController();
    supportService.contact(abort.signal).then(setContact).catch(() => {});
    return () => abort.abort();
  }, [isLoading, needsContact]);

  const style = 'inline-flex min-h-11 items-center rounded-lg border border-neutral-400 px-4 font-medium text-primary-dark hover:bg-neutral-50';
  if (isLoading) return null;
  if (!user) {
    return contact?.signedOutUrl ? <a className={style} href={withTopic(contact.signedOutUrl, category)}>Contact support</a>
      : <Link className={style} to="/login">Sign in for support</Link>;
  }
  if (!hasCapability(user, 'support.create')) return null;
  if (accessLogin && !contact?.accessLoginEnabled) {
    return <span className="text-neutral-700">Contact for sign-in issues is currently unavailable.</span>;
  }
  const params = new URLSearchParams();
  if (category) params.set('category', category);
  if (courseId) params.set('courseId', courseId);
  if (article) params.set('article', article);
  return <Link className={style} to={{ pathname: '/support/new', search: params.toString() }} state={state}>Contact support</Link>;
}
