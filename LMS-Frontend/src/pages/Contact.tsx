import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { contactTopics, supportContactService, type ContactTopic } from '../services/supportContactService';
import { getErrorMessage } from '../utils/apiError';
import { homeForUser } from '../utils/authorization';

const inputClass = 'mt-1 min-h-11 w-full rounded-lg border border-neutral-400 bg-white px-3 py-2 text-neutral-900';
const primary = 'inline-flex min-h-11 items-center rounded-lg bg-primary-dark px-4 font-medium text-white disabled:opacity-60';
const secondary = 'inline-flex min-h-11 items-center rounded-lg border border-neutral-400 px-4 font-medium text-primary-dark';

/** Public contact form for people who cannot sign in. Signed-in users are pointed to a normal ticket instead. */
export default function Contact() {
  const { user, isLoading } = useAuth();
  const [params] = useSearchParams();
  const initialTopic = contactTopics.find(topic => topic.value === params.get('topic'))?.value ?? 'access-login';
  const [topic, setTopic] = useState<ContactTopic>(initialTopic);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => { document.title = 'Contact support | SM Web Systems LMS'; }, []);
  useEffect(() => { if (sent) heading.current?.focus(); }, [sent]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    setBusy(true);
    setError('');
    try {
      await supportContactService.send({
        name: value('name'), email: value('email'), topic, message: value('message'), website: value('website'),
      });
      setSent(true);
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900">
      <header className="border-b border-neutral-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-2 sm:px-8">
          <Link to="/help" className="flex min-h-11 items-center gap-2 font-semibold text-primary-dark hover:underline">
            <img src="/logo.png" alt="" className="h-8 w-8 object-contain" />
            SM Web Systems
          </Link>
          {!isLoading && (user
            ? <Link to={homeForUser(user)} className="inline-flex min-h-11 items-center font-medium text-primary-dark hover:underline">Go to LMS</Link>
            : <Link to="/login" className="inline-flex min-h-11 items-center font-medium text-primary-dark hover:underline">Sign in</Link>)}
        </div>
      </header>
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:px-8">
        <h1 ref={heading} tabIndex={-1} className="text-3xl font-bold">{sent ? 'Message sent' : 'Contact support'}</h1>
        {sent ? <section className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5">
          <p>Thanks. Our support team has your message and will reply to the email address you gave, usually within one business day.</p>
          <div className="flex flex-wrap gap-3">
            <Link className={secondary} to="/help">Browse the Help Centre</Link>
            <Link className={secondary} to="/login">Sign in</Link>
          </div>
        </section> : <>
          {user && <p className="rounded-lg bg-blue-50 p-3 text-blue-900">
            You're signed in, so you can <Link className="font-medium underline" to="/support/new">open a support ticket</Link> and follow it in the LMS.
          </p>}
          <p className="text-neutral-700">
            Can't sign in, or need help before you have an account? Send us a message and we'll reply by email.
            Many answers are already in the <Link className="font-medium text-primary-dark underline" to="/help">Help Centre</Link>.
          </p>
          {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
          <form className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5" onSubmit={submit}>
            <label className="block font-medium">Your name<input className={inputClass} name="name" required maxLength={100} autoComplete="name" /></label>
            <label className="block font-medium">Email address<input className={inputClass} name="email" type="email" required maxLength={254} autoComplete="email" /></label>
            <label className="block font-medium">What do you need help with?<select className={inputClass} value={topic} onChange={event => setTopic(event.target.value as ContactTopic)}>
              {contactTopics.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select></label>
            <label className="block font-medium">Message<textarea className={inputClass} name="message" required minLength={10} maxLength={4000} rows={6} /></label>
            <p className="text-sm text-neutral-700">Never send passwords, recovery phrases or one-time codes.</p>
            {/* Spam trap: hidden from people and screen readers. */}
            <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
              <label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label>
            </div>
            <button className={primary} disabled={busy}>{busy ? 'Sending…' : 'Send message'}</button>
          </form>
        </>}
      </main>
    </div>
  );
}
