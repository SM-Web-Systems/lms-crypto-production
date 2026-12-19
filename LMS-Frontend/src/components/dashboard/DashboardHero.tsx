import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import type { CourseProgress } from '../../types/api';
import type { Course } from '../../types/course';
import { Button } from '../Button';
import { courseCompletionService } from '../../services/courseCompletionService';
import { flatItemsForCourse, readStoredCourseView } from '../../utils/studentCoursePath';

interface DashboardHeroProps {
  userId?: string;
  userName: string;
  courses: Course[];
  progress: Record<string, CourseProgress>;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

export default function DashboardHero({ userId, userName, courses, progress, loading, error, onRetry }: DashboardHeroProps) {
  const [lessonData, setLessonData] = useState<Record<string,
    Awaited<ReturnType<typeof courseCompletionService.getLessonCompletions>> | null
  >>({});
  const lastCourseId = readStoredCourseView(userId)?.courseId;
  const unfinished = courses.filter(course => {
    const record = progress[course.id];
    const path = flatItemsForCourse(course);
    if (path.length === 0 || (record && record.completedLessonItems >= record.totalLessonItems)) return false;
    const records = lessonData[course.id];
    const completed = new Set(records?.filter(item => item.completedAt).map(item => item.itemId));
    return path.some(entry => !completed.has(entry.item.id));
  });
  const course = unfinished.find(entry => entry.id === lastCourseId)
    ?? unfinished.find(entry => progress[entry.id]?.completedLessonItems > 0)
    ?? unfinished[0];
  const courseId = course?.id;
  const records = courseId ? lessonData[courseId] : undefined;

  useEffect(() => {
    if (!courseId || records !== undefined || loading || error) return;
    let active = true;
    const save = (result: (typeof lessonData)[string]) => {
      if (active) setLessonData(previous => ({ ...previous, [courseId]: result }));
    };
    courseCompletionService.getLessonCompletions(courseId)
      .then(save, () => save(null));
    return () => { active = false; };
  }, [courseId, records, loading, error]);

  const completed = new Set(records?.filter(record => record.completedAt).map(record => record.itemId));
  const lesson = course && records && flatItemsForCourse(course).find(entry => !completed.has(entry.item.id));
  const returning = courseId === lastCourseId || (courseId && progress[courseId]?.completedLessonItems > 0)
    || records?.some(record => record.completedAt || record.lastPositionS);
  const params = courseId ? new URLSearchParams({ course: courseId }) : null;
  if (lesson && params) {
    params.set('week', lesson.weekId);
    params.set('item', lesson.item.id);
  }
  const firstName = userName.trim().split(/\s+/)[0] || 'there';
  const courseLink = '/student/course' + (params ? '?' + params : '');
  const linkStyle = 'inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary-dark px-4 py-2 font-semibold text-white hover:bg-primary-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-teal';

  return (
    <section className="relative overflow-hidden rounded-2xl border border-neutral-200/90 bg-gradient-to-br from-accent-teal/[0.12] via-white to-primary-50/90 shadow-updraft ring-1 ring-neutral-900/[0.04]">
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.35] bg-[length:28px_28px] bg-[linear-gradient(to_right,rgb(15_26_31/0.06)_1px,transparent_1px),linear-gradient(to_bottom,rgb(15_26_31/0.06)_1px,transparent_1px)]"
        aria-hidden
      />
      <div className="relative px-5 py-8 sm:px-8 sm:py-10">
        <h1 className="text-3xl font-bold tracking-tight text-primary-dark sm:text-4xl">Welcome, {firstName}</h1>
        {error ? (
          <div className="mt-4">
            <p role="alert" className="mb-2 text-red-800">We couldn’t load your courses.</p>
            <Button type="button" variant="outline" onClick={onRetry}>Try again</Button>
          </div>
        ) : loading ? (
          <p role="status" className="mt-3 text-neutral-700">Loading your courses…</p>
        ) : courses.length === 0 ? (
          <>
            <h2 className="mt-4 text-lg font-semibold text-primary-dark">Join your first course</h2>
            <p className="mb-4 mt-1 text-neutral-700">Open your emailed invitation using the address you sign in with. If you’re waiting for a link, ask your course organiser to invite you.</p>
            <Link to="/help" className={linkStyle}>Get help joining a course <ArrowRight size={16} aria-hidden /></Link>
          </>
        ) : (
          <>
            {course ? <p className="mt-4 font-medium text-neutral-700">{course.title}</p>
              : <p className="mt-4 text-neutral-700">Review your enrolled courses any time.</p>}
            {lesson && <h2 className="mb-3 mt-1 text-lg font-semibold text-primary-dark">{lesson.item.title}</h2>}
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
              <Link to={courseLink} className={linkStyle}>
                {lesson ? (returning ? 'Resume lesson' : 'Start lesson') : course ? 'Open course' : 'My courses'}
                <ArrowRight size={16} className="shrink-0" aria-hidden />
              </Link>
              {course && <Link to="/student/course" className="inline-flex min-h-11 items-center font-semibold text-accent-teal underline">My courses</Link>}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
