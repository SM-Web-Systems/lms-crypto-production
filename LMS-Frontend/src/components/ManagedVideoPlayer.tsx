import { useCallback, useEffect, useState } from 'react';
import { Lock, RefreshCw } from 'lucide-react';
import { getCourseVideoPlayback, type CourseVideoPlayback } from '../services/courseVideoService';
import { ApiRequestError, getErrorMessage } from '../utils/apiError';

interface Props {
  title: string;
  playbackPath: string;
  ready: boolean;
  entitlementRequired: boolean;
}

type State =
  | { kind: 'loading' }
  | { kind: 'playing'; playback: CourseVideoPlayback }
  | { kind: 'locked' }
  | { kind: 'unavailable' }
  | { kind: 'error'; message: string };

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const STREAM_IFRAME = /^https:\/\/customer-[a-z0-9]+\.cloudflarestream\.com\/[A-Za-z0-9_.-]+\/iframe$/;

function frameSrc(playback: CourseVideoPlayback): string | null {
  if (playback.provider === 'youtube') {
    return YOUTUBE_ID.test(playback.videoId) ? `https://www.youtube-nocookie.com/embed/${playback.videoId}?rel=0` : null;
  }
  return STREAM_IFRAME.test(playback.iframeUrl) ? playback.iframeUrl : null;
}

/**
 * Plays an imported video that the LMS releases itself. The playback link is short-lived and only kept in memory:
 * it is never saved for offline use.
 */
export function ManagedVideoPlayer({ title, playbackPath, ready, entitlementRequired }: Props) {
  const [state, setState] = useState<State>(ready ? { kind: 'loading' } : { kind: 'unavailable' });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!ready) {
      setState({ kind: 'unavailable' });
      return;
    }
    const controller = new AbortController();
    setState({ kind: 'loading' });
    getCourseVideoPlayback(playbackPath, controller.signal)
      .then((playback) => {
        if (controller.signal.aborted) return;
        setState(frameSrc(playback) ? { kind: 'playing', playback } : { kind: 'unavailable' });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const code = error instanceof ApiRequestError ? error.code : undefined;
        if (code === 'COURSE_VIDEO_ENTITLEMENT') setState({ kind: 'locked' });
        else if (code === 'COURSE_VIDEO_UNAVAILABLE') setState({ kind: 'unavailable' });
        else setState({ kind: 'error', message: getErrorMessage(error, 'This video could not be loaded.') });
      });
    return () => controller.abort();
  }, [playbackPath, ready, attempt]);

  if (state.kind === 'playing') {
    const src = frameSrc(state.playback)!;
    return (
      <div className="space-y-3">
        <div className="lms-video-stage w-full rounded-lg overflow-hidden ring-1 ring-neutral-900/20" style={{ paddingBottom: '56.25%' }}>
          <iframe
            title={title}
            src={src}
            className="lms-embed-iframe--video"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
        {state.playback.provider === 'stream' && (
          <div className="flex justify-center">
            <button type="button" onClick={retry}
              className="inline-flex items-center gap-2 rounded-lg border border-neutral-200/90 bg-white px-3 py-2 text-sm font-semibold text-neutral-800 shadow-sm hover:bg-neutral-50">
              <RefreshCw className="h-4 w-4" aria-hidden />
              Reload video
            </button>
          </div>
        )}
      </div>
    );
  }

  const message = state.kind === 'loading' ? 'Loading video…'
    : state.kind === 'locked' ? 'This is a paid video. Buy video access for this course on the course page to watch it.'
      : state.kind === 'unavailable' ? 'This video isn’t available yet. Check back later.'
        : state.message;

  return (
    <div className="flex flex-col items-center gap-4 px-4 py-10 text-center" role={state.kind === 'error' ? 'alert' : 'status'}>
      {(state.kind === 'locked' || (entitlementRequired && state.kind === 'loading')) && (
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-neutral-200 text-neutral-700">
          <Lock className="h-6 w-6" aria-hidden />
        </span>
      )}
      <p className="max-w-md text-sm text-neutral-700">{message}</p>
      {state.kind === 'error' && (
        <button type="button" onClick={retry}
          className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm font-semibold text-neutral-800 hover:bg-neutral-50">
          Try again
        </button>
      )}
    </div>
  );
}
