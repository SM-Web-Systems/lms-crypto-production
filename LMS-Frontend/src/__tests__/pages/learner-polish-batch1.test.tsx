/** P2 UX polish (UX-027) web batch 1: forum channel errors, resource labels and download errors. */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../context/useAuth', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Alice', email: 'a@test.com', role: 'student', workspaces: ['student'] } }) }));
vi.mock('../../services/forumService', () => ({
  forumService: { getTopics: vi.fn().mockResolvedValue([]), getTopic: vi.fn(), getPosts: vi.fn().mockResolvedValue([]), createTopic: vi.fn(), createPost: vi.fn(), deleteTopic: vi.fn(), deletePost: vi.fn() },
}));
const fetchCourses = vi.fn();
vi.mock('../../services/courseService', () => ({ courseService: { fetchCourses: (...a: unknown[]) => fetchCourses(...a) } }));
const getAll = vi.fn(); const download = vi.fn();
vi.mock('../../services/documentsService', () => ({
  documentsService: { getAll: (...a: unknown[]) => getAll(...a), download: (...a: unknown[]) => download(...a), getCategories: vi.fn().mockResolvedValue(['Week 1']) },
}));

import Forum from '../../pages/Forum';
import StudentDocuments from '../../pages/StudentDocuments';

beforeEach(() => { vi.clearAllMocks(); });

describe('Forum course channels (WL-90)', () => {
  it('says the channels failed to load and retries', async () => {
    const user = userEvent.setup();
    fetchCourses.mockRejectedValueOnce(new Error('down')).mockResolvedValue([{ id: 'c1', title: 'Blockchain 101' }]);
    render(<Forum />);
    expect(await screen.findByText('Course channels could not load.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Blockchain 101')).toBeInTheDocument();
    expect(screen.queryByText('Course channels could not load.')).not.toBeInTheDocument();
  });

  it('WL-91: the learner forum asks only for enrolled courses', async () => {
    window.history.pushState({}, '', '/student/forum');
    fetchCourses.mockResolvedValue([]);
    render(<Forum />);
    await waitFor(() => expect(fetchCourses).toHaveBeenCalledWith({ access: 'enrolled' }));
    window.history.pushState({}, '', '/');
  });
});

describe('Resources (WL-67, WL-68)', () => {
  it('labels the search and category filter, and shows a failed download on its own', async () => {
    const user = userEvent.setup();
    getAll.mockResolvedValue({ documents: [{ id: 'd1', title: 'Syllabus', fileName: 's.pdf', category: 'Week 1', fileSize: 10, createdAt: '2026-12-01' }], total: 1 });
    download.mockRejectedValue(new Error('Gone'));
    render(<StudentDocuments />);
    expect(screen.getByRole('textbox', { name: 'Search resources' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter by category' })).toBeInTheDocument();
    await screen.findByText('Syllabus');
    await user.click(screen.getAllByRole('button', { name: /download/i })[0]);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Syllabus: Gone'));
    expect(screen.getByText('Syllabus')).toBeInTheDocument(); // the list stays
  });
});
