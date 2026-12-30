import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { User } from '../types/api';
const mocks = vi.hoisted(() => ({post: vi.fn(), status: vi.fn()}));
vi.mock('../services/api', () => ({default: {
  post: mocks.post,
  get: vi.fn().mockResolvedValue({data: {success: true, data: {enabled: false}}}),
}}));
vi.mock('../services/walletService', () => ({getWalletStatus: mocks.status}));
vi.mock('../context/useAuth', () => ({useAuth: () => ({login: vi.fn()})}));
import AmmaWalletConnection from '../components/AmmaWalletConnection';
import {walletNavigation} from '../utils/walletNavigation';
import StudentWalletStatusCard from '../components/StudentWalletStatusCard';
import Login from '../pages/Login';
const user: User = {id: 'owner', name: 'Owner', email: 'owner@example.invalid', role: 'student',
  walletAddress: null, walletLinkingStatus: 'none', authProvider: 'local'};
beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });
describe('Wallet connection and recovery journeys', () => {
  it('collects explicit password consent before conversion and navigates only to the server-issued URL', async () => {
    const go = vi.spyOn(walletNavigation, 'go').mockImplementation(() => {});
    mocks.post.mockResolvedValue({data: {success: true, data: {url: 'https://wallet.example.invalid/sso/login?state=signed'}}});
    render(<AmmaWalletConnection user={user}/>);
    expect(screen.getByText(/ends its existing LMS sessions/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Current LMS password'), 'password-proof');
    await userEvent.click(screen.getByRole('button', {name: 'Connect AmmaWallet'}));
    await waitFor(() => expect(go).toHaveBeenCalledWith('https://wallet.example.invalid/sso/login?state=signed'));
    expect(mocks.post).toHaveBeenCalledWith('/auth/amma-link', {password: 'password-proof'});
    expect(screen.getByLabelText('Current LMS password')).toHaveValue('');
  });
  it('shows a local password error without starting Wallet navigation', async () => {
    const go = vi.spyOn(walletNavigation, 'go').mockImplementation(() => {});
    mocks.post.mockRejectedValue(new Error('Confirm your current LMS password.'));
    render(<AmmaWalletConnection user={user}/>);
    await userEvent.type(screen.getByLabelText('Current LMS password'), 'wrong');
    await userEvent.click(screen.getByRole('button', {name: 'Connect AmmaWallet'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('Confirm your current LMS password.');
    expect(go).not.toHaveBeenCalled();
  });
  it('refreshes a bound Wallet identity without another local password and explains recipient selection', async () => {
    const go = vi.spyOn(walletNavigation, 'go').mockImplementation(() => {});
    mocks.post.mockResolvedValue({data: {success: true, data: {url: 'https://wallet.example.invalid/sso/login?state=refresh'}}});
    render(<AmmaWalletConnection user={{...user, authProvider: 'ammawallet', walletAddress: 'FULL_RECIPIENT_ADDRESS'}}/>);
    expect(screen.queryByLabelText('Current LMS password')).not.toBeInTheDocument();
    expect(screen.getByText('FULL_RECIPIENT_ADDRESS')).toBeInTheDocument();
    expect(screen.getByText(/newest active wallet for the configured network/)).toBeInTheDocument();
    window.history.pushState(null, '', '/admin/profile');
    await userEvent.click(screen.getByRole('button', {name: 'Refresh wallet address from AmmaWallet'}));
    await waitFor(() => expect(go).toHaveBeenCalled());
    expect(mocks.post).toHaveBeenCalledWith('/auth/amma-link', {});
    // The callback returns the learner to the profile they started from.
    expect(JSON.parse(sessionStorage.getItem('lms.sso.returnTo')!).path).toBe('/admin/profile');
  });
  it('asks a connected learner without a Stellar wallet to create one in AmmaWallet', () => {
    render(<AmmaWalletConnection user={{...user, authProvider: 'ammawallet', walletAddress: null}}/>);
    expect(screen.getByText("You don't have a Stellar wallet yet")).toBeInTheDocument();
    expect(screen.getByRole('link', {name: /Create a Stellar wallet in AmmaWallet/})).toHaveAttribute('href', 'https://ammawallet.com/onboarding');
  });
  it('shows the address instead of the prompt once a wallet exists', () => {
    render(<AmmaWalletConnection user={{...user, authProvider: 'ammawallet', walletAddress: 'GADDRESS'}}/>);
    expect(screen.getByText('GADDRESS')).toBeInTheDocument();
    expect(screen.queryByText("You don't have a Stellar wallet yet")).not.toBeInTheDocument();
  });
  it.each(['email_required', 'email_unverified'])('offers Wallet settings for %s', code => {
    render(<MemoryRouter initialEntries={['/login?sso_error='+code]}><Login/></MemoryRouter>);
    expect(screen.getByRole('link', {name: 'Open AmmaWallet settings'})).toHaveAttribute('href', 'https://ammawallet.com/settings');
  });
  it.each([
    ['already_used', /already used/],
    ['service_unavailable', /not available right now/],
    ['assertion_failed', /could not verify your identity/],
  ])('explains the AUTH-14 %s sign-in error', (code, text) => {
    render(<MemoryRouter initialEntries={['/login?sso_error='+code]}><Login/></MemoryRouter>);
    expect(screen.getByText(text)).toBeInTheDocument();
  });
  it('keeps connection errors visible in the authenticated profile', () => {
    render(<AmmaWalletConnection user={user} errorCode="link_email_mismatch"/>);
    expect(screen.getByRole('alert')).toHaveTextContent('same verified email');
    expect(screen.getByRole('button', {name: 'Connect AmmaWallet'})).toBeInTheDocument();
  });
  it('says when AmmaWallet did not confirm a fresh password, at sign-in and on the profile', () => {
    const message = 'AmmaWallet did not confirm a fresh password sign-in. Please sign in again.';
    const login = render(<MemoryRouter initialEntries={['/login?sso_error=reauth_required']}><Login/></MemoryRouter>);
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    login.unmount();
    render(<AmmaWalletConnection user={user} errorCode="reauth_required"/>);
    expect(screen.getByRole('alert')).toHaveTextContent(message);
  });
  it('opens the internal sign-in form with safe connection instructions', () => {
    render(<MemoryRouter initialEntries={['/login?sso_error=link_required']}><Login/></MemoryRouter>);
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(screen.getByText(/choose Connect AmmaWallet/)).toBeInTheDocument();
  });
  it('renders cleared server linkage rather than stale user context', async () => {
    mocks.status.mockResolvedValue({walletAddress: null, walletLinkingStatus: 'none', xlmBalance: null, network: null});
    render(<MemoryRouter><StudentWalletStatusCard user={{...user, walletAddress: 'OLD_ADDRESS', walletLinkingStatus: 'linked'}}/></MemoryRouter>);
    expect(await screen.findByText('Wallet not linked')).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Manage wallet connection'})).toHaveAttribute('href', '/profile');
    expect(screen.queryByLabelText('Copy wallet address')).not.toBeInTheDocument();
  });
  it('uses the status response address for its matching balance', async () => {
    mocks.status.mockResolvedValue({walletAddress: 'NEW_ADDRESS', walletLinkingStatus: 'linked', xlmBalance: 2, network: 'mainnet'});
    render(<MemoryRouter><StudentWalletStatusCard user={{...user, walletAddress: 'OLD_ADDRESS', walletLinkingStatus: 'linked'}}/></MemoryRouter>);
    expect(await screen.findByText(/^2 XLM/)).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Copy wallet address'})).toHaveAttribute('title', 'NEW_ADDRESS');
  });
  it('labels the verified testnet wallet correctly', async () => {
    mocks.status.mockResolvedValue({walletAddress: 'TEST_ADDRESS', walletLinkingStatus: 'linked', xlmBalance: 2, network: 'testnet'});
    render(<MemoryRouter><StudentWalletStatusCard user={{...user, walletLinkingStatus: 'linked'}}/></MemoryRouter>);
    expect(await screen.findByText('Stellar testnet')).toBeInTheDocument();
    expect(screen.queryByText('Stellar public network')).not.toBeInTheDocument();
  });
});
