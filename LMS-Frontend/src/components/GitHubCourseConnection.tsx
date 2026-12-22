import { useEffect, useState } from 'react';
import api from '../services/api';
import type { ApiResponse } from '../types/api';
import { assertApiSuccess, getErrorMessage } from '../utils/apiError';

interface ConnectionStatus {
  enabled: boolean;
  connection: { login: string } | null;
  installationUrl: string | null;
}

export default function GitHubCourseConnection({ outcome }: { outcome: string | null }) {
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api.get<ApiResponse<ConnectionStatus>>('/auth/github/connection', { signal: controller.signal })
      .then(response => setStatus(response.data.data ?? null))
      .catch(() => {
        if (!controller.signal.aborted) setError('Could not load the GitHub connection.');
      });
    return () => controller.abort();
  }, []);

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      const response = await api.post<ApiResponse<{ url: string }>>('/auth/github/link');
      const { url } = assertApiSuccess(response, 'Could not connect GitHub.');
      const destination = new URL(url);
      if (destination.origin !== 'https://github.com' || destination.pathname !== '/login/oauth/authorize') {
        throw new Error('Invalid GitHub authorization address.');
      }
      window.location.assign(destination.href);
    } catch (error) {
      setError(getErrorMessage(error, 'Could not connect GitHub.'));
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setError(null);
    try {
      await api.delete('/auth/github/connection');
      setStatus(previous => previous && { ...previous, connection: null });
    } catch (error) {
      setError(getErrorMessage(error, 'Could not disconnect GitHub.'));
    } finally {
      setBusy(false);
    }
  }

  if (!status?.enabled && !error && !status?.connection) return null;

  return (
    <section className="space-y-3 rounded-xl border border-neutral-200 p-4" aria-label="GitHub connection">
      <h2 className="font-semibold text-neutral-900">GitHub connection</h2>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {outcome === 'cancelled' && <p role="status" className="text-sm">GitHub authorization was cancelled.</p>}
      {outcome === 'failed' && (
        <p role="alert" className="text-sm text-red-700">GitHub could not be connected. Sign in again and retry from this page.</p>
      )}
      {status?.connection ? (
        <>
          <p className="text-sm text-neutral-600">Connected as <strong>@{status.connection.login}</strong></p>
          <div className="flex flex-wrap items-center gap-x-4">
            {status.installationUrl && (
              <a className="touch-target inline-flex items-center text-sm font-semibold underline"
                href={status.installationUrl}>Manage repository access</a>
            )}
            <button type="button" onClick={disconnect} disabled={busy}
              className="touch-target text-sm font-semibold text-neutral-700 underline disabled:opacity-60">
              Disconnect GitHub
            </button>
          </div>
        </>
      ) : status?.enabled && (
        <button type="button" onClick={connect} disabled={busy}
          className="touch-target rounded-lg bg-primary-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
          {busy ? 'Connecting…' : 'Connect GitHub'}
        </button>
      )}
    </section>
  );
}
