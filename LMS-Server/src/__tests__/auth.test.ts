import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { generateToken } from '../config/jwt.js';
import request from 'supertest';
import app from '../app.js';
import { seedTestData, TEST_PASSWORD, type TestIds } from './helpers/seed.js';
import { makeToken } from './helpers/auth.js';

let ids: TestIds;

beforeEach(() => {
  ids = seedTestData();
});

describe('POST /api/v1/auth/login', () => {
  it('returns token + user on valid credentials', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'admin@test.com', password: TEST_PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.token).toBeTypeOf('string');
    expect(res.body.data.user).toMatchObject({
      id: ids.adminId,
      name: 'Admin User',
      email: 'admin@test.com',
      role: 'admin',
    });
  });

  it('returns courseCodes for the logged-in user', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'student@test.com', password: TEST_PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.data.user.courseCodes).toContain(ids.courseCode);
  });

  it('rejects wrong password with 401', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'admin@test.com', password: 'wrong' });

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects non-existent email with 401', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@test.com', password: TEST_PASSWORD });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('returns 400 when email or password missing', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'admin@test.com' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('GET /api/v1/auth/me', () => {
  it('returns current user when authenticated', async () => {
    const token = makeToken({ userId: ids.adminId, email: 'admin@test.com', role: 'admin' });

    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: ids.adminId,
      name: 'Admin User',
      email: 'admin@test.com',
      role: 'admin',
      walletAddress: 'admin-wallet-address',
    });
    expect(res.body.data.courseCodes).toBeDefined();
  });

  it('returns 401 without auth header', async () => {
    const res = await request(app).get('/api/v1/auth/me');

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('returns 401 with invalid token', async () => {
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer invalid-token');

    expect(res.status).toBe(401);
  });
});

describe('POST /api/v1/auth/logout', () => {
  it('signs out this session only; the same user stays signed in elsewhere', async () => {
    const thisDevice = makeToken({ userId: ids.adminId, email: 'admin@test.com', role: 'admin' });
    const otherDevice = makeToken({ userId: ids.adminId, email: 'admin@test.com', role: 'admin' });

    const res = await request(app).post('/api/v1/auth/logout').set('Authorization', `Bearer ${thisDevice}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toBeUndefined();
    expect(res.headers['cache-control']).toBe('no-store');

    expect((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${thisDevice}`)).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${otherDevice}`)).status).toBe(200);
  });

  describe('never sends the browser to AmmaWallet', () => {
    const saved = { flag: process.env.AMMA_SSO_LOGOUT, wallet: process.env.AMMA_WALLET_URL };
    afterEach(() => {
      for (const [k, v] of [['AMMA_SSO_LOGOUT', saved.flag], ['AMMA_WALLET_URL', saved.wallet]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    });

    it('returns no AmmaWallet address after an AmmaWallet sign-in, even with the old switch on', async () => {
      process.env.AMMA_SSO_LOGOUT = 'true';
      process.env.AMMA_WALLET_URL = 'https://wallet.example.invalid';
      const token = generateToken({ userId: ids.studentUserId, email: 'student@test.com', role: 'student', studentId: ids.studentId, sso: 'amma' });
      const res = await request(app).post('/api/v1/auth/logout').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain('wallet.example.invalid');
      expect(JSON.stringify(res.body)).not.toContain('oauth/logout');
    });
  });

  it('clears the cookie even when the session has already ended', async () => {
    const res = await request(app).post('/api/v1/auth/logout').set('Authorization', 'Bearer not-a-real-token');
    expect(res.status).toBe(200);
    expect(String(res.headers['set-cookie'])).toMatch(/lms_session=;/);
  });

  it('needs the CSRF header for a cookie session, then ends that cookie session', async () => {
    const token = makeToken({ userId: ids.studentUserId, email: 'student@test.com', role: 'student', studentId: ids.studentId });
    const cookie = `lms_session=${encodeURIComponent(token)}`;

    const forged = await request(app).post('/api/v1/auth/logout').set('Cookie', cookie);
    expect(forged.status).toBe(403);
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', cookie)).status).toBe(200);

    const res = await request(app).post('/api/v1/auth/logout').set('Cookie', cookie).set('X-LMS-CSRF', '1');
    expect(res.status).toBe(200);
    expect(String(res.headers['set-cookie'])).toMatch(/lms_session=;/);
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', cookie)).status).toBe(401);
  });
});

describe('signed-in answers are not cached', () => {
  it('sends Cache-Control: no-store on authenticated reads', async () => {
    const token = makeToken({ userId: ids.adminId, email: 'admin@test.com', role: 'admin' });
    const res = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
  });
});
