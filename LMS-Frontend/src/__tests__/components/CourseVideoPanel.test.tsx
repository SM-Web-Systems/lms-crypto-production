import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CourseVideoPanel from '../../components/CourseVideoPanel';
import api from '../../services/api';
import { ApiRequestError } from '../../utils/apiError';

vi.mock('../../services/api', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

const base = '/courses/c1/video-release';
const sha = 'a'.repeat(40);
const itemId = '11111111-1111-4111-8111-111111111111';
const price = { priceMinor: 25000, currency: 'ZAR', revision: '22222222-2222-4222-8222-222222222222' };
const overview = (extra = {}) => ({ canApprove: true, price, currencies: ['USD', 'ZAR'],
  videos: [{ itemId, title: 'Walkthrough', sectionId: 's1', position: 1, sourceSha: sha, hasOriginal: 1 }], requests: [], ...extra });
const reply = (data: unknown) => Promise.resolve({ data: { data } });

function mockGet(data: unknown) {
  vi.mocked(api.get).mockImplementation((url: string) => url === base ? reply(data)
    : url === '/auth/youtube/connections' ? reply({ enabled: false }) : reply([]));
}

beforeEach(() => { vi.stubGlobal('crypto', { randomUUID: () => '33333333-3333-4333-8333-333333333333' }); });
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

describe('CourseVideoPanel', () => {
  it('stays hidden when the course has no imported videos or the feature is off', async () => {
    vi.mocked(api.get).mockRejectedValue(new ApiRequestError({ message: 'no', status: 404, code: 'COURSE_VIDEO_UNAVAILABLE' }));
    const { container } = render(<CourseVideoPanel courseId="c1" />);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(base));
    expect(container).toBeEmptyDOMElement();
  });

  it('saves the price against the current revision', async () => {
    mockGet(overview());
    vi.mocked(api.put).mockResolvedValue({ data: { data: price } });
    render(<CourseVideoPanel courseId="c1" />);
    const amount = await screen.findByLabelText('Amount');
    expect(amount).toHaveValue(250);
    fireEvent.change(amount, { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save price' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith(`${base}/price`,
      { priceMinor: 30000, currency: 'ZAR', expectedRevision: price.revision }));
  });

  it('requests LMS release of a selected video at the current price', async () => {
    mockGet(overview());
    vi.mocked(api.post).mockResolvedValue({ data: { data: {} } });
    render(<CourseVideoPanel courseId="c1" />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Walkthrough/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Request release' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`${base}/requests`, {
      requestId: '33333333-3333-4333-8333-333333333333', priceRevision: price.revision, rightsConfirmed: false,
      videos: [{ itemId, sourceSha: sha, classification: 'core', destinations: [{ destination: 'lms' }] }],
    }));
  });

  it('lets an approver approve a pending release and prepare LMS playback once approved', async () => {
    const request = { id: 'r1', state: 'pending', priceMinor: 25000, currency: 'ZAR', requestedBy: 'u2', createdAt: 0,
      targets: [{ itemId, sourceSha: sha, classification: 'core', destination: 'lms', channelId: null, visibility: null, publicExposure: false }] };
    mockGet(overview({ requests: [request] }));
    vi.mocked(api.post).mockResolvedValue({ data: { data: {} } });
    const view = render(<CourseVideoPanel courseId="c1" userId="u1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`${base}/requests/r1/approve`));
    mockGet(overview({ requests: [{ ...request, state: 'approved' }] }));
    view.unmount();
    vi.mocked(api.post).mockResolvedValue({ data: { data: { itemId, state: 'processing' } } });
    render(<CourseVideoPanel courseId="c1" userId="u1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Prepare LMS playback' }));
    expect(await screen.findByText('Playback: processing')).toBeVisible();
    expect(api.post).toHaveBeenCalledWith(`${base}/requests/r1/playback`, { itemId, confirmed: true });
  });
});
