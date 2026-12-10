/**
 * BUILD-FE-5: Admin dashboard renders system info section
 * BUILD-FE-6: Build SHA displays validated value
 */

import { render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

// Mock context providers
const auth = vi.hoisted(() => ({
  user: { name: 'Admin', adminTier: 'admin', permissions: [] as string[] },
}));
vi.mock('../../context/useAuth', () => ({
  useAuth: () => ({ user: auth.user }),
}));

vi.mock('../../context/DataContext', () => ({
  useData: () => ({
    students: [],
    submissions: [],
    studentsLoading: false,
    submissionsLoading: false,
    studentsError: null,
    submissionsError: null,
    fetchStudents: vi.fn(),
    fetchSubmissions: vi.fn(),
  }),
}));

vi.mock('../../services/analyticsService', () => ({
  analyticsService: {
    getCourseAnalytics: vi.fn().mockResolvedValue([]),
    getQuizAnalytics: vi.fn().mockResolvedValue([]),
    getPaymentAnalytics: vi.fn().mockResolvedValue({ summary: {}, byCourse: [], byMethod: [], byMonth: [] }),
    getSponsorROI: vi.fn().mockResolvedValue({ courses: [] }),
    getCohortInsights: vi.fn().mockResolvedValue({ cohorts: [] }),
  },
}));

// Mock heavy child components to avoid their own service dependencies
vi.mock('../../components/AnnouncementsPanel', () => ({ AnnouncementsPanel: () => null }));
vi.mock('../../components/QuizAnalyticsPanel', () => ({ QuizAnalyticsPanel: () => <h2>Quiz analytics</h2> }));
vi.mock('../../components/PricingManagement', () => ({ PricingManagement: () => null }));
vi.mock('../../components/RbacAdminPanel', () => ({ RbacAdminPanel: () => null }));
vi.mock('../../components/PaymentAnalyticsPanel', () => ({ PaymentAnalyticsPanel: () => <h2>Payment analytics</h2> }));
vi.mock('../../components/TenantAdminPanel', () => ({ TenantAdminPanel: () => null }));
vi.mock('../../components/EmailTemplatePanel', () => ({ EmailTemplatePanel: () => null }));
vi.mock('../../components/BroadcastPanel', () => ({ BroadcastPanel: () => null }));
vi.mock('../../components/CohortInsightsPanel', () => ({ CohortInsightsPanel: () => null }));
vi.mock('../../components/SponsorROIPanel', () => ({ SponsorROIPanel: () => <h2>Sponsor ROI</h2> }));
vi.mock('../../components/MessageAuditPanel', () => ({ MessageAuditPanel: () => null }));

// Mock fetch for health endpoint
const mockFetch = vi.fn().mockResolvedValue({
  json: () => Promise.resolve({ status: 'ok', buildSha: 'abc123f' }),
});
vi.stubGlobal('fetch', mockFetch);

import AdminDashboard from '../../pages/AdminDashboard';

describe('AdminDashboard — system info', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = { name: 'Admin', adminTier: 'admin', permissions: [] };
    mockFetch.mockResolvedValue({
      json: () => Promise.resolve({ status: 'ok', buildSha: 'abc123f' }),
    });
  });

  it('BUILD-FE-5: renders system info section with build SHAs', async () => {
    render(
      <MemoryRouter>
        <AdminDashboard />
      </MemoryRouter>,
    );

    const sysInfo = screen.getByTestId('system-info');
    expect(sysInfo).toBeInTheDocument();

    await waitFor(() => {
      expect(sysInfo.textContent).toContain('API:');
      expect(sysInfo.textContent).toContain('Frontend:');
    });
  });

  it('BUILD-FE-6: displays validated API SHA from health endpoint', async () => {
    render(
      <MemoryRouter>
        <AdminDashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      const sysInfo = screen.getByTestId('system-info');
      expect(sysInfo.textContent).toContain('abc123f');
    });
  });

  it.each([
    ['admin', ['system.view_audit_log'], false],
    ['admin', ['system.view_audit_log', 'billing.view_all'], false],
    ['admin-2', ['system.view_audit_log'], false],
    ['admin-2', ['system.view_audit_log', 'billing.view_all'], true],
    ['super-admin', ['system.view_audit_log', 'billing.view_all'], true],
  ] as const)('gates billing reports for %s with %j', async (adminTier, permissions, visible) => {
    auth.user = { name: 'Admin', adminTier, permissions: [...permissions] };
    render(<MemoryRouter><AdminDashboard /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Quiz analytics' })).toBeInTheDocument();
    expect(Boolean(screen.queryByRole('heading', { name: 'Payment analytics' }))).toBe(visible);
    expect(Boolean(screen.queryByRole('heading', { name: 'Sponsor ROI' }))).toBe(visible);
    await waitFor(() => expect(screen.getByTestId('system-info')).toHaveTextContent('abc123f'));
  });
});
