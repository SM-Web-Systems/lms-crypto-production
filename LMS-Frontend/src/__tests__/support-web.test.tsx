import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TicketDetail, TicketStatus } from '../services/supportService';
import type { User } from '../types/api';
import { ApiRequestError } from '../utils/apiError';
import { canAccessPath } from '../utils/authorization';

const mocks = vi.hoisted(() => ({
  user: null as User | null, get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(),
}));
vi.mock('../context/useAuth', () => ({
  useAuth: () => ({ user: mocks.user, isAuthenticated: Boolean(mocks.user), isLoading: false }),
}));
vi.mock('../services/api', () => ({
  default: { get: mocks.get, post: mocks.post, patch: mocks.patch, put: mocks.put },
  lastApiErrorId: vi.fn().mockResolvedValue('test-request-id'), onUnauthorized: () => () => {}, setTokenGetter: vi.fn(),
}));
vi.mock('../services/courseService', () => ({ courseService: { getAll: vi.fn().mockResolvedValue([]) } }));
vi.mock('../services/messageService', () => ({ messageService: { getUnreadCount: vi.fn().mockResolvedValue(0) } }));
vi.mock('../components/GlobalSearchBar', () => ({ default: () => null }));
vi.mock('../components/NotificationBell', () => ({ default: () => null }));

import MyTickets from '../pages/MyTickets';
import SupportNew from '../pages/SupportNew';
import SupportQueue from '../pages/SupportQueue';
import TicketDetailView from '../pages/TicketDetail';

const category = { id: 'technical', slug: 'technical-error', name: 'Technical errors', requiresCourse: false, subcategories: ['Page error'] };
const article = { id: 'first', slug: 'fix-a-page-error', title: 'Fix a page error', categoryId: category.id, categorySlug: category.slug };
const sessionId = 'test-help-session';
const api = '/support/tickets';
const detailApi = api + '/ticket-1';
const date = '2026-12-11T08:00:00.000Z';
const baseTicket: TicketDetail = {
  id: 'ticket-1', number: 17, categoryId: category.id, subcategory: 'Page error', courseId: null,
  subject: 'Lesson page is blank', queue: 'system', status: 'open', priority: 'normal', firstResponseDue: date,
  resolveDue: date, firstRespondedAt: null, resolvedAt: null, createdAt: date, updatedAt: date,
  context: {}, rating: null, actions: { reply: true, note: false, rate: false, status: [], assign: false, escalate: false, move: false },
  messages: [{ id: 'original', body: 'The page stopped loading.', internal: false, author: 'requester', attachmentName: null, createdAt: date }],
};
const wrap = <T,>(data: T) => ({ data: { success: true, data } });
let ticket: TicketDetail;

function routes(pathname: string, search = '', state?: { pagePath: string }) {
  return render(<MemoryRouter initialEntries={[{ pathname, search, state }]}><Routes>
    <Route path="/support/new" element={<SupportNew />} />
    <Route path="/support/tickets" element={<MyTickets />} />
    <Route path="/support/tickets/:id" element={<TicketDetailView view="own" />} />
    <Route path="/support/queue" element={<SupportQueue />} />
    <Route path="/support/queue/:id" element={<TicketDetailView view="staff" />} />
  </Routes></MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  ticket = { ...baseTicket, actions: { ...baseTicket.actions }, messages: [...baseTicket.messages] };
  mocks.user = { id: 'student', name: 'Test Student', email: 'student@test.invalid', role: 'student',
    workspaces: ['student'], defaultWorkspace: 'student', permissions: ['support.create', 'support.view_own'] } as User;
  mocks.get.mockImplementation(async (url: string) => {
    if (url === '/help/categories') return wrap([category, { ...category, id: 'login', slug: 'access-login', name: 'Access and login' }]);
    if (url === '/help/contact') return wrap({ signedOutUrl: null, accessLoginEnabled: false });
    if (url === api) return wrap({ tickets: [baseTicket], nextBefore: null });
    if (url === detailApi) return wrap(ticket);
    return wrap({});
  });
  mocks.post.mockImplementation(async (url: string, body: { body?: string }) => {
    if (url === '/help/sessions') return wrap({ id: sessionId });
    if (url === '/help/articles/search') return wrap([article]);
    if (url === '/help/sessions/' + sessionId + '/context') return wrap({});
    if (url === api) return wrap({ id: ticket.id, number: ticket.number });
    if (url === detailApi + '/replies' || url === detailApi + '/notes') {
      ticket = { ...ticket, messages: [...ticket.messages, { ...baseTicket.messages[0], id: url, body: body.body!, internal: url.endsWith('/notes') }] };
      return wrap({ id: url });
    }
    if (url === '/help/articles/fix-a-page-error/vote') return wrap({ helpful: true });
    throw new Error(`Unexpected POST ${url}`);
  });
  mocks.put.mockResolvedValue(wrap({}));
});

describe('Helpdesk web routes', () => {
  it('carries Help Centre context into intake, lists the new ticket, and sends a requester reply', async () => {
    routes('/support/new', '?category=technical-error&courseId=course-1', { pagePath: '/student/course?token=private#lesson' });
    const learner = userEvent.setup();
    const categoryField = await screen.findByRole('combobox', { name: 'Category' });
    expect(categoryField).toHaveValue('technical');
    expect(within(categoryField).queryByRole('option', { name: 'Access and login' })).toBeNull();
    await learner.selectOptions(screen.getByRole('combobox', { name: 'Issue' }), 'Page error');
    await learner.click(screen.getByRole('button', { name: 'Find relevant help' }));
    expect(await screen.findByRole('link', { name: /Fix a page error/ })).toBeInTheDocument();
    expect(mocks.post).toHaveBeenCalledWith('/help/articles/search', {
      q: 'Page error', category: 'technical-error', limit: 3, helpSessionId: sessionId,
    }, { signal: undefined });
    await learner.click(screen.getByRole('button', { name: 'Continue to ticket' }));
    expect(screen.getByRole('textbox', { name: /Page path/ })).toHaveValue('/student/course');
    await learner.type(screen.getByRole('textbox', { name: 'Subject' }), ticket.subject);
    await learner.type(screen.getByRole('textbox', { name: 'Describe the issue' }), ticket.messages[0].body);
    await learner.click(screen.getByRole('button', { name: 'Submit ticket' }));
    expect(await screen.findByRole('heading', { name: ticket.subject })).toBeInTheDocument();
    expect(mocks.post).toHaveBeenCalledWith(api, expect.objectContaining({
      courseId: 'course-1', categoryId: 'technical', helpSessionId: sessionId, channel: 'web',
      context: expect.objectContaining({ pagePath: '/student/course', errorId: 'test-request-id' }),
    }));
    expect(screen.queryByRole('button', { name: 'Add internal note' })).toBeNull();
    await learner.type(screen.getByRole('textbox', { name: 'Reply' }), 'It still happens.');
    await learner.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(await screen.findByText('It still happens.')).toBeInTheDocument();
    expect(mocks.post).toHaveBeenCalledWith(detailApi + '/replies', { body: 'It still happens.' }, { params: { view: 'own' } });
    await learner.click(screen.getByRole('link', { name: 'Back to my tickets' }));
    expect(await screen.findByRole('link', { name: new RegExp(ticket.subject) })).toBeInTheDocument();
    expect(mocks.get).toHaveBeenCalledWith(api, expect.objectContaining({ params: expect.objectContaining({ view: 'own' }) }));
  });

  it('uses an article to resolve the request without opening a ticket', async () => {
    routes('/support/new', '?category=technical-error');
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Issue' }), 'Page error');
    await userEvent.click(screen.getByRole('button', { name: 'Find relevant help' }));
    await userEvent.click(await screen.findByRole('button', { name: 'This helped: Fix a page error' }));
    expect(await screen.findByRole('heading', { name: 'Thanks for your feedback' })).toBeInTheDocument();
    expect(mocks.post).toHaveBeenCalledWith('/help/articles/fix-a-page-error/vote', { helpful: true, helpSessionId: sessionId });
    expect(mocks.post.mock.calls.some(([url]) => url === api)).toBe(false);
  });

  it('opens a resolved ticket from the survey deep link and saves the rating', async () => {
    ticket = { ...ticket, status: 'resolved', actions: { ...ticket.actions, rate: true } };
    routes('/support/tickets/ticket-1', '?rate=1');
    expect(await screen.findByRole('heading', { name: 'Rate your support' })).toHaveFocus();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Rating' }), '5');
    await userEvent.click(screen.getByRole('button', { name: 'Save rating' }));
    expect(await screen.findByText('Rating saved.')).toBeInTheDocument();
    expect(mocks.put).toHaveBeenCalledWith(detailApi + '/rating', { score: 5 });
  });

  it('lets the requester mark an open ticket solved and then close it, without staff controls', async () => {
    ticket = { ...ticket, status: 'in_progress', actions: { ...ticket.actions, status: ['resolved'] } };
    mocks.patch.mockImplementation(async (_url: string, body: { status: TicketStatus }) => {
      ticket = { ...ticket, status: body.status, actions: { ...ticket.actions, status: body.status === 'resolved' ? ['closed'] : [] } };
      return wrap({});
    });
    routes('/support/tickets/ticket-1');
    await userEvent.click(await screen.findByRole('button', { name: 'Mark as solved' }));
    expect(mocks.patch).toHaveBeenCalledWith(detailApi + '/status', { status: 'resolved' }, { params: { view: 'own' } });
    await userEvent.click(await screen.findByRole('button', { name: 'Close ticket' }));
    expect(mocks.patch).toHaveBeenLastCalledWith(detailApi + '/status', { status: 'closed' }, { params: { view: 'own' } });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close ticket' })).toBeNull());
    expect(screen.queryByRole('heading', { name: 'Staff actions' })).toBeNull();
  });

  it('scopes staff filters and notes to the staff API', async () => {
    mocks.user = { ...mocks.user!, permissions: ['support.course_queue', 'support.view_own'],
      workspaces: ['teaching-assistant'], defaultWorkspace: 'teaching-assistant' } as User;
    ticket = { ...ticket, actions: { ...ticket.actions, note: true } };
    routes('/support/queue');
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'SLA risk' }), 'breached');
    await waitFor(() => expect(mocks.get).toHaveBeenCalledWith(api, expect.objectContaining({ params: expect.objectContaining({ view: 'staff', slaRisk: 'breached' }) })));
    await userEvent.click(await screen.findByRole('link', { name: new RegExp(ticket.subject) }));
    const note = await screen.findByRole('textbox', { name: 'Internal note' });
    expect(mocks.get).toHaveBeenCalledWith(detailApi, expect.objectContaining({ params: { view: 'staff' } }));
    expect(screen.queryByRole('button', { name: 'Assign ticket' })).toBeNull();
    await userEvent.type(note, 'Reproduced the issue.');
    await userEvent.click(screen.getByRole('button', { name: 'Add internal note' }));
    expect(await screen.findByText('Reproduced the issue.')).toBeInTheDocument();
    expect(mocks.post).toHaveBeenCalledWith(detailApi + '/notes', { body: 'Reproduced the issue.' });
  });
  it('shows a plain message with no retry for a ticket the account cannot see', async () => {
    mocks.user = { ...mocks.user!, permissions: ['support.course_queue', 'support.view_own'] } as User;
    mocks.get.mockImplementation(async () => { throw new ApiRequestError({ message: 'Ticket or attachment not found', status: 404 }); });
    routes('/support/queue/ticket-1');
    expect(await screen.findByText("This ticket isn't available to you.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to support queue' })).toBeInTheDocument();
  });

  it('keeps the contact request page for people who work the system queue', () => {
    const base = mocks.user!;
    expect(canAccessPath(base, '/support/contact-requests')).toBe(false);
    expect(canAccessPath({ ...base, permissions: ['support.course_queue'] } as User, '/support/contact-requests')).toBe(false);
    expect(canAccessPath({ ...base, permissions: ['support.system_queue'] } as User, '/support/contact-requests')).toBe(true);
  });
});
