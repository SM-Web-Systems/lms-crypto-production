import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import AdminAuditLog from '../../pages/AdminAuditLog';

const list = vi.hoisted(() => vi.fn());
vi.mock('../../services/auditLogService', () => ({ auditLogService: { list } }));

describe('Audit log page', () => {
  it('shows who changed whose role, with readable labels', async () => {
    list.mockResolvedValue({
      entries: [{ id: 2, action: 'rbac.role_assigned', actorName: 'Admin A', targetName: 'Learner 01', details: 'roleId=role_instructor roleName=instructor', createdAt: '2026-11-30 10:00:00' }],
      pagination: { page: 1, limit: 50, total: 1 },
    });
    render(<AdminAuditLog />);
    expect(await screen.findByText('Role given')).toBeInTheDocument();
    expect(screen.getByText('Admin A')).toBeInTheDocument();
    expect(screen.getByText('Learner 01')).toBeInTheDocument();
    expect(screen.getByText('instructor')).toBeInTheDocument();
  });

  it('says so when nothing is recorded, and shows load errors with retry', async () => {
    list.mockResolvedValueOnce({ entries: [], pagination: { page: 1, limit: 50, total: 0 } });
    const { unmount } = render(<AdminAuditLog />);
    expect(await screen.findByText('No role changes recorded yet.')).toBeInTheDocument();
    unmount();
    list.mockRejectedValueOnce(new Error('boom'));
    render(<AdminAuditLog />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
