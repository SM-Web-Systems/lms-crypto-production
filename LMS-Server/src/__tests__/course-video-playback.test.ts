import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { db } from '../config/database.js';
import { setCourseVideoPrice } from '../services/courseVideoPricing.js';
import { decideCourseVideoRelease, requestCourseVideoRelease } from '../services/courseVideoRelease.js';
import { CourseVideoStore, originalStorageKey } from '../services/courseVideoStore.js';
import { makeToken } from './helpers/auth.js';

const sourceSha = 'a'.repeat(40);
const streamId = 'a'.repeat(32);
const videoId = 'fixture_001';
const channelId = `UC${'P'.repeat(22)}`;
const signedOriginal = 'https://synthetic.s3.example.invalid/private?v=fixture';
const playbackToken = 'fixture.signature.token';

function actor(role: 'student' | 'lecturer' | 'admin') {
  const id = randomUUID();
  const email = `${id}@example.invalid`;
  db.prepare('INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)').run(id, 'Fixture', email, 'test', role);
  if (role === 'admin') db.prepare("INSERT INTO user_roles (user_id, role_id) VALUES (?, 'role_super_admin')").run(id);
  return { id, auth: { Authorization: `Bearer ${makeToken({ userId: id, email, role })}` } };
}

function fixture(paid: boolean) {
  const creator = actor('lecturer');
  const publisher = actor('admin');
  const learner = actor('student');
  const courseId = randomUUID();
  const itemId = randomUUID();
  const requestId = randomUUID();
  const assetId = paid ? randomUUID() : null;
  db.prepare("INSERT INTO courses (id, title, course_code, approval_status) VALUES (?, ?, ?, 'draft')").run(courseId, 'Fixture course', courseId);
  db.prepare('INSERT INTO course_lecturers (course_id, user_id) VALUES (?, ?)').run(courseId, creator.id);
  db.prepare('INSERT INTO user_course_codes (user_id, course_code) VALUES (?, ?)').run(learner.id, courseId);
  if (assetId) db.prepare(`INSERT INTO course_video_assets
    (id, owner_id, storage_key, storage_version, sha256, byte_length, verified_at) VALUES (?, ?, ?, 'v1', ?, ?, ?)`)
    .run(assetId, creator.id, originalStorageKey(assetId), '1'.repeat(64), 4096, Date.now());
  db.prepare(`INSERT INTO course_import_videos
    (course_id, item_id, section_id, lesson_key, title, position, source_sha, youtube_video_id, asset_id)
    VALUES (?, ?, ?, 'fixture', 'Fixture video', 1, ?, ?, ?)`).run(courseId, itemId, randomUUID(), sourceSha,
    paid ? null : videoId, assetId);
  const price = setCourseVideoPrice(creator.id, courseId, { priceMinor: paid ? 20000 : 0, currency: 'ZAR', expectedRevision: null });
  requestCourseVideoRelease(creator.id, courseId, { requestId, priceRevision: price.revision, rightsConfirmed: !paid,
    videos: [{ itemId, sourceSha, classification: 'core', destinations: [paid ? { destination: 'lms' }
      : { destination: 'platform_youtube', channelId, visibility: 'public' }] }] });
  decideCourseVideoRelease(publisher.id, courseId, requestId, 'approved');
  const url = `/api/v1/courses/${courseId}`;
  const release = `${url}/video-release`;
  const submit = () => request(app).post(`${url}/submit-for-approval`).set(creator.auth);
  const approve = () => request(app).post(`${url}/approve`).set(publisher.auth);
  const prepare = () => request(app).post(`${release}/requests/${requestId}/playback`).set(creator.auth).send({ itemId, confirmed: true });
  const playback = () => request(app).get(`${url}/lessons/${itemId}/playback`).set(learner.auth);
  const publicVideo = () => request(app).get(`${url}/lessons/${itemId}/public-video`);
  const entitlement = `${release}/entitlements/${learner.id}`;
  return { creator, publisher, learner, courseId, itemId, requestId, assetId, price, url, entitlement, submit, approve, prepare, playback, publicVideo };
}

describe('Learner course video playback', () => {
  let readyToStream: boolean;
  let requiresSigned: boolean;
  let tokenCalls: number;
  let onToken: (() => void) | undefined;

  beforeEach(() => {
    readyToStream = false;
    requiresSigned = true;
    tokenCalls = 0;
    onToken = undefined;
    for (const [key, value] of Object.entries({ GITHUB_COURSE_VIDEO_ENABLED: 'true', COURSE_VIDEO_PLAYBACK_ENABLED: 'true',
      COURSE_VIDEO_STREAM_ACCOUNT_ID: 'a'.repeat(32), COURSE_VIDEO_STREAM_API_TOKEN: 'synthetic-token',
      COURSE_VIDEO_STREAM_HOST: 'customer-synthetic.cloudflarestream.com', COURSE_VIDEO_AWS_REGION: 'us-east-1',
      COURSE_VIDEO_AWS_BUCKET: 'synthetic', COURSE_VIDEO_AWS_ACCOUNT_ID: '123456789012' })) vi.stubEnv(key, value);
    vi.spyOn(CourseVideoStore.prototype, 'signOriginalForIngest').mockResolvedValue(signedOriginal);
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const url = new URL(input);
      expect(url.origin).toBe('https://api.cloudflare.com');
      if (url.pathname.endsWith('/copy')) {
        expect(JSON.parse(String(init.body))).toMatchObject({ requireSignedURLs: true, url: signedOriginal });
      }
      if (url.pathname.endsWith('/token')) {
        tokenCalls++;
        const tokenOptions = JSON.parse(String(init.body));
        expect(tokenOptions.downloadable).toBe(false);
        expect(tokenOptions.exp).toBeGreaterThan(Date.now() / 1000);
        expect(tokenOptions.exp).toBeLessThanOrEqual(Date.now() / 1000 + 300);
        onToken?.();
        return Response.json({ success: true, result: { token: playbackToken } });
      }
      return Response.json({ success: true, result: { uid: streamId, readyToStream, requireSignedURLs: requiresSigned } });
    });
  });

  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('unblocks approval only after verified public YouTube delivery and then supports free viewing', async () => {
    const f = fixture(false);
    await f.submit().expect(409);
    db.prepare(`INSERT INTO course_youtube_deliveries
      (id, course_id, request_id, item_id, destination, channel_id, generation, source_fingerprint, classification, visibility,
        metadata, video_id, state, ready_at, created_at, public_possible)
      VALUES (?, ?, ?, ?, 'platform_youtube', ?, 'fixture', ?, 'core', 'public', '{}', ?, 'succeeded', 0, 0, 1)`)
      .run(randomUUID(), f.courseId, f.requestId, f.itemId, channelId, `youtube:${videoId}`, videoId);
    await f.publicVideo().expect(404);
    await f.submit().expect(200);
    await f.approve().expect(200);
    expect((await f.publicVideo().expect(200)).body.data).toEqual({ provider: 'youtube', videoId });
    expect((await f.playback().expect(200)).body.data).toEqual({ provider: 'youtube', videoId });
    decideCourseVideoRelease(f.creator.id, f.courseId, f.requestId, 'revoked');
    await f.publicVideo().expect(404);
    await f.playback().expect(404);
  });

  it('keeps the private original and playback token out of course data and requires paid entitlement', async () => {
    const f = fixture(true);
    expect((await f.prepare().expect(200)).body.data).toEqual({ itemId: f.itemId, state: 'processing' });
    await f.submit().expect(409);
    readyToStream = true;
    expect((await f.prepare().expect(200)).body.data.state).toBe('ready');
    await f.submit().expect(200);
    await f.approve().expect(200);
    await f.publicVideo().expect(404);
    const manifest = (await request(app).get(`${f.url}/content-manifest`).set(f.learner.auth).expect(200)).body.data;
    expect(manifest.lessons).toMatchObject([{ id: f.itemId, ready: true, entitlementRequired: true, downloadUrl: null, youtubeId: null }]);
    expect(JSON.stringify(manifest)).not.toMatch(/cloudflarestream|fixture\.signature\.token|course-originals/);
    await f.playback().expect(403);
    expect(tokenCalls).toBe(0);
    const receipt = { paymentReference: 'fixture-receipt-01', priceRevision: f.price.revision, expiresAt: null };
    await request(app).put(f.entitlement).set(f.creator.auth).send(receipt).expect(403);
    await request(app).put(f.entitlement).set(f.publisher.auth).send(receipt).expect(200);
    const played = await f.playback().expect(200);
    expect(played.headers['cache-control']).toBe('private, no-store');
    expect(played.body.data).toMatchObject({ provider: 'stream', iframeUrl: `https://customer-synthetic.cloudflarestream.com/${playbackToken}/iframe` });
    expect(JSON.stringify(played.body)).not.toContain(signedOriginal);
    requiresSigned = false;
    await f.playback().expect(503);
    expect(tokenCalls).toBe(1);
    requiresSigned = true;

    onToken = () => { db.prepare('UPDATE course_video_entitlements SET revoked_at = ? WHERE course_id = ? AND user_id = ?')
      .run(Date.now(), f.courseId, f.learner.id); };
    const refused = await f.playback().expect(403);
    expect(JSON.stringify(refused.body)).not.toContain(playbackToken);
    await request(app).delete(f.entitlement).set(f.publisher.auth).expect(204);
    await request(app).put(f.entitlement).set(f.publisher.auth).send(receipt).expect(409);
    const expiry = Date.now() + 120_000;
    await request(app).put(f.entitlement).set(f.publisher.auth).send({ ...receipt, paymentReference: 'new-receipt', expiresAt: expiry }).expect(200);
    await request(app).put(f.entitlement).set(f.publisher.auth).send(receipt).expect(409);
    db.prepare('UPDATE course_video_entitlements SET expires_at = 1').run();
    await f.playback().expect(403);
    expect(tokenCalls).toBe(2);
  });
});
