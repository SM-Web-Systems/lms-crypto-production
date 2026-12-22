import { useCallback, useEffect, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { getCourseVideoPlayback, type CourseVideoPlayback } from '@/services/courseVideoService';
import { ApiRequestError, getErrorMessage } from '@/utils/apiError';
import { Button } from './ui/Button';

type State =
  | { kind: 'loading' }
  | { kind: 'playing'; src: string; stream: boolean }
  | { kind: 'locked' }
  | { kind: 'unavailable' }
  | { kind: 'error'; message: string };

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const STREAM_IFRAME = /^https:\/\/customer-[a-z0-9]+\.cloudflarestream\.com\/[A-Za-z0-9_.-]+\/iframe$/;

function frameSrc(playback: CourseVideoPlayback): string | null {
  if (playback.provider === 'youtube') {
    return YOUTUBE_ID.test(playback.videoId) ? `https://www.youtube-nocookie.com/embed/${playback.videoId}?rel=0&playsinline=1` : null;
  }
  return STREAM_IFRAME.test(playback.iframeUrl) ? playback.iframeUrl : null;
}

/**
 * Plays an imported video that the LMS releases itself. The short-lived link is kept in memory only, never in the
 * offline package or app storage.
 */
export function ManagedVideoPlayer({ playbackPath, ready }: { playbackPath: string; ready: boolean }) {
  const [state, setState] = useState<State>(ready ? { kind: 'loading' } : { kind: 'unavailable' });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!ready) { setState({ kind: 'unavailable' }); return; }
    const controller = new AbortController();
    setState({ kind: 'loading' });
    getCourseVideoPlayback(playbackPath, controller.signal).then((playback) => {
      if (controller.signal.aborted) return;
      const src = frameSrc(playback);
      setState(src ? { kind: 'playing', src, stream: playback.provider === 'stream' } : { kind: 'unavailable' });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      const code = error instanceof ApiRequestError ? error.code : undefined;
      if (code === 'COURSE_VIDEO_ENTITLEMENT') setState({ kind: 'locked' });
      else if (code === 'COURSE_VIDEO_UNAVAILABLE') setState({ kind: 'unavailable' });
      else setState({ kind: 'error', message: getErrorMessage(error, 'This video could not be loaded.') });
    });
    return () => controller.abort();
  }, [playbackPath, ready, attempt]);

  if (state.kind === 'playing') {
    const origin = new URL(state.src).origin;
    return <View className="gap-3">
      {Platform.OS !== 'web' ? <WebView source={{ uri: state.src }} style={{ height: 220, borderRadius: 12, backgroundColor: '#000' }}
        allowsFullscreenVideo allowsInlineMediaPlayback mediaPlaybackRequiresUserAction={false}
        onShouldStartLoadWithRequest={(request) => request.url === 'about:blank' || request.url.startsWith(`${origin}/`)} />
        : <Text>Open this lesson on the LMS website to watch the video.</Text>}
      {state.stream ? <Button label="Reload video" variant="outline" size="sm" onPress={retry} /> : null}
    </View>;
  }
  const message = state.kind === 'loading' ? 'Loading video…'
    : state.kind === 'locked' ? 'This paid video isn’t unlocked on your account yet.'
      : state.kind === 'unavailable' ? 'This video isn’t available yet. Check back later.' : state.message;
  return <View className="gap-3 py-4" accessibilityRole={state.kind === 'error' ? 'alert' : undefined}>
    <Text className="text-center text-sm text-gray-700">{message}</Text>
    {state.kind === 'error' ? <Button label="Try again" variant="outline" size="sm" onPress={retry} /> : null}
  </View>;
}
