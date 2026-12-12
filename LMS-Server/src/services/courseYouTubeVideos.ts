import { AppError } from '../middleware/errorHandler.js';

export const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
export const YOUTUBE_UPLOAD_CHUNK = 8 * 1024 * 1024;
const API = 'https://www.googleapis.com';
const UPLOAD_PATH = '/upload/youtube/v3/videos';
const UPLOAD_ORIGINS = new Set([API, 'https://youtube.googleapis.com']);

export interface YouTubeVideoMetadata {
  title: string;
  description: string;
  categoryId: string;
  madeForKids: boolean;
}

export interface YouTubeVideo {
  id: string;
  snippet?: { channelId?: string };
  status?: {
    uploadStatus?: string;
    privacyStatus?: string;
    publishAt?: string;
    embeddable?: boolean;
    license?: string;
    publicStatsViewable?: boolean;
    selfDeclaredMadeForKids?: boolean;
    containsSyntheticMedia?: boolean;
  };
}

type Progress = { state: 'progress'; nextByte: number } | { state: 'complete'; videoId: string } | { state: 'expired' };

function protocolError(): never {
  throw new AppError('YouTube returned an unexpected upload response', 503, 'COURSE_YOUTUBE_PROTOCOL');
}

function sessionUrl(value: string): URL {
  const url = URL.parse(value);
  if (!url || !UPLOAD_ORIGINS.has(url.origin) || url.pathname !== UPLOAD_PATH
    || url.username || url.password || url.hash || !url.searchParams.get('upload_id')) protocolError();
  return url;
}

export class CourseYouTubeVideos {
  constructor(private readonly token: string, private readonly request: typeof fetch = fetch) {}

  private async send(url: URL, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${this.token}`);
    try {
      return await this.request(url, { ...init, headers, redirect: 'manual', signal: AbortSignal.timeout(35_000) });
    } catch {
      throw new AppError('YouTube could not be reached', 503, 'COURSE_YOUTUBE_PROVIDER');
    }
  }

  private async requireOk(response: Response): Promise<void> {
    if (response.ok) return;
    const details = await response.json().catch(() => null) as { error?: { errors?: { reason?: string }[] } } | null;
    const reason = details?.error?.errors?.[0]?.reason;
    if (response.status === 429 || ['quotaExceeded', 'dailyLimitExceeded', 'uploadLimitExceeded', 'rateLimitExceeded'].includes(reason ?? '')) {
      throw new AppError('YouTube upload quota is temporarily unavailable', 429, 'COURSE_YOUTUBE_QUOTA');
    }
    if (response.status >= 500) throw new AppError('YouTube is temporarily unavailable', 503, 'COURSE_YOUTUBE_PROVIDER');
    throw new AppError('YouTube rejected this delivery. Check channel authority and video details', 409, 'COURSE_YOUTUBE_REJECTED');
  }

  async lookup(videoId: string): Promise<YouTubeVideo | null> {
    const url = new URL('/youtube/v3/videos', API);
    url.search = new URLSearchParams({ id: videoId, part: 'snippet,status' }).toString();
    const response = await this.send(url);
    await this.requireOk(response);
    const body = await response.json().catch(protocolError) as { items?: YouTubeVideo[] };
    if (!Array.isArray(body?.items)) protocolError();
    return body.items.find(video => video.id === videoId) ?? null;
  }

  async begin(metadata: YouTubeVideoMetadata, byteLength: number): Promise<string> {
    const url = new URL(UPLOAD_PATH, API);
    url.search = new URLSearchParams({ uploadType: 'resumable', part: 'snippet,status', notifySubscribers: 'false' }).toString();
    const response = await this.send(url, { method: 'POST', headers: {
      'content-type': 'application/json', 'x-upload-content-length': String(byteLength), 'x-upload-content-type': 'video/mp4',
    }, body: JSON.stringify({ snippet: { title: metadata.title, description: metadata.description, categoryId: metadata.categoryId },
      status: { privacyStatus: 'private', embeddable: true, selfDeclaredMadeForKids: metadata.madeForKids } }) });
    await this.requireOk(response);
    return sessionUrl(response.headers.get('Location') ?? '').href;
  }

  async progress(session: string, byteLength: number, chunk?: { offset: number; data: Uint8Array<ArrayBuffer> }): Promise<Progress> {
    const range = chunk ? `bytes ${chunk.offset}-${chunk.offset + chunk.data.length - 1}/${byteLength}` : `bytes */${byteLength}`;
    const response = await this.send(sessionUrl(session), { method: 'PUT', headers: {
      'content-range': range, 'content-length': String(chunk?.data.length ?? 0), ...(chunk && { 'content-type': 'video/mp4' }),
    }, body: chunk?.data });
    if (response.status === 404 || response.status === 410) return { state: 'expired' };
    if (response.status === 308) {
      const reported = response.headers.get('Range');
      if (!reported) return { state: 'progress', nextByte: 0 };
      const match = /^bytes=0-(\d+)$/.exec(reported);
      const end = Number(match?.[1]);
      if (!Number.isSafeInteger(end) || end < 0 || end >= byteLength) protocolError();
      return { state: 'progress', nextByte: end + 1 };
    }
    await this.requireOk(response);
    const result = await response.json().catch(protocolError) as { id?: string };
    if (typeof result?.id !== 'string' || !YOUTUBE_VIDEO_ID.test(result.id)) protocolError();
    return { state: 'complete', videoId: result.id };
  }

  async makePublic(video: YouTubeVideo): Promise<void> {
    const url = new URL('/youtube/v3/videos?part=status', API);
    const previous = video.status;
    const response = await this.send(url, { method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: video.id, status: { privacyStatus: 'public', embeddable: previous?.embeddable,
        license: previous?.license, publicStatsViewable: previous?.publicStatsViewable,
        selfDeclaredMadeForKids: previous?.selfDeclaredMadeForKids, containsSyntheticMedia: previous?.containsSyntheticMedia } }) });
    await this.requireOk(response);
  }
}
