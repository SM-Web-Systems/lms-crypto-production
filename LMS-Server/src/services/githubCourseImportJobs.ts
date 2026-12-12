import { createHash, randomUUID } from 'node:crypto';
import { db, execute, query, queryOne } from '../config/database.js';
import { getUserPermissions, hasPermission } from '../middleware/rbac.js';
import { assertAccountActive } from './accountStatusService.js';
import { canAccessCourse } from './courseAccessService.js';
import { replaceCourseImportVideos, resolveCourseVideoOriginals } from './courseImportVideos.js';
import { backUpCourseRevision, githubBackupInstallation } from './githubCourseBackup.js';
import { loadGitHubCoursePackage, CoursePackageError } from './githubCoursePackage.js';
import { connectionForUser, githubCourseConfig, githubUserAccessToken } from './githubCourseConnections.js';
import { GitHubSourceError, openGitHubCourseSource } from './githubCourseSource.js';
import type { Course } from '../types/index.js';
import { isWriterHoldActive } from './writerHold.js';
import logger from '../utils/logger.js';

const MAX_ATTEMPTS = 4;
const LEASE_MS = 120_000;
let timer: ReturnType<typeof setInterval> | null = null;
let running: Promise<void> | null = null;
let stopping = false;

interface SelectedRepository { id: number; owner: string; name: string }

interface Mapping {
  course_id: string;
  creator_id: string;
  tenant_id: string | null;
  source_repository_id: number;
  backup_org: string;
  backup_marker: string;
  backup_repository_id: number | null;
  applied_source_sha: string | null;
  applied_course_hash: string | null;
}

interface Job {
  id: string;
  course_id: string;
  source_sha: string;
  source_owner: string;
  source_name: string;
  connection_generation: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  attempt: number;
  lease_token: string | null;
  message: string | null;
  backup_commit_sha: string | null;
}

interface StoredCourse {
  title: string;
  description: string | null;
  course_code: string;
  sections: string;
  tenant_id: string | null;
  approval_status: string;
  archived_at: string | null;
}

function backupConfig() {
  const org = process.env.GITHUB_COURSE_BACKUP_ORG;
  const clientId = process.env.GITHUB_COURSE_BACKUP_CLIENT_ID;
  const privateKey = process.env.GITHUB_COURSE_BACKUP_PRIVATE_KEY;
  const installationId = Number(process.env.GITHUB_COURSE_BACKUP_INSTALLATION_ID);
  if (!org || !/^[a-z0-9-]+$/i.test(org) || !clientId || !privateKey || !Number.isSafeInteger(installationId) || installationId <= 0) {
    throw new GitHubSourceError(503, 'The private course backup is unavailable');
  }
  return { org, clientId, privateKey: privateKey.replace(/\\n/g, '\n'), installationId };
}

function tenantForCreator(userId: string): string | null {
  assertAccountActive(userId);
  const user = queryOne<{ deletion_status: string | null }>('SELECT deletion_status FROM users WHERE id = ?', [userId]);
  if (!user || user.deletion_status === 'pending_deletion' || user.deletion_status === 'finalized'
    || !hasPermission(userId, 'course.create')) {
    throw new GitHubSourceError(403, 'Course creation permission is required');
  }
  if (hasPermission(userId, 'tenant.manage')) return null;
  const memberships = query<{ tenant_id: string }>('SELECT tenant_id FROM tenant_users WHERE user_id = ? LIMIT 2', [userId]);
  if (memberships.length > 1) {
    throw new GitHubSourceError(409, 'A single LMS tenant is required for this import');
  }
  return memberships[0]?.tenant_id ?? null;
}

function courseHash(course: Pick<StoredCourse, 'title' | 'description' | 'course_code' | 'sections'>): string {
  return createHash('sha256').update(JSON.stringify([course.title, course.description, course.course_code, course.sections]))
    .digest('hex');
}

function checkDraft(mapping: Mapping, course: Course): StoredCourse | null {
  const existing = queryOne<StoredCourse>(`SELECT title, description, course_code, sections, tenant_id,
    approval_status, archived_at FROM courses WHERE id = ?`, [mapping.course_id]);
  const codeUsed = queryOne('SELECT 1 FROM courses WHERE course_code = ? AND id != ?', [course.courseCode, course.id]);
  if (codeUsed) throw new GitHubSourceError(409, 'This course code is already in use. Update course.json and import again.');
  if (!existing && !mapping.applied_source_sha) return null;
  const rights = new Set(getUserPermissions(mapping.creator_id));
  if (!existing || existing.tenant_id !== mapping.tenant_id || !rights.has('course.manage')
    || !canAccessCourse(mapping.creator_id, mapping.course_id, rights, 'manage')) {
    throw new GitHubSourceError(403, 'You no longer have access to update this course');
  }
  if (existing.archived_at || existing.approval_status !== 'draft') {
    throw new GitHubSourceError(409, 'Only an active draft can be updated from GitHub');
  }
  if (courseHash(existing) !== mapping.applied_course_hash) {
    throw new GitHubSourceError(409, 'This draft has local edits. Your changes have been kept.');
  }
  return existing;
}

function jobView(job: Job) {
  return { id: job.id, status: job.status, sourceSha: job.source_sha, message: job.message,
    courseId: job.status === 'succeeded' ? job.course_id : null };
}

function canOpenImportedCourse(userId: string, courseId: string): boolean {
  const permissions = new Set(getUserPermissions(userId));
  return permissions.has('course.manage') && canAccessCourse(userId, courseId, permissions, 'manage');
}

export async function queueGitHubCourseImport(userId: string, repo: SelectedRepository) {
  const config = githubCourseConfig();
  if (!config) throw new GitHubSourceError(404, 'GitHub course import is disabled');
  const backup = backupConfig();
  const tenantId = tenantForCreator(userId);
  const connection = connectionForUser(userId);
  const token = await githubUserAccessToken(config, userId);
  const { sha } = await openGitHubCourseSource(repo, token);

  return db.transaction(() => {
    if (isWriterHoldActive()) throw new GitHubSourceError(503, 'Course imports are temporarily paused');
    if (!connection || connectionForUser(userId)?.generation !== connection.generation || tenantForCreator(userId) !== tenantId) {
      throw new GitHubSourceError(409, 'Your LMS scope or GitHub connection changed. Start again.');
    }
    execute(`INSERT OR IGNORE INTO github_course_imports
      (course_id, creator_id, tenant_id, source_repository_id, backup_org, backup_marker)
      VALUES (?, ?, ?, ?, ?, ?)`, [randomUUID(), userId, tenantId, repo.id, backup.org, randomUUID()]);
    const mapping = queryOne<Mapping>('SELECT * FROM github_course_imports WHERE creator_id = ? AND source_repository_id = ?',
      [userId, repo.id])!;
    if (mapping.tenant_id !== tenantId || mapping.backup_org.toLowerCase() !== backup.org.toLowerCase()) {
      throw new GitHubSourceError(409, 'The existing import belongs to a different LMS or backup scope');
    }
    const same = queryOne<Job>('SELECT * FROM github_course_import_jobs WHERE course_id = ? AND source_sha = ?',
      [mapping.course_id, sha]);
    if (same?.status === 'succeeded') {
      if (mapping.applied_source_sha !== sha) throw new GitHubSourceError(409, 'This revision is older than the current draft');
      if (!canOpenImportedCourse(userId, same.course_id)) throw new GitHubSourceError(403, 'The imported course is unavailable');
      return jobView(same);
    }
    const active = queryOne<Job>(`SELECT * FROM github_course_import_jobs WHERE course_id = ? AND status IN ('queued', 'running')`,
      [mapping.course_id]);
    if (active) return jobView(active);
    if (same?.status === 'failed') {
      execute(`UPDATE github_course_import_jobs SET status = 'queued', attempt = 0, ready_at = ?,
        source_owner = ?, source_name = ?, connection_generation = ?, message = NULL WHERE id = ?`,
      [Date.now(), repo.owner, repo.name, connection.generation, same.id]);
      return jobView({ ...same, status: 'queued', message: null });
    }
    const id = randomUUID();
    execute(`INSERT INTO github_course_import_jobs
      (id, course_id, source_sha, source_owner, source_name, connection_generation, ready_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, [id, mapping.course_id, sha, repo.owner, repo.name, connection.generation, Date.now()]);
    return jobView(queryOne<Job>('SELECT * FROM github_course_import_jobs WHERE id = ?', [id])!);
  }).immediate();
}

export function getGitHubCourseImport(userId: string, jobId: string) {
  const tenant = tenantForCreator(userId);
  const job = queryOne<Job>(`SELECT j.* FROM github_course_import_jobs j JOIN github_course_imports m ON m.course_id = j.course_id
    WHERE j.id = ? AND m.creator_id = ? AND m.tenant_id IS ?`, [jobId, userId, tenant]);
  if (!job || (job.status === 'succeeded' && !canOpenImportedCourse(userId, job.course_id))) return null;
  return jobView(job);
}

function claim() {
  const now = Date.now();
  execute(`UPDATE github_course_import_jobs SET status = 'failed', message = 'The import stopped. Start it again to retry.',
    lease_token = NULL, lease_expires_at = NULL WHERE status = 'running' AND lease_expires_at <= ? AND attempt >= ?`,
  [now, MAX_ATTEMPTS]);
  return queryOne<Job>(`UPDATE github_course_import_jobs SET status = 'running', attempt = attempt + 1,
    lease_token = ?, lease_expires_at = ?, message = NULL WHERE id = (
      SELECT id FROM github_course_import_jobs WHERE (status = 'queued' AND ready_at <= ?)
        OR (status = 'running' AND lease_expires_at <= ?) ORDER BY ready_at LIMIT 1
    ) RETURNING *`, [randomUUID(), now + LEASE_MS, now, now]);
}

function renew(job: Job): void {
  if (stopping || isWriterHoldActive()) throw new GitHubSourceError(503, 'Course imports are temporarily paused');
  const result = db.prepare(`UPDATE github_course_import_jobs SET lease_expires_at = ?
    WHERE id = ? AND lease_token = ? AND status = 'running' AND lease_expires_at > ?`).run(
    Date.now() + LEASE_MS, job.id, job.lease_token, Date.now());
  if (!result.changes) throw new GitHubSourceError(409, 'The import lease expired');
}

export async function runNextGitHubCourseImport(): Promise<void> {
  if (stopping || isWriterHoldActive()) return;
  const config = githubCourseConfig();
  if (!config) return;
  const backup = backupConfig();
  const job = claim();
  if (!job) return;
  try {
    const mapping = queryOne<Mapping>('SELECT * FROM github_course_imports WHERE course_id = ?', [job.course_id])!;
    const assertScope = () => {
      if (backup.org.toLowerCase() !== mapping.backup_org.toLowerCase()
        || tenantForCreator(mapping.creator_id) !== mapping.tenant_id
        || !hasPermission(mapping.creator_id, 'course.manage')
        || connectionForUser(mapping.creator_id)?.generation !== job.connection_generation) {
        throw new GitHubSourceError(403, 'The LMS or GitHub connection changed during import');
      }
    };
    assertScope();
    const token = await githubUserAccessToken(config, mapping.creator_id);
    const selected = { id: mapping.source_repository_id, owner: job.source_owner, name: job.source_name };
    const source = await openGitHubCourseSource(selected, token, job.source_sha);
    const input = await loadGitHubCoursePackage(mapping.course_id, (path, maxBytes) => {
      renew(job);
      return source.readBlob(path, maxBytes);
    }, { allowVideo: process.env.GITHUB_COURSE_VIDEO_ENABLED === 'true' });
    checkDraft(mapping, input.course);
    assertScope();
    const videoOriginals = resolveCourseVideoOriginals(input.videoReferences, mapping.creator_id, mapping.tenant_id);
    renew(job);

    const request = await githubBackupInstallation(backup)();
    const snapshot = await backUpCourseRevision({
      organization: mapping.backup_org, name: `lms-course-${mapping.course_id}`,
      marker: mapping.backup_marker, repositoryId: mapping.backup_repository_id,
    }, {
      sourceRepositoryId: mapping.source_repository_id, sourceSha: source.sha, digest: input.digest, files: input.files,
      videoOriginals,
    }, (path, method, body) => {
      renew(job);
      return request(path, method, body);
    });
    // A private backup is verified before the local draft becomes visible.
    const freshToken = await githubUserAccessToken(config, mapping.creator_id);
    await openGitHubCourseSource(selected, freshToken, job.source_sha);
    db.transaction(() => {
      renew(job);
      assertScope();
      const currentOriginals = resolveCourseVideoOriginals(input.videoReferences, mapping.creator_id, mapping.tenant_id);
      if (JSON.stringify(currentOriginals) !== JSON.stringify(videoOriginals)) {
        throw new GitHubSourceError(409, 'A private video original changed during import. Import the course again.');
      }
      const course = input.course;
      const existing = checkDraft(mapping, course);
      const record = { title: course.title, description: course.description ?? null, course_code: course.courseCode,
        sections: JSON.stringify(course.sections) };
      if (existing) {
        execute('UPDATE courses SET title = ?, description = ?, course_code = ?, sections = ? WHERE id = ?',
          [record.title, record.description, record.course_code, record.sections, course.id]);
      } else {
        execute(`INSERT INTO courses (id, title, description, course_code, sections, tenant_id, approval_status)
          VALUES (?, ?, ?, ?, ?, ?, 'draft')`,
        [course.id, record.title, record.description, record.course_code, record.sections, mapping.tenant_id]);
        execute('INSERT OR IGNORE INTO course_lecturers (course_id, user_id) VALUES (?, ?)', [course.id, mapping.creator_id]);
      }
      replaceCourseImportVideos(course.id, source.sha, input.videoReferences);
      execute(`UPDATE github_course_imports SET applied_source_sha = ?, applied_course_hash = ?, backup_repository_id = ?
        WHERE course_id = ?`, [source.sha, courseHash(record), snapshot.repositoryId, course.id]);
      execute(`UPDATE github_course_import_jobs SET status = 'succeeded', backup_commit_sha = ?, lease_token = NULL,
        lease_expires_at = NULL WHERE id = ? AND lease_token = ?`, [snapshot.commitSha, job.id, job.lease_token]);
    }).immediate();
  } catch (error) {
    if (isWriterHoldActive()) return;
    const transient = error instanceof GitHubSourceError && [429, 500, 502, 503, 504].includes(error.status);
    const retry = transient && job.attempt < MAX_ATTEMPTS;
    const message = error instanceof CoursePackageError || error instanceof GitHubSourceError
      ? error.message : 'The course import failed. Check server diagnostics for this job.';
    logger.warn({ jobId: job.id, code: error instanceof Error ? error.name : 'unknown', retry }, 'GitHub course import failed');
    execute(`UPDATE github_course_import_jobs SET status = ?, message = ?, ready_at = ?,
      lease_token = NULL, lease_expires_at = NULL WHERE id = ? AND lease_token = ?`,
    [retry ? 'queued' : 'failed', message, Date.now() + 60_000 * 2 ** (job.attempt - 1), job.id, job.lease_token]);
  }
}

export function startGitHubCourseImportWorker(): void {
  if (timer || process.env.GITHUB_COURSE_ENABLED !== 'true' || !process.env.GITHUB_COURSE_BACKUP_ORG) return;
  stopping = false;
  const poll = () => {
    if (running) return;
    running = runNextGitHubCourseImport()
      .catch(() => logger.error('GitHub course import worker could not start an import'))
      .finally(() => { running = null; });
  };
  timer = setInterval(poll, 5_000);
  timer.unref();
  poll();
}

export async function stopGitHubCourseImportWorker(): Promise<void> {
  stopping = true;
  if (timer) clearInterval(timer);
  timer = null;
  await running;
}
