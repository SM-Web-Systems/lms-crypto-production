import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const svc = vi.hoisted(() => ({
  getMyRewards: vi.fn(), getClaimableBalance: vi.fn(), startClaim: vi.fn(), verifyClaim: vi.fn(), listMyClaims: vi.fn(), retryPayout: vi.fn(), getMaxClaimStroops: vi.fn(), getWalletReadyAt: vi.fn(),
}));
vi.mock('../../services/rewardService', () => ({ rewardService: svc }));

import { StudentRewardsPanel } from '../../components/StudentRewardsPanel';
import RewardClaimReturn from '../../pages/RewardClaimReturn';
import { rememberClaim, walletClaimNavigation, walletClaimUrl, takeClaim } from '../../utils/rewardClaim';

beforeEach(() => {
  Object.values(svc).forEach(f => f.mockReset());
  sessionStorage.clear();
  svc.getMyRewards.mockResolvedValue([]);
  svc.listMyClaims.mockResolvedValue([]);
});

describe('claiming rewards to the wallet', () => {
  it('starts a claim for the claimable balance and opens AmmaWallet with the challenge', async () => {
    svc.getClaimableBalance.mockResolvedValue('1000000');
    svc.startClaim.mockResolvedValue({ claimId: 'c-1', destination: 'GADDR', amountStroops: 1000000, expiresAt: 'x', message: 'SM Web Systems LMS reward claim\nclaim:c-1' });
    const go = vi.spyOn(walletClaimNavigation, 'go').mockImplementation(() => {});
    render(<StudentRewardsPanel />);
    await userEvent.click(await screen.findByRole('button', { name: /Claim to my wallet/ }));
    await waitFor(() => expect(go).toHaveBeenCalled());
    expect(svc.startClaim).toHaveBeenCalledWith('1000000');
    const url = new URL(go.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe('https://ammawallet.com/lms/claim');
    const params = new URLSearchParams(url.hash.slice(1));
    expect(params.get('return')).toBe(`${window.location.origin}/student/rewards/claim`);
    expect(takeClaim('c-1')).toBe('SM Web Systems LMS reward claim\nclaim:c-1');
  });

  it('claims at most the per-payment limit and says the rest stays claimable', async () => {
    svc.getClaimableBalance.mockResolvedValue('2000000');
    svc.getMaxClaimStroops.mockResolvedValue('1000000');
    svc.startClaim.mockResolvedValue({ claimId: 'c-2', destination: 'GADDR', amountStroops: 1000000, expiresAt: 'x', message: 'm' });
    vi.spyOn(walletClaimNavigation, 'go').mockImplementation(() => {});
    render(<StudentRewardsPanel />);
    await userEvent.click(await screen.findByRole('button', { name: /Claim 0\.1.* to my wallet/ }));
    await waitFor(() => expect(svc.startClaim).toHaveBeenCalledWith('1000000'));
    expect(screen.getByTestId('claim-limit-note').textContent).toMatch(/at most 0\.1.*Claim again for the rest/);
  });

  it('holds the claim button while a new wallet cools off and shows the end in local time', async () => {
    const readyAt = new Date(Date.now() + 23 * 3_600_000).toISOString();
    svc.getClaimableBalance.mockResolvedValue('1000000');
    svc.getWalletReadyAt.mockResolvedValue(readyAt);
    render(<StudentRewardsPanel />);
    const button = await screen.findByRole('button', { name: /Claim to my wallet/ });
    await waitFor(() => expect(button).toBeDisabled());
    const note = screen.getByTestId('wallet-cooling-off-note').textContent ?? '';
    expect(note).toContain(new Date(readyAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
    expect(note).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(svc.startClaim).not.toHaveBeenCalled();
  });

  it('after the first try starts the cooling-off period, holds the button instead of showing the raw time', async () => {
    const { ApiRequestError } = await import('../../utils/apiError');
    const readyAt = new Date(Date.now() + 24 * 3_600_000).toISOString();
    svc.getClaimableBalance.mockResolvedValue('1000000');
    svc.getWalletReadyAt.mockResolvedValueOnce(null).mockResolvedValue(readyAt);
    svc.startClaim.mockRejectedValue(new ApiRequestError({ message: 'For your security, a new wallet can claim rewards after 23 Nov 2026, 19:39 UTC.', status: 409, code: 'WALLET_COOLING_OFF' }));
    render(<StudentRewardsPanel />);
    const button = await screen.findByRole('button', { name: /Claim to my wallet/ });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    expect(screen.getByTestId('wallet-cooling-off-note')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('tells the learner what is needed to restore their wallet on another device', async () => {
    svc.getClaimableBalance.mockResolvedValue('1000000');
    render(<StudentRewardsPanel />);
    const note = await screen.findByTestId('restore-wallet-note');
    expect(note.textContent).toMatch(/device where your wallet was set up, or your recovery phrase/);
  });

  it('shows no claim button when nothing is claimable', async () => {
    svc.getClaimableBalance.mockResolvedValue('0');
    render(<StudentRewardsPanel />);
    await waitFor(() => expect(svc.getMyRewards).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /Claim to my wallet/ })).toBeNull();
  });

  it('sends the returned signature with the remembered challenge and confirms', async () => {
    rememberClaim('c-1', 'challenge text');
    window.history.replaceState(null, '', '/student/rewards/claim#claim=c-1&signature=abc%3D%3D');
    svc.verifyClaim.mockResolvedValue({ claimId: 'c-1', status: 'verified', payout: null });
    render(<MemoryRouter><RewardClaimReturn /></MemoryRouter>);
    expect(await screen.findByText(/reserved for payment/)).toBeTruthy();
    expect(svc.verifyClaim).toHaveBeenCalledWith('c-1', 'challenge text', 'abc==');
  });

  it('says the reward was sent when the payout completed', async () => {
    rememberClaim('c-1', 'challenge text');
    window.history.replaceState(null, '', '/student/rewards/claim#claim=c-1&signature=abc%3D%3D');
    svc.verifyClaim.mockResolvedValue({ claimId: 'c-1', status: 'verified', payout: { status: 'paid', txHash: 'ab', ledger: 5 } });
    render(<MemoryRouter><RewardClaimReturn /></MemoryRouter>);
    expect(await screen.findByText(/reward has been sent to it/)).toBeTruthy();
  });

  it('keeps rewards in the LMS when the learner declines in AmmaWallet', async () => {
    rememberClaim('c-1', 'challenge text');
    window.history.replaceState(null, '', '/student/rewards/claim#claim=c-1&declined=1');
    render(<MemoryRouter><RewardClaimReturn /></MemoryRouter>);
    expect(await screen.findByText(/declined the claim/)).toBeTruthy();
    expect(svc.verifyClaim).not.toHaveBeenCalled();
  });

  it('refuses a return for a different claim than the one started here', async () => {
    rememberClaim('c-1', 'challenge text');
    window.history.replaceState(null, '', '/student/rewards/claim#claim=c-2&signature=abc%3D%3D');
    render(<MemoryRouter><RewardClaimReturn /></MemoryRouter>);
    expect(await screen.findByText(/incomplete or expired/)).toBeTruthy();
    expect(svc.verifyClaim).not.toHaveBeenCalled();
  });

  it('encodes the challenge as base64url in the fragment', () => {
    const url = walletClaimUrl('a+b/c?', 'https://lms.example/x');
    const params = new URLSearchParams(new URL(url).hash.slice(1));
    expect(params.get('message')).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('AmmaWallet says why it could not approve', () => {
  it.each([
    ['#claim=c-1&error=expired', /claim expired/],
    ['#claim=c-1&error=unavailable', /cannot approve this claim right now/],
    ['#error=invalid', /could not read this claim/],
  ])('shows a specific message for %s and never verifies', async (fragment, message) => {
    rememberClaim('c-1', 'challenge text');
    window.history.replaceState(null, '', `/student/rewards/claim${fragment}`);
    render(<MemoryRouter><RewardClaimReturn /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(svc.verifyClaim).not.toHaveBeenCalled();
  });

  it('does not verify even if a signature is sent together with an error', async () => {
    rememberClaim('c-1', 'challenge text');
    window.history.replaceState(null, '', '/student/rewards/claim#claim=c-1&error=expired&signature=abc%3D%3D');
    render(<MemoryRouter><RewardClaimReturn /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent(/claim expired/);
    expect(svc.verifyClaim).not.toHaveBeenCalled();
  });

  it('treats an unknown error value like a bare return', async () => {
    rememberClaim('c-1', 'challenge text');
    window.history.replaceState(null, '', '/student/rewards/claim#claim=c-1&error=teapot');
    render(<MemoryRouter><RewardClaimReturn /></MemoryRouter>);
    expect(await screen.findByText(/incomplete or expired/)).toBeTruthy();
    expect(svc.verifyClaim).not.toHaveBeenCalled();
  });
});

describe('the rewards list on a narrow screen', () => {
  it('keeps table roles and reflows into stacked rows below the sm breakpoint', async () => {
    svc.getClaimableBalance.mockResolvedValue('0');
    svc.getMyRewards.mockResolvedValue([{ allocationId: 'a1', rewardType: 'custom', amountStroops: 1000000, status: 'released', releasedAt: '2026-11-16T07:00:00Z', createdAt: '2026-11-16T07:00:00Z' }]);
    render(<StudentRewardsPanel />);
    const table = await screen.findByRole('table');
    expect(table.className).toContain('block');
    expect(table.className).toContain('sm:table');
    expect(screen.getAllByRole('columnheader').map(h => h.textContent)).toEqual(['Type', 'Amount', 'Status', 'Date']);
    const row = screen.getAllByRole('row')[1];
    expect(row.className).toMatch(/flex-wrap/);
    expect(row.className).toMatch(/sm:table-row/);
    expect(screen.getAllByRole('cell')).toHaveLength(4);
  });
});

describe('a refused payout is never shown as sent or released', () => {
  const refusals = [
    ['PAYOUT_CAP_EXCEEDED', 'This payout is above the per-claim limit. Your claim is saved.'],
    ['PAYOUT_CAP_EXCEEDED', 'The daily payout limit has been reached. Your claim is saved and can be paid later.'],
    ['TREASURY_PILOT_LIMIT_EXCEEDED', 'This payout exceeds the reward pool budget.'],
    ['PAYOUT_UNAVAILABLE', 'Mainnet reward payouts are switched off.'],
  ] as const;
  it.each(refusals)('the claim return page says %s was not sent, with the reason', async (code, message) => {
    rememberClaim('c-1', 'challenge text');
    window.history.replaceState(null, '', '/student/rewards/claim#claim=c-1&signature=abc%3D%3D');
    svc.verifyClaim.mockResolvedValue({ claimId: 'c-1', status: 'verified', payout: { status: 'refused', code, message } });
    render(<MemoryRouter><RewardClaimReturn /></MemoryRouter>);
    const box = await screen.findByTestId('claim-payout-not-sent');
    expect(box.textContent).toMatch(/not been sent/);
    expect(box.textContent).toContain(message);
    expect(screen.queryByText(/reward has been sent to it/)).toBeNull();
  });

  it('an unexpected payout failure is also shown as not sent', async () => {
    rememberClaim('c-1', 'challenge text');
    window.history.replaceState(null, '', '/student/rewards/claim#claim=c-1&signature=abc%3D%3D');
    svc.verifyClaim.mockResolvedValue({ claimId: 'c-1', status: 'verified', payout: { status: 'pending', code: 'PAYOUT_UNAVAILABLE' } });
    render(<MemoryRouter><RewardClaimReturn /></MemoryRouter>);
    expect((await screen.findByTestId('claim-payout-not-sent')).textContent).toMatch(/could not be sent yet/);
  });

  it('My Rewards shows an earned reward as Earned and an unpaid claim as Not paid yet, and can retry it', async () => {
    svc.getClaimableBalance.mockResolvedValue('0');
    svc.getMyRewards.mockResolvedValue([{ allocationId: 'a-1', rewardType: 'custom', amountStroops: 2000000, currencyCode: 'XLM', status: 'released', releasedAt: '2026-11-20T18:00:00Z', createdAt: '2026-11-20T18:00:00Z' }]);
    svc.listMyClaims.mockResolvedValue([
      { claimId: 'c-2', destination: 'GABCDEFGHIJKLMNOPQRSTUVWXYZ', amountStroops: 2000000, status: 'verified', verifiedAt: '2026-11-20T18:05:00Z', payout: 'not_sent', txHash: null, ledger: null },
      { claimId: 'c-1', destination: 'GABCDEFGHIJKLMNOPQRSTUVWXYZ', amountStroops: 1000000, status: 'verified', verifiedAt: '2026-11-18T10:00:00Z', payout: 'paid', txHash: 'ab', ledger: 5 },
    ]);
    svc.retryPayout.mockRejectedValue(Object.assign(new Error('x'), {
      isAxiosError: true, response: { status: 409, data: { success: false, error: { code: 'PAYOUT_CAP_EXCEEDED', message: 'This payout is above the per-claim limit. Your claim is saved.' } } },
    }));
    render(<StudentRewardsPanel />);
    const statuses = await screen.findAllByTestId('claim-payout-status');
    expect(statuses.map(s => s.textContent)).toEqual(['Not paid yet', 'Paid to wallet']);
    expect(screen.getByTestId('reward-status-badge').textContent).toBe('Earned');
    expect(screen.queryByText('Released')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Try payment again/ }));
    expect(svc.retryPayout).toHaveBeenCalledWith('c-2');
    expect(await screen.findByText(/above the per-claim limit/)).toBeTruthy();
  });

  it('My Rewards reloads after a refused retry and keeps the reason on screen when the claim leaves the list', async () => {
    const stuck = { claimId: 'c-9', destination: 'GABCDEFGHIJKLMNOPQRSTUVWXYZ', amountStroops: 2000000, status: 'verified', verifiedAt: '2026-11-20T18:05:00Z', payout: 'not_sent', txHash: null, ledger: null };
    svc.getClaimableBalance.mockResolvedValueOnce('0').mockResolvedValue('2000000');
    svc.getMyRewards.mockResolvedValue([]);
    svc.listMyClaims.mockResolvedValueOnce([stuck]).mockResolvedValue([]);
    const msg = 'This claim was not paid and is back in your LMS balance.';
    svc.retryPayout.mockRejectedValue(Object.assign(new Error('x'), {
      isAxiosError: true, response: { status: 409, data: { success: false, error: { code: 'PAYOUT_CAP_EXCEEDED', message: msg } } },
    }));
    render(<StudentRewardsPanel />);
    await userEvent.click(await screen.findByRole('button', { name: /Try payment again/ }));
    expect((await screen.findByTestId('payment-retry-notice')).textContent).toBe(`The payment was not sent. ${msg}`);
    expect(svc.listMyClaims).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: /Try payment again/ })).toBeNull();
  });

  it('a payment stuck on Sending has a Check payment button, which re-reads the list and then offers Retry (F38)', async () => {
    const sending = { claimId: 'c-5', destination: 'GABCDEFGHIJKLMNOPQRSTUVWXYZ', amountStroops: 1000000, status: 'verified', verifiedAt: '2026-11-30T09:25:12Z', payout: 'submitted', txHash: 'ab', ledger: null };
    svc.getClaimableBalance.mockResolvedValue('0');
    svc.listMyClaims.mockResolvedValueOnce([sending]).mockResolvedValue([{ ...sending, payout: 'failed', txHash: null }]);
    render(<StudentRewardsPanel />);
    expect((await screen.findByTestId('claim-payout-status')).textContent).toBe('Sending');
    expect(screen.queryByRole('button', { name: /Try payment again/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Check payment/ }));
    expect(await screen.findByRole('button', { name: /Try payment again/ })).toBeTruthy();
    expect(screen.getByTestId('claim-payout-status').textContent).toBe('Payment failed');
    expect(svc.retryPayout).not.toHaveBeenCalled();
  });

  it('My Rewards shows a failed payments load as an error, never as no payments', async () => {
    svc.getClaimableBalance.mockResolvedValue('0');
    svc.getMyRewards.mockResolvedValue([]);
    svc.listMyClaims.mockRejectedValue(Object.assign(new Error('x'), {
      isAxiosError: true, response: { status: 500, data: { success: false, error: { code: 'INTERNAL', message: 'Could not load your payments.' } } },
    }));
    render(<StudentRewardsPanel />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not load your payments/);
  });

  it('My Rewards shows a failed balance load as an error, never as nothing to claim', async () => {
    svc.getClaimableBalance.mockRejectedValue(new Error('network'));
    render(<StudentRewardsPanel />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not load your claimable balance/);
    expect(screen.queryByRole('button', { name: /Claim/ })).toBeNull();
  });
});
