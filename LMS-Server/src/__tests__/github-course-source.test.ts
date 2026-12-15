import { describe, expect, it } from 'vitest';
import { openGitHubCourseSource } from '../services/githubCourseSource.js';

const REPOSITORY = { id: 123, owner: 'course-author', name: 'course' };
const SHA = 'a'.repeat(40);
const TREE = 'b'.repeat(40);
const BLOB = 'c'.repeat(40);

function mockGitHub(mode = '100644', repoId = REPOSITORY.id) {
  const requests: Array<{ url: URL; init?: RequestInit }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push({ url, init });
    if (url.pathname.endsWith('/course')) return Response.json({ id: repoId, default_branch: 'course/main' });
    if (url.pathname.includes('/commits/')) return Response.json({ sha: SHA, commit: { tree: { sha: TREE } } });
    if (url.pathname.endsWith(TREE)) {
      return Response.json({
        truncated: false,
        tree: [{ path: 'course.json', type: 'blob', mode, sha: BLOB, size: 2 }],
      });
    }
    return new Response('{}');
  };
  return { fetcher, requests };
}

describe('GitHub course source', () => {
  it('reads an authorized repository at its immutable commit and uses the raw Git blob API', async () => {
    const { fetcher, requests } = mockGitHub();
    const { sha, readBlob } = await openGitHubCourseSource(REPOSITORY, 'synthetic-token', undefined, fetcher);
    expect(sha).toBe(SHA);
    expect(await readBlob('course.json', 2)).toEqual(Buffer.from('{}'));
    expect(requests.map(({ url }) => url.pathname)).toEqual([
      '/repos/course-author/course',
      '/repos/course-author/course/commits/course%2Fmain',
      `/repos/course-author/course/git/trees/${TREE}`,
      `/repos/course-author/course/git/blobs/${BLOB}`,
    ]);
    expect(requests.every(({ url, init }) => url.origin === 'https://api.github.com' && init?.redirect === 'error')).toBe(true);
    expect(requests.at(-1)?.init?.headers).toMatchObject({ Accept: 'application/vnd.github.raw+json' });
  });

  it('rejects symlinks without fetching their contents', async () => {
    const { fetcher, requests } = mockGitHub('120000');
    const { readBlob } = await openGitHubCourseSource(REPOSITORY, 'synthetic-token', SHA, fetcher);
    await expect(readBlob('course.json', 1000)).rejects.toMatchObject({ field: 'course.json' });
    expect(requests).toHaveLength(3);
  });

  it('stops if the repository name resolves to a different provider ID', async () => {
    const { fetcher, requests } = mockGitHub('100644', 456);
    await expect(openGitHubCourseSource(REPOSITORY, 'synthetic-token', undefined, fetcher))
      .rejects.toMatchObject({ status: 404 });
    expect(requests).toHaveLength(1);
  });
});
