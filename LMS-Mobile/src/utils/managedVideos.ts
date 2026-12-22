import type { Course, CourseItem, CourseSection } from '@/types/course';
import type { ManagedVideoLesson } from '@/services/courseVideoService';

function withVideos(section: CourseSection, videos: ManagedVideoLesson[]): CourseSection {
  const known = new Set(section.items.map((item) => item.id));
  const added: CourseItem[] = videos.filter((video) => video.sectionId === section.id && !known.has(video.id)).map((video) => ({
    id: video.id, type: 'video', title: video.title, order: video.order, url: '',
    playbackPath: video.playbackPath, entitlementRequired: video.entitlementRequired, playbackReady: video.ready,
  }));
  if (added.length === 0) return section;
  return { ...section, items: [...section.items, ...added].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)) };
}

/** Puts imported videos that the LMS plays itself into their sections, in lesson order (same as the web page). */
export function mergeManagedVideos(course: Course, videos: ManagedVideoLesson[] | undefined): Course {
  if (!videos || videos.length === 0) return course;
  return {
    ...course,
    sections: (course.sections ?? []).map((section) => withVideos(section, videos)),
    ...(course.weeks ? { weeks: course.weeks.map((week) => ({ ...week, sections: week.sections.map((section) => withVideos(section, videos)) })) } : {}),
  };
}
