import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CourseVideoCheckoutCard } from '../../components/CourseVideoCheckoutCard';
import api from '../../services/api';

vi.mock('../../services/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

const revision = 'fixture-revision';
const reference = `lms-video-${'a'.repeat(32)}`;
const path = '/courses/course-1/video-checkout';
const amount = { priceMinor: 23000, currency: 'ZAR' };
const open = { ...amount, reference, state: 'open', priceRevision: revision, checkoutUrl: null };
const quote = { available: true, entitled: false, price: { ...amount, revision }, order: null };

function reply(data: unknown) { return { data: { data } }; }

afterEach(() => { vi.resetAllMocks(); });

describe('Course video learner checkout', () => {
  it('starts checkout with the displayed revision and can retry the same pending order', async () => {
    vi.mocked(api.get).mockResolvedValueOnce(reply(quote)).mockResolvedValue(reply({ ...quote, order: open }));
    vi.mocked(api.post).mockResolvedValue(reply(open));
    render(<CourseVideoCheckoutCard courseId="course-1" onReturnHandled={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /buy video access/i }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(path, { priceRevision: revision }));
    expect(await screen.findByRole('status')).toHaveTextContent('Checkout is opening');
    expect(screen.getByRole('button', { name: /continue to paystack/i })).toBeVisible();
  });

  it('verifies the returned reference through the LMS before displaying paid access', async () => {
    vi.mocked(api.get).mockResolvedValueOnce(reply({ ...quote, order: open }))
      .mockResolvedValue(reply({ ...quote, entitled: true, order: { ...open, state: 'paid' } }));
    vi.mocked(api.post).mockResolvedValue(reply({ ...open, state: 'paid' }));
    const handled = vi.fn();
    render(<CourseVideoCheckoutCard courseId="course-1" returnReference={reference} onReturnHandled={handled} />);
    expect(await screen.findByText('Paid video access active')).toBeVisible();
    expect(api.post).toHaveBeenCalledWith(`${path}/verify`, { reference }, { signal: expect.any(AbortSignal) });
    expect(handled).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: /buy video access|continue to Paystack/i })).not.toBeInTheDocument();
  });
});
