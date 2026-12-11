import api from './api';

type Option = { id: string; label: string };
type Ranking = Option & { count: number; medianMinutes: number };
type Duration = { median: number | null; p90: number | null; count: number };

export type SupportAnalyticsFilters = Partial<Record<
  'from' | 'to' | 'category' | 'course' | 'handler' | 'tenant' | 'priority' | 'roleTier', string
>>;

export interface SupportAnalytics {
  from: string;
  to: string;
  total: number;
  firstResponse: Duration;
  timeToClose: Duration;
  slaCompliance: number | null;
  csat: number | null;
  reopenRate: number | null;
  responseBreaches: number;
  resolutionBreaches: number;
  deflection: { total: number; deflected: number; rate: number | null } | null;
  backlog: { underOneDay: number; oneToThreeDays: number; overThreeDays: number };
  weekly: Array<{ week: string; count: number }>;
  courses: Ranking[];
  handlers: Ranking[];
  articles: Array<Option & { votes: number; helpfulRate: number }> | null;
  options: { courses: Option[]; categories: Option[]; handlers: Option[]; tenants: Option[] };
}

function route(mine: boolean) {
  return mine ? '/analytics/support/mine' : '/analytics/support';
}

export const supportAnalyticsService = {
  async get(mine: boolean, params: SupportAnalyticsFilters, signal: AbortSignal) {
    const { data } = await api.get<{ success: true; data: SupportAnalytics }>(route(mine), { params, signal });
    return data.data;
  },
  async download(mine: boolean, params: SupportAnalyticsFilters, end: string) {
    const { data } = await api.get<Blob>(route(mine) + '/export', { params, responseType: 'blob' });
    const url = URL.createObjectURL(data);
    const link = document.createElement('a');
    link.href = url;
    link.download = `support-analytics-${end}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  },
};
