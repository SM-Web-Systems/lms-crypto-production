import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import StudentSubmissions from '../../pages/StudentSubmissions';

const data = vi.hoisted(() => ({ deleteSubmission: vi.fn(), fetchSubmissions: vi.fn() }));
vi.mock('../../context/DataContext', () => ({
  useData: () => ({
    submissions: [{ id: 's1', title: 'My essay', description: '', fileName: 'a.pdf', fileSize: 10, status: 'pending', submittedAt: '2026-11-01T10:00:00Z' }],
    submissionsLoading: false, submissionsError: null,
    fetchSubmissions: data.fetchSubmissions, addSubmission: vi.fn(), deleteSubmission: data.deleteSubmission,
  }),
}));

beforeEach(() => { vi.resetAllMocks(); });

describe('deleting your own submission', () => {
  it('asks in an in-page dialog, not a browser pop-up, and reports success', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    data.deleteSubmission.mockResolvedValue(undefined);
    render(<StudentSubmissions />);
    await userEvent.click(screen.getByRole('button', { name: /delete/i }));
    const dialog = await screen.findByRole('alertdialog');
    expect(data.deleteSubmission).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete submission' }));
    expect(data.deleteSubmission).toHaveBeenCalledWith('s1');
    expect(await screen.findByRole('status')).toHaveTextContent('Submission deleted.');
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('keeps the dialog open and shows the error when the delete fails', async () => {
    data.deleteSubmission.mockRejectedValue(new Error('Not allowed'));
    render(<StudentSubmissions />);
    await userEvent.click(screen.getByRole('button', { name: /delete/i }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete submission' }));
    expect(await within(dialog).findByText(/Not allowed|did not work/)).toBeInTheDocument();
  });
});
