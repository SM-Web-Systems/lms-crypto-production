import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { db } from '../config/database.js';
import { githubCourseConfig, saveGitHubConnection } from '../services/githubCourseConnections.js';
import { runNextGitHubCourseImport } from '../services/githubCourseImportJobs.js';
import { makeToken } from './helpers/auth.js';

const API = '/api/v1/auth/github/imports';
const fixture = new URL('../../../docs/github-course-import/template/', import.meta.url);
const fixtureFiles = ['course.json', 'lessons/welcome.md', 'lessons/first-lesson.md'];
const treeSha = 'a'.repeat(40);
const initialBackupCommit = 'b'.repeat(40);
const backupTree = 'c'.repeat(40);
const backupCommit = 'd'.repeat(40);
const repo = { repositoryId: 90, owner: 'author', name: 'private-course' };
const signingKey = generateKeyPairSync('rsa', { modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' },
}).privateKey;

function creator() {
  const id = randomUUID();
  const email = `${id}@example.invalid`;
  db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, 'lecturer')")
    .run(id, 'Fixture lecturer', email, 'fixture');
  saveGitHubConnection(githubCourseConfig()!, id, { id: Math.floor(Math.random() * 100_000_000) + 1, login: 'fixture' }, {
    accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh', expiresIn: 1200, refreshTokenExpiresIn: 2000,
  });
  return { id, token: makeToken({ userId: id, email, role: 'lecturer' }) };
}

describe('GitHub import from creator repo to LMS and organization backup', () => {
  let sourceSha: string;
  let backupHead: string;
  let backupName: string;
  let backupDescription: string;
  let failBackup: boolean;
  let changed: boolean;

  beforeEach(() => {
    sourceSha = 'e'.repeat(40);
    backupHead = initialBackupCommit;
    backupName = '';
    backupDescription = '';
    failBackup = false;
    changed = false;
    const env = {
      GITHUB_COURSE_ENABLED: 'true',
      GITHUB_COURSE_CLIENT_ID: 'source-fixture',
      GITHUB_COURSE_CLIENT_SECRET: 'source-secret',
      GITHUB_COURSE_CALLBACK_URL: 'http://localhost:3001/api/v1/auth/github/callback',
      GITHUB_COURSE_TOKEN_KEY: Buffer.alloc(32, 3).toString('base64'),
      GITHUB_COURSE_APP_SLUG: 'source-fixture',
      GITHUB_COURSE_BACKUP_ORG: 'fixture-backups',
      GITHUB_COURSE_BACKUP_CLIENT_ID: 'backup-fixture',
      GITHUB_COURSE_BACKUP_PRIVATE_KEY: signingKey,
      GITHUB_COURSE_BACKUP_INSTALLATION_ID: '1',
      FRONTEND_URL: 'http://localhost:5173',
      WRITER_HOLD_FILE: join(tmpdir(), `github-course-test-${randomUUID()}`),
    };
    Object.entries(env).forEach(([name, value]) => vi.stubEnv(name, value));
    vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
      const path = new URL(input).pathname;
      const method = init.method ?? 'GET';
      if (path === '/repos/author/private-course') return Response.json({ id: 90, private: true, default_branch: 'main' });
      if (path.startsWith('/repos/author/private-course/commits/')) {
        return Response.json({ sha: sourceSha, commit: { tree: { sha: treeSha } } });
      }
      if (path.endsWith(`/git/trees/${treeSha}`)) return Response.json({
        truncated: false, tree: fixtureFiles.map((file, index) => ({
          type: 'blob', mode: '100644', path: file, sha: String(index + 1).repeat(40),
        })),
      });
      if (path.startsWith('/repos/author/private-course/git/blobs/')) {
        const file = fixtureFiles[Number(path.split('/').at(-1)?.[0]) - 1];
        return new Response(changed && file === 'lessons/welcome.md'
          ? '# Updated welcome' : readFileSync(new URL(file, fixture), 'utf8'));
      }
      if (path === '/app/installations/1/access_tokens') return Response.json({ token: 'synthetic-backup' });
      if (path === '/orgs/fixture-backups/repos') {
        const body = JSON.parse(String(init.body));
        backupName = body.name;
        backupDescription = body.description;
      }
      if (path === '/orgs/fixture-backups/repos' || path === `/repos/fixture-backups/${backupName}`) {
        if (!backupName) return new Response(null, { status: 404 });
        return Response.json({ id: 99, name: backupName, description: backupDescription, private: true,
          visibility: 'private', owner: { login: 'fixture-backups' }, default_branch: 'main' });
      }
      if (path.endsWith('/actions/permissions')) return failBackup
        ? new Response(null, { status: 503 }) : Response.json({ enabled: false });
      if (path.endsWith('/git/ref/heads/main')) return Response.json({ object: { sha: backupHead } });
      if (path.endsWith('/git/refs/heads/main')) {
        backupHead = backupCommit;
        return Response.json({});
      }
      if (path.includes('/git/commits/')) return Response.json({ tree: { sha: treeSha }, message: 'before snapshot' });
      if (path.endsWith('/git/trees') && method === 'POST') return Response.json({ sha: backupTree });
      if (path.endsWith('/git/commits') && method === 'POST') return Response.json({ sha: backupCommit });
      return new Response(null, { status: 404 });
    });
  });

  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('reserves one job, recovers a backup failure, updates the same draft, and preserves local changes', async () => {
    const actor = creator();
    const other = creator();
    const enqueue = () => request(app).post(API).set('Authorization', `Bearer ${actor.token}`).send(repo);
    const status = (id: string) => request(app).get(`${API}/${id}`).set('Authorization', `Bearer ${actor.token}`);

    const [first, duplicate] = await Promise.all([enqueue().expect(202), enqueue().expect(202)]);
    const job = first.body.data.id;
    expect(duplicate.body.data.id).toBe(job);
    await request(app).get(`${API}/${job}`).set('Authorization', `Bearer ${other.token}`).expect(404);

    failBackup = true;
    await runNextGitHubCourseImport();
    expect((await status(job).expect(200)).body.data).toMatchObject({ status: 'queued', courseId: null });
    expect(db.prepare("SELECT id FROM courses WHERE course_code = 'COURSE-AUTHORING-101'").get()).toBeUndefined();

    failBackup = false;
    db.prepare('UPDATE github_course_import_jobs SET ready_at = 0 WHERE id = ?').run(job);
    await runNextGitHubCourseImport();
    const success = (await status(job).expect(200)).body.data;
    expect(success).toMatchObject({ status: 'succeeded', sourceSha, courseId: expect.any(String) });
    const courseId = success.courseId;
    const loaded = () => db.prepare('SELECT title, sections, approval_status FROM courses WHERE id = ?')
      .get(courseId) as { title: string; sections: string; approval_status: string };
    expect(loaded().approval_status).toBe('draft');
    expect((await enqueue().expect(200)).body.data.courseId).toBe(courseId);

    sourceSha = 'f'.repeat(40);
    changed = true;
    const update = (await enqueue().expect(202)).body.data.id;
    await runNextGitHubCourseImport();
    expect((await status(update).expect(200)).body.data).toMatchObject({ courseId, status: 'succeeded' });
    expect(loaded().sections).toContain('Updated welcome');

    db.prepare("UPDATE courses SET title = 'My local edits' WHERE id = ?").run(courseId);
    sourceSha = '9'.repeat(40);
    const conflict = (await enqueue().expect(202)).body.data.id;
    await runNextGitHubCourseImport();
    expect((await status(conflict).expect(200)).body.data).toMatchObject({
      status: 'failed', message: expect.stringContaining('local edits'),
    });
    expect(loaded().title).toBe('My local edits');
  });
});
