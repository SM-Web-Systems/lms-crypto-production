import type { Response } from 'express';
import type { AuthRequest } from '../types/index.js';
import { supportActor } from '../services/supportAccessService.js';
import { supportFilters, supportReport, supportReportOptions, type SupportReport } from '../services/supportAnalyticsService.js';

type Row = Array<string | number | null>;

function csvCell(cell: Row[number]) {
  if (typeof cell === 'number') return String(cell);
  const text = cell ?? '';
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function reportCsv(report: SupportReport): string {
  const rows: Row[] = [
    ['Section', 'Label', 'Count or value', 'Median minutes', 'P90 minutes'],
    ['Summary', 'Tickets', report.total],
    ['Summary', 'First response', report.firstResponse.count, report.firstResponse.median, report.firstResponse.p90],
    ['Summary', 'Time to close', report.timeToClose.count, report.timeToClose.median, report.timeToClose.p90],
    ['Summary', 'SLA compliance (%)', report.slaCompliance],
    ['Summary', 'CSAT (%)', report.csat],
    ['Summary', 'Reopen rate (%)', report.reopenRate],
    ['Summary', 'Deflection (%)', report.deflection ? report.deflection.rate : 'Unavailable'],
    ['Summary', 'First-response breaches', report.responseBreaches],
    ['Summary', 'Resolution breaches', report.resolutionBreaches],
  ];
  for (const [bucket, count] of Object.entries(report.backlog)) rows.push(['Backlog', bucket, count]);
  for (const row of report.weekly) rows.push(['Week', row.week, row.count]);
  for (const row of report.daily) rows.push(['Daily volume', `${row.date} ${row.category} ${row.channel}`, row.count]);
  for (const row of report.courses) rows.push(['Course', row.label, row.count, row.medianMinutes]);
  for (const row of report.handlers) rows.push(['Handler', row.label, row.count, row.medianMinutes]);
  if (report.articles === null) rows.push(['Article helpful (%)', 'Unavailable']);
  else for (const row of report.articles) rows.push(['Article helpful (%)', row.label, row.helpfulRate]);
  return rows.map(row => Array.from({ length: 5 }, (_, i) => csvCell(row[i] ?? null)).join(',')).join('\r\n');
}

export function getSupportAnalytics(mine: boolean, csv = false) {
  return (req: AuthRequest, res: Response): void => {
    const actor = supportActor(req.user!.userId);
    if (!mine && actor.adminTier !== 'admin-2' && actor.adminTier !== 'super-admin') {
      res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Support management is required' } });
      return;
    }
    const filters = supportFilters(req.query);
    const access = { actor, mine };
    const report = supportReport(access, filters);
    res.set('Cache-Control', 'private, no-store');
    if (csv) {
      res.attachment(`support-analytics-${filters.to}.csv`).type('text/csv').send(reportCsv(report));
      return;
    }
    res.json({ success: true, data: { ...report, options: supportReportOptions(access) } });
  };
}
