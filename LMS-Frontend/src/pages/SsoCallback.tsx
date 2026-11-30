/**
 * SsoCallback — receives the LMS JWT from the AmmaWallet SSO redirect.
 *
 * The LMS backend redirects here after a successful SSO assertion exchange:
 *   /sso-callback#token=<lms-jwt>
 *
 * Stores the token, removes it from the URL and hydrates the session from
 * /auth/me before selecting the effective workspace.
 *
 * Using a hash fragment means the token is never sent to any server as a
 * query parameter (never in nginx access logs, browser history URL bar shows it
 * but it's ephemeral and immediately replaced by the dashboard URL).
 */

import React, { useEffect, useRef, useState } from 'react';
import { Loader2, CheckCircle } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import {getStoredToken} from '../context/authSession';
import { homeForUser } from '../utils/authorization';
import { ssoReturnFor } from '../utils/ssoReturn';
import { ApiRequestError } from '../utils/apiError';

const SsoCallback: React.FC = () => {
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [recoverable, setRecoverable] = useState(false);
  const {completeSso,user,isAuthenticated,isLoading} = useAuth();
  const completeRef = useRef(completeSso);
  completeRef.current = completeSso;
  const navigate = useNavigate();
  const tokenRef = useRef(new URLSearchParams(window.location.hash.slice(1)).get('token'));
  // completeSso moves the token into the HttpOnly cookie and starts a new session marker; compare markers, not tokens.
  const markerRef = useRef<string | null>(null);

  useEffect(() => {
    // Parse hash fragment: #token=<jwt>
    const token = tokenRef.current;
    let cancelled = false;

    if (!token) return; // Provider-level recovery may remount after removing the hash.
    if (attempt > 0 && getStoredToken() !== markerRef.current) {
      setRecoverable(false);
      setError('The active session changed. Return to your workspace or sign in again.');
      return;
    }

    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    // The provider owns token storage, generation guards and verification together.
    const pending = completeRef.current(token);
    markerRef.current = getStoredToken();
    pending.then(verified => {
      if (cancelled || getStoredToken() !== markerRef.current) return;
      setSuccess(true);
      navigate(ssoReturnFor(verified, homeForUser(verified)), {replace: true});
    }).catch((error: unknown) => {
      if (cancelled) return;
      const currentToken = getStoredToken();
      if (currentToken && currentToken !== markerRef.current) return;
      const invalid = error instanceof ApiRequestError && error.status === 401;
      setRecoverable(!invalid && currentToken === markerRef.current);
      setError(invalid ? 'This session has expired or was revoked. Please sign in again.' : 'Unable to verify your session. Reconnect and try again.');
    });
    return () => { cancelled = true; };
  }, [navigate, attempt]);

  useEffect(()=>{
    if(tokenRef.current || isLoading)return;
    if(isAuthenticated && user)navigate(homeForUser(user),{replace:true});
    else setError('SSO session data is missing. Please try signing in again.');
  },[isLoading,isAuthenticated,user,navigate]);

  if (error) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-primary-dark to-primary-medium flex items-center justify-center px-4">
        <div className="max-w-md w-full bg-white rounded-2xl shadow-xl p-8 text-center space-y-4">
          <h2 className="text-xl font-bold text-gray-900">Sign-in failed</h2>
          <p role="alert" className="text-sm text-red-600">{error}</p>
          {recoverable && <button type="button" onClick={() => {setError(null);setAttempt(value=>value+1);}} className="rounded-lg bg-accent-teal px-4 py-2 text-white">Retry connection</button>}
          <a
            href="/login"
            className="inline-block mt-4 bg-primary-600 hover:bg-primary-700 text-white font-semibold py-2 px-6 rounded-lg transition-colors"
          >
            Back to login
          </a>
        </div>
      </div>
    );
  }

  if (success) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-primary-dark to-primary-medium flex items-center justify-center px-4">
        <div className="max-w-md w-full bg-white rounded-2xl shadow-xl p-8 text-center space-y-4">
          <CheckCircle className="h-12 w-12 text-green-500 mx-auto" />
          <h2 className="text-xl font-bold text-gray-900">Wallet linked successfully</h2>
          <p className="text-sm text-gray-600">You will be redirected to your dashboard.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-primary-dark to-primary-medium flex items-center justify-center px-4">
      <div className="text-center text-white space-y-4">
        <Loader2 className="h-10 w-10 animate-spin mx-auto" />
        <p className="text-lg font-medium">Completing sign-in…</p>
        <p className="text-sm text-white/70">You will be redirected shortly.</p>
      </div>
    </div>
  );
};

export default SsoCallback;
