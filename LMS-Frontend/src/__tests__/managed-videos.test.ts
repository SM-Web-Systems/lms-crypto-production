import { describe, expect, it } from 'vitest';
import { mergeManagedVideos } from '../utils/managedVideos';
import type { Course } from '../types/course';

const course: Course = {
  id: 'c1', title: 'Course',
  sections: [{ id: 's1', title: 'Module', items: [
    { id: 'l1', type: 'text', title: 'Welcome', order: 1, url: '' },
    { id: 'r1', type: 'link', title: 'Resource', order: 3, url: 'https://example.com' },
  ] }],
};
const video = { id: 'v1', sectionId: 's1', title: 'Walkthrough', order: 2, ready: true, entitlementRequired: true,
  playbackPath: '/courses/c1/lessons/v1/playback' };

describe('mergeManagedVideos', () => {
  it('puts a managed video into its section in lesson order', () => {
    const merged = mergeManagedVideos(course, [video]);
    expect(merged.sections![0].items.map((item) => item.id)).toEqual(['l1', 'v1', 'r1']);
    expect(merged.sections![0].items[1]).toMatchObject({ type: 'video', url: '', playbackPath: video.playbackPath,
      entitlementRequired: true, playbackReady: true });
  });

  it('leaves the course unchanged without videos, and ignores unknown sections and duplicates', () => {
    expect(mergeManagedVideos(course, [])).toBe(course);
    const merged = mergeManagedVideos(course, [{ ...video, sectionId: 'other' }, { ...video, id: 'l1' }]);
    expect(merged.sections![0].items).toHaveLength(2);
  });
});
