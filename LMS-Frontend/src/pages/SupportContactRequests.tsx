import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supportContactService, topicLabel, type ContactRequest } from '../services/supportContactService';
import { getErrorMessage } from '../utils/apiError';
import { ticketDate } from '../utils/formatSupportTicket';

const secondary = 'inline-flex min-h-11 items-center rounded-lg border border-neutral-400 px-4 font-medium text-primary-dark disabled:opacity-60';
type Filter = 'open' | 'handled' | 'all';

/** Messages from the public /contact page, for staff who work the system support queue. */
export default function SupportContactRequests() {
  const [status, setStatus] = useState<Filter>('open');
  const [rows, setRows] = useState<ContactRequest[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    setError('');
    supportContactService.list(status, abort.signal).then(setRows).catch(cause => {
      if (!abort.signal.aborted) { setRows([]); setError(getErrorMessage(cause)); }
    });
    return () => abort.abort();
  }, [status, reload]);

  async function change(row: ContactRequest, next: 'open' | 'handled') {
    setBusy(row.id);
    setError('');
    try {
      await supportContactService.setStatus(row.id, next);
      setReload(n => n + 1);
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy('');
    }
  }

  return <div className="mx-auto max-w-5xl space-y-5 text-neutral-900">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-3xl font-bold">Contact requests</h1>
      <Link to="/support/queue" className="inline-flex min-h-11 items-center font-medium text-primary-dark underline">Support queue</Link>
    </div>
    <p className="text-neutral-700">Messages sent from the public contact page by people who couldn't sign in. Reply by email, then mark them handled.</p>
    <label className="block max-w-xs font-medium">Show<select className="mt-1 min-h-11 w-full rounded-lg border border-neutral-400 bg-white px-3"
      value={status} onChange={event => setStatus(event.target.value as Filter)}>
      <option value="open">Open</option><option value="handled">Handled</option><option value="all">All</option>
    </select></label>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
    {!rows && <p role="status">Loading contact requests…</p>}
    {rows?.length === 0 && !error && <p>No {status === 'all' ? '' : status + ' '}contact requests.</p>}
    <ul className="space-y-4">
      {rows?.map(row => <li key={row.id} className="space-y-3 rounded-xl border border-neutral-200 bg-white p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">{topicLabel(row.topic)}</h2>
          <span className="text-sm text-neutral-700">{ticketDate(row.createdAt.replace(' ', 'T') + 'Z')}</span>
        </div>
        <p className="text-neutral-800">{row.name} · <a className="text-primary-dark underline" href={'mailto:' + row.email}>{row.email}</a></p>
        <p className="whitespace-pre-wrap break-words">{row.message}</p>
        <div className="flex flex-wrap items-center gap-3">
          {row.status === 'open'
            ? <button className={secondary} disabled={busy === row.id} onClick={() => void change(row, 'handled')}>Mark handled</button>
            : <>
              <span className="text-sm text-neutral-700">Handled{row.handledBy ? ' by ' + row.handledBy : ''}</span>
              <button className={secondary} disabled={busy === row.id} onClick={() => void change(row, 'open')}>Reopen</button>
            </>}
        </div>
      </li>)}
    </ul>
  </div>;
}
