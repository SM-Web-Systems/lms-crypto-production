import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { ManagedVideoPlayer } from '@/components/ManagedVideoPlayer';
import { mergeManagedVideos } from '@/utils/managedVideos';
import { ApiRequestError } from '@/utils/apiError';
import api from '@/lib/api';

jest.mock('@/lib/api', () => ({ __esModule: true, default: { get: jest.fn() } }));
jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
const get = api.get as jest.Mock;
const path = '/courses/c1/lessons/v1/playback';
const iframeUrl = `https://customer-abc123.cloudflarestream.com/${'a'.repeat(20)}.b.c/iframe`;

beforeEach(() => jest.resetAllMocks());

describe('ManagedVideoPlayer', () => {
  it('loads a signed Stream player from the LMS and limits the WebView to that host', async () => {
    get.mockResolvedValue({ data: { data: { provider: 'stream', expiresAt: 0, iframeUrl, hlsUrl: 'x' } } });
    const view = render(<ManagedVideoPlayer playbackPath={path} ready />);
    await waitFor(() => expect(view.UNSAFE_getByType('WebView' as never).props.source).toEqual({ uri: iframeUrl }));
    const allow = view.UNSAFE_getByType('WebView' as never).props.onShouldStartLoadWithRequest;
    expect(allow({ url: `${iframeUrl}?x=1` })).toBe(true);
    expect(allow({ url: 'https://evil.example/' })).toBe(false);
    fireEvent.press(screen.getByText('Reload video'));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it('tells a learner without paid access that the video is locked', async () => {
    get.mockRejectedValue(new ApiRequestError({ message: 'no', status: 403, code: 'COURSE_VIDEO_ENTITLEMENT' }));
    render(<ManagedVideoPlayer playbackPath={path} ready />);
    expect(await screen.findByText(/isn’t unlocked on your account yet/)).toBeTruthy();
  });

  it('does not ask for playback before the video is ready', () => {
    render(<ManagedVideoPlayer playbackPath={path} ready={false} />);
    expect(screen.getByText(/isn’t available yet/)).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
  });
});

describe('mergeManagedVideos', () => {
  it('adds managed videos to their section in lesson order', () => {
    const course = { id: 'c1', title: 'C', sections: [{ id: 's1', title: 'M', items: [
      { id: 'a', type: 'text' as const, title: 'A', order: 1, url: '' }, { id: 'b', type: 'link' as const, title: 'B', order: 3, url: 'https://x' }] }] };
    const merged = mergeManagedVideos(course, [{ id: 'v', sectionId: 's1', title: 'V', order: 2, ready: true, entitlementRequired: false, playbackPath: path }]);
    expect(merged.sections![0].items.map(item => item.id)).toEqual(['a', 'v', 'b']);
  });
});
