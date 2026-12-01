import type { AccountChangeSummary } from '../services/usersService';

/** One line for the result banner, e.g. "2 accounts disabled. 1 not changed: Sam (at or above your level)." */
export function describeAccountChange(mode: 'disable' | 'enable', summary: AccountChangeSummary): string {
  const done = summary.changed;
  const verb = mode === 'disable' ? 'disabled' : 'enabled';
  const first = `${done} account${done === 1 ? '' : 's'} ${verb}.`;
  const skipped = summary.results.filter(r => r.outcome === 'refused' || r.outcome === 'not_found');
  const already = summary.results.filter(r => r.outcome === 'already_active').length;
  const parts = [first];
  if (already) parts.push(`${already} already active.`);
  if (skipped.length) {
    parts.push(`${skipped.length} not changed: ${skipped.map(r => `${r.name ?? r.userId} (${(r.message ?? 'refused').replace(/\.$/, '').toLowerCase()})`).join('; ')}.`);
  }
  return parts.join(' ');
}
