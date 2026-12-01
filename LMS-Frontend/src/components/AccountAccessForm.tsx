/**
 * AccountAccessForm — confirm disabling or re-enabling one or many accounts.
 *
 * Disabling signs the people out everywhere at once and stops sign-in, reward claims, payouts and
 * certificate mints. Nothing is deleted and roles are kept, so enabling gives the same access back.
 * A reason is required to disable. A start date (book a holiday ahead) and a return date (the account
 * comes back on by itself) are optional.
 */
import { useState } from 'react';
import { Button } from './Button';
import { usersService, type AccountChangeSummary } from '../services/usersService';
import { getErrorMessage } from '../utils/apiError';

export interface AccountAccessTarget { id: string; name: string }

interface Props {
  mode: 'disable' | 'enable';
  targets: AccountAccessTarget[];
  onDone: (summary: AccountChangeSummary) => void;
  onCancel: () => void;
}

/** Tomorrow as YYYY-MM-DD in the viewer's time zone (earliest return date offered). */
function tomorrow(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function AccountAccessForm({ mode, targets, onDone, onCancel }: Props) {
  const [reason, setReason] = useState('');
  const [returnDate, setReturnDate] = useState('');
  const [startDate, setStartDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const disabling = mode === 'disable';
  const who = targets.length === 1 ? targets[0].name : `${targets.length} accounts`;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (disabling && !reason.trim()) { setError('Give a reason, for example "On leave until 5 January".'); return; }
    if (disabling && startDate && returnDate && returnDate <= startDate) { setError('The return date must be after the start date.'); return; }
    setSaving(true);
    try {
      const ids = targets.map(t => t.id);
      // The return date means the start of that day where the admin is.
      const until = returnDate ? new Date(`${returnDate}T00:00:00`).toISOString() : null;
      const from = startDate ? new Date(`${startDate}T00:00:00`).toISOString() : null;
      const summary = disabling
        ? await usersService.disableUsers(ids, reason.trim(), until, from)
        : await usersService.enableUsers(ids, reason.trim() || undefined);
      onDone(summary);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className={`rounded border p-3 space-y-3 ${disabling ? 'border-red-300 bg-red-50' : 'border-amber-300 bg-amber-50'}`}
      aria-label={disabling ? 'Disable accounts' : 'Enable accounts'}
      data-testid="account-access-form"
    >
      <p className="text-sm text-neutral-800">
        {disabling
          ? <>Disable <strong>{who}</strong>? They are signed out everywhere (now, or on the start date) and can't sign in, claim rewards or receive certificates until enabled again. Nothing is deleted and their roles are kept.</>
          : <>Enable <strong>{who}</strong>? They can sign in again with the same roles as before.</>}
      </p>
      {targets.length > 1 && (
        <p className="text-xs text-neutral-600 [overflow-wrap:anywhere]">{targets.map(t => t.name).join(', ')}</p>
      )}
      <div>
        <label htmlFor="account-access-reason" className="block text-sm font-medium text-neutral-700 mb-1">
          Reason{disabling ? '' : ' (optional)'}
        </label>
        <input
          id="account-access-reason"
          type="text"
          maxLength={500}
          required={disabling}
          value={reason}
          onChange={e => setReason(e.target.value)}
          placeholder={disabling ? 'On leave, team break, test account…' : 'Back from leave…'}
          className="w-full border border-neutral-300 rounded-md px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent-teal"
        />
      </div>
      {disabling && (
        <div>
          <label htmlFor="account-access-from" className="block text-sm font-medium text-neutral-700 mb-1">
            Start date (optional)
          </label>
          <input
            id="account-access-from"
            type="date"
            min={tomorrow()}
            value={startDate}
            onChange={e => setStartDate(e.target.value)}
            className="border border-neutral-300 rounded-md px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent-teal"
          />
          <p className="mt-1 text-xs text-neutral-600">
            Leave empty to disable now. With a date, the account keeps working until the start of that day.
          </p>
        </div>
      )}
      {disabling && (
        <div>
          <label htmlFor="account-access-until" className="block text-sm font-medium text-neutral-700 mb-1">
            Return date (optional)
          </label>
          <input
            id="account-access-until"
            type="date"
            min={startDate || tomorrow()}
            value={returnDate}
            onChange={e => setReturnDate(e.target.value)}
            className="border border-neutral-300 rounded-md px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent-teal"
          />
          <p className="mt-1 text-xs text-neutral-600">
            Leave empty to keep the account off until someone enables it. With a date, it comes back on by itself that morning.
          </p>
        </div>
      )}
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant={disabling ? 'danger' : 'primary'} disabled={saving}>
          {saving ? 'Saving…' : disabling ? 'Disable' : 'Enable'}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel} disabled={saving}>Cancel</Button>
      </div>
    </form>
  );
}
