import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import SupportTicketList from '../components/SupportTicketList';
import { ticketLabel } from '../utils/formatSupportTicket';
import { courseService } from '../services/courseService';
import { helpService, type HelpCategory } from '../services/helpService';
import { ticketPriorities, ticketStatuses, type TicketFilters } from '../services/supportService';
import { getErrorMessage } from '../utils/apiError';
import type { Course } from '../types/course';
import { useAuth } from '../context/useAuth';
import { hasCapability } from '../utils/authorization';

export default function SupportQueue() {
  const [filters, setFilters] = useState<TicketFilters>({});
  const [categories, setCategories] = useState<HelpCategory[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [error, setError] = useState('');
  const { user } = useAuth();
  useEffect(() => {
    const abort = new AbortController();
    void Promise.allSettled([helpService.listCategories(abort.signal), courseService.getAll()]).then(([topics, assigned]) => {
      if (abort.signal.aborted) return;
      if (topics.status === 'fulfilled') setCategories(topics.value);
      if (assigned.status === 'fulfilled') setCourses(assigned.value);
      const failure = [topics, assigned].find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') setError(getErrorMessage(failure.reason));
    });
    return () => abort.abort();
  }, []);

  const field = 'mt-1 min-h-11 w-full rounded-lg border border-neutral-400 bg-white px-3';
  const select = <K extends keyof TicketFilters>(key: K, value: TicketFilters[K]) =>
    setFilters(current => ({ ...current, [key]: value || undefined }));
  return <div className="mx-auto max-w-5xl space-y-5 text-neutral-900">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-3xl font-bold">Support queue</h1>
      <div className="flex flex-wrap gap-4">
        {hasCapability(user, 'support.system_queue') &&
          <Link to="/support/contact-requests" className="inline-flex min-h-11 items-center font-medium text-primary-dark underline">Contact requests</Link>}
        <Link to="/support/tickets" className="inline-flex min-h-11 items-center font-medium text-primary-dark underline">My tickets</Link>
      </div>
    </div>
    <fieldset className="rounded-xl border border-neutral-200 bg-white p-4">
      <legend className="px-1 font-semibold">Filter tickets</legend>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label>Status<select className={field} value={filters.status ?? ''} onChange={e => select('status', e.target.value as TicketFilters['status'])}>
          <option value="">Any status</option>{ticketStatuses.map(value => <option key={value} value={value}>{ticketLabel(value)}</option>)}</select></label>
        <label>Category<select className={field} value={filters.categoryId ?? ''} onChange={e => select('categoryId', e.target.value)}>
          <option value="">Any category</option>{categories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Course<select className={field} value={filters.courseId ?? ''} onChange={e => select('courseId', e.target.value)}>
          <option value="">Any course</option>{courses.map(course => <option key={course.id} value={course.id}>{course.title}</option>)}</select></label>
        <label>Priority<select className={field} value={filters.priority ?? ''} onChange={e => select('priority', e.target.value as TicketFilters['priority'])}>
          <option value="">Any priority</option>{ticketPriorities.map(value => <option key={value} value={value}>{ticketLabel(value)}</option>)}</select></label>
        <label>SLA risk<select className={field} value={filters.slaRisk ?? ''} onChange={e => select('slaRisk', e.target.value as TicketFilters['slaRisk'])}>
          <option value="">Any risk</option><option value="on_track">On track</option><option value="due_soon">Due soon</option><option value="breached">Breached</option></select></label>
        <button type="button" className="min-h-11 self-end rounded-lg border border-neutral-400 px-4 font-medium text-primary-dark" onClick={() => setFilters({})}>Clear filters</button>
      </div>
      {error && <p className="mt-3 text-red-800" role="alert">{error}</p>}
    </fieldset>
    <SupportTicketList key={JSON.stringify(filters)} view="staff" filters={filters} />
  </div>;
}
