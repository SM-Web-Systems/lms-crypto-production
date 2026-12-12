import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { db } from '../config/database.js';
import { setCourseVideoPrice } from '../services/courseVideoPricing.js';
import { decideCourseVideoRelease, requestCourseVideoRelease } from '../services/courseVideoRelease.js';
import { makeToken } from './helpers/auth.js';

const priceMinor = 23000;
const currency = 'ZAR';
const checkoutUrl = 'https://checkout.paystack.com/fixture';

function actor(role: 'lecturer' | 'student' | 'admin') {
  const id = randomUUID();
  const email = `${id}@example.invalid`;
  db.prepare('INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)').run(id, 'Fixture', email, 'test', role);
  if (role === 'admin') db.prepare("INSERT INTO user_roles (user_id, role_id) VALUES (?, 'role_super_admin')").run(id);
  return { id, email, auth: { Authorization: `Bearer ${makeToken({ userId: id, email, role })}` } };
}

function fixture() {
  const owner = actor('lecturer');
  const publisher = actor('admin');
  const learner = actor('student');
  const other = actor('student');
  const courseId = randomUUID();
  const assetId = randomUUID();
  const itemId = randomUUID();
  const requestId = randomUUID();
  const sha = 'a'.repeat(40);
  db.prepare("INSERT INTO courses (id, title, course_code, approval_status) VALUES (?, ?, ?, 'approved')").run(courseId, 'Paid fixture', courseId);
  db.prepare('INSERT INTO course_lecturers (course_id, user_id) VALUES (?, ?)').run(courseId, owner.id);
  for (const student of [learner, other]) db.prepare('INSERT INTO user_course_codes (user_id, course_code) VALUES (?, ?)').run(student.id, courseId);
  db.prepare(`INSERT INTO course_video_assets
    (id, owner_id, storage_key, storage_version, sha256, byte_length, verified_at) VALUES (?, ?, ?, 'v1', ?, 1024, 1)`)
    .run(assetId, owner.id, assetId, '1'.repeat(64));
  db.prepare(`INSERT INTO course_import_videos
    (course_id, item_id, section_id, lesson_key, title, position, source_sha, asset_id) VALUES (?, ?, ?, 'test', 'Fixture', 1, ?, ?)`)
    .run(courseId, itemId, randomUUID(), sha, assetId);
  const price = setCourseVideoPrice(owner.id, courseId, { priceMinor, currency, expectedRevision: null });
  requestCourseVideoRelease(owner.id, courseId, { requestId, priceRevision: price.revision, rightsConfirmed: false,
    videos: [{ itemId, sourceSha: sha, classification: 'core', destinations: [{ destination: 'lms' }] }] });
  decideCourseVideoRelease(publisher.id, courseId, requestId, 'approved');
  db.prepare("INSERT INTO course_private_video_streams (asset_id, provider_uid, state, updated_at) VALUES (?, ?, 'ready', 1)")
    .run(assetId, 'b'.repeat(32));
  db.prepare('INSERT INTO course_pricing (id, course_id, price_cents, currency, tiers_enabled) VALUES (?, ?, 799, ?, ?)')
    .run(randomUUID(), courseId, 'USD', 'paid_only');
  const url = `/api/v1/courses/${courseId}/video-checkout`;
  const start = () => request(app).post(url).set(learner.auth).send({ priceRevision: price.revision, amount: 1 });
  const status = () => request(app).get(url).set(learner.auth).expect(200);
  return { url, courseId, learner, other, owner, publisher, price, start, status };
}

function webhook(event: string, data: object) {
  const json = JSON.stringify({ event, data });
  const signature = createHmac('sha512', process.env.PAYSTACK_SECRET_KEY!).update(json).digest('hex');
  return request(app).post('/api/v1/webhooks/paystack').set('Content-Type', 'application/json')
    .set('X-Paystack-Signature', signature).send(json);
}

describe('Self-service course video Paystack checkout', () => {
  let initRequests: { reference: string; amount: number; currency: string; metadata: string; callback_url: string; email: string }[];
  let providerResult: Record<string, unknown>;
  let timeoutOnce: boolean;
  let verifies: number;
  const entitlement = (reference: string) => db.prepare('SELECT revoked_at FROM course_video_entitlements WHERE payment_reference = ?').get(reference);

  beforeEach(() => {
    initRequests = [];
    providerResult = {};
    timeoutOnce = false;
    verifies = 0;
    for (const [name, value] of Object.entries({ GITHUB_COURSE_VIDEO_ENABLED: 'true', COURSE_VIDEO_PLAYBACK_ENABLED: 'true',
      COURSE_VIDEO_CHECKOUT_ENABLED: 'true', PAYSTACK_REQUIRED_MODE: '', PAYSTACK_WEBHOOK_SECRET: '', PAYSTACK_WEBHOOK_PREVIOUS_SECRET: '',
      FRONTEND_URL: 'http://localhost:5173', COURSE_VIDEO_STREAM_ACCOUNT_ID: 'a'.repeat(32),
      COURSE_VIDEO_STREAM_API_TOKEN: 'synthetic-token', COURSE_VIDEO_STREAM_HOST: 'customer-synthetic.cloudflarestream.com' })) {
      vi.stubEnv(name, name === 'PAYSTACK_REQUIRED_MODE' ? undefined : value);
    }
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const url = new URL(input);
      expect(url.origin).toBe('https://api.paystack.co');
      if (url.pathname.endsWith('/initialize')) {
        const payload = JSON.parse(String(init.body));
        initRequests.push(payload);
        if (timeoutOnce) { timeoutOnce = false; throw new Error('Synthetic timeout'); }
        return Response.json({ status: true, data: { authorization_url: checkoutUrl, reference: payload.reference, access_code: 'fixture' } });
      }
      if (url.pathname.includes('/verify/')) {
        verifies++;
        return Response.json({ status: true, data: providerResult });
      }
      throw new Error('Unexpected provider request');
    });
  });

  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  function evidence(f: ReturnType<typeof fixture>, reference: string) {
    return { reference, status: 'success', amount: priceMinor, currency,
      metadata: { purpose: 'course_video_access', courseId: f.courseId, userId: f.learner.id, priceRevision: f.price.revision } };
  }

  it('locks the server price, reuses one checkout, and verifies the exact order before granting playback', async () => {
    const f = fixture();
    const courses = await request(app).get('/api/v1/courses?access=enrolled').set(f.learner.auth).expect(200);
    expect(courses.body.data.courses).toEqual([expect.objectContaining({ id: f.courseId, hasVideoCheckout: true })]);
    expect((await f.status()).body.data).toMatchObject({ available: true, entitled: false, price: { priceMinor, currency } });
    await request(app).post(f.url).set(actor('student').auth).send({ priceRevision: f.price.revision }).expect(403);
    await request(app).post(f.url).set(f.learner.auth).send({ priceRevision: randomUUID() }).expect(409);
    const [first, second] = await Promise.all([f.start().expect(202), f.start().expect(202)]);
    const reference = first.body.data.reference;
    expect(second.body.data.reference).toBe(reference);
    expect(initRequests).toHaveLength(1);
    expect(initRequests[0]).toMatchObject({ reference, amount: priceMinor, currency, email: f.learner.email });
    expect(new URL(initRequests[0].callback_url).searchParams.get('course')).toBe(f.courseId);
    expect(entitlement(reference)).toBeUndefined();
    await request(app).post(`${f.url}/verify`).set(f.other.auth).send({ reference }).expect(404);
    expect(verifies).toBe(0);

    const exact = evidence(f, reference);
    const verify = () => request(app).post(`${f.url}/verify`).set(f.learner.auth).send({ reference });
    providerResult = { ...exact, amount: 1 };
    await verify().expect(409);
    expect(entitlement(reference)).toBeUndefined();
    providerResult = exact;
    const [verified] = await Promise.all([verify().expect(200), webhook('charge.success', exact).expect(200)]);
    expect(verified.body.data).toMatchObject({ state: 'paid', checkoutUrl: null });
    expect((await f.status()).body.data.entitled).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM course_video_entitlements WHERE payment_reference = ?').get(reference)).toEqual({ n: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM payments').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT price_cents, currency FROM course_pricing WHERE course_id = ?').get(f.courseId))
      .toEqual({ price_cents: 799, currency: 'USD' });
    await f.start().expect(409);
  });

  it('reuses the reserved provider reference after an ambiguous checkout initialization', async () => {
    const f = fixture();
    timeoutOnce = true;
    await f.start().expect(503);
    const pending = (await f.status()).body.data.order;
    expect(pending).toMatchObject({ reference: initRequests[0].reference, state: 'open', checkoutUrl: null });
    await f.start().expect(202);
    expect(initRequests).toHaveLength(1);
    db.prepare('UPDATE course_video_checkout_orders SET init_claim_expires_at = 0 WHERE reference = ?').run(pending.reference);
    expect((await f.start().expect(202)).body.data).toMatchObject({ reference: pending.reference, checkoutUrl });
    expect(initRequests.map(row => row.reference)).toEqual([pending.reference, pending.reference]);
  });

  it('requires a signed charge with matching purchase metadata and revokes only after cumulative full refunds', async () => {
    const f = fixture();
    const reference = (await f.start().expect(202)).body.data.reference;
    const exact = evidence(f, reference);
    await request(app).post('/api/v1/webhooks/paystack').send({ event: 'charge.success', data: exact }).expect(401);
    await webhook('charge.success', { ...exact, metadata: { ...exact.metadata, userId: f.other.id } }).expect(200);
    expect(entitlement(reference)).toBeUndefined();
    await webhook('charge.success', exact).expect(200);
    expect(entitlement(reference)).toEqual({ revoked_at: null });

    const refund = (amount: number, id: number, refund_reference?: string) => webhook('refund.processed', {
      transaction_reference: reference, currency, status: 'processed', amount: String(amount), id, refund_reference,
    });
    await refund(5000, 10).expect(200);
    await refund(5000, 10, 'fixture-refund-1').expect(200);
    await refund(6000, 10, 'fixture-refund-1').expect(200);
    expect(entitlement(reference)).toEqual({ revoked_at: null });
    await refund(priceMinor - 5000, 11).expect(200);
    expect(entitlement(reference)).toEqual({ revoked_at: expect.any(Number) });
    await webhook('charge.success', exact).expect(200);
    expect((await f.status()).body.data).toMatchObject({ entitled: false, order: { state: 'refunded' } });
    expect(db.prepare('SELECT COUNT(*) AS n FROM course_video_checkout_refunds').get()).toEqual({ n: 2 });
  });

  it('retains a full refund delivered before the charge confirmation and never grants refunded access', async () => {
    const f = fixture();
    const reference = (await f.start().expect(202)).body.data.reference;
    const refund = { transaction_reference: reference, currency, status: 'processed', amount: priceMinor, refund_reference: null };
    await webhook('refund.processed', refund).expect(200);
    await webhook('refund.processed', refund).expect(200);
    await webhook('charge.success', evidence(f, reference)).expect(200);
    expect(entitlement(reference)).toBeUndefined();
    expect((await f.status()).body.data).toMatchObject({ entitled: false, order: { state: 'refunded' } });
  });
});
