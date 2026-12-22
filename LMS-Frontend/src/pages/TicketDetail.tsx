import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ticketDate, ticketLabel } from '../utils/formatSupportTicket';
import { useAuth } from '../context/useAuth';
import { courseService } from '../services/courseService';
import { helpService, type HelpCategory } from '../services/helpService';
import { supportService, type TicketDetail as Detail, type TicketStatus, type TicketView } from '../services/supportService';
import { ApiRequestError, getErrorMessage } from '../utils/apiError';
import { canManagePlatformBilling, hasCapability } from '../utils/authorization';
import type { Course } from '../types/course';

const field = 'mt-1 min-h-11 w-full rounded-lg border border-neutral-400 bg-white px-3 py-2';
const button = 'min-h-11 rounded-lg border border-neutral-400 bg-white px-4 font-medium text-primary-dark disabled:opacity-60';
const panel = 'space-y-3 rounded-xl border border-neutral-200 bg-white p-5';

export default function TicketDetail({ view }: { view: TicketView }) {
  const { id = '' } = useParams();
  return <TicketDetailContent key={id + view} id={id} view={view} />;
}

function TicketDetailContent({ id, view }: { id: string; view: TicketView }) {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const rating = useRef<HTMLHeadingElement>(null);
  const [ticket, setTicket] = useState<Detail>();
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [actionError, setActionError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [status, setStatus] = useState<TicketStatus | ''>('');
  const [score, setScore] = useState('');
  const [assignees, setAssignees] = useState<{ id: string; name: string }[]>();
  const [categories, setCategories] = useState<HelpCategory[]>();
  const [courses, setCourses] = useState<Course[]>([]);
  const [destination, setDestination] = useState('');
  const [action, setAction] = useState<'assign' | 'move' | 'escalate' | 'dispute'>();
  const staff = view === 'staff';
  const back = staff ? '/support/queue' : '/support/tickets';
  const requestedRating = params.get('rate') === '1';

  useEffect(() => {
    const abort = new AbortController();
    setError('');
    setUnavailable(false);
    supportService.detail(id, view, abort.signal).then(value => {
      if (!abort.signal.aborted) {
        setTicket(value);
        setScore(value.rating === null ? '' : String(value.rating));
      }
    }).catch(cause => {
      if (!abort.signal.aborted) {
        setTicket(undefined);
        // The server answers 404 for a ticket that does not exist or that this account may not see; retrying cannot help.
        if (cause instanceof ApiRequestError && cause.status === 404) setUnavailable(true);
        else setError(getErrorMessage(cause));
      }
    });
    return () => abort.abort();
  }, [id, view, reload]);

  useEffect(() => {
    if (requestedRating && ticket?.actions.rate) rating.current?.focus();
  }, [requestedRating, ticket?.actions.rate]);

  async function run(work: () => Promise<unknown>, success: string, refresh = true) {
    if (busy) return;
    setBusy(true);
    setActionError('');
    setFeedback('');
    try {
      await work();
      setFeedback(success);
      if (refresh) {
        setAction(undefined);
        setStatus('');
        setReload(n => n + 1);
      }
    } catch (cause) {
      setActionError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function message(event: FormEvent<HTMLFormElement>, isNote: boolean) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const body = String(data.get('message') ?? '').trim();
    const attachment = data.get('attachment');
    const file = attachment instanceof File && attachment.size ? attachment : undefined;
    void run(async () => {
      if (isNote) await supportService.note(id, body, file);
      else await supportService.reply(id, view, body, file);
      form.reset();
    }, isNote ? 'Internal note added.' : 'Reply sent.');
  }

  async function openControl(control: 'assign' | 'move' | 'escalate' | 'dispute') {
    setAction(control);
    setActionError('');
    try {
      if (control === 'assign') setAssignees(await supportService.assignees(id));
      if (control === 'move') {
        setDestination('');
        const [topics, available] = await Promise.all([helpService.listCategories(), courseService.getAll().catch(() => [])]);
        setCategories(topics);
        setCourses(available);
      }
    } catch (cause) {
      setActionError(getErrorMessage(cause));
    }
  }

  const target = categories?.find(item => item.id === destination);
  const canMoveTo = (category: HelpCategory) => category.slug === 'billing-payments'
    ? hasCapability(user, 'support.billing_queue')
    : category.requiresCourse ? hasCapability(user, 'support.course_queue') || hasCapability(user, 'support.manage')
    : hasCapability(user, 'support.system_queue');

  return <div className="mx-auto max-w-4xl space-y-5 text-neutral-900">
    <Link to={back} className="inline-flex min-h-11 items-center font-medium text-primary-dark underline">{staff ? 'Back to support queue' : 'Back to my tickets'}</Link>
    {unavailable && <div className={panel}><p role="alert" className="text-red-800">This ticket isn't available to you.</p></div>}
    {error && <div className={panel}><p role="alert" className="text-red-800">{error}</p><button className={button} onClick={() => setReload(n => n + 1)}>Retry</button></div>}
    {!ticket && !error && !unavailable && <p role="status">Loading ticket…</p>}
    {ticket && <>
      <header className={panel}>
        <p className="font-medium text-neutral-700">Ticket #{ticket.number}</p>
        <h1 className="break-words text-3xl font-bold">{ticket.subject}</h1>
        <p>{ticketLabel(ticket.status)} · {ticketLabel(ticket.priority)} priority · {ticket.subcategory}</p>
        {staff && <dl className="grid gap-2 sm:grid-cols-2">
          <div><dt className="font-medium">Queue</dt><dd>{ticketLabel(ticket.queue)}</dd></div>
          <div><dt className="font-medium">First response due</dt><dd>{ticketDate(ticket.firstResponseDue)}</dd></div>
          {ticket.resolveDue && <div><dt className="font-medium">Resolution due</dt><dd>{ticketDate(ticket.resolveDue)}</dd></div>}
          {ticket.escalationLevel && <div><dt className="font-medium">Escalation level</dt><dd>{ticket.escalationLevel}</dd></div>}
        </dl>}
      </header>
      {feedback && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-emerald-900">{feedback}</p>}
      {actionError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{actionError}</p>}
      <section className={panel} aria-labelledby="ticket-conversation">
        <h2 id="ticket-conversation" className="text-xl font-semibold">Conversation</h2>
        {ticket.messages.length === 0 && <p>No visible messages.</p>}
        <ol className="space-y-3">{ticket.messages.map(item => <li key={item.id} className={'rounded-lg border border-neutral-200 p-3 ' + (item.internal ? 'bg-amber-50' : 'bg-neutral-50')}>
          <p className="font-semibold">{item.internal ? 'Internal note' : item.author === 'staff' ? 'Support' : 'Requester'}</p>
          <time dateTime={item.createdAt} className="text-neutral-700">{ticketDate(item.createdAt)}</time>
          <p className="mt-2 whitespace-pre-wrap break-words">{item.body}</p>
          {item.attachmentName && <button type="button" className={button} disabled={busy} onClick={() =>
            void run(() => supportService.download(id, view, item.id, item.attachmentName!), 'Attachment downloaded.', false)
          }>Download {item.attachmentName}</button>}
        </li>)}</ol>
      </section>
      {([false, true] as const).map(isNote => (isNote ? ticket.actions.note : ticket.actions.reply) && <form
        key={String(isNote)} className={panel} onSubmit={event => message(event, isNote)}>
        <label className="block font-semibold">{isNote ? 'Internal note' : 'Reply'}<textarea name="message" className={field} required maxLength={10000} rows={4} /></label>
        <label className="block">Attachment (optional)<input name="attachment" className={field} type="file" accept="image/png,image/jpeg,application/pdf" /></label>
        <button className={button} disabled={busy}>{isNote ? 'Add internal note' : 'Send reply'}</button>
      </form>)}
      {ticket.actions.rate && <form className={panel} onSubmit={event => {
        event.preventDefault(); void run(() => supportService.rate(id, Number(score)), 'Rating saved.');
      }}>
        <h2 ref={rating} tabIndex={-1} className="text-xl font-semibold">Rate your support</h2>
        <label className="block font-medium">Rating<select className={field} value={score} required onChange={event => setScore(event.target.value)}>
          <option value="">Choose a rating</option>{[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value} of 5</option>)}</select></label>
        <button className={button} disabled={busy}>Save rating</button>
      </form>}
      {!staff && ticket.actions.status.length > 0 && <section className={panel} aria-labelledby="ticket-resolution">
        <h2 id="ticket-resolution" className="text-xl font-semibold">{ticket.actions.status.includes('closed') ? 'Finished with this ticket?' : 'Has your problem been solved?'}</h2>
        <p>{ticket.actions.status.includes('closed')
          ? 'Closing the ticket ends the conversation. You can still rate your support afterwards.'
          : 'If you no longer need help, mark the ticket as solved. You can still reply to reopen it for seven days.'}</p>
        <button type="button" className={button} disabled={busy} onClick={() => void run(() =>
          supportService.updateStatus(id, ticket.actions.status[0], 'own'),
          ticket.actions.status[0] === 'closed' ? 'Ticket closed.' : 'Ticket marked as solved.')}>
          {ticket.actions.status[0] === 'closed' ? 'Close ticket' : 'Mark as solved'}</button>
      </section>}
      {staff && <section className={panel} aria-labelledby="staff-ticket-actions">
        <h2 id="staff-ticket-actions" className="text-xl font-semibold">Staff actions</h2>
        {ticket.actions.status.length > 0 && <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
          event.preventDefault();
          if (status) void run(() => supportService.updateStatus(id, status), 'Status updated.');
        }}>
          <label className="flex-1">Change status<select className={field} required value={status} onChange={e => setStatus(e.target.value as TicketStatus | '')}>
            <option value="">Choose a status</option>{ticket.actions.status.map(value => <option key={value} value={value}>{ticketLabel(value)}</option>)}
          </select></label>
          <button className={button} disabled={busy}>Update status</button>
        </form>}
        <div className="flex flex-wrap gap-3">
          {ticket.actions.assign && <button type="button" className={button} disabled={busy} onClick={() => void openControl('assign')}>Assign ticket</button>}
          {ticket.actions.escalate && <button type="button" className={button} disabled={busy} onClick={() => void openControl('escalate')}>Escalate</button>}
          {ticket.actions.move && <button type="button" className={button} disabled={busy} onClick={() => void openControl('move')}>Reclassify</button>}
          {ticket.paymentId && canManagePlatformBilling(user, 'billing.waive') && <button type="button" className={button} disabled={busy} onClick={() => void openControl('dispute')}>Open payment dispute</button>}
        </div>
        {action === 'assign' && <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          void run(() => supportService.assign(id, String(values.get('assigneeId'))), 'Ticket assigned.');
        }}><label className="block">Assignee<select className={field} name="assigneeId" required>
          <option value="">{assignees ? 'Choose staff' : 'Loading staff…'}</option>{assignees?.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select></label><button className={button} disabled={busy || !assignees?.length}>Save assignment</button></form>}
        {(action === 'escalate' || action === 'dispute') && <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          const reason = String(new FormData(event.currentTarget).get('reason')).trim();
          if (action === 'escalate') void run(() => supportService.escalate(id, reason), 'Ticket escalated.');
          else void run(() => supportService.openDispute(id, reason), 'Payment dispute opened.');
        }}><label className="block">Reason<textarea className={field} name="reason" required maxLength={1000} /></label>
          <button className={button} disabled={busy}>{action === 'escalate' ? 'Confirm escalation' : 'Create dispute'}</button>
        </form>}
        {action === 'move' && <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          if (!target) return;
          const values = new FormData(event.currentTarget);
          void run(() => supportService.reclassify(id, {
            categoryId: target.id, subcategory: String(values.get('subcategory')), courseId: String(values.get('courseId') ?? '') || null,
          }), 'Ticket reclassified.');
        }}>
          <label className="block">New category<select className={field} required value={destination} onChange={event => setDestination(event.target.value)}>
            <option value="">{categories ? 'Choose a category' : 'Loading categories…'}</option>{categories?.filter(canMoveTo).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          {target && <label className="block">New issue<select key={target.id} className={field} name="subcategory" required>
            {target.subcategories.map(item => <option key={item}>{item}</option>)}
          </select></label>}
          {target?.requiresCourse && <label className="block">Course<select className={field} name="courseId" required defaultValue={ticket.courseId ?? ''}>
            <option value="">Choose a course</option>{courses.map(course => <option key={course.id} value={course.id}>{course.title}</option>)}
          </select></label>}
          <button className={button} disabled={busy || !target}>Move ticket</button>
        </form>}
      </section>}
    </>}
  </div>;
}
