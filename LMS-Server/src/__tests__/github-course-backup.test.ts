import { describe, expect, it } from 'vitest';
import { backUpCourseRevision } from '../services/githubCourseBackup.js';
import { GitHubSourceError } from '../services/githubCourseSource.js';

const target = { organization: 'lms-backups', name: 'lms-course-123abc', marker: 'fixture-marker' };
const identity = {
  id: 91, name: target.name, owner: { login: target.organization }, private: true,
  visibility: 'private', default_branch: 'main', description: `LMS course backup ${target.marker}`,
};
const revision = {
  sourceRepositoryId: 72, sourceSha: 'a'.repeat(40), digest: 'b'.repeat(64),
  files: new Map([['course.json', Buffer.from('{}')], ['lessons/intro.md', Buffer.from('# Intro')]]),
};
const newTree = 'c'.repeat(40);
const oldCommit = 'd'.repeat(40);
const newCommit = 'f'.repeat(40);

function provider(existing = false, privateRepo = true) {
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  let exists = existing;
  let head = oldCommit;
  const request: Parameters<typeof backUpCourseRevision>[2] = async <T>(path: string, method = 'GET', body?: unknown) => {
    calls.push({ path, method, body });
    const repository = { ...identity, private: privateRepo };
    if (path.endsWith('/repos') && method === 'POST') {
      exists = true;
      return repository as T;
    }
    if (path.endsWith(target.name)) {
      if (!exists) throw new GitHubSourceError(404, 'Fixture missing');
      return repository as T;
    }
    if (path.endsWith('/actions/permissions')) return { enabled: false } as T;
    if (path.endsWith('/git/ref/heads/main')) return { object: { sha: head } } as T;
    if (path.endsWith('/git/refs/heads/main')) {
      head = (body as { sha: string }).sha;
      return undefined as T;
    }
    if (path.endsWith('/git/trees')) return { sha: newTree } as T;
    if (path.endsWith('/git/commits')) return { sha: newCommit } as T;
    if (path.endsWith(newCommit)) return {
      tree: { sha: newTree }, message: `LMS course snapshot ${revision.sourceSha}\n\n${revision.digest}`,
    } as T;
    return { tree: { sha: 'e'.repeat(40) }, message: 'Initial commit' } as T;
  };
  return { calls, request };
}

describe('organization course backup', () => {
  it('writes an exact private snapshot with provenance and reconciles a retry without another commit', async () => {
    const { calls, request } = provider();
    expect(await backUpCourseRevision(target, revision, request)).toEqual({ repositoryId: 91, commitSha: newCommit });
    expect(await backUpCourseRevision(target, revision, request)).toEqual({ repositoryId: 91, commitSha: newCommit });
    expect(calls.filter(call => call.method === 'POST' && call.path.endsWith('/git/commits'))).toHaveLength(1);
    expect(calls.find(call => call.path.endsWith('/repos'))?.body).toMatchObject({ private: true, auto_init: true });
    const actions = calls.findIndex(call => call.path.endsWith('/actions/permissions') && call.method === 'PUT');
    const tree = calls.findIndex(call => call.path.endsWith('/git/trees'));
    expect(actions).toBeGreaterThanOrEqual(0);
    expect(actions).toBeLessThan(tree);
    expect(calls[tree].body).toMatchObject({
      tree: [{ path: 'course.json' }, { path: 'lessons/intro.md' }, { path: 'lms-backup.json' }],
    });
  });

  it('leaves an existing public or unrelated repository untouched', async () => {
    const { calls, request } = provider(true, false);
    await expect(backUpCourseRevision(target, revision, request)).rejects.toMatchObject({ status: 409 });
    expect(calls.map(call => call.method)).toEqual(['GET']);
  });

  it('rejects paths outside the course package before calling GitHub', async () => {
    const { calls, request } = provider();
    const files = new Map(revision.files).set('.github/workflows/deploy.yml', Buffer.from('fixture'));
    await expect(backUpCourseRevision(target, { ...revision, files }, request))
      .rejects.toMatchObject({ status: 422 });
    expect(calls).toHaveLength(0);
  });
});
