import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContactRequest } from '../services/supportContactService';
import type { User } from '../types/api';

const mocks = vi.hoisted(() => ({
  user: null as User | null, get: vi.fn(), post: vi.fn(), patch: vi.fn(),
}));
vi.mock('../context/useAuth', () => ({
  useAuth: () => ({ user: mocks.user, isAuthenticated: Boolean(mocks.user), isLoading: false }),
}));
vi.mock('../services/api', () => ({
  default: { get: mocks.get, post: mocks.post, patch: mocks.patch },
  lastApiErrorId: vi.fn(), onUnauthorized: () => () => {}, setTokenGetter: vi.fn(),
}));

import Contact from '../pages/Contact';
import SupportContactRequests from '../pages/SupportContactRequests';

const wrap = <T,>(data: T) => ({ data: { success: true, data } });
const request: ContactRequest = {
  id: 'contact-1', name: 'Locked Out', email: 'locked@example.org', topic: 'access-login',
  message: 'I cannot sign in.', status: 'open', createdAt: '2026-12-21 18:00:00', handledAt: null, handledBy: null,
};

function show(element: React.ReactElement, path: string, search = '') {
  return render(<MemoryRouter initialEntries={[{ pathname: path, search }]}><Routes>
    <Route path={path} element={element} />
  </Routes></MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = null;
});

describe('Public contact page', () => {
  it('sends the form with the chosen topic and confirms', async () => {
    mocks.post.mockResolvedValue({ data: { success: true, data: { received: true } } });
    show(<Contact />, '/contact', '?topic=billing-payments');
    const user = userEvent.setup();
    expect(screen.getByLabelText('What do you need help with?')).toHaveValue('billing-payments');
    await user.type(screen.getByLabelText('Your name'), 'Locked Out');
    await user.type(screen.getByLabelText('Email address'), 'locked@example.org');
    await user.selectOptions(screen.getByLabelText('What do you need help with?'), 'access-login');
    await user.type(screen.getByLabelText('Message'), 'I cannot sign in since yesterday.');
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    expect(mocks.post).toHaveBeenCalledWith('/help/contact-requests', {
      name: 'Locked Out', email: 'locked@example.org', topic: 'access-login',
      message: 'I cannot sign in since yesterday.', website: '',
    });
    expect(await screen.findByRole('heading', { name: 'Message sent' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse the Help Centre' })).toHaveAttribute('href', '/help');
  });

  it('shows the server error and keeps the form', async () => {
    mocks.post.mockRejectedValue(new Error('Too many messages. Please try again in an hour.'));
    show(<Contact />, '/contact');
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Your name'), 'A');
    await user.type(screen.getByLabelText('Email address'), 'a@example.org');
    await user.type(screen.getByLabelText('Message'), 'Please help me sign in.');
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many messages');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
  });

  it('points signed-in users to a normal ticket', () => {
    mocks.user = { id: 'student', name: 'Student', email: 's@test.invalid', role: 'student', permissions: ['support.create'] } as User;
    show(<Contact />, '/contact');
    expect(screen.getByRole('link', { name: 'open a support ticket' })).toHaveAttribute('href', '/support/new');
  });
});

describe('Staff contact requests', () => {
  it('lists open requests and marks one handled', async () => {
    let rows = [request];
    mocks.get.mockImplementation(async () => wrap(rows));
    mocks.patch.mockImplementation(async () => { rows = []; return { data: null }; });
    show(<SupportContactRequests />, '/support/contact-requests');
    const user = userEvent.setup();
    const item = (await screen.findByText('I cannot sign in.')).closest('li')!;
    expect(within(item).getByRole('link', { name: 'locked@example.org' })).toHaveAttribute('href', 'mailto:locked@example.org');
    expect(mocks.get).toHaveBeenCalledWith('/support/contact-requests', expect.objectContaining({ params: { status: 'open' } }));
    await user.click(within(item).getByRole('button', { name: 'Mark handled' }));
    expect(mocks.patch).toHaveBeenCalledWith('/support/contact-requests/contact-1', { status: 'handled' });
    await waitFor(() => expect(screen.getByText('No open contact requests.')).toBeInTheDocument());
  });
});
