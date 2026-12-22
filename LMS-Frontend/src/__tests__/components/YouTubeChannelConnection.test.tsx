import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import YouTubeChannelConnection from '../../components/YouTubeChannelConnection';
import api from '../../services/api';

vi.mock('../../services/api', () => ({ default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }));
afterEach(() => { vi.resetAllMocks(); });

describe('YouTubeChannelConnection', () => {
  it('is hidden while YouTube linking is off', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { data: { enabled: false } } });
    const { container } = render(<YouTubeChannelConnection outcome={null} />);
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the linked channel, a failed callback and lets a creator disconnect', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { data: { enabled: true, creator: { channelId: 'UCx', title: 'My channel' }, platform: null } } });
    vi.mocked(api.delete).mockResolvedValue({});
    render(<YouTubeChannelConnection outcome="failed" />);
    expect(await screen.findByText('My channel')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('could not be connected');
    expect(screen.queryByText(/SM Web Systems YouTube channel/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/auth/youtube/connections/creator'));
  });
});
