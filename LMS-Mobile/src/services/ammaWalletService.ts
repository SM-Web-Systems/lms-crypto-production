import { nativeBuildVersion } from 'expo-application';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { Linking, Platform } from 'react-native';
import api from '@/lib/api';
import { assertApiSuccess } from '@/utils/apiError';
import type { ApiResponse } from '@/types/api';
import type { AuthResult } from './authService';

const RETURN_URL = 'lmsmobile://sso-callback';
let activeAttempt: object | null = null;

/** 'closed': the sign-in page went away before Wallet answered (for example after switching apps).
 *  'declined': Wallet reported that the person cancelled. 'local': this app cancelled the attempt. */
export type WalletCancelReason = 'closed' | 'declined' | 'local';
export class WalletSignInCancelled extends Error {
  constructor(public readonly reason: WalletCancelReason = 'local') { super('Sign-in was cancelled.'); this.name = 'WalletSignInCancelled'; }
}

function applicationUrl(base: string, path: string): URL {
  const url = new URL(base);
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('The sign-in address is not configured correctly.');
  }
  url.pathname = url.pathname.replace(/\/$/,'') + path;
  return url;
}

export function walletAccountUrl(action: 'register' | 'recover' | 'settings'): string {
  const base = process.env.EXPO_PUBLIC_AMMA_WALLET_URL || 'https://ammawallet.com';
  const url = applicationUrl(base, action === 'register' ? '/register' : action === 'settings' ? '/settings' : '/forgot-password');
  if (action === 'register') url.searchParams.set('source','lms');
  return url.toString();
}

export async function openWalletAccount(action: 'register' | 'recover' | 'settings'): Promise<void> {
  await Linking.openURL(walletAccountUrl(action));
}

export const ammaWalletService = {
  cancelSignIn() {
    if (!activeAttempt) return;
    activeAttempt = null;
    try { WebBrowser.dismissAuthSession(); } catch { /* The browser may already have closed. */ }
  },
  async signIn(): Promise<AuthResult> {
    if (Platform.OS === 'web') throw new Error('Use the LMS web dashboard to sign in from this browser.');
    if (activeAttempt) throw new Error('A wallet sign-in is already open. Complete or cancel it first.');
    const attempt = {};
    activeAttempt = attempt;
    const assertActive = () => { if (activeAttempt !== attempt) throw new WalletSignInCancelled(); };
    try {
      // Async native randomness never uses the development Math.random fallback.
      const hex = (bytes: Uint8Array) => Array.from(bytes,value => value.toString(16).padStart(2,'0')).join('');
      const verifier = hex(await Crypto.getRandomBytesAsync(32));
      const state = hex(await Crypto.getRandomBytesAsync(32));
      const challenge = (await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,verifier,{encoding:Crypto.CryptoEncoding.BASE64}))
        .replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
      assertActive();
      const start = applicationUrl(process.env.EXPO_PUBLIC_API_BASE_URL || 'http://localhost:3001/api/v1','/auth/amma-login');
      start.searchParams.set('client','mobile');
      start.searchParams.set('code_challenge',challenge);
      start.searchParams.set('code_challenge_method','S256');
      start.searchParams.set('app_state',state);
      // createTask:false keeps the Wallet page inside the LMS task on Android, so returning from an
      // authenticator app through Recent apps shows the page again instead of ending the sign-in.
      const result = await WebBrowser.openAuthSessionAsync(start.toString(),RETURN_URL,{createTask:false});
      assertActive();
      if (result.type !== 'success') throw new WalletSignInCancelled('closed');
      const callback = new URL(result.url);
      if (callback.protocol !== 'lmsmobile:' || callback.host !== 'sso-callback' || !['','/'].includes(callback.pathname)
        || callback.username || callback.password || callback.hash || callback.searchParams.getAll('state').length !== 1
        || callback.searchParams.get('state') !== state) throw new Error('The sign-in response could not be verified. Please start again.');
      if (callback.searchParams.has('error')) {
        if (callback.searchParams.getAll('error').length !== 1 || callback.searchParams.has('code')) {
          throw new Error('The sign-in response could not be verified. Please start again.');
        }
        const error = callback.searchParams.get('error')!;
        if (error === 'cancelled') throw new WalletSignInCancelled('declined');
        const messages: Record<string, string> = {
          email_required: 'LMS needs an email address. Open AmmaWallet settings, add and verify an email, then sign in again.',
          email_unverified: 'Verify your email in AmmaWallet settings, then sign in again.',
          link_required: 'An LMS account already uses this email. Open the LMS web dashboard, sign in with its LMS password, then choose Connect AmmaWallet in your profile.',
          identity_conflict: 'This LMS account is connected to a different Wallet identity. Use the original AmmaWallet account or contact your LMS administrator for account recovery.',
          account_unavailable: 'This LMS account is unavailable. Contact your LMS administrator.',
          account_disabled: 'This account has been switched off by an administrator. Contact your administrator to get access back.',
          invalid_state: 'The sign-in session expired. Please start again.',
          assertion_failed: 'AmmaWallet could not verify your identity. Please start again.',
          already_used: 'This sign-in was already used. Please start again.',
          reauth_required: 'AmmaWallet did not confirm a fresh password sign-in. Please sign in again.',
          service_unavailable: 'AmmaWallet sign-in is not available right now. Please try again later.',
        };
        throw new Error(messages[error] || 'AmmaWallet could not complete sign-in. Please try again.');
      }
      const code = callback.searchParams.get('code');
      if (callback.searchParams.getAll('code').length !== 1 || !code || !/^[a-f0-9]{64}$/.test(code)) {
        throw new Error('The sign-in response is incomplete. Please start again.');
      }
      const response = await api.post<ApiResponse<AuthResult>>('/auth/amma-mobile-session',
        {code,code_verifier:verifier,app_platform:Platform.OS,app_build:nativeBuildVersion},
        {headers:{Authorization:''}});
      assertActive();
      return assertApiSuccess(response,'Could not complete wallet sign-in. Please try again.');
    } finally {
      // Verifier and correlation state live only in this attempt, never persisted or logged.
      if (activeAttempt === attempt) activeAttempt = null;
    }
  },
};
