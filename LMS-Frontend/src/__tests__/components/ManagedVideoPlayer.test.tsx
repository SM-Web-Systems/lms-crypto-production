import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ManagedVideoPlayer } from '../../components/ManagedVideoPlayer';
import api from '../../services/api';
import { ApiRequestError } from '../../utils/apiError';

vi.mock('../../services/api', () => ({ default: { get: vi.fn() } }));

const path = '/courses/course-1/lessons/item-1/playback';
const stream = { provider: 'stream', expiresAt: Date.now() + 300_000,
  iframeUrl: `https://customer-abc123.cloudflarestream.com/${'a'.repeat(20)}.b.c/iframe`, hlsUrl: 'https://x/manifest/video.m3u8' };

afterEach(() => { vi.resetAllMocks(); });

describe('ManagedVideoPlayer', () => {
  it('asks the LMS for playback and shows the signed Stream player', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { data: stream } });
    render(<ManagedVideoPlayer title="Walkthrough" playbackPath={path} ready entitlementRequired={false} />);
    const frame = await screen.findByTitle('Walkthrough');
    expect(frame).toHaveAttribute('src', stream.iframeUrl);
    expect(api.get).toHaveBeenCalledWith(path, { signal: expect.any(AbortSignal) });
    fireEvent.click(screen.getByRole('button', { name: /reload video/i }));
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  });

  it('embeds a free public YouTube release without cookies', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { data: { provider: 'youtube', videoId: 'dQw4w9WgXcQ' } } });
    render(<ManagedVideoPlayer title="Welcome" playbackPath={path} ready entitlementRequired={false} />);
    expect(await screen.findByTitle('Welcome')).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0');
  });

  it('tells a learner without video access to buy it', async () => {
    vi.mocked(api.get).mockRejectedValue(new ApiRequestError({ message: 'An active paid video entitlement is required', status: 403, code: 'COURSE_VIDEO_ENTITLEMENT' }));
    render(<ManagedVideoPlayer title="Paid" playbackPath={path} ready entitlementRequired />);
    expect(await screen.findByText(/buy video access/i)).toBeVisible();
    expect(screen.queryByTitle('Paid')).not.toBeInTheDocument();
  });

  it('refuses a player address that is not a Stream or YouTube embed', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { data: { ...stream, iframeUrl: 'https://evil.example/iframe' } } });
    render(<ManagedVideoPlayer title="Odd" playbackPath={path} ready entitlementRequired={false} />);
    expect(await screen.findByText(/isn’t available yet/i)).toBeVisible();
    expect(screen.queryByTitle('Odd')).not.toBeInTheDocument();
  });

  it('does not ask for playback while the video is not ready', () => {
    render(<ManagedVideoPlayer title="Later" playbackPath={path} ready={false} entitlementRequired={false} />);
    expect(screen.getByText(/isn’t available yet/i)).toBeVisible();
    expect(api.get).not.toHaveBeenCalled();
  });
});
