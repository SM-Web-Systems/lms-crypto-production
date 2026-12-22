import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { db } from '../config/database.js';
import { makeToken } from './helpers/auth.js';

const API = '/api/v1/auth/github';
const SITE = 'http://localhost:5173';
const PROFILE = { id: 4911, login: 'test-creator' };

function user(role: 'lecturer' | 'student') {
  const id = randomUUID();
  const email = `${id}@example.invalid`;
  db.prepare('INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)')
    .run(id, 'Synthetic creator', email, 'test-fixture', role);
  return { id, token: makeToken({ userId: id, email, role }) };
}

function cookie(res: request.Response, name: string) {
  const items = res.headers['set-cookie'] as unknown as string[];
  return items.find(item => item.startsWith(`${name}=`))!.split(';')[0];
}

async function startLink(token: string) {
  const res = await request(app).post(`${API}/link`).set('Authorization', `Bearer ${token}`).expect(200);
  const url = new URL(res.body.data.url);
  return { state: url.searchParams.get('state')!, cookie: cookie(res, 'lms_github_oauth') };
}

describe('GitHub creator connection', () => {
  const provider = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === '/login/oauth/access_token') return Response.json({
      access_token: 'fixture-token', refresh_token: 'fixture-refresh',
      expires_in: 28800, refresh_token_expires_in: 100000, token_type: 'bearer',
    });
    if (url.pathname === '/user') return Response.json(PROFILE);
    if (url.pathname === '/user/installations') return Response.json({
      total_count: 1, installations: [{ id: 100, account: { login: 'test-creator' } }],
    });
    if (url.pathname === '/user/installations/100/repositories') return Response.json({
      total_count: 1, repositories: [{ id: 200, name: 'private-course', owner: { login: 'test-creator' }, private: true }],
    });
    return new Response(null, { status: 404 });
  });

  beforeEach(() => {
    db.exec("ALTER TABLE users ADD COLUMN auth_provider TEXT DEFAULT 'local'");
    vi.stubEnv('GITHUB_COURSE_ENABLED', 'true');
    vi.stubEnv('GITHUB_COURSE_SIGN_IN_ENABLED', 'true');
    vi.stubEnv('GITHUB_COURSE_APP_SLUG', 'synthetic-app');
    vi.stubEnv('GITHUB_COURSE_CLIENT_ID', 'synthetic-client');
    vi.stubEnv('GITHUB_COURSE_CLIENT_SECRET', 'synthetic-secret');
    vi.stubEnv('GITHUB_COURSE_CALLBACK_URL', 'http://localhost:3001/api/v1/auth/github/callback');
    vi.stubEnv('GITHUB_COURSE_TOKEN_KEY', Buffer.alloc(32, 3).toString('base64'));
    vi.stubEnv('FRONTEND_URL', SITE);
    vi.stubGlobal('fetch', provider);
    provider.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('links explicitly, sees a private repo, permits linked sign-in and invalidates it when disconnected', async () => {
    const creator = user('lecturer');
    const link = await startLink(creator.token);
    const callback = () => request(app).get(`${API}/callback`)
      .query({ state: link.state, code: 'synthetic-code' }).set('Authorization', `Bearer ${creator.token}`);
    await callback().expect(401);
    expect(provider).not.toHaveBeenCalled();
    await callback().set('Cookie', link.cookie).expect(303).expect('Location', `${SITE}/profile?github=linked`);
    await callback().set('Cookie', link.cookie).expect(401);
    const saved = db.prepare('SELECT sealed_tokens FROM github_course_connections WHERE user_id = ?')
      .get(creator.id) as { sealed_tokens: string };
    expect(saved.sealed_tokens).not.toContain('fixture-token');

    const listed = await request(app).get(`${API}/repositories?installationId=100`)
      .set('Authorization', `Bearer ${creator.token}`).expect(200);
    expect(listed.body.data.repositories).toMatchObject([{ id: 200, name: 'private-course', private: true }]);

    const signIn = await request(app).get(`${API}/login`).expect(302);
    const signedIn = await request(app).get(`${API}/callback`).query({
      state: new URL(signIn.headers.location).searchParams.get('state'), code: 'synthetic-login',
    }).set('Cookie', cookie(signIn, 'lms_github_oauth')).expect(303);
    const session = cookie(signedIn, 'lms_session');
    await request(app).get(`${API}/connection`).set('Cookie', session).expect(200);
    await request(app).delete(`${API}/connection`).set('Authorization', `Bearer ${creator.token}`).expect(204);
    await request(app).get(`${API}/connection`).set('Cookie', session).expect(401);
  });

  it('rejects role denial, browser callbacks from a different LMS session and unlinked sign-in', async () => {
    const learner = user('student');
    const creator = user('lecturer');
    const other = user('lecturer');
    await request(app).post(`${API}/link`).set('Authorization', `Bearer ${learner.token}`).expect(403);
    const unlinked = await request(app).get(`${API}/repositories?installationId=100`)
      .set('Authorization', `Bearer ${creator.token}`).expect(409);
    expect(unlinked.body.error.code).toBe('GITHUB_RECONNECT_REQUIRED');
    const link = await startLink(creator.token);
    await request(app).get(`${API}/callback`).query({ state: link.state, code: 'synthetic-code' })
      .set('Cookie', link.cookie).set('Authorization', `Bearer ${other.token}`)
      .expect(303).expect('Location', `${SITE}/profile?github=failed`);
    expect(provider).not.toHaveBeenCalled();
    const signIn = await request(app).get(`${API}/login`).expect(302);
    await request(app).get(`${API}/callback`).query({
      state: new URL(signIn.headers.location).searchParams.get('state'), code: 'synthetic-login',
    }).set('Cookie', cookie(signIn, 'lms_github_oauth')).expect(303).expect('Location', `${SITE}/login?github=failed`)
      .expect(response => expect(response.headers['set-cookie']?.join(';') ?? '').not.toContain('lms_session='));
  });
});
