import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '../middleware/errorHandler.js';

const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
export const YOUTUBE_CALLBACK_PATH = '/api/v1/auth/youtube/callback';
export const YOUTUBE_READ_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
export const YOUTUBE_WRITE_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE = 'https://oauth2.googleapis.com/revoke';
const GOOGLE_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const YOUTUBE_CHANNELS = 'https://www.googleapis.com/youtube/v3/channels';

export interface CourseYouTubeConfig {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
  frontendOrigin: string;
  key: Buffer;
  platformChannelId: string | null;
}

export interface YouTubeTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scopes: string[];
}

export function youtubeFeatureEnabled(): boolean {
  return process.env.GITHUB_COURSE_VIDEO_ENABLED === 'true' && process.env.COURSE_YOUTUBE_ENABLED === 'true';
}

export function youtubeDeliveryEnabled(): boolean {
  return youtubeFeatureEnabled() && process.env.COURSE_YOUTUBE_DELIVERY_ENABLED === 'true';
}

export function courseYouTubeConfig(forDisconnect = false): CourseYouTubeConfig {
  if (!forDisconnect && !youtubeFeatureEnabled()) throw new AppError('YouTube linking is unavailable', 404, 'COURSE_YOUTUBE_DISABLED');
  const { COURSE_YOUTUBE_CLIENT_ID: clientId, COURSE_YOUTUBE_CLIENT_SECRET: clientSecret,
    COURSE_YOUTUBE_PLATFORM_CHANNEL_ID: platformChannelId, FRONTEND_URL } = process.env;
  const callback = URL.parse(process.env.COURSE_YOUTUBE_CALLBACK_URL ?? '');
  const frontend = URL.parse(FRONTEND_URL ?? '');
  const key = Buffer.from(process.env.COURSE_YOUTUBE_TOKEN_KEY ?? '', 'base64');
  if (!clientId || !clientSecret || key.length !== 32 || !callback || !frontend || callback.pathname !== YOUTUBE_CALLBACK_PATH
    || callback.search || callback.hash || (platformChannelId && !CHANNEL_ID.test(platformChannelId))
    || ![callback, frontend].every(url => !url.username && !url.password && (url.protocol === 'https:'
      || (process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))))) {
    throw new AppError('YouTube linking is not configured', 503, 'COURSE_YOUTUBE_CONFIG');
  }
  return { clientId, clientSecret, callbackUrl: callback.href, frontendOrigin: frontend.origin, key,
    platformChannelId: platformChannelId || null };
}

export function makeYouTubeAuthorization(config: CourseYouTubeConfig) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const url = new URL(GOOGLE_AUTHORIZE);
  url.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.callbackUrl,
    response_type: 'code', scope: youtubeDeliveryEnabled() ? [YOUTUBE_READ_SCOPE, YOUTUBE_WRITE_SCOPE].join(' ') : YOUTUBE_READ_SCOPE,
    state, code_challenge: challenge, code_challenge_method: 'S256',
    access_type: 'offline', prompt: 'consent select_account' }).toString();
  return { state, verifier, url: url.href };
}

export class CourseYouTubeOAuth {
  constructor(private readonly config: CourseYouTubeConfig, private readonly request: typeof fetch = fetch) {}

  private async send(url: URL | string, init?: RequestInit) {
    try {
      return await this.request(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new AppError('Google or YouTube is temporarily unavailable', 503, 'COURSE_YOUTUBE_PROVIDER');
    }
  }

  private async token(parameters: Record<string, string>, previous?: YouTubeTokens): Promise<YouTubeTokens> {
    const response = await this.send(GOOGLE_TOKEN, { method: 'POST', body: new URLSearchParams({
      client_id: this.config.clientId, client_secret: this.config.clientSecret, ...parameters,
    }) });
    const body = await response.json().catch(() => ({})) as Record<string, unknown> | null;
    if (!response.ok) {
      if (body?.error === 'invalid_grant') throw new AppError('Authorize your YouTube channel again', 401, 'COURSE_YOUTUBE_RECONNECT');
      throw new AppError('Google could not complete channel authorization', 503, 'COURSE_YOUTUBE_PROVIDER');
    }
    const refreshToken = body?.refresh_token ?? previous?.refreshToken;
    const scopes = typeof body?.scope === 'string' ? body.scope.split(/\s+/) : (previous?.scopes ?? []);
    if (!body || typeof body.access_token !== 'string' || !body.access_token || typeof refreshToken !== 'string' || !refreshToken
      || typeof body.token_type !== 'string' || body.token_type.toLowerCase() !== 'bearer'
      || typeof body.expires_in !== 'number' || !Number.isSafeInteger(body.expires_in) || body.expires_in < 1 || body.expires_in > 86400
      || !scopes.includes(YOUTUBE_READ_SCOPE)) {
      throw new AppError('Authorize YouTube channel access and offline access', 403, 'COURSE_YOUTUBE_CONSENT');
    }
    return { accessToken: body.access_token, refreshToken, scopes, expiresIn: body.expires_in };
  }

  exchange(code: string, verifier: string) {
    return this.token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: this.config.callbackUrl });
  }

  refresh(tokens: YouTubeTokens) {
    return this.token({ grant_type: 'refresh_token', refresh_token: tokens.refreshToken }, tokens);
  }

  async channel(accessToken: string): Promise<{ id: string; title: string }> {
    const url = new URL(YOUTUBE_CHANNELS);
    url.search = new URLSearchParams({ part: 'id,snippet', mine: 'true', maxResults: '2',
      fields: 'nextPageToken,items(id,snippet/title)' }).toString();
    const response = await this.send(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (response.status === 401) throw new AppError('Authorize your YouTube channel again', 401, 'COURSE_YOUTUBE_RECONNECT');
    if (!response.ok) throw new AppError('YouTube could not verify the selected channel', 503, 'COURSE_YOUTUBE_PROVIDER');
    const data = await response.json().catch(() => null) as { items?: { id?: unknown; snippet?: { title?: unknown } }[];
      nextPageToken?: string } | null;
    const channel = Array.isArray(data?.items) && data.items.length === 1 && !data.nextPageToken ? data.items[0] : undefined;
    if (!channel || typeof channel.id !== 'string' || !CHANNEL_ID.test(channel.id) || typeof channel.snippet?.title !== 'string'
      || !channel.snippet.title.trim() || channel.snippet.title.length > 200) {
      throw new AppError('Authorize exactly one YouTube channel', 422, 'COURSE_YOUTUBE_CHANNEL');
    }
    return { id: channel.id, title: channel.snippet.title };
  }

  async revoke(refreshToken: string): Promise<void> {
    const response = await this.send(GOOGLE_REVOKE, { method: 'POST', body: new URLSearchParams({ token: refreshToken }) });
    if (response.ok) return;
    const body = await response.json().catch(() => null) as { error?: string } | null;
    if (response.status === 400 && body?.error === 'invalid_token') return;
    throw new AppError('YouTube access is suspended in the LMS. Retry disconnect to revoke the Google grant', 503, 'COURSE_YOUTUBE_REVOKE');
  }
}
