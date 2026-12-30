/**
 * Every AmmaWallet round trip (web sign-in, mobile sign-in, wallet linking) sends prompt=login and
 * refuses a verify result whose authTime is missing or over 5 minutes old, before any account work.
 * Every verify call sends {assertion, state}.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createHash, randomBytes } from 'crypto';
import app from '../app.js';
import { createSession, db, execute, queryOne } from '../config/database.js';
import { generateToken } from '../config/jwt.js';
import * as sso from '../services/ammaWalletSSOService.js';
import logger from '../utils/logger.js';
import { bindingCookie } from './helpers/ssoBinding.js';

const identity: sso.AmmaWalletSSOUser = {
  userId: 'prompt-login-identity', email: 'prompt-login@example.invalid',
  firstName: null, lastName: null, isEmailVerified: true, mainnetWalletAddress: null,
};
const ASSERTION = 'prompt-login-fixture-assertion';
const password = 'local-password-proof';
const appState = randomBytes(32).toString('hex');
const now = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  db.exec('ALTER TABLE users ADD COLUMN auth_provider TEXT; ALTER TABLE users ADD COLUMN ammawallet_user_id TEXT');
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

type Client = 'web' | 'mobile' | 'link';

async function localUser() {
  execute(`INSERT INTO users(id,name,email,password_hash,role,auth_provider) VALUES('owner','Owner',?,?,'student','local')`,
    [identity.email, await bcrypt.hash(password, 4)]);
  const token = generateToken({ userId: 'owner', email: identity.email!, role: 'student' });
  createSession('owner', token);
  return token;
}

/** Start a round trip and return Amma's login URL, the state and the browser's binding cookie. */
async function start(client: Client) {
  const res = client === 'link'
    ? await request(app).post('/api/v1/auth/amma-link').auth(await localUser(), { type: 'bearer' }).send({ password })
    : await request(app).get('/api/v1/auth/amma-login').query(client === 'mobile' ? {
      client: 'mobile', code_challenge: createHash('sha256').update(randomBytes(32).toString('hex')).digest('base64url'),
      code_challenge_method: 'S256', app_state: appState,
    } : {});
  const loginUrl = new URL(client === 'link' ? res.body.data.url : res.headers.location);
  return { loginUrl, state: loginUrl.searchParams.get('state')!, cookie: bindingCookie(res) };
}

async function roundTrip(client: Client, authTime?: number) {
  vi.spyOn(sso, 'verifyAssertion').mockResolvedValue({ ...identity, ...(authTime === undefined ? {} : { authTime }) });
  const begun = await start(client);
  const res = await request(app).get('/api/v1/auth/amma-callback').set('Cookie', begun.cookie)
    .query({ state: begun.state, assertion: ASSERTION });
  return { ...begun, res };
}

const snapshot = () => ({
  users: db.prepare('SELECT * FROM users ORDER BY id').all(),
  students: db.prepare('SELECT * FROM students ORDER BY id').all(),
});
const liveSessions = () => queryOne<{ total: number }>('SELECT count(*) AS total FROM active_sessions WHERE revoked_at IS NULL')!.total;

const clients: Client[] = ['web', 'mobile', 'link'];

describe('every AmmaWallet round trip asks for the password', () => {
  it.each(clients)('%s sends prompt=login and accepts a fresh authTime', async client => {
    const { loginUrl, state, res } = await roundTrip(client, now() - 30);
    expect(loginUrl.pathname).toBe('/sso/login');
    expect(loginUrl.searchParams.get('prompt')).toBe('login');
    expect(sso.verifyAssertion).toHaveBeenCalledWith(ASSERTION, state);
    // The requirement is unconditional, so the state carries no marker for it.
    expect(jwt.decode(state)).not.toHaveProperty('prompt');
    expect(res.headers.location).toMatch(client === 'mobile' ? /^lmsmobile:\/\/sso-callback\?code=/ : /\/sso-callback#token=/);
  });

  it.each(['', 'false', 'true'])('ignores a leftover AMMA_SSO_PROMPT_LOGIN=%j', async value => {
    vi.stubEnv('AMMA_SSO_PROMPT_LOGIN', value);
    const { loginUrl, res } = await roundTrip('web');
    expect(loginUrl.searchParams.get('prompt')).toBe('login');
    expect(new URL(res.headers.location).searchParams.get('sso_error')).toBe('reauth_required');
  });
});

describe('a result without a recent password entry is refused before any account work', () => {
  const cases = clients.flatMap(client => [[client, 'missing'], [client, 'stale']] as const);

  it.each(cases)('%s with a %s authTime', async (client, kind) => {
    const warn = vi.spyOn(logger, 'warn');
    vi.spyOn(sso, 'verifyAssertion').mockResolvedValue({ ...identity, ...(kind === 'stale' ? { authTime: now() - 301 } : {}) });
    const begun = await start(client);
    const before = snapshot();
    const sessions = liveSessions();
    const res = await request(app).get('/api/v1/auth/amma-callback').set('Cookie', begun.cookie)
      .query({ state: begun.state, assertion: ASSERTION });

    expect(res.status).toBe(302);
    const destination = new URL(res.headers.location);
    if (client === 'mobile') {
      expect(`${destination.protocol}//${destination.host}`).toBe('lmsmobile://sso-callback');
      expect(Object.fromEntries(destination.searchParams)).toEqual({ error: 'reauth_required', state: appState });
    } else {
      expect(destination.pathname).toBe(client === 'link' ? '/profile' : '/login');
      expect(Object.fromEntries(destination.searchParams))
        .toEqual({ [client === 'link' ? 'wallet_error' : 'sso_error']: 'reauth_required' });
    }
    expect(destination.hash).toBe('');
    expect(snapshot()).toEqual(before);
    expect(liveSessions()).toBe(sessions);
    expect(warn).toHaveBeenCalledWith(
      { module: 'ammaCallback', event: 'amma_sso_auth_not_fresh', client, authTime: kind }, expect.any(String));
  });
});

describe('isFreshAuthTime', () => {
  it('accepts up to 5 minutes and small clock skew, refuses the rest', () => {
    const t = 1_800_000_000;
    expect(sso.isFreshAuthTime(t - 300, t)).toBe(true);
    expect(sso.isFreshAuthTime(t - 301, t)).toBe(false);
    expect(sso.isFreshAuthTime(t + 30, t)).toBe(true);
    expect(sso.isFreshAuthTime(t + 120, t)).toBe(false);
    expect(sso.isFreshAuthTime(undefined, t)).toBe(false);
    expect(sso.isFreshAuthTime(String(t), t)).toBe(false);
  });
});
