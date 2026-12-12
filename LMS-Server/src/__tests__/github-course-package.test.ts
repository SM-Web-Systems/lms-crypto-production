import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadGitHubCoursePackage, type ReadCourseBlob } from '../services/githubCoursePackage.js';

const COURSE_ID = 'd6c4dc9e-c7c4-420f-b4fd-128ad71cc515';
const template = new URL('../../../docs/github-course-import/template/', import.meta.url);
const manifest = () => JSON.parse(readFileSync(new URL('course.json', template), 'utf8'));
const readFixture: ReadCourseBlob = async path => readFileSync(new URL(path, template));
const videoManifest = () => JSON.parse(readFileSync(new URL('video-course.example.json', template), 'utf8'));

const readVideoPackage = (sample = videoManifest()): ReadCourseBlob => async (path, limit) => (
  path === 'course.json' ? Buffer.from(JSON.stringify(sample)) : readFixture(path, limit)
);

describe('GitHub course package', () => {
  it('loads the shipped template as ordered LMS sections and backs up only declared files', async () => {
    const result = await loadGitHubCoursePackage(COURSE_ID, readFixture);
    expect(result.course).toMatchObject({ id: COURSE_ID, courseCode: 'COURSE-AUTHORING-101' });
    expect(result.course.sections[0].items).toMatchObject([
      { type: 'text', title: 'Welcome', order: 1 },
      { type: 'text', title: 'Write your first lesson', order: 2 },
    ]);
    expect([...result.files.keys()]).toEqual(['course.json', 'lessons/welcome.md', 'lessons/first-lesson.md']);
    expect(result.videoReferences).toEqual([]);
    const restored = await loadGitHubCoursePackage(COURSE_ID, async path => result.files.get(path) ?? null);
    expect(restored).toEqual(result);
  });

  it('preserves a lesson ID when it moves and sanitizes new content', async () => {
    const sample = manifest();
    const [lesson] = sample.modules[0].lessons.splice(0, 1);
    sample.modules.push({ key: 'new-module', title: 'New module', lessons: [lesson] });
    const original = await loadGitHubCoursePackage(COURSE_ID, readFixture);
    const updated = await loadGitHubCoursePackage(COURSE_ID, async path => {
      if (path === 'course.json') return Buffer.from(JSON.stringify(sample));
      if (path === 'lessons/welcome.md') {
        return Buffer.from('# Updated <script>alert(1)</script>');
      }
      return readFixture(path, Number.MAX_SAFE_INTEGER);
    });
    expect(updated.digest).not.toBe(original.digest);
    expect(updated.course.sections[1].items[0]).toMatchObject({
      id: original.course.sections[0].items[0].id,
      information: expect.stringContaining('Updated'),
    });
    expect(updated.course.sections[1].items[0].information).not.toContain('<script');
  });

  it.each(['lessons/../private.md', '.github/workflows/build.yml', 'lessons\\bad.md'])(
    'rejects unsafe path %s before reading lessons',
    async file => {
      const sample = manifest();
      sample.modules[0].lessons[0].file = file;
      const reads: string[] = [];
      await expect(loadGitHubCoursePackage(COURSE_ID, async path => {
        reads.push(path);
        return Buffer.from(JSON.stringify(sample));
      })).rejects.toMatchObject({ field: 'modules[0].lessons[0].file' });
      expect(reads).toEqual(['course.json']);
    },
  );

  it('rejects missing, oversized and non-UTF-8 lesson files', async () => {
    const invalidBlobs = [null, Buffer.alloc(256 * 1024 + 1), Buffer.from([0xff])];
    for (const blob of invalidBlobs) {
      await expect(loadGitHubCoursePackage(COURSE_ID, async (path, limit) => {
        return path === 'course.json' ? readFixture(path, limit) : blob;
      })).rejects.toMatchObject({ field: 'lessons/welcome.md' });
    }
  });

  it('keeps v2 video sources out of course sections and restores them from the pinned package', async () => {
    const result = await loadGitHubCoursePackage(COURSE_ID, readVideoPackage(), { allowVideo: true });
    const section = result.course.sections[0];
    expect(section.items).toMatchObject([{ type: 'text', title: 'Welcome', order: 1 }]);
    expect(result.videoReferences).toMatchObject([
      { sectionId: section.id, lessonKey: 'welcome', order: 2, source: { youtubeVideoId: 'fixture_001' } },
      { sectionId: section.id, lessonKey: 'walkthrough', order: 3, source: { assetId: 'efa7c187-cc45-4dbf-9929-196b9a97b5ef' } },
    ]);
    expect(JSON.stringify(result.course)).not.toMatch(/fixture_001|efa7c187/);
    expect([...result.files.keys()]).toEqual(['course.json', 'lessons/welcome.md']);
    const restored = await loadGitHubCoursePackage(COURSE_ID, async path => result.files.get(path) ?? null,
      { allowVideo: true });
    expect(restored).toEqual(result);

    const sample = videoManifest();
    const lesson = sample.modules[0].lessons.pop();
    sample.modules.push({ key: 'moved', title: 'Moved', lessons: [lesson] });
    const moved = await loadGitHubCoursePackage(COURSE_ID, readVideoPackage(sample), { allowVideo: true });
    expect(moved.videoReferences[1].itemId).toBe(result.videoReferences[1].itemId);
    expect(moved.videoReferences[1].sectionId).not.toBe(section.id);
  });

  it('fails closed unless the caller opts into video course packages', async () => {
    await expect(loadGitHubCoursePackage(COURSE_ID, readVideoPackage()))
      .rejects.toMatchObject({ field: 'schemaVersion' });
    const sample = videoManifest();
    sample.schemaVersion = 1;
    await expect(loadGitHubCoursePackage(COURSE_ID, readVideoPackage(sample), { allowVideo: true }))
      .rejects.toMatchObject({ field: 'modules[0].lessons[0].video' });
  });

  it.each([
    [{ youtubeVideoId: 'fixture_001', assetId: 'efa7c187-cc45-4dbf-9929-196b9a97b5ef' }, 'video'],
    [{ youtubeVideoId: 'fixture_001', visibility: 'public' }, 'video'],
    [{ youtubeVideoId: 'https://youtu.be/fixture_001' }, 'video.youtubeVideoId'],
    [{ assetId: 'https://example.invalid/file.mp4' }, 'video.assetId'],
    [{}, 'video'],
  ])('rejects an invalid or ambiguous video source %j', async (source, field) => {
    const sample = videoManifest();
    sample.modules[0].lessons[0].video = source;
    await expect(loadGitHubCoursePackage(COURSE_ID, readVideoPackage(sample), { allowVideo: true }))
      .rejects.toMatchObject({ field: `modules[0].lessons[0].${field}` });
  });

  it('applies the course limit to video-only lessons across modules', async () => {
    const sample = videoManifest();
    const lessons = Array.from({ length: 100 }, (_, index) => ({
      key: `video-${index}`, title: `Video ${index}`, video: { youtubeVideoId: 'fixture_001' },
    }));
    sample.modules.push({ key: 'many-videos', title: 'Many videos', lessons });
    await expect(loadGitHubCoursePackage(COURSE_ID, readVideoPackage(sample), { allowVideo: true }))
      .rejects.toMatchObject({ field: 'modules' });
  });
});
