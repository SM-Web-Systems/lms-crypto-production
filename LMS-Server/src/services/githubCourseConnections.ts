import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { db, execute, queryOne } from '../config/database.js';
import { GitHubOAuthClient, type GitHubOAuthConfig, type GitHubOAuthTokens } from './githubOAuthClient.js';
import { GitHubSourceError } from './githubCourseSource.js';

const FLOW_TIMEOUT_MS = 10 * 60_000;
const REFRESH_RENEWAL_MS = 60_000;
const REFRESH_TIMEOUT_MS = 30_000;

export interface GitHubCourseConfig extends GitHubOAuthConfig {
  key: Buffer;
  frontendUrl: string;
  appSlug: string;
}

type FlowBinding = { purpose: 'link'; userId: string; sessionHash: string } | { purpose: 'login' };

interface Connection {
  user_id: string;
  github_id: number;
  github_login: string;
  generation: string;
  sealed_tokens: string;
  access_expires_at: number;
  refresh_expires_at: number;
}

export function githubCourseConfig(): GitHubCourseConfig | null {
  if (process.env.GITHUB_COURSE_ENABLED !== 'true') return null;
  const { GITHUB_COURSE_CLIENT_ID, GITHUB_COURSE_CLIENT_SECRET, GITHUB_COURSE_CALLBACK_URL,
    GITHUB_COURSE_TOKEN_KEY, FRONTEND_URL, GITHUB_COURSE_APP_SLUG } = process.env;
  const key = Buffer.from(GITHUB_COURSE_TOKEN_KEY ?? '', 'base64');
  const callback = URL.parse(GITHUB_COURSE_CALLBACK_URL ?? '');
  const frontend = URL.parse(FRONTEND_URL ?? '');
  if (!GITHUB_COURSE_CLIENT_ID || !GITHUB_COURSE_CLIENT_SECRET || key.length !== 32
    || !GITHUB_COURSE_APP_SLUG || !/^[a-z0-9-]+$/.test(GITHUB_COURSE_APP_SLUG)
    || !callback || !frontend || callback.pathname !== '/api/v1/auth/github/callback'
    || callback.search || callback.hash || callback.username || callback.password
    || frontend.username || frontend.password
    || ![callback, frontend].every(url => url.protocol === 'https:'
      || (process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) {
    throw new GitHubSourceError(503, 'GitHub course integration is unavailable');
  }
  return {
    clientId: GITHUB_COURSE_CLIENT_ID,
    clientSecret: GITHUB_COURSE_CLIENT_SECRET,
    callbackUrl: callback.href,
    frontendUrl: frontend.origin,
    appSlug: GITHUB_COURSE_APP_SLUG,
    key,
  };
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function createGitHubAttempt(state: string, verifier: string, binding: FlowBinding): string {
  const browser = randomBytes(32).toString('base64url');
  const now = Date.now();
  execute('DELETE FROM github_course_oauth_attempts WHERE expires_at <= ?', [now]);
  execute(
    `INSERT INTO github_course_oauth_attempts
      (state_hash, browser_hash, verifier, purpose, user_id, session_hash, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [hash(state), hash(browser), verifier, binding.purpose, binding.purpose === 'link' ? binding.userId : null,
      binding.purpose === 'link' ? binding.sessionHash : null, now + FLOW_TIMEOUT_MS],
  );
  return browser;
}

export function claimGitHubAttempt(state: string, browser: string | null) {
  if (!/^[a-zA-Z0-9_-]{43}$/.test(state) || !browser || !/^[a-zA-Z0-9_-]{43}$/.test(browser)) return null;
  return queryOne<{ state_hash: string; verifier: string; purpose: 'link' | 'login'; user_id: string | null; session_hash: string | null }>(
    `UPDATE github_course_oauth_attempts SET claimed = 1
      WHERE state_hash = ? AND browser_hash = ? AND expires_at > ? AND claimed = 0
      RETURNING state_hash, verifier, purpose, user_id, session_hash`, [hash(state), hash(browser), Date.now()],
  );
}

export function finishGitHubAttempt(stateHash: string): void {
  const result = db.prepare(`DELETE FROM github_course_oauth_attempts
    WHERE state_hash = ? AND claimed = 1 AND expires_at > ?`).run(stateHash, Date.now());
  if (result.changes === 0) throw new GitHubSourceError(401, 'Start GitHub authorization again');
}

function seal(key: Buffer, generation: string, tokens: GitHubOAuthTokens): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(generation));
  const body = Buffer.concat([cipher.update(JSON.stringify(tokens)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

function unseal(key: Buffer, row: Connection): GitHubOAuthTokens {
  try {
    const sealed = Buffer.from(row.sealed_tokens, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12))
      .setAAD(Buffer.from(row.generation)).setAuthTag(sealed.subarray(12, 28));
    const value = Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
    return JSON.parse(value.toString('utf8')) as GitHubOAuthTokens;
  } catch {
    throw new GitHubSourceError(401, 'Reconnect GitHub to renew access');
  }
}

export function connectionForUser(userId: string) {
  return queryOne<Connection>('SELECT * FROM github_course_connections WHERE user_id = ?', [userId]);
}

export function saveGitHubConnection(
  config: GitHubCourseConfig,
  userId: string,
  provider: { id: number; login: string },
  tokens: GitHubOAuthTokens,
  expectedGeneration?: string,
): void {
  db.transaction(() => {
    const account = queryOne<Connection>('SELECT * FROM github_course_connections WHERE github_id = ?', [provider.id]);
    const existing = connectionForUser(userId);
    if ((account && account.user_id !== userId) || (existing && existing.github_id !== provider.id)) {
      throw new GitHubSourceError(409, 'Disconnect the existing GitHub connection before linking a different account');
    }
    if (expectedGeneration && existing?.generation !== expectedGeneration) {
      throw new GitHubSourceError(401, 'This GitHub connection has changed');
    }
    const now = Date.now();
    const generation = existing?.generation ?? randomUUID();
    execute(
      `INSERT INTO github_course_connections
        (user_id, github_id, github_login, generation, sealed_tokens, access_expires_at, refresh_expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET github_login = excluded.github_login,
          sealed_tokens = excluded.sealed_tokens, access_expires_at = excluded.access_expires_at,
          refresh_expires_at = excluded.refresh_expires_at, refresh_claim = NULL, refresh_claim_expires_at = NULL`,
      [userId, provider.id, provider.login, generation, seal(config.key, generation, tokens),
        now + tokens.expiresIn * 1000, now + tokens.refreshTokenExpiresIn * 1000],
    );
  }).immediate();
}

export function disconnectGitHub(userId: string): void {
  db.transaction(() => {
    execute('DELETE FROM github_course_connections WHERE user_id = ?', [userId]);
    execute('DELETE FROM github_course_oauth_attempts WHERE user_id = ?', [userId]);
  }).immediate();
}

export async function githubUserAccessToken(
  config: GitHubCourseConfig,
  userId: string,
  client = new GitHubOAuthClient(config),
): Promise<string> {
  const row = connectionForUser(userId);
  const now = Date.now();
  if (!row) throw new GitHubSourceError(401, 'Connect GitHub first');
  const current = unseal(config.key, row);
  if (row.access_expires_at > now + REFRESH_RENEWAL_MS) return current.accessToken;
  if (row.refresh_expires_at <= now) throw new GitHubSourceError(401, 'Reconnect GitHub to renew access');

  const claim = randomUUID();
  const lock = db.prepare(`UPDATE github_course_connections SET refresh_claim = ?, refresh_claim_expires_at = ?
    WHERE user_id = ? AND generation = ? AND sealed_tokens = ?
    AND (refresh_claim_expires_at IS NULL OR refresh_claim_expires_at <= ?)`).run(
    claim, now + REFRESH_TIMEOUT_MS, userId, row.generation, row.sealed_tokens, now,
  );
  if (lock.changes === 0) throw new GitHubSourceError(409, 'GitHub authorization is changing. Try again shortly.');
  try {
    const next = await client.refresh(current.refreshToken);
    const refreshedAt = Date.now();
    const updated = db.prepare(`UPDATE github_course_connections SET sealed_tokens = ?, access_expires_at = ?,
      refresh_expires_at = ?, refresh_claim = NULL, refresh_claim_expires_at = NULL
      WHERE user_id = ? AND generation = ? AND refresh_claim = ?`).run(
      seal(config.key, row.generation, next), refreshedAt + next.expiresIn * 1000,
      refreshedAt + next.refreshTokenExpiresIn * 1000, userId, row.generation, claim,
    );
    if (updated.changes === 0) throw new GitHubSourceError(401, 'This GitHub connection has changed');
    return next.accessToken;
  } finally {
    execute(`UPDATE github_course_connections SET refresh_claim = NULL, refresh_claim_expires_at = NULL
      WHERE user_id = ? AND generation = ? AND refresh_claim = ?`, [userId, row.generation, claim]);
  }
}
