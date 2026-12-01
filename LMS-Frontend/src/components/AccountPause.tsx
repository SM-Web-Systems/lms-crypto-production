/**
 * Account access pause UI: the form (one or many accounts) and the per-user panel.
 *
 * Used on the Users page by admin levels with user.suspend, for staff on holiday or an internal
 * team break. A paused account can't sign in and its open sessions stop working; the server
 * checks every rule again (own account, accounts at or above your level).
 */
import { useCallback, useEffect, useState } from 'react';
import { PauseCircle, PlayCircle, Loader2, AlertCircle } from 'lucide-react';
import { Button } from './Button';
import { getErrorMessage } from '../utils/apiError';
import {
  accountAccessService, formatPauseTime, startOfLocalDay,
  type AccountPause, type PauseRequest,
} from '../services/accountAccessService';

function todayValue(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Start, end and reason. Blank start = now; blank end = until someone restores access. */
export function PauseForm({ subject, busy, onSubmit, onCancel }: {
  subject: string;
  busy: boolean;
  onSubmit: (body: PauseRequest) => void;
  onCancel: () => void;
}) {
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const today = todayValue();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) { setError('Give a reason, for example "Annual leave".'); return; }
    if (until && until <= (from || today)) { setError('The return date must be after the start.'); return; }
    setError('');
    onSubmit({
      reason: reason.trim(),
      ...(from && from > today ? { from: startOfLocalDay(from) } : {}),
      ...(until ? { until: startOfLocalDay(until) } : {}),
    });
  };

  return (
    <form onSubmit={submit} className="space-y-3 rounded border border-amber-300 bg-amber-50 p-3" aria-label={`Pause access for ${subject}`}>
      <p className="text-sm text-amber-900">
        Pause access for <strong>{subject}</strong>. They can't sign in and any open session stops working. Roles, courses and certificates stay as they are.
      </p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="text-sm text-neutral-700">
          Starts
          <input type="date" min={today} value={from} onChange={(e) => setFrom(e.target.value)}
            className="mt-1 block w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm" aria-describedby="pause-from-hint" />
          <span id="pause-from-hint" className="text-xs text-neutral-500">Leave empty to start now.</span>
        </label>
        <label className="text-sm text-neutral-700">
          Access returns on
          <input type="date" min={from || today} value={until} onChange={(e) => setUntil(e.target.value)}
            className="mt-1 block w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm" aria-describedby="pause-until-hint" />
          <span id="pause-until-hint" className="text-xs text-neutral-500">Leave empty to keep it paused until you restore it.</span>
        </label>
      </div>
      <label className="block text-sm text-neutral-700">
        Reason (only administrators see it)
        <input type="text" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Annual leave"
          className="mt-1 block w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm" />
      </label>
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="danger" disabled={busy}>{busy ? 'Pausing...' : 'Pause access'}</Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
      </div>
    </form>
  );
}

/** Pause state of one account with Pause / Restore actions. */
export function AccountPausePanel({ userId, userName, onChanged }: {
  userId: string;
  userName: string;
  onChanged?: (pause: AccountPause) => void;
}) {
  const [pause, setPause] = useState<AccountPause | null>(null);
  const [loadError, setLoadError] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setPause(null); setLoadError(''); setFormOpen(false); setError(''); setNotice('');
    try { setPause(await accountAccessService.get(userId)); }
    catch (err) { setLoadError(getErrorMessage(err)); }
  }, [userId]);
  useEffect(() => { void load(); }, [load]);

  const apply = async (action: () => Promise<AccountPause>, done: (p: AccountPause) => string) => {
    setBusy(true); setError(''); setNotice('');
    try {
      const updated = await action();
      const fresh = await accountAccessService.get(userId).catch(() => ({ ...pause, ...updated } as AccountPause));
      setPause(fresh);
      setFormOpen(false);
      setNotice(done(fresh));
      onChanged?.(fresh);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Account access" className="space-y-2 border-t border-neutral-200 pt-4">
      <h4 className="text-sm font-medium text-neutral-700">Account access</h4>
      {!pause && !loadError && (
        <div className="flex items-center text-sm text-neutral-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Loading...</div>
      )}
      {loadError && (
        <p className="flex items-center gap-1 text-sm text-red-600" role="alert"><AlertCircle className="h-3 w-3" />{loadError}</p>
      )}
      {pause && (
        <>
          <p className="text-sm text-neutral-700" data-testid="account-pause-status">
            {pause.status === 'active' && 'Active: can sign in.'}
            {pause.status === 'paused' && (pause.until ? `Paused until ${formatPauseTime(pause.until)}.` : 'Paused until an administrator restores it.')}
            {pause.status === 'scheduled' && `Pause starts ${formatPauseTime(pause.from)}${pause.until ? ` and ends ${formatPauseTime(pause.until)}` : ''}.`}
          </p>
          {pause.status !== 'active' && (
            <p className="text-xs text-neutral-500">
              {pause.reason && <>Reason: {pause.reason}. </>}
              {pause.pausedByName && <>Set by {pause.pausedByName}{pause.setAt ? ` on ${formatPauseTime(pause.setAt)}` : ''}.</>}
            </p>
          )}
          {!pause.canManage && pause.cannotReason && <p className="text-xs text-neutral-500">{pause.cannotReason}</p>}
          {pause.canManage && !formOpen && (
            <div className="flex flex-wrap gap-2">
              {pause.status !== 'active' && (
                <Button size="sm" variant="primary" disabled={busy}
                  onClick={() => apply(() => accountAccessService.resume(userId), () => `Access restored for ${userName}.`)}>
                  <PlayCircle className="mr-1 h-4 w-4" aria-hidden />
                  {pause.status === 'scheduled' ? 'Cancel pause' : 'Restore access'}
                </Button>
              )}
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setFormOpen(true)}>
                <PauseCircle className="mr-1 h-4 w-4" aria-hidden />
                {pause.status === 'active' ? 'Pause access' : 'Change pause'}
              </Button>
            </div>
          )}
          {formOpen && (
            <PauseForm subject={userName} busy={busy} onCancel={() => setFormOpen(false)}
              onSubmit={(body) => apply(() => accountAccessService.pause(userId, body),
                (p) => (p.status === 'scheduled' ? `Pause scheduled for ${userName}.` : `${userName} is paused and signed out.`))} />
          )}
        </>
      )}
      {notice && <p className="rounded border border-green-200 bg-green-50 p-2 text-sm text-green-700" role="status">{notice}</p>}
      {error && <p className="rounded border border-red-200 bg-red-50 p-2 text-sm text-red-700" role="alert">{error}</p>}
    </section>
  );
}
