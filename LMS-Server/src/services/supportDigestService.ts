import { db, query } from '../config/database.js';
import { insertOutboxEntry } from './emailService.js';
import { eligibleSupportUser, supportActor } from './supportAccessService.js';
import { supportFilters, supportReport, supportReportDay, supportSearchMisses } from './supportAnalyticsService.js';

import { supportDigestType } from './supportNotificationService.js';
const dayMs = 86_400_000;
const offset = 7_200_000;

function html(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function enqueueSupportDigest(now: Date): void {
  const current = now.getTime();
  const local = new Date(current + offset);
  const monday = Date.parse(supportReportDay(current)) - ((local.getUTCDay() + 6) % 7) * dayMs;
  if (current < monday - offset + 8 * 60 * 60 * 1000) return;
  const filters = supportFilters({
    from: supportReportDay(monday - 7 * dayMs), to: supportReportDay(monday - dayMs),
  }, current);
  const recipients = query<{ id: string; email: string }>(
    "SELECT u.id, u.email FROM users u JOIN user_roles r ON r.user_id = u.id WHERE r.role_id = 'role_super_admin' AND u.email <> ''",
  );
  const exists = db.prepare('SELECT 1 FROM email_outbox WHERE idempotency_key = ?');
  const categoryName = db.prepare('SELECT name FROM support_categories WHERE id = ?');
  for (const recipient of recipients) {
    const key = `support:digest:${filters.from}:${recipient.id}`;
    if (exists.get(key) || !eligibleSupportUser(recipient.id)) continue;
    const actor = supportActor(recipient.id);
    if (actor.adminTier !== 'super-admin' || !actor.permissions.has('support.manage') || !actor.permissions.has('tenant.manage')) continue;
    const access = { actor, mine: false };
    const report = supportReport(access, filters, now);
    const misses = supportSearchMisses(access, filters) ?? [];
    const categories = report.byCategory.map(row => {
      const category = categoryName.get(row.category) as { name: string } | undefined;
      return `<li>${html(category?.name ?? row.category)}: ${row.count}</li>`;
    }).join('');
    const courses = report.courses.map(row => `<li>${html(row.label)}: ${row.medianMinutes} median minutes to close</li>`).join('');
    const searches = misses.map(row => `<li>${html(row.term)}: ${row.count}</li>`).join('');
    const body = `<h1>Weekly support digest</h1><p>${filters.from} to ${filters.to}</p>
      <p>Tickets: ${report.total}. First-response breaches: ${report.responseBreaches}. Resolution breaches: ${report.resolutionBreaches}.</p>
      <h2>Tickets by category</h2>${categories ? `<ul>${categories}</ul>` : '<p>No tickets.</p>'}
      <h2>Slowest courses</h2>${courses ? `<ul>${courses}</ul>` : '<p>No resolved course tickets.</p>'}
      <h2>Searches with no matching articles</h2>${searches ? `<ul>${searches}</ul>` : '<p>No tracked searches.</p>'}`;
    insertOutboxEntry(supportDigestType, recipient.email, 'Weekly support digest', body, key);
  }
}
