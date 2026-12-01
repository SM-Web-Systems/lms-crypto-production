/** Account access pause on the Users page: badge, per-user pause/restore, bulk pause for a team. */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { AuthContext } from '../context/authSession';

vi.mock('../services/usersService', () => ({ usersService: { getUsers: vi.fn() } }));
vi.mock('../services/rbacService', () => ({
  rbacService: { getRoles: vi.fn(), getUserRoles: vi.fn(), getRoleOptions: vi.fn(), assignUserRole: vi.fn(), removeUserRole: vi.fn() },
}));
vi.mock('../services/accountAccessService', async (original) => ({
  ...(await original<typeof import('../services/accountAccessService')>()),
  accountAccessService: { get: vi.fn(), pause: vi.fn(), resume: vi.fn(), pauseMany: vi.fn() },
}));

import { usersService } from '../services/usersService';
import { rbacService } from '../services/rbacService';
import { accountAccessService } from '../services/accountAccessService';
import { UserRoleManager } from '../components/UserRoleManager';

const USERS = [
  { id: 'u1', name: 'Ann Lecturer', email: 'ann@example.com', role: 'lecturer' as const, courseCodes: [],
    accessPause: { status: 'paused' as const, from: '2026-12-01 08:00:00', until: '2026-12-20 00:00:00' } },
  { id: 'u2', name: 'Ben Teacher', email: 'ben@example.com', role: 'student' as const, courseCodes: [] },
  { id: 'u3', name: 'Cat TA', email: 'cat@example.com', role: 'student' as const, courseCodes: [] },
];

function renderAs(permissions: string[]) {
  const value = { user: { id: 'admin', permissions } } as unknown as React.ContextType<typeof AuthContext>;
  return render(
    <AuthContext.Provider value={value}>
      <MemoryRouter><UserRoleManager /></MemoryRouter>
    </AuthContext.Provider>,
  );
}

// Several form steps per test; the default 5 s is tight on slower machines.
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
  vi.clearAllMocks();
  (usersService.getUsers as Mock).mockResolvedValue(USERS);
  (rbacService.getUserRoles as Mock).mockResolvedValue([]);
  (rbacService.getRoleOptions as Mock).mockResolvedValue({ canModify: false, reason: null, assignableRoles: [], revocableRoleIds: [] });
});

describe('Account access pause', () => {
  it('shows a pause badge, and no pause controls without user.suspend', async () => {
    renderAs(['user.manage']);
    expect(await screen.findByText('Ann Lecturer')).toBeInTheDocument();
    expect(screen.getByTestId('user-pause-badge')).toHaveTextContent(/Paused until/);
    expect(screen.queryByLabelText('Select Ben Teacher')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Manage roles for Ben Teacher' }));
    await waitFor(() => expect(rbacService.getRoleOptions).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Account access' })).not.toBeInTheDocument();
    expect(accountAccessService.get).not.toHaveBeenCalled();
  });

  it('pauses one account with a reason and a return date', async () => {
    (accountAccessService.get as Mock)
      .mockResolvedValueOnce({ status: 'active', from: null, until: null, reason: null, canManage: true, cannotReason: null })
      .mockResolvedValue({ status: 'paused', from: '2026-12-01 08:00:00', until: '2027-01-05 00:00:00', reason: 'Annual leave', pausedByName: 'Admin', canManage: true, cannotReason: null });
    (accountAccessService.pause as Mock).mockResolvedValue({ status: 'paused' });
    renderAs(['user.manage', 'user.suspend']);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage roles for Ben Teacher' }));
    fireEvent.click(await screen.findByRole('button', { name: /Pause access/ }));
    fireEvent.change(screen.getByLabelText(/Access returns on/), { target: { value: '2027-01-05' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pause access' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Give a reason/);
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Annual leave' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pause access' }));
    await waitFor(() => expect(accountAccessService.pause).toHaveBeenCalledWith('u2', expect.objectContaining({ reason: 'Annual leave', until: expect.any(String) })));
    expect(await screen.findByText(/is paused and signed out/)).toBeInTheDocument();
    expect(screen.getByTestId('account-pause-status')).toHaveTextContent(/Paused until/);
    expect(screen.getByRole('button', { name: /Restore access/ })).toBeInTheDocument();
  });

  it('pauses several selected accounts for a team break', async () => {
    (accountAccessService.pauseMany as Mock).mockResolvedValue({ paused: 2 });
    renderAs(['user.manage', 'user.suspend']);
    fireEvent.click(await screen.findByLabelText('Select Ben Teacher'));
    fireEvent.click(screen.getByLabelText('Select Cat TA'));
    fireEvent.click(screen.getByRole('button', { name: 'Pause access for 2 selected' }));
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Team break' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pause access' }));
    await waitFor(() => expect(accountAccessService.pauseMany).toHaveBeenCalledWith(['u2', 'u3'], { reason: 'Team break' }));
    expect(await screen.findByText('2 accounts paused.')).toBeInTheDocument();
  });
});
