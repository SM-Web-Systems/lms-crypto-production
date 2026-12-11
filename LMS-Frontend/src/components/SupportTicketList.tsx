import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supportService, type TicketFilters, type TicketSummary, type TicketView } from '../services/supportService';
import { getErrorMessage } from '../utils/apiError';

const emptyFilters: TicketFilters = {};
const buttonClass = 'min-h-11 rounded-lg border border-neutral-400 px-4 font-medium text-primary-dark';
export const ticketLabel = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, ' ');
export const ticketDate = (value: string) => new Date(value).toLocaleString();

export default function SupportTicketList({ view, filters = emptyFilters }: { view: TicketView; filters?: TicketFilters }) {
  const [rows, setRows] = useState<TicketSummary[]>();
  const [cursors, setCursors] = useState<number[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const cursor = cursors[cursors.length - 1];

  useEffect(() => {
    const abort = new AbortController();
    setRows(undefined);
    setError('');
    supportService.list(view, { ...filters, before: cursor }, abort.signal).then(page => {
      if (abort.signal.aborted) return;
      setRows(page.tickets);
      setNext(page.nextBefore);
    }).catch(cause => {
      if (!abort.signal.aborted) setError(getErrorMessage(cause));
    });
    return () => abort.abort();
  }, [view, filters, cursor, retry]);

  if (error) return <div className="space-y-3">
    <p role="alert" className="text-red-800">{error}</p>
    <button type="button" className={buttonClass} onClick={() => setRetry(n => n + 1)}>Retry loading tickets</button>
  </div>;
  if (!rows) return <p role="status">Loading tickets…</p>;
  const path = view === 'staff' ? '/support/queue/' : '/support/tickets/';
  return (
    <section aria-label={view === 'staff' ? 'Queue tickets' : 'Your tickets'} className="space-y-4">
      {rows.length === 0 ? <p>No tickets to show.</p> : <ul className="divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 bg-white">
        {rows.map(ticket => <li key={ticket.id}>
          <Link to={path + encodeURIComponent(ticket.id)} className="block p-4 hover:bg-neutral-50">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="break-words font-semibold text-primary-dark">#{ticket.number} · {ticket.subject}</span>
              <span className="rounded-full bg-neutral-100 px-3 py-1 font-medium text-neutral-800">{ticketLabel(ticket.status)}</span>
            </div>
            <p className="mt-1 text-neutral-700">
              {view === 'staff' ? ticketLabel(ticket.queue) + ' · ' : ''}{ticketLabel(ticket.priority)} priority · Updated {ticketDate(ticket.updatedAt)}
            </p>
          </Link>
        </li>)}
      </ul>}
      {(cursors.length > 0 || next !== null) && <div className="flex flex-wrap gap-3">
        {cursors.length > 0 && <button type="button" className={buttonClass} onClick={() => setCursors(current => current.slice(0, -1))}>Newer tickets</button>}
        {next !== null && <button type="button" className={buttonClass} onClick={() => setCursors(current => [...current, next])}>Older tickets</button>}
      </div>}
    </section>
  );
}
