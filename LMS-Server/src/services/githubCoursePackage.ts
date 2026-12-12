import { createHash } from 'node:crypto';
import { v5 as uuidv5 } from 'uuid';
import type { Course, CourseSection } from '../types/index.js';
import { renderMarkdownToSafeHtml } from '../utils/markdownProcessor.js';

const MANIFEST_PATH = 'course.json';
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_LESSON_BYTES = 256 * 1024;
const MAX_PACKAGE_BYTES = 8 * 1024 * 1024;
const MAX_LESSONS = 100;
const KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LESSON_PATH = /^lessons\/(?:[a-z0-9][a-z0-9_-]*\/)*[a-z0-9][a-z0-9_-]*\.md$/;
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const ASSET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// The source provides a regular blob at the pinned revision and enforces the byte cap while downloading.
export type ReadCourseBlob = (path: string, maxBytes: number) => Promise<Uint8Array | null>;

type CourseVideoSource = { youtubeVideoId: string } | { assetId: string };

export interface GitHubCourseVideoReference {
  lessonKey: string;
  itemId: string;
  sectionId: string;
  title: string;
  order: number;
  source: CourseVideoSource;
}

export class CoursePackageError extends Error {
  constructor(readonly field: string, message: string) {
    super(`${field}: ${message}`);
    this.name = 'CoursePackageError';
  }
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CoursePackageError(field, 'Expected an object');
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, field: string, limit: number): unknown[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > limit) {
    throw new CoursePackageError(field, `Expected between 1 and ${limit} entries`);
  }
  return value;
}

function requiredString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new CoursePackageError(field, `Expected text with up to ${maxLength} characters`);
  }
  return value.trim();
}

function uniqueKey(value: unknown, field: string, seen: Set<string>): string {
  const key = requiredString(value, field, 64);
  if (!KEY.test(key) || seen.has(key)) {
    throw new CoursePackageError(field, 'Expected a unique lowercase key made of letters, numbers and hyphens');
  }
  seen.add(key);
  return key;
}

function readVideoSource(value: unknown, field: string): CourseVideoSource {
  const video = object(value, field);
  const [sourceKey, ...extraKeys] = Object.keys(video);
  if (extraKeys.length || (sourceKey !== 'youtubeVideoId' && sourceKey !== 'assetId')) {
    throw new CoursePackageError(field, 'Specify exactly one source: youtubeVideoId or assetId');
  }
  const id = video[sourceKey];
  if (sourceKey === 'youtubeVideoId' && typeof id === 'string' && YOUTUBE_VIDEO_ID.test(id)) {
    return { youtubeVideoId: id };
  }
  if (sourceKey === 'assetId' && typeof id === 'string' && ASSET_ID.test(id)) {
    return { assetId: id };
  }
  throw new CoursePackageError(`${field}.${sourceKey}`, 'Expected a valid video source ID');
}

async function readText(readBlob: ReadCourseBlob, path: string, limit: number) {
  const blob = await readBlob(path, limit);
  if (!blob) throw new CoursePackageError(path, 'File is missing');
  if (blob.byteLength > limit) throw new CoursePackageError(path, `File exceeds the ${limit}-byte limit`);
  const bytes = Buffer.from(blob);
  try {
    return { bytes, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    throw new CoursePackageError(path, 'Expected UTF-8 text');
  }
}

export async function loadGitHubCoursePackage(
  courseId: string,
  readBlob: ReadCourseBlob,
  { allowVideo = false }: { allowVideo?: boolean } = {},
) {
  const manifestFile = await readText(readBlob, MANIFEST_PATH, MAX_MANIFEST_BYTES);
  let decoded: unknown;
  try {
    decoded = JSON.parse(manifestFile.text);
  } catch {
    throw new CoursePackageError(MANIFEST_PATH, 'Invalid JSON');
  }
  const manifest = object(decoded, MANIFEST_PATH);
  const hasVideoSchema = manifest.schemaVersion === 2;
  if (manifest.schemaVersion !== 1 && !hasVideoSchema) {
    throw new CoursePackageError('schemaVersion', `Only ${allowVideo ? 'versions 1 and 2 are' : 'version 1 is'} supported`);
  }
  if (hasVideoSchema && !allowVideo) throw new CoursePackageError('schemaVersion', 'Video course packages are unavailable');

  const title = requiredString(manifest.title, 'title', 200);
  const rawCourseCode = requiredString(manifest.courseCode, 'courseCode', 64);
  if (!/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(rawCourseCode)) {
    throw new CoursePackageError('courseCode', 'Use letters and numbers separated by single hyphens');
  }
  const courseCode = rawCourseCode.toUpperCase();
  const description = manifest.description === undefined
    ? undefined
    : requiredString(manifest.description, 'description', 2000);
  const moduleKeys = new Set<string>();
  const lessonKeys = new Set<string>();
  const paths = new Set<string>();
  const modules = list(manifest.modules, 'modules', 30).map((entry, moduleIndex) => {
    const field = `modules[${moduleIndex}]`;
    const module = object(entry, field);
    return {
      key: uniqueKey(module.key, `${field}.key`, moduleKeys),
      title: requiredString(module.title, `${field}.title`, 200),
      lessons: list(module.lessons, `${field}.lessons`, MAX_LESSONS).map((entry, lessonIndex) => {
        const lessonField = `${field}.lessons[${lessonIndex}]`;
        const lesson = object(entry, lessonField);
        const key = uniqueKey(lesson.key, `${lessonField}.key`, lessonKeys);
        if (lessonKeys.size > MAX_LESSONS) {
          throw new CoursePackageError('modules', `The course can contain at most ${MAX_LESSONS} lessons`);
        }
        if (lesson.video !== undefined && !hasVideoSchema) {
          throw new CoursePackageError(`${lessonField}.video`, 'Video sources require schema version 2');
        }
        const video = lesson.video === undefined ? undefined : readVideoSource(lesson.video, `${lessonField}.video`);
        let file: string | undefined;
        if (lesson.file !== undefined || !video) {
          file = requiredString(lesson.file, `${lessonField}.file`, 240);
          if (!LESSON_PATH.test(file) || paths.has(file)) {
            throw new CoursePackageError(`${lessonField}.file`, 'Expected a unique Markdown file path under lessons/');
          }
          paths.add(file);
        }
        let resourceUrl: string | undefined;
        if (lesson.resourceUrl !== undefined) {
          const value = requiredString(lesson.resourceUrl, `${lessonField}.resourceUrl`, 2048);
          const url = URL.parse(value);
          if (!url || url.protocol !== 'https:' || url.username || url.password) {
            throw new CoursePackageError(`${lessonField}.resourceUrl`, 'Expected an HTTPS URL without credentials');
          }
          resourceUrl = url.href;
        }
        return {
          key,
          title: requiredString(lesson.title, `${lessonField}.title`, 200),
          file,
          resourceUrl,
          video,
        };
      }),
    };
  });

  const files = new Map([[MANIFEST_PATH, manifestFile.bytes]]);
  let remainingBytes = MAX_PACKAGE_BYTES - manifestFile.bytes.length;
  const sections: CourseSection[] = [];
  const videoReferences: GitHubCourseVideoReference[] = [];

  for (const module of modules) {
    const section: CourseSection = { id: uuidv5(`module:${module.key}`, courseId), title: module.title, items: [] };
    let order = 0;
    for (const lesson of module.lessons) {
      if (lesson.file) {
        if (remainingBytes === 0) throw new CoursePackageError(lesson.file, 'Course exceeds the total size limit');
        const file = await readText(readBlob, lesson.file, Math.min(MAX_LESSON_BYTES, remainingBytes));
        if (!file.text.trim()) throw new CoursePackageError(lesson.file, 'Lesson must contain Markdown text');
        remainingBytes -= file.bytes.length;
        files.set(lesson.file, file.bytes);
        section.items.push({
          id: uuidv5(`lesson:${lesson.key}`, courseId),
          type: 'text',
          title: lesson.title,
          order: ++order,
          information: renderMarkdownToSafeHtml(file.text),
        });
      }
      // Source identifiers are intake data. The release flow decides whether a learner gets any playback reference.
      if (lesson.video) {
        videoReferences.push({
          lessonKey: lesson.key,
          itemId: uuidv5(`video:${lesson.key}`, courseId),
          sectionId: section.id,
          title: lesson.title,
          order: ++order,
          source: lesson.video,
        });
      }
      if (lesson.resourceUrl) {
        section.items.push({
          id: uuidv5(`resource:${lesson.key}`, courseId),
          type: 'link',
          title: `${lesson.title} resource`,
          order: ++order,
          url: lesson.resourceUrl,
        });
      }
    }
    sections.push(section);
  }

  const digest = createHash('sha256');
  for (const file of [...files.keys()].sort()) {
    const bytes = files.get(file)!;
    digest.update(`${file}\0${bytes.length}\0`).update(bytes);
  }
  const course: Course = { id: courseId, title, courseCode, description, sections };
  return { course, videoReferences, files, digest: digest.digest('hex') };
}
