import type { NextFunction, Request, Response } from 'express';
import { db, execute, hashToken, queryOne } from '../config/database.js';
import { generateToken } from '../config/jwt.js';
import { authenticate } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { hasPermission } from '../middleware/rbac.js';
import { assertAccountActive } from '../services/accountStatusService.js';
import {
  claimGitHubAttempt, connectionForUser, createGitHubAttempt, disconnectGitHub, finishGitHubAttempt,
  githubCourseConfig, githubUserAccessToken, saveGitHubConnection, type GitHubCourseConfig,
} from '../services/githubCourseConnections.js';
import { GitHubOAuthClient, makeGitHubAuthorization } from '../services/githubOAuthClient.js';
import { GitHubSourceError } from '../services/githubCourseSource.js';
import { getGitHubCourseImport, queueGitHubCourseImport } from '../services/githubCourseImportJobs.js';
import { compatibleRole } from '../services/roleCompatibilityService.js';
import { ErrorCodes, type AuthRequest } from '../types/index.js';
import { setSessionCookie } from '../utils/sessionCookie.js';
import logger from '../utils/logger.js';

const BROWSER_COOKIE = 'lms_github_oauth';
const COOKIE_PATH = '/api/v1/auth/github/callback';
const COOKIE_AGE_MS = 10 * 60_000;
const SESSION_FRESHNESS_SECONDS = 15 * 60;

function featureConfig(): GitHubCourseConfig {
  const config = githubCourseConfig();
  if (!config) throw new AppError('GitHub course integration is disabled', 404, ErrorCodes.NOT_FOUND);
  return config;
}

function cookieOptions(config: GitHubCourseConfig) {
  return { path: COOKIE_PATH, httpOnly: true, sameSite: 'lax' as const, secure: config.callbackUrl.startsWith('https:') };
}

function browserToken(req: Request): string | null {
  for (const part of req.headers.cookie?.split(';') ?? []) {
    const [name, value] = part.trim().split('=', 2);
    if (name === BROWSER_COOKIE) return value ?? null;
  }
  return null;
}

function handle(error: unknown, next: NextFunction, callback = false): void {
  if (error instanceof GitHubSourceError) {
    // A missing, expired or revoked GitHub authorization is not an LMS sign-in failure. The web app
    // treats any 401 as an ended LMS session and signs the creator out, so report it as 409 instead.
    if (error.status === 401 && !callback) {
      next(new AppError(error.message, 409, 'GITHUB_RECONNECT_REQUIRED'));
      return;
    }
    const status = [400, 401, 403, 404, 409, 422, 429, 503].includes(error.status) ? error.status : 502;
    next(new AppError(error.message, status, 'GITHUB_COURSE_ERROR'));
    return;
  }
  next(error);
}

function start(config: GitHubCourseConfig, res: Response, binding: Parameters<typeof createGitHubAttempt>[2]) {
  const authorization = makeGitHubAuthorization(config);
  const browser = createGitHubAttempt(authorization.state, authorization.verifier, binding);
  res.cookie(BROWSER_COOKIE, browser, { ...cookieOptions(config), maxAge: COOKIE_AGE_MS });
  return authorization.url;
}

export function startGitHubLink(req: AuthRequest, res: Response, next: NextFunction): void {
  try {
    const config = featureConfig();
    const now = Math.floor(Date.now() / 1000);
    if (!req.user?.iat || req.user.githubConnectionGeneration || now - req.user.iat > SESSION_FRESHNESS_SECONDS) {
      throw new AppError('Sign in with your existing LMS method to connect GitHub', 403, 'GITHUB_REAUTH_REQUIRED');
    }
    const url = start(config, res, {
      purpose: 'link',
      userId: req.user.userId,
      sessionHash: hashToken(req.authToken!),
    });
    res.set('Cache-Control', 'no-store').json({ success: true, data: { url } });
  } catch (error) {
    handle(error, next);
  }
}

export function startGitHubSignIn(_req: Request, res: Response, next: NextFunction): void {
  try {
    const config = featureConfig();
    if (process.env.GITHUB_COURSE_SIGN_IN_ENABLED !== 'true') {
      throw new AppError('GitHub sign-in is disabled', 404, ErrorCodes.NOT_FOUND);
    }
    res.set('Cache-Control', 'no-store').redirect(302, start(config, res, { purpose: 'login' }));
  } catch (error) {
    handle(error, next);
  }
}

async function finishLink(req: AuthRequest, attempt: { state_hash: string; user_id: string | null; session_hash: string | null },
  config: GitHubCourseConfig, client: GitHubOAuthClient, code: string, verifier: string) {
  if (!req.user || req.user.userId !== attempt.user_id || hashToken(req.authToken!) !== attempt.session_hash) {
    throw new GitHubSourceError(403, 'Start GitHub linking from the same LMS session');
  }
  const userId = req.user.userId;
  if (!hasPermission(userId, 'course.create')) throw new GitHubSourceError(403, 'Course creation permission is required');
  const tokens = await client.exchange(code, verifier);
  const provider = await client.identity(tokens.accessToken);
  db.transaction(() => {
    finishGitHubAttempt(attempt.state_hash);
    const session = queryOne<{ valid: number }>(`SELECT 1 AS valid FROM active_sessions
      WHERE token_hash = ? AND user_id = ? AND revoked_at IS NULL AND datetime(expires_at) > datetime('now')`,
    [attempt.session_hash, userId]);
    assertAccountActive(userId);
    if (!session || !hasPermission(userId, 'course.create')) {
      throw new GitHubSourceError(403, 'Start GitHub linking from an authorized LMS session');
    }
    saveGitHubConnection(config, userId, provider, tokens);
  }).immediate();
}

async function finishSignIn(req: Request, stateHash: string, config: GitHubCourseConfig,
  client: GitHubOAuthClient, code: string, verifier: string) {
  if (process.env.GITHUB_COURSE_SIGN_IN_ENABLED !== 'true') throw new GitHubSourceError(404, 'GitHub sign-in is disabled');
  const tokens = await client.exchange(code, verifier);
  const provider = await client.identity(tokens.accessToken);
  return db.transaction(() => {
    finishGitHubAttempt(stateHash);
    const user = queryOne<{ id: string; email: string; auth_provider: string | null; deletion_status: string | null;
      generation: string; studentId: string | null }>(`SELECT u.id, u.email, u.auth_provider, u.deletion_status,
      c.generation, (SELECT id FROM students WHERE user_id = u.id) AS studentId
      FROM github_course_connections c JOIN users u ON c.user_id = u.id WHERE c.github_id = ?`, [provider.id]);
    if (!user || user.auth_provider === 'ammawallet' || user.deletion_status === 'pending_deletion'
      || user.deletion_status === 'finalized' || !hasPermission(user.id, 'course.create')) {
      throw new GitHubSourceError(401, 'Sign in with your existing LMS method and check your GitHub connection');
    }
    const token = generateToken({
      userId: user.id,
      email: user.email,
      role: compatibleRole(user.id),
      studentId: user.studentId ?? undefined,
      githubConnectionGeneration: user.generation,
    }, req);
    saveGitHubConnection(config, user.id, provider, tokens, user.generation);
    execute(`INSERT INTO login_history (user_id, ip_address, user_agent, auth_method) VALUES (?, ?, ?, 'sso')`,
      [user.id, req.ip ?? null, req.get('user-agent') ?? null]);
    return token;
  }).immediate();
}

export async function gitHubCallback(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const config = featureConfig();
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    res.clearCookie(BROWSER_COOKIE, cookieOptions(config));
    const { code, state } = req.query;
    const attempt = typeof state === 'string' ? claimGitHubAttempt(state, browserToken(req)) : null;
    if (!attempt) throw new GitHubSourceError(401, 'Start GitHub authorization again');
    const redirect = new URL(attempt.purpose === 'link' ? '/profile' : '/login', config.frontendUrl);
    if (typeof code !== 'string' || !code || code.length > 256) {
      redirect.searchParams.set('github', 'cancelled');
      res.redirect(303, redirect.href);
      return;
    }
    const client = new GitHubOAuthClient(config);
    // The browser arrives here from GitHub: once the attempt is claimed, send it back to the
    // LMS page it started from with an outcome instead of showing a raw JSON error.
    const failed = (error: unknown) => {
      const status = error instanceof GitHubSourceError ? error.status : error instanceof AppError ? error.statusCode : 500;
      logger.warn(`GitHub ${attempt.purpose} callback refused (${status})`);
      redirect.searchParams.set('github', 'failed');
      res.redirect(303, redirect.href);
    };
    if (attempt.purpose === 'link') {
      authenticate(req, res, error => {
        if (error) return failed(error);
        finishLink(req, attempt, config, client, code, attempt.verifier).then(() => {
          redirect.searchParams.set('github', 'linked');
          res.redirect(303, redirect.href);
        }).catch(failed);
      });
      return;
    }
    let token: string;
    try {
      token = await finishSignIn(req, attempt.state_hash, config, client, code, attempt.verifier);
    } catch (error) {
      failed(error);
      return;
    }
    setSessionCookie(res, token);
    res.redirect(303, new URL('/?github=authenticated', config.frontendUrl).href);
  } catch (error) {
    handle(error, next, true);
  }
}

export function gitHubConnection(req: AuthRequest, res: Response, next: NextFunction): void {
  try {
    const config = githubCourseConfig();
    const connection = connectionForUser(req.user!.userId);
    const template = URL.parse(process.env.GITHUB_COURSE_TEMPLATE_URL ?? '');
    res.set('Cache-Control', 'no-store').json({
      success: true,
      data: {
        enabled: Boolean(config),
        connection: connection ? { login: connection.github_login } : null,
        installationUrl: config ? `https://github.com/apps/${config.appSlug}/installations/new` : null,
        backupOrg: config ? process.env.GITHUB_COURSE_BACKUP_ORG || null : null,
        templateUrl: template?.origin === 'https://github.com' ? template.href : null,
        // Creators upload private video originals before they reference them in course.json.
        videoOriginalsEnabled: Boolean(config) && process.env.GITHUB_COURSE_VIDEO_ENABLED === 'true',
      },
    });
  } catch (error) {
    handle(error, next);
  }
}

export function gitHubSignInStatus(_req: Request, res: Response, next: NextFunction): void {
  try {
    const config = githubCourseConfig();
    const enabled = process.env.GITHUB_COURSE_SIGN_IN_ENABLED === 'true' && Boolean(config);
    res.set('Cache-Control', 'no-store').json({ success: true, data: { enabled } });
  } catch (error) {
    handle(error, next);
  }
}

export function removeGitHubConnection(req: AuthRequest, res: Response, next: NextFunction): void {
  try {
    featureConfig();
    disconnectGitHub(req.user!.userId);
    res.status(204).end();
  } catch (error) {
    handle(error, next);
  }
}

function positiveInteger(value: unknown, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))) return Number(value);
  throw new AppError('Enter a valid page or GitHub installation ID', 400, ErrorCodes.VALIDATION_ERROR);
}

export async function gitHubRepositories(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const config = featureConfig();
    const page = positiveInteger(req.query.page, 1);
    const client = new GitHubOAuthClient(config);
    const token = await githubUserAccessToken(config, req.user!.userId, client);
    const data = req.query.installationId === undefined
      ? await client.installations(token, page)
      : await client.repositories(token, positiveInteger(req.query.installationId), page);
    res.set('Cache-Control', 'no-store').json({ success: true, data });
  } catch (error) {
    handle(error, next);
  }
}

export async function enqueueGitHubCourseImport(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const body = req.body as { repositoryId?: unknown; owner?: unknown; name?: unknown } | undefined;
    if (typeof body?.repositoryId !== 'number' || !Number.isSafeInteger(body.repositoryId) || body.repositoryId <= 0
      || typeof body.owner !== 'string' || body.owner.length > 100
      || typeof body.name !== 'string' || body.name.length > 100) {
      throw new AppError('Select a GitHub repository', 400, ErrorCodes.VALIDATION_ERROR);
    }
    const job = await queueGitHubCourseImport(req.user!.userId, {
      id: body.repositoryId, owner: body.owner, name: body.name,
    });
    res.status(job.status === 'succeeded' ? 200 : 202).json({ success: true, data: job });
  } catch (error) {
    handle(error, next);
  }
}

export function gitHubCourseImportStatus(req: AuthRequest, res: Response, next: NextFunction): void {
  try {
    const job = getGitHubCourseImport(req.user!.userId, req.params.jobId);
    if (!job) throw new AppError('Course import is unavailable', 404, ErrorCodes.NOT_FOUND);
    res.set('Cache-Control', 'no-store').json({ success: true, data: job });
  } catch (error) {
    handle(error, next);
  }
}
