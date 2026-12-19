import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import StudentCourse from '../pages/StudentCourse';

const mocks = vi.hoisted(() => ({ courses: vi.fn(), completions: vi.fn(), user: { id: 'card-user', role: 'student' } }));
vi.mock('../context/useAuth', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('../services/courseService', () => ({ courseService: { fetchCourses: mocks.courses } }));
vi.mock('../services/courseCompletionService', () => ({
  courseCompletionService: { getLessonCompletions: mocks.completions, markLessonComplete: vi.fn() },
}));

const course = { id: 'course', title: 'Finished course', weeks: [{ id: 'week', title: 'Week 1', sections: [{ id: 'section', title: 'Lessons', items: [
  { id: 'reading', title: 'Reading', type: 'link', url: 'https://example.com/r' },
  { id: 'notes', title: 'Notes', type: 'link', url: 'https://example.com/n' },
] }] }] };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.courses.mockResolvedValue([course]);
});

describe('course cards on a new device', () => {
  it('show the progress saved on the server, not 0% from an empty browser', async () => {
    mocks.completions.mockResolvedValue([
      { itemId: 'reading', completedAt: '2026-12-01', progressPct: 100, lastPositionS: null },
      { itemId: 'notes', completedAt: '2026-12-01', progressPct: 100, lastPositionS: null },
    ]);
    render(<MemoryRouter initialEntries={['/student/course']}><StudentCourse /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/2\/2 done/)).toBeInTheDocument());
    expect(mocks.completions).toHaveBeenCalledWith('course');
    expect(JSON.parse(localStorage.getItem('lms:courseItemDone:card-user:course') ?? '[]')).toEqual(expect.arrayContaining(['reading', 'notes']));
  });
});
