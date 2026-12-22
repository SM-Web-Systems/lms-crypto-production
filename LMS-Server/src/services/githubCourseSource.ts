import { CoursePackageError, type ReadCourseBlob } from './githubCoursePackage.js';

const GITHUB_API = new URL('https://api.github.com/');
const SHA = /^[0-9a-f]{40}$/;
const MAX_METADATA_BYTES = 8 * 1024 * 1024;

interface GitHubRepository {
  id: number;
  owner: string;
  name: string;
}

interface RepositoryMetadata {
  id: number;
  default_branch: string;
}

interface TreeEntry {
  path: string;
  type: string;
  mode: string;
  sha: string;
  size?: number;
}

export class GitHubSourceError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'GitHubSourceError';
  }
}

async function boundedBytes(response: Response, maxBytes: number, tooLarge: Error): Promise<Buffer> {
  if (!response.body) throw new GitHubSourceError(502, 'GitHub returned an empty response');
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body.cancel();
    throw tooLarge;
  }
  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return Buffer.concat(chunks, size);
      size += next.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw tooLarge;
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
}

export async function openGitHubCourseSource(
  repository: GitHubRepository,
  userAccessToken: string,
  pinnedSha?: string,
  request: typeof fetch = fetch,
): Promise<{ sha: string; readBlob: ReadCourseBlob }> {
  if (!/^[a-z\d-]+$/i.test(repository.owner) || !/^[a-z\d_.-]+$/i.test(repository.name)
    || repository.name === '.' || repository.name === '..') {
    throw new GitHubSourceError(400, 'Invalid GitHub repository');
  }
  const repo = `repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}`;
  const read = async (path: string, accept: string) => {
    let response: Response;
    try {
      response = await request(new URL(path, GITHUB_API), {
        headers: {
          Accept: accept,
          Authorization: `Bearer ${userAccessToken}`,
          'X-GitHub-Api-Version': '2022-11-28',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new GitHubSourceError(502, 'Unable to contact GitHub');
    }
    if (!response.ok) {
      await response.body?.cancel();
      const limited = response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0'
        || response.headers.has('retry-after');
      throw new GitHubSourceError(limited ? 429 : response.status, limited
        ? 'GitHub rate limit reached'
        : 'GitHub could not provide the course repository data');
    }
    return response;
  };

  const json = async <T>(path: string): Promise<T> => {
    const response = await read(path, 'application/vnd.github+json');
    const bytes = await boundedBytes(response, MAX_METADATA_BYTES,
      new GitHubSourceError(422, 'GitHub repository metadata exceeds the import limit'));
    return JSON.parse(bytes.toString('utf8')) as T;
  };

  const metadata = await json<RepositoryMetadata>(repo);
  if (metadata.id !== repository.id) {
    throw new GitHubSourceError(404, 'The selected GitHub repository has changed');
  }

  if (pinnedSha !== undefined && !SHA.test(pinnedSha)) {
    throw new GitHubSourceError(400, 'Invalid GitHub source revision');
  }
  const ref = pinnedSha ?? metadata.default_branch;
  const commit = await json<{ sha: string; commit: { tree: { sha: string } } }>(
    `${repo}/commits/${encodeURIComponent(ref)}`,
  );
  const treeSha = commit.commit.tree.sha;
  if (!SHA.test(commit.sha) || !SHA.test(treeSha) || (pinnedSha && pinnedSha !== commit.sha)) {
    throw new GitHubSourceError(502, 'GitHub returned an unexpected commit');
  }
  const tree = await json<{ truncated: boolean; tree: TreeEntry[] }>(`${repo}/git/trees/${treeSha}?recursive=1`);
  if (tree.truncated) throw new GitHubSourceError(422, 'The repository tree is too large to import');
  const entries = new Map(tree.tree.map(entry => [entry.path, entry]));

  return {
    sha: commit.sha,
    async readBlob(path, maxBytes) {
      const entry = entries.get(path);
      if (!entry) return null;
      if (entry.type !== 'blob' || entry.mode !== '100644' || !SHA.test(entry.sha)) {
        throw new CoursePackageError(path, 'Expected a regular non-executable file');
      }
      const tooLarge = new CoursePackageError(path, `File exceeds the ${maxBytes}-byte limit`);
      if (entry.size !== undefined && entry.size > maxBytes) throw tooLarge;
      const response = await read(`${repo}/git/blobs/${entry.sha}`, 'application/vnd.github.raw+json');
      return boundedBytes(response, maxBytes, tooLarge);
    },
  };
}
