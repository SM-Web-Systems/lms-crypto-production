import { useCallback, useEffect, useState } from 'react';
import api from '../services/api';
import { getErrorMessage } from '../utils/apiError';
import { Button } from './Button';

interface Channel { channelId: string; title: string | null }
interface Overview {
  enabled: boolean;
  creator?: Channel | null;
  platform?: Channel | null;
  creatorDisconnectPending?: boolean;
  platformDisconnectPending?: boolean;
  canManagePlatform?: boolean;
}
type Kind = 'creator' | 'platform';

const OUTCOME: Record<string, { text: string; error?: boolean }> = {
  linked: { text: 'YouTube channel connected.' },
  cancelled: { text: 'YouTube connection was cancelled.' },
  failed: { text: 'The YouTube channel could not be connected. Check you chose the right channel, then try again.', error: true },
};

/** Lets course creators (and super administrators, for the platform channel) link YouTube channels for video releases. */
export default function YouTubeChannelConnection({ outcome }: { outcome: string | null }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setOverview((await api.get<{ data: Overview }>('/auth/youtube/connections')).data.data); }
    catch { setOverview(null); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (!overview?.enabled) return null;

  async function connect(kind: Kind) {
    setBusy(true); setError(null);
    try {
      const { url } = (await api.post<{ data: { url: string } }>(`/auth/youtube/connections/${kind}/start`)).data.data;
      if (!url.startsWith('https://accounts.google.com/')) throw new Error('Unexpected Google address');
      window.location.assign(url);
    } catch (e) {
      setError(getErrorMessage(e, 'Could not start the YouTube connection.'));
      setBusy(false);
    }
  }

  async function disconnect(kind: Kind) {
    setBusy(true); setError(null);
    try { await api.delete(`/auth/youtube/connections/${kind}`); await load(); }
    catch (e) { setError(getErrorMessage(e, 'Could not disconnect the channel. Try again.')); }
    finally { setBusy(false); }
  }

  const rows: { kind: Kind; label: string; channel: Channel | null | undefined; pending?: boolean }[] = [
    { kind: 'creator', label: 'Your YouTube channel', channel: overview.creator, pending: overview.creatorDisconnectPending },
    ...(overview.canManagePlatform ? [{ kind: 'platform' as const, label: 'SM Web Systems YouTube channel', channel: overview.platform,
      pending: overview.platformDisconnectPending }] : []),
  ];
  const result = outcome ? OUTCOME[outcome] : undefined;

  return (
    <section aria-labelledby="youtube-connection-heading" className="mt-4 space-y-3 rounded-lg border border-neutral-200 p-4 text-sm">
      <h3 id="youtube-connection-heading" className="font-semibold text-neutral-900">YouTube channels for course videos</h3>
      {result && <p role={result.error ? 'alert' : 'status'} className={result.error ? 'text-red-700' : 'text-green-800'}>{result.text}</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {rows.map(({ kind, label, channel, pending }) => (
        <div key={kind} className="flex flex-wrap items-center justify-between gap-2">
          <span>{label}: {channel ? <strong>{channel.title || channel.channelId}</strong> : pending ? 'disconnecting…' : 'not connected'}</span>
          {channel || pending
            ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void disconnect(kind)}>{pending ? 'Retry disconnect' : 'Disconnect'}</Button>
            : <Button size="sm" disabled={busy} onClick={() => void connect(kind)}>Connect YouTube</Button>}
        </div>
      ))}
    </section>
  );
}
