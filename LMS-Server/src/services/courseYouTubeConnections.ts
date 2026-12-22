import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { db, execute, hashToken, queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { getUserPermissions } from '../middleware/rbac.js';
import { assertAccountActive } from './accountStatusService.js';
import { getCurrentAdminTier } from './administratorPolicy.js';
import { auditLog } from './auditService.js';
import { tenantForCreator } from './courseCreationScope.js';
import { assertCourseVideoWritable } from './courseVideoPricing.js';
import {
  CourseYouTubeOAuth, courseYouTubeConfig, makeYouTubeAuthorization, type CourseYouTubeConfig, type YouTubeTokens,
} from './courseYouTubeOAuth.js';
import { GitHubSourceError } from './githubCourseSource.js';
import { isWriterHoldActive } from './writerHold.js';

export const YOUTUBE_LINK_TIMEOUT_MS = 10 * 60_000;
const FLOW_TOKEN = /^[A-Za-z0-9_-]{43}$/;
type ChannelKind = 'platform' | 'creator';
interface LinkScope { kind: ChannelKind; slot: string; tenantId: string | null }
interface Attempt { slot: string; tenant_id: string | null; verifier: string; expected_generation: string | null }

interface Connection {
  slot: string;
  owner_id: string;
  tenant_id: string | null;
  channel_id: string;
  channel_title: string;
  generation: string;
  sealed_tokens: string;
  access_expires_at: number;
  refresh_claim_expires_at: number | null;
  revoking: number;
}

function reconnect(): never {
  throw new AppError('Connect your YouTube channel again', 401, 'COURSE_YOUTUBE_RECONNECT');
}

function requireChannelScope(userId: string, kind: string): LinkScope {
  assertAccountActive(userId);
  const account = queryOne<{ deletion_status: string | null }>('SELECT deletion_status FROM users WHERE id = ?', [userId]);
  const permissions = new Set(getUserPermissions(userId));
  if (!account || ['pending_deletion', 'finalized'].includes(account.deletion_status ?? '') || !permissions.has('course.manage')) {
    throw new AppError('Course management permission is required', 403, 'COURSE_YOUTUBE_SCOPE');
  }
  if (kind === 'platform') {
    if (getCurrentAdminTier(userId) !== 'super-admin' || !permissions.has('tenant.manage') || !permissions.has('course.approve')) {
      throw new AppError('A super administrator must manage the platform channel', 403, 'COURSE_YOUTUBE_SCOPE');
    }
    return { kind, slot: kind, tenantId: null };
  }
  if (kind !== 'creator') throw new AppError('Select a creator or platform channel', 400, 'COURSE_YOUTUBE_CHANNEL');
  try {
    return { kind, slot: `creator:${userId}`, tenantId: tenantForCreator(userId) };
  } catch (error) {
    if (error instanceof GitHubSourceError) throw new AppError(error.message, error.status, 'COURSE_YOUTUBE_SCOPE');
    throw error;
  }
}

function connection(slot: string) {
  return queryOne<Connection>('SELECT * FROM course_youtube_connections WHERE slot = ?', [slot]);
}

function aad(slot: string, generation: string): Buffer {
  return Buffer.from(`course-youtube:${slot}:${generation}`, 'utf8');
}

function seal(config: CourseYouTubeConfig, slot: string, generation: string, tokens: YouTubeTokens): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', config.key, iv).setAAD(aad(slot, generation));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(tokens)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

function unseal(config: CourseYouTubeConfig, row: Connection): YouTubeTokens {
  try {
    const bytes = Buffer.from(row.sealed_tokens, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', config.key, bytes.subarray(0, 12))
      .setAAD(aad(row.slot, row.generation)).setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')) as YouTubeTokens;
  } catch { return reconnect(); }
}

export function youtubeConnectionOverview(userId: string) {
  const config = courseYouTubeConfig();
  const scope = requireChannelScope(userId, 'creator');
  const creator = connection(scope.slot);
  const platform = connection('platform');
  function view(row: Connection | null) {
    return row && !row.revoking ? { channelId: row.channel_id, title: row.channel_title } : null;
  }
  return { creator: view(creator?.tenant_id === scope.tenantId ? creator : null),
    platform: view(platform?.channel_id === config.platformChannelId ? platform : null),
    creatorDisconnectPending: creator?.revoking === 1,
    platformDisconnectPending: platform?.revoking === 1,
    canManagePlatform: getCurrentAdminTier(userId) === 'super-admin'
      && ['tenant.manage', 'course.approve'].every(permission => getUserPermissions(userId).includes(permission)) };
}

export function startYouTubeConnection(userId: string, sessionToken: string, kind: string) {
  const config = courseYouTubeConfig();
  const authorization = makeYouTubeAuthorization(config);
  const browser = randomBytes(32).toString('base64url');
  db.transaction(() => {
    assertCourseVideoWritable();
    const scope = requireChannelScope(userId, kind);
    if (scope.kind === 'platform' && !config.platformChannelId) {
      throw new AppError('Configure the official YouTube channel ID first', 503, 'COURSE_YOUTUBE_CONFIG');
    }
    const current = connection(scope.slot);
    if (current?.revoking || (scope.kind === 'creator' && current && current.tenant_id !== scope.tenantId)) {
      throw new AppError('Finish disconnecting the previous YouTube channel first', 409, 'COURSE_YOUTUBE_REVOKE');
    }
    execute('DELETE FROM course_youtube_oauth_attempts WHERE expires_at <= ? OR (slot = ? AND user_id = ?)',
      [Date.now(), scope.slot, userId]);
    execute(`INSERT INTO course_youtube_oauth_attempts
      (state_hash, browser_hash, user_id, session_hash, slot, tenant_id, verifier, expected_generation, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [hashToken(authorization.state), hashToken(browser), userId, hashToken(sessionToken),
      scope.slot, scope.tenantId, authorization.verifier, current?.generation ?? null, Date.now() + YOUTUBE_LINK_TIMEOUT_MS]);
  }).immediate();
  return { url: authorization.url, browser };
}

export async function finishYouTubeConnection(userId: string, sessionToken: string, state: unknown, browser: string, code: unknown) {
  const config = courseYouTubeConfig();
  assertCourseVideoWritable();
  if (typeof state !== 'string' || !FLOW_TOKEN.test(state) || !FLOW_TOKEN.test(browser)) reconnect();
  const stateHash = hashToken(state);
  const sessionHash = hashToken(sessionToken);
  const attempt = queryOne<Attempt>(`UPDATE course_youtube_oauth_attempts SET claimed = 1
    WHERE state_hash = ? AND browser_hash = ? AND user_id = ? AND session_hash = ? AND expires_at > ? AND claimed = 0
    RETURNING slot, tenant_id, verifier, expected_generation`, [stateHash, hashToken(browser), userId, sessionHash, Date.now()]);
  if (!attempt) reconnect();
  if (typeof code !== 'string' || !code || code.length > 2048) {
    execute('DELETE FROM course_youtube_oauth_attempts WHERE state_hash = ?', [stateHash]);
    return 'cancelled';
  }
  const kind = attempt.slot === 'platform' ? 'platform' : 'creator';
  const scope = requireChannelScope(userId, kind);
  if (scope.tenantId !== attempt.tenant_id) reconnect();
  const client = new CourseYouTubeOAuth(config);
  const tokens = await client.exchange(code, attempt.verifier);
  const channel = await client.channel(tokens.accessToken);
  if (kind === 'platform' && channel.id !== config.platformChannelId) {
    throw new AppError('Select the configured SM Web Systems YouTube channel', 403, 'COURSE_YOUTUBE_CHANNEL');
  }
  db.transaction(() => {
    assertCourseVideoWritable();
    const latestScope = requireChannelScope(userId, kind);
    const current = connection(scope.slot);
    const activeSession = queryOne(`SELECT 1 FROM active_sessions WHERE user_id = ? AND token_hash = ? AND revoked_at IS NULL
      AND datetime(expires_at) > datetime('now')`, [userId, sessionHash]);
    const consumed = execute('DELETE FROM course_youtube_oauth_attempts WHERE state_hash = ? AND claimed = 1 AND expires_at > ?',
      [stateHash, Date.now()]);
    if (!activeSession || !consumed || attempt.tenant_id !== latestScope.tenantId || current?.revoking
      || (current?.generation ?? null) !== attempt.expected_generation) reconnect();
    if ((current && current.channel_id !== channel.id) || queryOne('SELECT 1 FROM course_youtube_connections WHERE channel_id = ? AND slot <> ?',
      [channel.id, scope.slot])) {
      throw new AppError('Disconnect the existing link before connecting a different channel', 409, 'COURSE_YOUTUBE_LINK_CONFLICT');
    }
    const generation = randomUUID();
    execute(`INSERT INTO course_youtube_connections
      (slot, kind, owner_id, tenant_id, channel_id, channel_title, generation, sealed_tokens, access_expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(slot) DO UPDATE SET owner_id = excluded.owner_id,
      tenant_id = excluded.tenant_id, channel_title = excluded.channel_title, generation = excluded.generation,
      sealed_tokens = excluded.sealed_tokens, access_expires_at = excluded.access_expires_at,
      refresh_claim = NULL, refresh_claim_expires_at = NULL`, [scope.slot, kind, userId, scope.tenantId, channel.id, channel.title,
      generation, seal(config, scope.slot, generation, tokens), Date.now() + tokens.expiresIn * 1000]);
    auditLog({ action: 'course_youtube.connected', actorId: userId, details: JSON.stringify({ kind, tenantId: scope.tenantId }) });
  }).immediate();
  return 'linked';
}

export async function disconnectYouTubeConnection(userId: string, kind: string): Promise<void> {
  const scope = kind === 'creator' ? { kind, slot: `creator:${userId}`, tenantId: null } : requireChannelScope(userId, kind);
  const row = db.transaction(() => {
    assertCourseVideoWritable();
    execute('DELETE FROM course_youtube_oauth_attempts WHERE slot = ?', [scope.slot]);
    execute('UPDATE course_youtube_connections SET revoking = 1 WHERE slot = ?', [scope.slot]);
    return connection(scope.slot);
  }).immediate();
  if (!row) return;
  if ((row.refresh_claim_expires_at ?? 0) > Date.now()) {
    throw new AppError('The LMS stopped using this channel. Retry disconnect once the token refresh settles', 409, 'COURSE_YOUTUBE_REVOKE');
  }
  const config = courseYouTubeConfig(true);
  await new CourseYouTubeOAuth(config).revoke(unseal(config, row).refreshToken);
  db.transaction(() => {
    assertCourseVideoWritable();
    const removed = execute('DELETE FROM course_youtube_connections WHERE slot = ? AND generation = ? AND revoking = 1',
      [scope.slot, row.generation]);
    if (removed) auditLog({ action: 'course_youtube.disconnected', actorId: userId, details: JSON.stringify({ kind }) });
  }).immediate();
}

async function currentTokens(config: CourseYouTubeConfig, row: Connection, client: CourseYouTubeOAuth, force = false) {
  const tokens = unseal(config, row);
  if (!force && row.access_expires_at > Date.now() + 60_000) return tokens;
  const claim = randomUUID();
  const now = Date.now();
  assertCourseVideoWritable();
  const acquired = execute(`UPDATE course_youtube_connections SET refresh_claim = ?, refresh_claim_expires_at = ?
    WHERE slot = ? AND generation = ? AND sealed_tokens = ? AND revoking = 0
    AND (refresh_claim_expires_at IS NULL OR refresh_claim_expires_at <= ?)`,
  [claim, now + 30_000, row.slot, row.generation, row.sealed_tokens, now]);
  if (!acquired) throw new AppError('YouTube authorization is refreshing. Try again', 409, 'COURSE_YOUTUBE_REFRESH');
  try {
    const next = await client.refresh(tokens);
    assertCourseVideoWritable();
    const saved = execute(`UPDATE course_youtube_connections SET sealed_tokens = ?, access_expires_at = ?
      WHERE slot = ? AND generation = ? AND refresh_claim = ?`, [seal(config, row.slot, row.generation, next),
      Date.now() + next.expiresIn * 1000, row.slot, row.generation, claim]);
    if (!saved || connection(row.slot)?.revoking) reconnect();
    return next;
  } catch (error) {
    if (error instanceof AppError && error.code === 'COURSE_YOUTUBE_RECONNECT' && !isWriterHoldActive()) {
      execute(`DELETE FROM course_youtube_connections WHERE slot = ? AND generation = ? AND refresh_claim = ? AND revoking = 0`,
        [row.slot, row.generation, claim]);
    }
    throw error;
  } finally {
    if (!isWriterHoldActive()) execute(`UPDATE course_youtube_connections SET refresh_claim = NULL, refresh_claim_expires_at = NULL
      WHERE slot = ? AND generation = ? AND refresh_claim = ?`, [row.slot, row.generation, claim]);
  }
}

export async function verifyLinkedYouTubeChannel(kind: ChannelKind, creatorId: string, tenantId: string | null,
  expectedChannelId: string, expectedGeneration?: string) {
  const config = courseYouTubeConfig();
  const slot = kind === 'platform' ? 'platform' : `creator:${creatorId}`;
  const row = connection(slot);
  if (!row || row.revoking || row.channel_id !== expectedChannelId || (expectedGeneration !== undefined && row.generation !== expectedGeneration)
    || (kind === 'platform' && row.channel_id !== config.platformChannelId)
    || (kind === 'creator' && row.tenant_id !== tenantId)) reconnect();
  const client = new CourseYouTubeOAuth(config);
  const scope = requireChannelScope(row.owner_id, kind);
  if (scope.tenantId !== row.tenant_id) reconnect();
  let tokens = await currentTokens(config, row, client);
  let actual: Awaited<ReturnType<CourseYouTubeOAuth['channel']>>;
  try {
    actual = await client.channel(tokens.accessToken);
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== 'COURSE_YOUTUBE_RECONNECT') throw error;
    const refreshed = connection(slot);
    if (!refreshed || refreshed.revoking || refreshed.generation !== row.generation) reconnect();
    tokens = await currentTokens(config, refreshed, client, true);
    actual = await client.channel(tokens.accessToken);
  }
  const latest = connection(slot);
  if (actual.id !== row.channel_id || latest?.generation !== row.generation || latest.revoking
    || requireChannelScope(row.owner_id, kind).tenantId !== row.tenant_id) reconnect();
  return { channelId: row.channel_id, generation: row.generation, accessToken: tokens.accessToken, scopes: tokens.scopes };
}
