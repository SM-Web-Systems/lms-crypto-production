import { Archive } from 'lucide-react';
import type { Course } from '../types/course';

function archivedDate(at?: string): string {
  if (!at) return '';
  const d = new Date(at.replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString();
}

/** Small "Archived" tag next to a course title. */
export function ArchivedBadge({ course }: { course: Pick<Course, 'archived'> }) {
  if (!course.archived) return null;
  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium bg-neutral-200 text-neutral-700">
      <Archive className="h-3 w-3" aria-hidden />
      Archived
    </span>
  );
}

/** One line under an archived course in the admin list: when, by whom, why, and the newer course. */
export function ArchivedCourseNote({ course }: { course: Course }) {
  if (!course.archived) return null;
  const when = archivedDate(course.archivedAt);
  return (
    <p className="text-sm text-neutral-600 mt-1">
      Archived{when ? ` on ${when}` : ''}{course.archivedByName ? ` by ${course.archivedByName}` : ''}.
      {course.archiveReason ? <> Reason: {course.archiveReason}.</> : null}
      {course.replacedBy ? <> Newer version: <strong>{course.replacedBy.title}</strong>.</> : null}
      {' '}No new learners; learners who have it keep it, and certificates stay valid.
    </p>
  );
}

/** Banner for a learner opening an archived course they already have. */
export function ArchivedCourseBanner({ course }: { course: Course }) {
  if (!course.archived) return null;
  return (
    <div className="mb-4 flex items-start gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-700" role="status">
      <Archive className="h-4 w-4 mt-0.5 shrink-0" aria-hidden />
      <span>
        This course has been archived and no longer takes new learners. You keep your access, your progress and any certificate you earned.
        {course.replacedBy ? <> A newer version is available: <strong>{course.replacedBy.title}</strong>. Ask your administrator if you would like to join it.</> : null}
      </span>
    </div>
  );
}
