import { useEffect, useState } from 'react';
import { Archive } from 'lucide-react';
import type { Course } from '../types/course';
import { courseService } from '../services/courseService';

function archivedDate(at?: string): string {
  if (!at) return '';
  const d = new Date(at.replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString();
}

/** Small "Archived" tag next to a course title. */
export function ArchivedBadge({ course }: { course: Pick<Course, 'archived' | 'suspended'> }) {
  if (!course.archived) return null;
  return (
    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium ${course.suspended ? 'bg-amber-100 text-amber-900' : 'bg-neutral-200 text-neutral-700'}`}>
      <Archive className="h-3 w-3" aria-hidden />
      {course.suspended ? 'Suspended' : 'Archived'}
    </span>
  );
}

/** One line under an archived course in the admin list: when, by whom, why, and the newer course. */
export function ArchivedCourseNote({ course }: { course: Course }) {
  if (!course.archived) return null;
  const when = archivedDate(course.archivedAt);
  return (
    <p className="text-sm text-neutral-600 mt-1">
      {course.suspended ? 'Suspended' : 'Archived'}{when ? ` on ${when}` : ''}{course.archivedByName ? ` by ${course.archivedByName}` : ''}.
      {course.archiveReason ? <> Reason: {course.archiveReason}.</> : null}
      {course.replacedBy ? <> Newer version: <strong>{course.replacedBy.title}</strong>.</> : null}
      {course.suspended
        ? ' No new learners, and hidden from the learners who have it; their certificates stay valid.'
        : ' No new learners; learners who have it keep it, and certificates stay valid.'}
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

/** Learner dashboard: courses of mine that were suspended (and so hidden), with the newer version when there is one. */
export function SuspendedCoursesNote() {
  const [courses, setCourses] = useState<Array<{ id: string; title: string; replacedBy: { id: string; title: string } | null }>>([]);
  useEffect(() => {
    let cancelled = false;
    // The note is optional: a failed (or, in tests, missing) lookup just shows nothing.
    Promise.resolve()
      .then(() => courseService.fetchSuspendedCourses())
      .then((list) => { if (!cancelled && Array.isArray(list)) setCourses(list); })
      .catch(() => { /* nothing to show */ });
    return () => { cancelled = true; };
  }, []);
  if (!courses.length) return null;
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
      <p className="font-medium flex items-center gap-2"><Archive className="h-4 w-4 shrink-0" aria-hidden />
        {courses.length === 1 ? 'A course you were taking has been suspended' : 'Some courses you were taking have been suspended'}
      </p>
      <ul className="mt-1 space-y-1">
        {courses.map((c) => (
          <li key={c.id}>
            <strong>{c.title}</strong> is no longer available.
            {c.replacedBy ? <> Continue with the newer version, <strong>{c.replacedBy.title}</strong>.</> : null}
          </li>
        ))}
      </ul>
      <p className="mt-1 text-amber-800/90">Certificates you earned stay valid.</p>
    </div>
  );
}
