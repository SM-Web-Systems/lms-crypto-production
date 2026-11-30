import { useState } from 'react';
import { Button } from './Button';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { getErrorMessage } from '../utils/apiError';

/**
 * Rename and delete for a class or team the signed-in person owns.
 * Delete asks first; the server only lets the owner do either.
 */
export function GroupActions({ kind, name, onRename, onDelete, onChanged }: {
  kind: 'class' | 'team';
  name: string;
  onRename: (name: string) => Promise<void>;
  onDelete: () => Promise<void>;
  onChanged: () => void;
}) {
  const { ask, dialog } = useConfirmAction();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const next = draft.trim();
    if (!next || next === name) { setEditing(false); return; }
    setBusy(true); setError('');
    try { await onRename(next); setEditing(false); onChanged(); }
    catch (err) { setError(getErrorMessage(err, `Could not rename the ${kind}.`)); }
    finally { setBusy(false); }
  };

  const remove = async () => {
    const done = await ask({
      title: `Delete this ${kind}?`,
      description: <>Delete <strong>{name}</strong>. Its members are removed from it, and their accounts are not affected. This cannot be undone.</>,
      confirmLabel: `Delete ${kind}`,
      action: onDelete,
    });
    if (done) onChanged();
  };

  return (
    <div className="mt-2">
      {dialog}
      {editing ? (
        <form onSubmit={save} className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`rename-${kind}-${name}`}>New {kind} name</label>
          <input id={`rename-${kind}-${name}`} value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={120}
            className="rounded-lg border border-neutral-300 px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-accent-teal" />
          <Button size="sm" type="submit" disabled={busy || !draft.trim()}>Save</Button>
          <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => { setEditing(false); setDraft(name); setError(''); }}>Cancel</Button>
        </form>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" variant="outline" type="button" onClick={() => { setDraft(name); setEditing(true); }} aria-label={`Rename ${name}`}>Rename</Button>
          <Button size="sm" variant="outline" type="button" onClick={() => void remove()} aria-label={`Delete ${name}`}>Delete</Button>
        </div>
      )}
      {error && <p className="mt-1 text-xs text-red-600" role="alert">{error}</p>}
    </div>
  );
}
