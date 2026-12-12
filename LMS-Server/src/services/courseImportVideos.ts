import { execute, queryOne } from '../config/database.js';
import { CoursePackageError, type GitHubCourseVideoReference } from './githubCoursePackage.js';

export interface CourseVideoOriginal {
  assetId: string;
  storageKey: string;
  storageVersion: string;
  sha256: string;
  byteLength: number;
}

export function resolveCourseVideoOriginals(
  references: readonly GitHubCourseVideoReference[], creatorId: string, tenantId: string | null,
): CourseVideoOriginal[] {
  const originals = new Map<string, CourseVideoOriginal>();
  for (const { lessonKey, source } of references) {
    if (!('assetId' in source) || originals.has(source.assetId)) continue;
    const original = queryOne<CourseVideoOriginal>(`SELECT id AS assetId, storage_key AS storageKey,
      storage_version AS storageVersion, sha256, byte_length AS byteLength
      FROM course_video_assets WHERE id = ? AND owner_id = ? AND tenant_id IS ?`,
    [source.assetId, creatorId, tenantId]);
    if (!original) {
      throw new CoursePackageError(`video for ${lessonKey}`, 'The private original is unavailable to this course creator');
    }
    originals.set(original.assetId, original);
  }
  return [...originals.values()];
}

// Called inside the import worker's draft transaction.
export function replaceCourseImportVideos(courseId: string, sourceSha: string, references: readonly GitHubCourseVideoReference[]) {
  execute('DELETE FROM course_import_videos WHERE course_id = ?', [courseId]);
  for (const { itemId, sectionId, lessonKey, title, order, source } of references) {
    execute(`INSERT INTO course_import_videos
      (course_id, item_id, section_id, lesson_key, title, position, source_sha, youtube_video_id, asset_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [courseId, itemId, sectionId, lessonKey, title, order, sourceSha,
      'youtubeVideoId' in source ? source.youtubeVideoId : null, 'assetId' in source ? source.assetId : null]);
  }
}
