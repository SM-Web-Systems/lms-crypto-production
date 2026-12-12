import { AppError } from '../middleware/errorHandler.js';

const UID = /^[0-9a-f]{32}$/;
const TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const LIFETIME_SECONDS = 300;

interface StreamVideo { uid: string; readyToStream?: boolean; requireSignedURLs?: boolean; status?: { state?: string }; meta?: { name?: string } }

export function videoPlaybackEnabled(): boolean {
  return process.env.GITHUB_COURSE_VIDEO_ENABLED === 'true' && process.env.COURSE_VIDEO_PLAYBACK_ENABLED === 'true';
}

function providerFailure(): never {
  throw new AppError('Protected video playback is temporarily unavailable', 503, 'COURSE_VIDEO_STREAM');
}

export class CourseProtectedStream {
  constructor(private readonly account: string, private readonly token: string, private readonly host: string,
    private readonly request: typeof fetch = fetch) {}

  private async call(path: string, body?: object): Promise<unknown> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.account}/stream${path}`;
    try {
      const response = await this.request(url, { method: body ? 'POST' : 'GET', headers: {
        Authorization: `Bearer ${this.token}`, ...(body && { 'content-type': 'application/json' }),
      }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000), redirect: 'error' });
      const result = await response.json() as { success?: boolean; result?: unknown } | null;
      if (!response.ok || result?.success !== true || !result.result) providerFailure();
      return result.result;
    } catch { return providerFailure(); }
  }

  async ingest(assetId: string, signedOriginal: string): Promise<StreamVideo> {
    const video = await this.call('/copy', { url: signedOriginal, requireSignedURLs: true,
      meta: { name: `LMS original ${assetId}` } }) as StreamVideo;
    if (typeof video.uid !== 'string' || !UID.test(video.uid)) providerFailure();
    return video;
  }

  async inspect(uid: string): Promise<StreamVideo> {
    if (!UID.test(uid)) providerFailure();
    const video = await this.call(`/${uid}`) as StreamVideo;
    if (video.uid !== uid) providerFailure();
    return video;
  }

  async playback(uid: string) {
    const video = await this.inspect(uid);
    if (video.requireSignedURLs !== true || video.readyToStream !== true || video.status?.state === 'error') providerFailure();
    const exp = Math.floor(Date.now() / 1000) + LIFETIME_SECONDS;
    const data = await this.call(`/${uid}/token`, { exp, downloadable: false }) as { token?: unknown };
    if (typeof data.token !== 'string' || !TOKEN.test(data.token)) providerFailure();
    return { provider: 'stream' as const, expiresAt: exp * 1000, iframeUrl: `https://${this.host}/${data.token}/iframe`,
      hlsUrl: `https://${this.host}/${data.token}/manifest/video.m3u8` };
  }
}

export function protectedStream(): CourseProtectedStream {
  const { COURSE_VIDEO_STREAM_ACCOUNT_ID: account, COURSE_VIDEO_STREAM_API_TOKEN: token,
    COURSE_VIDEO_STREAM_HOST: host } = process.env;
  if (!account || !/^[0-9a-f]{32}$/.test(account) || !token || !host || !/^customer-[a-z0-9]+\.cloudflarestream\.com$/.test(host)) {
    throw new AppError('Protected video storage is not configured', 503, 'COURSE_VIDEO_STREAM_CONFIG');
  }
  return new CourseProtectedStream(account, token, host);
}
