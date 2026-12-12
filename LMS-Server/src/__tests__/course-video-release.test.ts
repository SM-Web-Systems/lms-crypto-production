import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { db } from '../config/database.js';
import { getAuthorizedCourseVideoTarget, reserveCourseVideoPublicExposure } from '../services/courseVideoRelease.js';
import { makeToken } from './helpers/auth.js';

const sourceSha = 'a'.repeat(40);
const channelId = `UC${'A'.repeat(22)}`;
const creatorChannel = `UC${'B'.repeat(22)}`;
const lms = { destination: 'lms' };
const publicPlatform = { destination: 'platform_youtube', channelId, visibility: 'public' };
const privateCreator = { destination: 'creator_youtube', channelId: creatorChannel, visibility: 'private' };

function actor(tier: 'lecturer' | 'admin' | 'admin2' | 'super_admin' = 'lecturer', tenantId?: string, tenantRole = 'admin') {
  const id = randomUUID();
  const email = `${id}@example.invalid`;
  const role = tier === 'lecturer' ? 'lecturer' : 'admin';
  db.prepare('INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)')
    .run(id, 'Video release fixture', email, 'fixture', role);
  if (tier === 'admin2' || tier === 'super_admin') {
    db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(id, `role_${tier}`);
  }
  if (tenantId) db.prepare('INSERT INTO tenant_users (tenant_id, user_id, tenant_role) VALUES (?, ?, ?)').run(tenantId, id, tenantRole);
  return { id, auth: { Authorization: `Bearer ${makeToken({ userId: id, email, role })}` } };
}

function tenant() {
  const id = randomUUID();
  db.prepare('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)').run(id, 'Video tenant fixture', id);
  return id;
}

function course(ownerId: string, tenantId: string, sharedAssetId?: string) {
  const id = randomUUID();
  const assetId = sharedAssetId ?? randomUUID();
  const core = randomUUID();
  const preview = randomUUID();
  db.prepare("INSERT INTO courses (id, title, course_code, tenant_id, approval_status) VALUES (?, ?, ?, ?, 'draft')")
    .run(id, 'Fixture course', id, tenantId);
  db.prepare('INSERT INTO course_lecturers (course_id, user_id) VALUES (?, ?)').run(id, ownerId);
  if (!sharedAssetId) {
    db.prepare(`INSERT INTO course_video_assets
      (id, owner_id, tenant_id, storage_key, storage_version, sha256, byte_length, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      assetId, ownerId, tenantId, assetId, 'v1', '1'.repeat(64), 100, Date.now());
  }
  const sectionId = randomUUID();
  const add = db.prepare(`INSERT INTO course_import_videos
    (course_id, item_id, section_id, lesson_key, title, position, source_sha, youtube_video_id, asset_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  add.run(id, core, sectionId, 'core', 'Core lecture', 1, sourceSha, null, assetId);
  add.run(id, preview, sectionId, 'preview', 'Course preview', 2, sourceSha, 'fixture_001', null);
  return { id, assetId, core, preview, url: `/api/v1/courses/${id}/video-release` };
}

function target(itemId: string, classification: 'core' | 'preview', ...destinations: object[]) {
  return { itemId, sourceSha, classification, destinations };
}

async function price(url: string, auth: { Authorization: string }, priceMinor: number, expectedRevision: string | null = null) {
  return (await request(app).put(`${url}/price`).set(auth).send({ priceMinor, currency: 'ZAR', expectedRevision }).expect(200)).body.data;
}

describe('Scoped course video pricing and release', () => {
  beforeEach(() => { vi.stubEnv('GITHUB_COURSE_VIDEO_ENABLED', 'true'); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('lets assigned lecturers and tenant managers set a video price without changing certificate pricing', async () => {
    const tenantId = tenant();
    const creator = actor('lecturer', tenantId, 'lecturer');
    const tenantManager = actor('lecturer', tenantId);
    const outsider = actor('admin2', tenant());
    const { id, url } = course(creator.id, tenantId);
    db.prepare('INSERT INTO course_pricing (id, course_id, price_cents, currency, tiers_enabled) VALUES (?, ?, ?, ?, ?)')
      .run(randomUUID(), id, 899, 'USD', 'paid_only');
    expect((await request(app).get(url).set(creator.auth).expect(200)).body.data).toMatchObject({ price: null, canApprove: false });
    await request(app).put(`${url}/price`).set(outsider.auth).send({ priceMinor: 0, currency: 'ZAR', expectedRevision: null }).expect(403);
    const free = await price(url, creator.auth, 0);
    expect(free).toMatchObject({ priceMinor: 0, currency: 'ZAR' });
    await request(app).put(`${url}/price`).set(creator.auth).send({ priceMinor: 200, currency: 'USD', expectedRevision: null }).expect(409);
    const paid = await price(url, tenantManager.auth, 10000, free.revision);
    expect(paid.revision).not.toBe(free.revision);
    expect(db.prepare('SELECT price_cents, currency, tiers_enabled FROM course_pricing WHERE course_id = ?').get(id))
      .toEqual({ price_cents: 899, currency: 'USD', tiers_enabled: 'paid_only' });
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE target_id = ? AND action = 'course_video.price_set'").get(id))
      .toEqual({ n: 2 });
    vi.stubEnv('GITHUB_COURSE_VIDEO_ENABLED', 'false');
    await request(app).get(url).set(creator.auth).expect(404);
  });

  it('approves a mixed batch in scope while keeping paid core in the LMS', async () => {
    const tenantId = tenant();
    const creator = actor('lecturer', tenantId, 'lecturer');
    const regularAdmin = actor('admin', tenantId);
    const reviewer = actor('admin2', tenantId);
    const outsider = actor('admin2', tenant());
    const { id, core, preview, url } = course(creator.id, tenantId);
    const { revision } = await price(url, creator.auth, 10000);
    const create = (videos: object[], rightsConfirmed = true, requestId = randomUUID()) => request(app).post(`${url}/requests`)
      .set(creator.auth).send({ requestId, priceRevision: revision, rightsConfirmed, videos });
    const paidCore = await create([target(core, 'core', privateCreator)]).expect(409);
    expect(paidCore.body.error.code).toBe('COURSE_VIDEO_PAID_CORE');
    await create([target(preview, 'core', lms)]).expect(409);
    await create([target(preview, 'preview', publicPlatform)], false).expect(400);
    await create([target(preview, 'preview', publicPlatform, { ...privateCreator, channelId })]).expect(400);

    const requestId = randomUUID();
    const selections = [target(core, 'core', lms), target(preview, 'preview', publicPlatform, privateCreator)];
    const result = (await create(selections, true, requestId).expect(201)).body.data;
    expect(result).toMatchObject({ id: requestId, state: 'pending', priceMinor: 10000 });
    expect((await create([...selections].reverse(), true, requestId).expect(201)).body.data).toEqual(result);
    await create([target(core, 'core', lms)], true, requestId).expect(409);
    const approve = (auth: { Authorization: string }) => request(app).post(`${url}/requests/${requestId}/approve`).set(auth);
    await approve(creator.auth).expect(403);
    await approve(regularAdmin.auth).expect(403);
    await approve(outsider.auth).expect(403);
    const accepted = (await approve(reviewer.auth).expect(200)).body.data;
    expect(accepted).toMatchObject({ state: 'approved', reviewedBy: reviewer.id });
    expect(accepted.targets).toHaveLength(3);
    expect(getAuthorizedCourseVideoTarget(id, requestId, preview, 'creator_youtube'))
      .toMatchObject({ channelId: creatorChannel, visibility: 'private' });
    expect(() => reserveCourseVideoPublicExposure(id, requestId, preview, 'creator_youtube'))
      .toThrow('Public visibility was not approved');
    const state = (await request(app).get(url).set(reviewer.auth).expect(200)).body.data;
    expect(JSON.stringify(state)).not.toMatch(/sourceFingerprint|fixture_001|storageKey/);
  });

  it('invalidates approvals when pricing, media revisions or approver rights change', async () => {
    const tenantId = tenant();
    const creator = actor('lecturer', tenantId, 'lecturer');
    const reviewer = actor('super_admin');
    const { id, core, url } = course(creator.id, tenantId);
    async function prepare(priceRevision: string, revision = sourceSha) {
      const requestId = randomUUID();
      await request(app).post(`${url}/requests`).set(creator.auth).send({ requestId, priceRevision,
        rightsConfirmed: true, videos: [{ ...target(core, 'core', publicPlatform), sourceSha: revision }] }).expect(201);
      return { requestId, approve: () => request(app).post(`${url}/requests/${requestId}/approve`).set(reviewer.auth) };
    }
    const first = await price(url, creator.auth, 0);
    const old = await prepare(first.revision);
    const previouslyApproved = await prepare(first.revision);
    await previouslyApproved.approve().expect(200);
    const second = await price(url, creator.auth, 1, first.revision);
    await old.approve().expect(409);
    expect(() => reserveCourseVideoPublicExposure(id, previouslyApproved.requestId, core, 'platform_youtube'))
      .toThrow('current price');
    const third = await price(url, creator.auth, 0, second.revision);
    const selected = await prepare(third.revision);
    await selected.approve().expect(200);
    const changedSha = 'b'.repeat(40);
    db.prepare('UPDATE course_import_videos SET source_sha = ? WHERE item_id = ?').run(changedSha, core);
    expect(() => reserveCourseVideoPublicExposure(id, selected.requestId, core, 'platform_youtube')).toThrow('revision changed');
    const updated = await prepare(third.revision, changedSha);
    await updated.approve().expect(200);
    db.prepare("DELETE FROM user_roles WHERE user_id = ? AND role_id = 'role_super_admin'").run(reviewer.id);
    expect(() => reserveCourseVideoPublicExposure(id, updated.requestId, core, 'platform_youtube'))
      .toThrow('cannot manage this course');
  });

  it('locks pricing after a public exposure reservation and rejects a known public original as paid core', async () => {
    const tenantId = tenant();
    const creator = actor('lecturer', tenantId, 'lecturer');
    const reviewer = actor('admin2', tenantId);
    const { id, core, assetId, url } = course(creator.id, tenantId);
    const first = await price(url, creator.auth, 0);
    const requestId = randomUUID();
    await request(app).post(`${url}/requests`).set(creator.auth).send({ requestId, priceRevision: first.revision,
      rightsConfirmed: true, videos: [target(core, 'core', publicPlatform)] }).expect(201);
    await request(app).post(`${url}/requests/${requestId}/approve`).set(reviewer.auth).expect(200);
    reserveCourseVideoPublicExposure(id, requestId, core, 'platform_youtube');
    const change = await request(app).put(`${url}/price`).set(creator.auth)
      .send({ priceMinor: 10000, currency: 'ZAR', expectedRevision: first.revision }).expect(409);
    expect(change.body.error.code).toBe('COURSE_VIDEO_PUBLIC_EXPOSURE');
    await request(app).post(`${url}/requests/${requestId}/revoke`).set(creator.auth).expect(200);
    await request(app).put(`${url}/price`).set(creator.auth)
      .send({ priceMinor: 10000, currency: 'ZAR', expectedRevision: first.revision }).expect(409);

    const second = course(creator.id, tenantId, assetId);
    const paid = await price(second.url, creator.auth, 10000);
    const reused = await request(app).post(`${second.url}/requests`).set(creator.auth).send({ requestId: randomUUID(),
      priceRevision: paid.revision, rightsConfirmed: false, videos: [target(second.core, 'core', lms)] }).expect(409);
    expect(reused.body.error.code).toBe('COURSE_VIDEO_PUBLIC_EXPOSURE');
  });

  it('rejects a new public write for a source already approved as paid core in another course', async () => {
    const tenantId = tenant();
    const creator = actor('lecturer', tenantId, 'lecturer');
    const reviewer = actor('admin2', tenantId);
    const paid = course(creator.id, tenantId);
    const free = course(creator.id, tenantId, paid.assetId);
    for (const [fixture, amount, destination] of [[paid, 200, lms], [free, 0, publicPlatform]] as const) {
      const { revision } = await price(fixture.url, creator.auth, amount);
      const requestId = randomUUID();
      await request(app).post(`${fixture.url}/requests`).set(creator.auth).send({ requestId, priceRevision: revision,
        rightsConfirmed: true, videos: [target(fixture.core, 'core', destination)] }).expect(201);
      await request(app).post(`${fixture.url}/requests/${requestId}/approve`).set(reviewer.auth).expect(200);
      if (!amount) expect(() => reserveCourseVideoPublicExposure(fixture.id, requestId, fixture.core, 'platform_youtube'))
        .toThrow('approved as paid core');
    }
  });
});
