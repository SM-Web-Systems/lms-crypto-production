import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import DashboardHero from '../../components/dashboard/DashboardHero';
import { CourseInvitationCard } from '../../components/dashboard/CourseInvitationCard';
import type { Course } from '../../types/course';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), completions: vi.fn() }));
vi.mock('../../services/api', () => ({ default: { get: mocks.get, post: mocks.post } }));
vi.mock('../../services/courseCompletionService', () => ({ courseCompletionService: { getLessonCompletions: mocks.completions } }));

const course: Course = {
  id: 'robotics', title: 'Robotics', weeks: [{
    id: 'week-1', title: 'Week 1', sections: [{
      id: 'lab', title: 'Lab', items: [
        { id: 'first', title: 'Install the tools', type: 'assignment' },
        { id: 'second', title: 'Wire a sensor', type: 'assignment' },
      ],
    }],
  }],
};

function Location() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
});

describe('learner next action', () => {
  it('links directly to the first incomplete lesson in course order', async () => {
    mocks.completions.mockResolvedValue([{ itemId: 'first', completedAt: '2026-12-15' }]);
    render(<MemoryRouter><DashboardHero userId="learner" userName="A Learner" courses={[course]}
      progress={{}} loading={false} error={null} onRetry={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByRole('link', { name: 'Resume lesson' })).toHaveAttribute('href', '/student/course?course=robotics&week=week-1&item=second');
    expect(screen.getByRole('heading', { name: 'Wire a sensor' })).toBeInTheDocument();
  });

  it('does not accept an invitation until the learner chooses Join course', async () => {
    mocks.get.mockResolvedValue({ data: { success: true, data: { email: 'learner@example.com', courseName: 'Robotics' } } });
    mocks.post.mockResolvedValue({ data: { success: true, data: { courseId: 'robotics' } } });
    render(<MemoryRouter><CourseInvitationCard token="course-invite" email="LEARNER@example.com" /><Location /></MemoryRouter>);
    expect(await screen.findByText('Robotics')).toBeInTheDocument();
    expect(mocks.post).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Join course' }));
    expect(mocks.post).toHaveBeenCalledWith('/accept', { token: 'course-invite' });
    expect(await screen.findByText('/student/course?course=robotics')).toBeInTheDocument();
  });

  it('offers no join action to a different email address', async () => {
    mocks.get.mockResolvedValue({ data: { success: true, data: { email: 'invited@example.com', courseName: 'Robotics' } } });
    render(<MemoryRouter><CourseInvitationCard token="course-invite" email="other@example.com" /></MemoryRouter>);
    expect(await screen.findByText(/sign in with the email address/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Join course' })).not.toBeInTheDocument();
    expect(mocks.post).not.toHaveBeenCalled();
  });
});
