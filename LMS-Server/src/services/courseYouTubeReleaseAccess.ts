import { queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { getAuthorizedCourseVideoTarget } from './courseVideoRelease.js';
import { verifyLinkedYouTubeChannel } from './courseYouTubeConnections.js';

export async function authorizeYouTubeRelease(courseId: string, requestId: string, itemId: string,
  destination: 'platform_youtube' | 'creator_youtube', generation?: string) {
  const target = getAuthorizedCourseVideoTarget(courseId, requestId, itemId, destination);
  const course = queryOne<{ tenant_id: string | null }>('SELECT tenant_id FROM courses WHERE id = ?', [courseId]);
  if (!target.channelId || !target.requestedBy || !course) {
    throw new AppError('YouTube release consent is unavailable', 409, 'COURSE_YOUTUBE_CONSENT');
  }
  // A creator-channel destination belongs to the same LMS user who explicitly requested it.
  const channel = await verifyLinkedYouTubeChannel(destination === 'platform_youtube' ? 'platform' : 'creator',
    target.requestedBy, course.tenant_id, target.channelId, generation);
  const current = getAuthorizedCourseVideoTarget(courseId, requestId, itemId, destination);
  return { ...current, ...channel };
}
