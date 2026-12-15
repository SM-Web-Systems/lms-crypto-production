import { getCourseWeeks, type Course, type CourseItem } from '../types/course';
const STORAGE_PREFIX = 'lms:studentCourseView:';

function courseViewStorageKey(userId: string | undefined) {
  return `${STORAGE_PREFIX}${userId ?? 'anon'}`;
}

type StoredCourseView = { courseId: string; weekId: string | null };

export function readStoredCourseView(userId: string | undefined): StoredCourseView | null {
  try {
    const raw = localStorage.getItem(courseViewStorageKey(userId));
    if (!raw) return null;
    const j = JSON.parse(raw) as unknown;
    if (!j || typeof j !== 'object') return null;
    const courseId = (j as { courseId?: unknown }).courseId;
    const weekId = (j as { weekId?: unknown }).weekId;
    if (typeof courseId !== 'string') return null;
    return {
      courseId,
      weekId: typeof weekId === 'string' ? weekId : null,
    };
  } catch {
    return null;
  }
}

function weekKeyForCourse(userId: string | undefined, courseId: string) {
  return `lms:studentCourseWeek:${userId ?? 'anon'}:${courseId}`;
}

export function readLastWeekForCourse(userId: string | undefined, courseId: string): string | null {
  try {
    return localStorage.getItem(weekKeyForCourse(userId, courseId));
  } catch {
    return null;
  }
}

export function writeStoredCourseView(userId: string | undefined, courseId: string, weekId: string | null) {
  try {
    localStorage.setItem(courseViewStorageKey(userId), JSON.stringify({ courseId, weekId }));
    if (userId && weekId) {
      localStorage.setItem(weekKeyForCourse(userId, courseId), weekId);
    }
  } catch {
    /* quota / private mode */
  }
}

/** Ordered path through the course (all weeks → sections → items). */
type CoursePathEntry = { weekId: string; sectionId: string; item: CourseItem };

export function flatItemsForCourse(course: Course): CoursePathEntry[] {
  const out: CoursePathEntry[] = [];
  for (const w of getCourseWeeks(course)) {
    for (const sec of w.sections) {
      for (const item of [...sec.items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
        out.push({ weekId: w.id, sectionId: sec.id, item });
      }
    }
  }
  return out;
}
