import { useEffect, useState, type FormEvent } from 'react';
import { Headphones } from 'lucide-react';
import { Card, CardContent, CardTitle } from './Card';
import { Button } from './Button';
import { supportAnalyticsService, type SupportAnalytics, type SupportAnalyticsFilters } from '../services/supportAnalyticsService';

const priorities = ['Low', 'Normal', 'High', 'Urgent'].map(label => ({ id: label.toLowerCase(), label }));
const tiers = [
  { id: 'ta', label: 'Teaching assistant' }, { id: 'lecturer', label: 'Lecturer' },
  { id: 'admin', label: 'Admin' }, { id: 'admin-2', label: 'Extended Admin' }, { id: 'super-admin', label: 'Super Admin' },
];
const inputClass = 'min-h-11 rounded-md border border-neutral-300 bg-white px-3 text-sm text-neutral-900';

function percentage(value: number | null) {
  return value === null ? '—' : `${value}%`;
}

function duration(value: number | null) {
  return value === null ? '—' : `${value.toLocaleString()} min`;
}

function RankingTable({ title, column, rows }: {
  title: string; column: string; rows: Array<{ id: string; label: string; value: string; count: number }> | null;
}) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold text-neutral-900">{title}</h3>
      {rows === null ? <p className="text-sm text-neutral-600">Unavailable for the selected filters.</p>
        : !rows.length ? <p className="text-sm text-neutral-600">No data for this period.</p>
        : <div className="overflow-x-auto">
          <table aria-label={title} className="w-full text-sm">
            <thead className="border-b border-neutral-200 bg-neutral-50 text-left">
              <tr><th className="p-2" scope="col">Name</th><th className="p-2 text-right" scope="col">{column}</th>
                <th className="p-2 text-right" scope="col">Samples</th></tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {rows.map(row => <tr key={row.id}>
                <th scope="row" className="p-2 text-left font-medium">{row.label}</th>
                <td className="p-2 text-right tabular-nums">{row.value}</td>
                <td className="p-2 text-right tabular-nums">{row.count}</td>
              </tr>)}
            </tbody>
          </table>
        </div>}
    </div>
  );
}

export function SupportAnalyticsPanel({ mine = false }: { mine?: boolean }) {
  const [data, setData] = useState<SupportAnalytics | null>(null);
  const [filters, setFilters] = useState<SupportAnalyticsFilters>({});
  const [draft, setDraft] = useState<SupportAnalyticsFilters>({});
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  const title = mine ? 'Course support analytics' : 'Support analytics';

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    supportAnalyticsService.get(mine, filters, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setData(result);
      setLoading(false);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setError(true);
      setLoading(false);
    });
    return () => controller.abort();
  }, [filters, mine, retry]);

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilters(Object.fromEntries(Object.entries(draft).filter(([, value]) => value)));
  }

  async function download() {
    if (!data) return;
    setDownloading(true);
    setDownloadError(false);
    try {
      await supportAnalyticsService.download(mine, filters, data.to);
    } catch {
      setDownloadError(true);
    } finally {
      setDownloading(false);
    }
  }

  function selector(name: keyof SupportAnalyticsFilters, label: string, options: Array<{ id: string; label: string }>) {
    return <label className="grid gap-1 text-sm font-medium">{label}
      <select className={inputClass} value={draft[name] ?? ''} onChange={e => setDraft(value => ({ ...value, [name]: e.target.value }))}>
        <option value="">All</option>
        {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
    </label>;
  }

  const peak = Math.max(1, ...(data?.weekly.map(item => item.count) ?? []));
  const kpis = data ? [
    { name: 'New tickets', value: data.total.toLocaleString() },
    { name: 'First response', value: duration(data.firstResponse.median), detail: 'p90 ' + duration(data.firstResponse.p90) },
    { name: 'Time to close', value: duration(data.timeToClose.median), detail: 'p90 ' + duration(data.timeToClose.p90) },
    { name: 'SLA compliance', value: percentage(data.slaCompliance) },
    { name: 'CSAT', value: percentage(data.csat) },
    ...(!mine ? [
      { name: 'Reopened', value: percentage(data.reopenRate) },
      { name: 'Deflection', value: data.deflection === null ? 'Unavailable' : percentage(data.deflection.rate) },
    ] : []),
  ] : [];

  return (
    <Card className="overflow-hidden shadow-card ring-1 ring-neutral-900/[0.04]">
      <div className="flex items-center gap-2 border-b border-neutral-200 bg-gradient-to-r from-neutral-50 to-emerald-50/30 px-5 py-4">
        <Headphones className="h-4 w-4 text-emerald-700" aria-hidden />
        <CardTitle className="border-0 p-0 text-neutral-900">{title}</CardTitle>
      </div>
      <CardContent className="space-y-5 p-4 sm:p-6">
        <form aria-label={title + ' filters'} onSubmit={apply} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <label className="grid gap-1 text-sm font-medium">From
            <input className={inputClass} type="date" value={draft.from ?? data?.from ?? ''}
              onChange={e => setDraft(value => ({ ...value, from: e.target.value }))} />
          </label>
          <label className="grid gap-1 text-sm font-medium">To
            <input className={inputClass} type="date" min={draft.from ?? data?.from}
              value={draft.to ?? data?.to ?? ''} onChange={e => setDraft(value => ({ ...value, to: e.target.value }))} />
          </label>
          {selector('course', 'Course', data?.options.courses ?? [])}
          {!mine && <>
            {selector('category', 'Category', data?.options.categories ?? [])}
            {selector('tenant', 'Tenant', data?.options.tenants ?? [])}
            {selector('handler', 'Handler', data?.options.handlers ?? [])}
            {selector('priority', 'Priority', priorities)}
            {selector('roleTier', 'Role tier', tiers)}
          </>}
          <div className="col-span-full flex flex-wrap gap-2">
            <Button type="submit" variant="outline" disabled={loading}>Apply filters</Button>
            <Button type="button" variant="outline" disabled={!data || loading || error || downloading}
              onClick={() => void download()}>{downloading ? 'Exporting…' : 'Export CSV'}</Button>
          </div>
        </form>
        {downloadError && <p role="alert" className="text-sm text-red-700">Could not export support analytics.</p>}
        {loading && <p role="status" className="text-sm text-neutral-600">Loading support analytics…</p>}
        {error && <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-red-700">Could not load support analytics.</p>
          <Button variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}>Retry</Button>
        </div>}
        {data && !error && <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7">
            {kpis.map(kpi => <div key={kpi.name} className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
              <dt className="text-xs font-medium text-neutral-700">{kpi.name}</dt>
              <dd className="mt-1 break-words font-semibold tabular-nums text-emerald-900">{kpi.value}</dd>
              {kpi.detail && <dd className="text-xs text-neutral-700">{kpi.detail}</dd>}
            </div>)}
          </dl>
          <figure>
            <figcaption className="text-sm font-semibold text-neutral-900">New tickets by week</figcaption>
            <ol aria-label="12-week ticket trend" className="mt-3 grid grid-cols-12 gap-1 sm:gap-2">
              {data.weekly.map(item => <li key={item.week} title={`${item.week}: ${item.count} tickets`}
                className="flex h-28 flex-col justify-end">
                <span className="sr-only">{item.week}, {item.count} tickets</span>
                <span aria-hidden className="min-h-px rounded-t bg-emerald-700"
                  style={{ height: `${100 * item.count / peak}%` }} />
              </li>)}
            </ol>
            <div className="mt-2 flex justify-between border-t border-neutral-200 pt-2 text-xs text-neutral-600">
              <span>{data.weekly[0]?.week}</span><span>{data.weekly[data.weekly.length - 1]?.week}</span>
            </div>
          </figure>
          {!mine && <>
            <dl aria-label="Open ticket age" className="grid grid-cols-3 gap-3 text-sm">
              <div><dt>Under 1 day</dt><dd className="font-semibold tabular-nums">{data.backlog.underOneDay}</dd></div>
              <div><dt>1 to 3 days</dt><dd className="font-semibold tabular-nums">{data.backlog.oneToThreeDays}</dd></div>
              <div><dt>Over 3 days</dt><dd className="font-semibold tabular-nums">{data.backlog.overThreeDays}</dd></div>
            </dl>
            <div className="grid gap-5 xl:grid-cols-3">
              <RankingTable title="Slowest courses" column="Median close time"
                rows={data.courses.map(row => ({ ...row, value: duration(row.medianMinutes) }))} />
              <RankingTable title="Slowest handlers" column="Median close time"
                rows={data.handlers.map(row => ({ ...row, value: duration(row.medianMinutes) }))} />
              <RankingTable title="Lowest-rated articles" column="Helpful"
                rows={data.articles?.map(row => ({ ...row, count: row.votes, value: percentage(row.helpfulRate) })) ?? null} />
            </div>
          </>}
        </>}
      </CardContent>
    </Card>
  );
}
