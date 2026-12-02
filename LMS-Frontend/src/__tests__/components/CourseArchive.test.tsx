import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import api from '../../services/api';
import { courseService } from '../../services/courseService';
import { ArchivedBadge, ArchivedCourseBanner, ArchivedCourseNote, SuspendedCoursesNote } from '../../components/CourseArchive';
import type { Course } from '../../types/course';

const originalAdapter = api.defaults.adapter;
afterEach(() => { api.defaults.adapter = originalAdapter; });

const archived: Course = {
  id: 'c1', title: 'Old course', sections: [], archived: true, archivedAt: '2026-12-01 10:00:00',
  archiveReason: 'Replaced by the 2027 version', archivedByName: 'Admin A', replacedBy: { id: 'c2', title: 'New course' },
};

describe('course archive display', () => {
  it('shows nothing for an open course', () => {
    const { container } = render(<><ArchivedBadge course={{}} /><ArchivedCourseNote course={{ id: 'x', title: 'Open' }} /><ArchivedCourseBanner course={{ id: 'x', title: 'Open' }} /></>);
    expect(container).toBeEmptyDOMElement();
  });

  it('admin list: badge, who, why and the newer course', () => {
    render(<><ArchivedBadge course={archived} /><ArchivedCourseNote course={archived} /></>);
    expect(screen.getByText('Archived')).toBeInTheDocument();
    expect(screen.getByText(/by Admin A/)).toBeInTheDocument();
    expect(screen.getByText(/Replaced by the 2027 version/)).toBeInTheDocument();
    expect(screen.getByText('New course')).toBeInTheDocument();
  });

  it('learner banner: keeps access and names the newer course', () => {
    render(<ArchivedCourseBanner course={archived} />);
    expect(screen.getByRole('status')).toHaveTextContent(/You keep your access, your progress and any certificate you earned/);
    expect(screen.getByText('New course')).toBeInTheDocument();
  });
});

describe('courseService archive calls', () => {
  it('maps the archive fields and posts archive / restore', async () => {
    const calls: Array<{ method?: string; url?: string; data?: unknown }> = [];
    api.defaults.adapter = (async (config: InternalAxiosRequestConfig) => {
      calls.push({ method: config.method, url: config.url, data: config.data ? JSON.parse(config.data as string) : undefined });
      const data = config.method === 'get'
        ? { success: true, data: { courses: [{ id: 'c1', title: 'Old course', archived: true, archivedAt: '2026-12-01 10:00:00', replacedBy: { id: 'c2', title: 'New course' } }] } }
        : { success: true, data: {} };
      return { status: 200, statusText: '', data, headers: {}, config } as AxiosResponse;
    }) as AxiosAdapter;

    const [c] = await courseService.fetchCourses({ access: 'manage' });
    expect(c).toMatchObject({ archived: true, replacedBy: { id: 'c2', title: 'New course' } });

    await courseService.archiveCourse('c1', { reason: '  Suspended  ', replacedByCourseId: '' });
    await courseService.archiveCourse('c1', { mode: 'suspended', replacedByCourseId: 'c2', grantReplacement: true });
    await courseService.archiveCourse('c1', { grantReplacement: true });
    await courseService.restoreCourse('c1');
    expect(calls.slice(1)).toEqual([
      { method: 'post', url: '/courses/c1/archive', data: { reason: 'Suspended', mode: 'archived' } },
      { method: 'post', url: '/courses/c1/archive', data: { mode: 'suspended', replacedByCourseId: 'c2', grantReplacement: true } },
      { method: 'post', url: '/courses/c1/archive', data: { mode: 'archived' } },
      { method: 'post', url: '/courses/c1/restore', data: undefined },
    ]);
  });
});

describe('suspended courses', () => {
  it('badge and admin note say Suspended', () => {
    render(<><ArchivedBadge course={{ archived: true, suspended: true }} /><ArchivedCourseNote course={{ ...archived, suspended: true }} /></>);
    expect(screen.getByText('Suspended')).toBeInTheDocument();
    expect(screen.getByText(/hidden from the learners who have it/)).toBeInTheDocument();
  });

  it('learner dashboard note names the suspended course and its newer version', async () => {
    api.defaults.adapter = (async (config: InternalAxiosRequestConfig) => ({
      status: 200, statusText: '', headers: {}, config,
      data: { success: true, data: { courses: [], suspendedCourses: [{ id: 'c1', title: 'Old course', replacedBy: { id: 'c2', title: 'New course' } }] } },
    }) as AxiosResponse) as AxiosAdapter;
    render(<SuspendedCoursesNote />);
    expect(await screen.findByText('A course you were taking has been suspended')).toBeInTheDocument();
    expect(screen.getByText('Old course')).toBeInTheDocument();
    expect(screen.getByText('New course')).toBeInTheDocument();
  });
});
