import api from '@/lib/api';

/** A video lesson that the LMS releases itself, as listed in the course content manifest. */
export interface ManagedVideoLesson {
  id: string;
  sectionId: string;
  title: string;
  order: number;
  ready: boolean;
  entitlementRequired: boolean;
  playbackPath: string;
}

export type CourseVideoPlayback =
  | { provider: 'stream'; expiresAt: number; iframeUrl: string; hlsUrl: string }
  | { provider: 'youtube'; videoId: string };

interface ManifestLesson {
  id?: unknown; sectionId?: unknown; title?: unknown; order?: unknown; ready?: unknown;
  entitlementRequired?: unknown; playbackPath?: unknown;
}

const PLAYBACK_PATH = /^\/courses\/[^/]+\/lessons\/[^/]+\/playback$/;

/** Managed video lessons for a course. Courses without any return an empty list. */
export async function getManagedVideoLessons(courseId: string, signal?: AbortSignal): Promise<ManagedVideoLesson[]> {
  const res = await api.get<{ data?: { lessons?: ManifestLesson[] } }>(
    `/courses/${encodeURIComponent(courseId)}/content-manifest`, { signal });
  const lessons = res.data?.data?.lessons;
  if (!Array.isArray(lessons)) return [];
  return lessons.flatMap((lesson) => {
    if (typeof lesson.playbackPath !== 'string' || !PLAYBACK_PATH.test(lesson.playbackPath)) return [];
    if (typeof lesson.id !== 'string' || typeof lesson.sectionId !== 'string') return [];
    return [{
      id: lesson.id,
      sectionId: lesson.sectionId,
      title: typeof lesson.title === 'string' ? lesson.title : 'Video',
      order: typeof lesson.order === 'number' ? lesson.order : 0,
      ready: lesson.ready === true,
      entitlementRequired: lesson.entitlementRequired === true,
      playbackPath: lesson.playbackPath,
    }];
  });
}

/** Asks the LMS for a short-lived playback link. Never cache or store the result. */
export async function getCourseVideoPlayback(playbackPath: string, signal?: AbortSignal): Promise<CourseVideoPlayback> {
  if (!PLAYBACK_PATH.test(playbackPath)) throw new Error('Invalid playback path');
  const res = await api.get<{ data: CourseVideoPlayback }>(playbackPath, { signal });
  return res.data.data;
}
