import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SupportAnalyticsPanel } from '../../components/SupportAnalyticsPanel';
import { supportAnalyticsService, type SupportAnalytics } from '../../services/supportAnalyticsService';

vi.mock('../../services/supportAnalyticsService', () => ({
  supportAnalyticsService: { get: vi.fn(), download: vi.fn() },
}));

const data: SupportAnalytics = {
  from: '2026-10-01', to: '2026-12-11', total: 12,
  firstResponse: { median: 15, p90: 90, count: 12 }, timeToClose: { median: 60, p90: 240, count: 10 },
  slaCompliance: 0, csat: 85, reopenRate: 10, deflection: null, responseBreaches: 1, resolutionBreaches: 2,
  backlog: { underOneDay: 1, oneToThreeDays: 0, overThreeDays: 2 },
  weekly: Array.from({ length: 12 }, (_, i) => ({ week: 'Week ' + (i + 1), count: i })),
  courses: [{ id: 'alpha', label: 'Alpha', count: 3, medianMinutes: 120 }],
  handlers: [{ id: 'ta1', label: 'Kim', count: 1, medianMinutes: 60 }],
  articles: null,
  options: {
    courses: [{ id: 'alpha', label: 'Alpha' }], categories: [{ id: 'billing', label: 'Billing' }],
    handlers: [{ id: 'ta1', label: 'Kim' }], tenants: [{ id: 'north', label: 'North' }],
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(supportAnalyticsService.get).mockResolvedValue(data);
  vi.mocked(supportAnalyticsService.download).mockResolvedValue(undefined);
});

describe('Support analytics panel', () => {
  it('shows zero and unavailable separately and exports the applied filter', async () => {
    render(<SupportAnalyticsPanel />);
    expect(await screen.findByText('0%')).toBeInTheDocument();
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    expect(screen.getByText('Unavailable for the selected filters.')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: '12-week ticket trend' })).getAllByRole('listitem')).toHaveLength(12);
    expect(within(screen.getByRole('table', { name: 'Slowest courses' })).getByText('Alpha')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Tenant'), { target: { value: 'north' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(supportAnalyticsService.get).toHaveBeenLastCalledWith(
      false, { tenant: 'north' }, expect.any(AbortSignal),
    ));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(supportAnalyticsService.download).toHaveBeenCalledWith(false, { tenant: 'north' }, data.to));
  });

  it('requests only the course report and omits admin filters in the compact panel', async () => {
    render(<SupportAnalyticsPanel mine />);
    expect(await screen.findByText('Course support analytics')).toBeInTheDocument();
    await screen.findByText('15 min');
    expect(supportAnalyticsService.get).toHaveBeenCalledWith(true, {}, expect.any(AbortSignal));
    expect(screen.getByLabelText('Course')).toBeInTheDocument();
    expect(screen.queryByLabelText('Tenant')).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Slowest handlers' })).not.toBeInTheDocument();
  });
});
