import type { AccountChangeSummary } from '../services/usersService';

/** One line for the result banner, e.g. "2 accounts disabled. 1 not changed: Sam (at or above your level)." */
export function describeAccountChange(mode: 'disable' | 'enable', summary: AccountChangeSummary): string {
  const scheduled = summary.results.filter(r => r.outcome === 'scheduled').length;
  const done = summary.changed - scheduled;
  const verb = mode === 'disable' ? 'disabled' : 'enabled';
  const first = scheduled && !done
    ? `${scheduled} account${scheduled === 1 ? '' : 's'} scheduled to be disabled.`
    : `${done} account${done === 1 ? '' : 's'} ${verb}.${scheduled ? ` ${scheduled} scheduled to be disabled.` : ''}`;
  const skipped = summary.results.filter(r => r.outcome === 'refused' || r.outcome === 'not_found');
  const already = summary.results.filter(r => r.outcome === 'already_active').length;
  const parts = [first];
  if (already) parts.push(`${already} already active.`);
  if (skipped.length) {
    parts.push(`${skipped.length} not changed: ${skipped.map(r => `${r.name ?? r.userId} (${(r.message ?? 'refused').replace(/\.$/, '').toLowerCase()})`).join('; ')}.`);
  }
  return parts.join(' ');
}
