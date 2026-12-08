/**
 * Optional fresh password at web sign-in (AMMA_SSO_PROMPT_LOGIN, off by default):
 * web sign-in sends prompt=login and refuses a verify result whose authTime is missing or over
 * 5 minutes old. Mobile sign-in is never affected. Every verify call sends {assertion, state}.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createHash, randomBytes } from 'crypto';
import app from '../app.js';
import { db } from '../config/database.js';
import * as sso from '../services/ammaWalletSSOService.js';
import { bindingCookie } from './helpers/ssoBinding.js';

const identity: sso.AmmaWalletSSOUser = {
  userId: 'prompt-login-identity', email: 'prompt-login@example.invalid',
  firstName: null, lastName: null, isEmailVerified: true, mainnetWalletAddress: null,
};
const ASSERTION = 'prompt-login-fixture-assertion';
const now = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  db.exec('ALTER TABLE users ADD COLUMN auth_provider TEXT; ALTER TABLE users ADD COLUMN ammawallet_user_id TEXT');
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

async function signIn(authTime?: number) {
  vi.spyOn(sso, 'verifyAssertion').mockResolvedValue({ ...identity, ...(authTime === undefined ? {} : { authTime }) });
  const start = await request(app).get('/api/v1/auth/amma-login');
  expect(start.status).toBe(302);
  const loginUrl = new URL(start.headers.location);
  const state = loginUrl.searchParams.get('state')!;
  const res = await request(app).get('/api/v1/auth/amma-callback').set('Cookie', bindingCookie(start)).query({ state, assertion: ASSERTION });
  return { loginUrl, state, res };
}
const ssoError = (res: request.Response) => new URL(res.headers.location).searchParams.get('sso_error');

describe('web sign-in with AMMA_SSO_PROMPT_LOGIN off (default)', () => {
  it('sends no prompt and needs no authTime; verify gets {assertion, state}', async () => {
    const { loginUrl, state, res } = await signIn();
    expect(loginUrl.pathname).toBe('/sso/login');
    expect(loginUrl.searchParams.get('prompt')).toBeNull();
    expect(res.headers.location).toContain('/sso-callback#token=');
    expect(sso.verifyAssertion).toHaveBeenCalledWith(ASSERTION, state);
    expect(state.length).toBeGreaterThan(0);
  });
});

describe('web sign-in with AMMA_SSO_PROMPT_LOGIN=true', () => {
  beforeEach(() => { vi.stubEnv('AMMA_SSO_PROMPT_LOGIN', 'true'); });

  it('asks AmmaWallet for the password and accepts a fresh authTime', async () => {
    const { loginUrl, state, res } = await signIn(now() - 30);
    expect(loginUrl.searchParams.get('prompt')).toBe('login');
    expect(sso.verifyAssertion).toHaveBeenCalledWith(ASSERTION, state);
    expect(res.headers.location).toContain('/sso-callback#token=');
  });

  it('refuses a missing authTime', async () => {
    const { res } = await signIn();
    expect(ssoError(res)).toBe('reauth_required');
  });

  it('refuses an authTime more than 5 minutes old', async () => {
    const { res } = await signIn(now() - 301);
    expect(ssoError(res)).toBe('reauth_required');
  });

  it('does not add prompt=login to mobile sign-in', async () => {
    const challenge = createHash('sha256').update(randomBytes(32).toString('hex')).digest('base64url');
    const res = await request(app).get('/api/v1/auth/amma-login').query({
      client: 'mobile', code_challenge: challenge, code_challenge_method: 'S256', app_state: randomBytes(32).toString('hex'),
    });
    expect(res.status).toBe(302);
    expect(new URL(res.headers.location).searchParams.get('prompt')).toBeNull();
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
