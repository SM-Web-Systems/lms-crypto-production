import jwt from 'jsonwebtoken';
import { GitHubSourceError } from './githubCourseSource.js';
import type { CourseVideoOriginal } from './courseImportVideos.js';

export interface BackupTarget {
  organization: string;
  name: string;
  marker: string;
  repositoryId?: number | null;
}

interface BackupRevision {
  sourceRepositoryId: number;
  sourceSha: string;
  digest: string;
  files: ReadonlyMap<string, Buffer>;
  videoOriginals?: readonly CourseVideoOriginal[];
}

interface Repository {
  id: number;
  name: string;
  owner: { login: string };
  private: boolean;
  visibility: string;
  default_branch: string;
  description: string;
}

const API = 'https://api.github.com';
const SHA = /^[\da-f]{40}$/;
const BACKUP_PATH = /^lessons\/(?:[a-z0-9][a-z0-9_-]*\/)*[a-z0-9][a-z0-9_-]*\.md$/;

type BackupRequest = <T>(path: string, method?: 'GET' | 'POST' | 'PUT' | 'PATCH', body?: unknown) => Promise<T>;

export function githubBackupInstallation(config: { clientId: string; privateKey: string; installationId: number },
  request: typeof fetch = fetch) {
  return async (): Promise<BackupRequest> => {
    const now = Math.floor(Date.now() / 1000);
    const assertion = jwt.sign({ iss: config.clientId, iat: now - 60, exp: now + 480 },
      config.privateKey, { algorithm: 'RS256' });
    const getToken = githubRequest(assertion, request);
    const installation = await getToken<{ token: string }>(`/app/installations/${config.installationId}/access_tokens`, 'POST', {
      permissions: { administration: 'write', contents: 'write' },
    });
    if (!installation.token) throw new GitHubSourceError(503, 'Backup GitHub App authorization is unavailable');
    return githubRequest(installation.token, request);
  };
}

function githubRequest(token: string, request: typeof fetch): BackupRequest {
  return async <T>(path: string, method = 'GET', body?: unknown): Promise<T> => {
    let response: Response;
    try {
      response = await request(`${API}${path}`, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new GitHubSourceError(502, 'The backup organization could not be reached');
    }
    if (!response.ok) {
      await response.body?.cancel();
      const limited = response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0'
        || response.headers.has('retry-after');
      throw new GitHubSourceError(limited ? 429 : response.status, limited
        ? 'GitHub rate limit reached while writing the backup'
        : 'GitHub could not complete the private course backup');
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  };
}

async function openBackup(target: BackupTarget, request: BackupRequest) {
  const repoPath = `/repos/${target.organization}/${target.name}`;
  const description = `LMS course backup ${target.marker}`;
  let repository: Repository;
  try {
    repository = await request<Repository>(repoPath);
  } catch (error) {
    if (!(error instanceof GitHubSourceError) || error.status !== 404 || target.repositoryId) throw error;
    try {
      repository = await request<Repository>(`/orgs/${target.organization}/repos`, 'POST', {
        name: target.name, description, private: true, auto_init: true,
        has_issues: false, has_projects: false, has_wiki: false,
      });
    } catch (createError) {
      // A previous request may have created the repository before losing its response.
      if (!(createError instanceof GitHubSourceError) || createError.status !== 422) throw createError;
      repository = await request<Repository>(repoPath);
    }
  }
  if (repository.private !== true || repository.visibility !== 'private'
    || repository.owner.login.toLowerCase() !== target.organization.toLowerCase()
    || repository.name.toLowerCase() !== target.name.toLowerCase() || repository.description !== description
    || (target.repositoryId && repository.id !== target.repositoryId)
    || !Number.isSafeInteger(repository.id) || repository.id <= 0) {
    throw new GitHubSourceError(409, 'The existing repository is outside the configured course backup');
  }
  await request(`${repoPath}/actions/permissions`, 'PUT', { enabled: false });
  const actions = await request<{ enabled: boolean }>(`${repoPath}/actions/permissions`);
  if (actions.enabled !== false) throw new GitHubSourceError(503, 'The private backup must have GitHub Actions disabled');
  return { repoPath, repository };
}

export async function backUpCourseRevision(target: BackupTarget, revision: BackupRevision, request: BackupRequest) {
  if (!/^[a-z0-9-]+$/i.test(target.organization) || !/^lms-course-[a-f0-9-]+$/.test(target.name)
    || !SHA.test(revision.sourceSha) || !/^[a-f0-9]{64}$/.test(revision.digest)) {
    throw new GitHubSourceError(400, 'The backup target or source revision is invalid');
  }
  if (!revision.files.has('course.json') || [...revision.files.keys()].some(
    path => path !== 'course.json' && !BACKUP_PATH.test(path),
  )) {
    throw new GitHubSourceError(422, 'The backup contains unsupported course paths');
  }
  const { repoPath, repository } = await openBackup(target, request);
  const branch = repository.default_branch.split('/').map(encodeURIComponent).join('/');
  const refPath = `heads/${branch}`;
  const parent = await request<{ object: { sha: string } }>(`${repoPath}/git/ref/${refPath}`);
  const head = await request<{ message: string; tree: { sha: string } }>(`${repoPath}/git/commits/${parent.object.sha}`);
  const provenance = {
    sourceRepositoryId: revision.sourceRepositoryId,
    sourceSha: revision.sourceSha,
    digest: revision.digest,
    ...(revision.videoOriginals?.length ? { videoOriginals: revision.videoOriginals } : {}),
  };
  const files = [...revision.files].map(([path, bytes]) => ({ path, content: bytes.toString('utf8') }));
  files.push({ path: 'lms-backup.json', content: JSON.stringify(provenance, null, 2) + '\n' });
  const tree = await request<{ sha: string }>(`${repoPath}/git/trees`, 'POST', {
    tree: files.map(file => ({ ...file, mode: '100644', type: 'blob' })),
  });

  const message = `LMS course snapshot ${revision.sourceSha}\n\n${revision.digest}`;
  if (head.tree.sha === tree.sha && head.message === message) {
    return { repositoryId: repository.id, commitSha: parent.object.sha };
  }
  const commit = await request<{ sha: string }>(`${repoPath}/git/commits`, 'POST', {
    tree: tree.sha, message, parents: [parent.object.sha],
  });
  await request(`${repoPath}/git/refs/${refPath}`, 'PATCH', { sha: commit.sha, force: false });
  const confirmed = await request<{ object: { sha: string } }>(`${repoPath}/git/ref/${refPath}`);
  if (confirmed.object.sha !== commit.sha) throw new GitHubSourceError(409, 'The backup changed during import. Retry the job.');
  return { repositoryId: repository.id, commitSha: commit.sha };
}
