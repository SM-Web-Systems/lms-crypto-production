import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { db } from '../config/database.js';
import { setCourseVideoPrice } from '../services/courseVideoPricing.js';
import { decideCourseVideoRelease, requestCourseVideoRelease } from '../services/courseVideoRelease.js';
import { verifyLinkedYouTubeChannel } from '../services/courseYouTubeConnections.js';
import { YOUTUBE_READ_SCOPE } from '../services/courseYouTubeOAuth.js';
import { authorizeYouTubeRelease } from '../services/courseYouTubeReleaseAccess.js';
import { makeToken } from './helpers/auth.js';

const api = '/api/v1/auth/youtube';
const creatorChannel = `UC${'A'.repeat(22)}`;
const platformChannel = `UC${'P'.repeat(22)}`;
const otherChannel = `UC${'X'.repeat(22)}`;

function actor(role: 'lecturer' | 'student' | 'admin' = 'lecturer', superAdmin = false) {
  const id = randomUUID();
  const email = `${id}@example.invalid`;
  db.prepare('INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)')
    .run(id, 'Synthetic channel owner', email, 'fixture', role);
  if (superAdmin) db.prepare("INSERT INTO user_roles (user_id, role_id) VALUES (?, 'role_super_admin')").run(id);
  return { id, newToken: () => `Bearer ${makeToken({ userId: id, email, role })}` };
}

async function start(authorization: string, kind = 'creator') {
  const result = await request(app).post(`${api}/connections/${kind}/start`).set('Authorization', authorization).expect(200);
  const url = new URL(result.body.data.url);
  const cookies = result.headers['set-cookie'] as unknown as string[];
  return { state: url.searchParams.get('state')!, url, cookie: cookies[0].split(';')[0] };
}

function callback(authorization: string, flow: { state: string; cookie: string }) {
  return request(app).get(`${api}/callback`).set('Authorization', authorization).set('Cookie', flow.cookie)
    .query({ code: 'synthetic-code', state: flow.state });
}

describe('Course YouTube channel links', () => {
  let selectedChannel: string;
  let tokensIssued: number;
  let refreshes: number;
  let revocations: number;
  let revokeFails: boolean;
  let revokedAtGoogle: boolean;
  let challenge: string | null;

  beforeEach(() => {
    selectedChannel = creatorChannel;
    tokensIssued = 0;
    refreshes = 0;
    revocations = 0;
    revokeFails = false;
    revokedAtGoogle = false;
    challenge = null;
    const env = { GITHUB_COURSE_VIDEO_ENABLED: 'true', COURSE_YOUTUBE_ENABLED: 'true',
      COURSE_YOUTUBE_CLIENT_ID: 'fixture-client', COURSE_YOUTUBE_CLIENT_SECRET: 'fixture-secret',
      COURSE_YOUTUBE_CALLBACK_URL: `http://localhost:3001${api}/callback`, COURSE_YOUTUBE_TOKEN_KEY: Buffer.alloc(32, 4).toString('base64'),
      COURSE_YOUTUBE_PLATFORM_CHANNEL_ID: platformChannel, FRONTEND_URL: 'http://localhost:5173' };
    Object.entries(env).forEach(([key, value]) => vi.stubEnv(key, value));
    vi.stubGlobal('fetch', async (input: string | URL, options: RequestInit = {}) => {
      const url = new URL(input);
      if (url.href === 'https://oauth2.googleapis.com/token') {
        const form = new URLSearchParams(String(options.body));
        if (form.get('grant_type') === 'refresh_token') {
          refreshes++;
          if (revokedAtGoogle) return Response.json({ error: 'invalid_grant' }, { status: 400 });
          return Response.json({ access_token: 'fixture-refreshed', expires_in: 3600, token_type: 'Bearer' });
        }
        tokensIssued++;
        if (challenge) expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(challenge);
        return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600,
          token_type: 'Bearer', scope: YOUTUBE_READ_SCOPE });
      }
      if (url.pathname === '/youtube/v3/channels') {
        expect(url.searchParams.get('mine')).toBe('true');
        if (revokedAtGoogle) return new Response(null, { status: 401 });
        return Response.json({ items: [{ id: selectedChannel, snippet: { title: 'Fixture channel' } }] });
      }
      if (url.href === 'https://oauth2.googleapis.com/revoke') {
        revocations++;
        expect(new URLSearchParams(String(options.body)).get('token')).toBe('fixture-refresh');
        return new Response(null, { status: revokeFails ? 502 : 200 });
      }
      throw new Error('Unexpected outbound request');
    });
  });

  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('binds OAuth to the browser and active LMS session and keeps credentials off the response', async () => {
    const owner = actor();
    const auth = owner.newToken();
    const flow = await start(auth);
    challenge = flow.url.searchParams.get('code_challenge');
    expect(flow.url.searchParams.get('scope')).toBe(YOUTUBE_READ_SCOPE);
    expect(flow.url.searchParams.get('code_challenge_method')).toBe('S256');
    await callback(auth, { ...flow, cookie: '' }).expect(303).expect('Location', 'http://localhost:5173/profile?youtube=failed');
    await callback(owner.newToken(), flow).expect(303).expect('Location', 'http://localhost:5173/profile?youtube=failed');
    expect(tokensIssued).toBe(0);
    await callback(auth, flow).expect(303).expect('Location', 'http://localhost:5173/profile?youtube=linked');
    await callback(auth, flow).expect(303).expect('Location', 'http://localhost:5173/profile?youtube=failed');
    const row = db.prepare('SELECT sealed_tokens FROM course_youtube_connections WHERE owner_id = ?').get(owner.id) as { sealed_tokens: string };
    expect(row.sealed_tokens).not.toMatch(/fixture-access|fixture-refresh/);
    const overview = await request(app).get(`${api}/connections`).set('Authorization', auth).expect(200);
    expect(overview.body.data.creator).toEqual({ channelId: creatorChannel, title: 'Fixture channel' });
    expect(JSON.stringify(overview.body)).not.toMatch(/token|sealed_tokens|refresh_token/);
  });

  it('reserves platform linking for super administrators and verifies the configured channel', async () => {
    const student = actor('student').newToken();
    const ordinaryAdmin = actor('admin').newToken();
    const admin = actor('admin', true).newToken();
    await request(app).post(`${api}/connections/creator/start`).set('Authorization', student).expect(403);
    await request(app).post(`${api}/connections/platform/start`).set('Authorization', ordinaryAdmin).expect(403);
    await callback(admin, await start(admin, 'platform')).expect(303).expect('Location', 'http://localhost:5173/profile?youtube=failed');
    expect(db.prepare('SELECT slot FROM course_youtube_connections').all()).toEqual([]);
    selectedChannel = platformChannel;
    await callback(admin, await start(admin, 'platform')).expect(303).expect('Location', 'http://localhost:5173/profile?youtube=linked');
    const overview = await request(app).get(`${api}/connections`).set('Authorization', ordinaryAdmin).expect(200);
    expect(overview.body.data).toMatchObject({ platform: { channelId: platformChannel }, canManagePlatform: false });
  });

  it('makes disconnect authoritative before revocation and retries a failed Google request', async () => {
    const owner = actor();
    const auth = owner.newToken();
    await callback(auth, await start(auth)).expect(303);
    revokeFails = true;
    const unlink = () => request(app).delete(`${api}/connections/creator`).set('Authorization', auth);
    await unlink().expect(503);
    await expect(verifyLinkedYouTubeChannel('creator', owner.id, null, creatorChannel)).rejects.toMatchObject({ statusCode: 401 });
    revokeFails = false;
    await unlink().expect(204);
    expect(revocations).toBe(2);
    expect(db.prepare('SELECT slot FROM course_youtube_connections').all()).toEqual([]);
  });

  it('checks channel identity and the approved creator opt-in, refreshes tokens, and removes revoked connections', async () => {
    const creator = actor();
    const reviewer = actor('admin', true);
    const auth = creator.newToken();
    await callback(auth, await start(auth)).expect(303);
    const id = randomUUID();
    const itemId = randomUUID();
    const sha = 'a'.repeat(40);
    db.prepare('INSERT INTO courses (id, title, course_code) VALUES (?, ?, ?)').run(id, 'Fixture course', id);
    db.prepare('INSERT INTO course_lecturers (course_id, user_id) VALUES (?, ?)').run(id, creator.id);
    db.prepare(`INSERT INTO course_import_videos (course_id, item_id, section_id, lesson_key, title, position, source_sha, youtube_video_id)
      VALUES (?, ?, ?, 'fixture', 'Fixture video', 1, ?, 'fixture_001')`).run(id, itemId, randomUUID(), sha);
    const price = setCourseVideoPrice(creator.id, id, { priceMinor: 0, currency: 'ZAR', expectedRevision: null });
    const requestId = randomUUID();
    requestCourseVideoRelease(creator.id, id, { requestId, priceRevision: price.revision, rightsConfirmed: true,
      videos: [{ itemId, sourceSha: sha, classification: 'core', destinations: [
        { destination: 'creator_youtube', channelId: creatorChannel, visibility: 'private' },
      ] }] });
    decideCourseVideoRelease(reviewer.id, id, requestId, 'approved');
    const allowed = await authorizeYouTubeRelease(id, requestId, itemId, 'creator_youtube');
    expect(allowed).toMatchObject({ channelId: creatorChannel, scopes: [YOUTUBE_READ_SCOPE] });
    const colleague = actor();
    db.prepare('INSERT INTO course_lecturers (course_id, user_id) VALUES (?, ?)').run(id, colleague.id);
    const differentRequester = randomUUID();
    requestCourseVideoRelease(colleague.id, id, { requestId: differentRequester, priceRevision: price.revision, rightsConfirmed: true,
      videos: [{ itemId, sourceSha: sha, classification: 'core', destinations: [
        { destination: 'creator_youtube', channelId: creatorChannel, visibility: 'private' },
      ] }] });
    decideCourseVideoRelease(reviewer.id, id, differentRequester, 'approved');
    await expect(authorizeYouTubeRelease(id, differentRequester, itemId, 'creator_youtube')).rejects.toMatchObject({ statusCode: 401 });
    await expect(authorizeYouTubeRelease(id, requestId, itemId, 'creator_youtube', randomUUID()))
      .rejects.toMatchObject({ statusCode: 401 });
    selectedChannel = otherChannel;
    await expect(authorizeYouTubeRelease(id, requestId, itemId, 'creator_youtube', allowed.generation))
      .rejects.toMatchObject({ statusCode: 401 });
    selectedChannel = creatorChannel;
    db.prepare('UPDATE course_youtube_connections SET access_expires_at = 0').run();
    await expect(authorizeYouTubeRelease(id, requestId, itemId, 'creator_youtube', allowed.generation))
      .resolves.toMatchObject({ accessToken: 'fixture-refreshed' });
    expect(refreshes).toBe(1);
    revokedAtGoogle = true;
    await expect(authorizeYouTubeRelease(id, requestId, itemId, 'creator_youtube')).rejects.toMatchObject({ statusCode: 401 });
    expect(db.prepare('SELECT slot FROM course_youtube_connections').all()).toEqual([]);
  });
});
