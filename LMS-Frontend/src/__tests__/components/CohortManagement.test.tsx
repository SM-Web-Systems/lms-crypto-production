/**
 * Tests for Phase 11 C3 — CohortManagement component.
 *
 * COH-F1 — Cohort list renders with correct columns
 * COH-F2 — Create cohort modal submits correct payload
 * COH-F3 — Cohort detail shows members with enrollment status
 * COH-F4 — Bulk-apply button shows result summary
 * COH-F5 — Payment button visible only for paid-tier cohorts
 * COH-F6 — Free-tier cohort hides payment section
 * COH-F7 — CohortManagement detail shows progress bars per member
 * COH-F8 — CohortManagement shows aggregate completion stats
 * COH-F9 — SponsorDashboard passes actual tiersEnabled to CohortManagement
 */

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../services/cohortService', () => ({
  cohortService: {
    createCohort: vi.fn(),
    listCohorts: vi.fn(),
    getCohort: vi.fn(),
    addMembers: vi.fn(),
    removeMember: vi.fn(),
    bulkApply: vi.fn(),
    bulkPay: vi.fn(),
    transitionStatus: vi.fn(),
    getStatusLog: vi.fn(),
    bulkInviteToCohort: vi.fn(),
    sponsorRequestLearners: vi.fn(),
    listMyLearnerRequests: vi.fn().mockResolvedValue([]),
    cancelLearnerRequest: vi.fn(),
    listLearnerRequests: vi.fn().mockResolvedValue([]),
    decideLearnerRequest: vi.fn(),
    sendPaymentReminder: vi.fn(),
  },
}));

import { CohortManagement } from '../../components/CohortManagement';
import { cohortService } from '../../services/cohortService';

const mockListCohorts = cohortService.listCohorts as ReturnType<typeof vi.fn>;
const mockGetCohort = cohortService.getCohort as ReturnType<typeof vi.fn>;
const mockCreateCohort = cohortService.createCohort as ReturnType<typeof vi.fn>;
const mockBulkApply = cohortService.bulkApply as ReturnType<typeof vi.fn>;
const mockTransitionStatus = cohortService.transitionStatus as ReturnType<typeof vi.fn>;
const mockGetStatusLog = cohortService.getStatusLog as ReturnType<typeof vi.fn>;
const mockBulkInvite = cohortService.bulkInviteToCohort as ReturnType<typeof vi.fn>;
const mockSponsorInvite = cohortService.sponsorRequestLearners as ReturnType<typeof vi.fn>;
const mockMyRequests = cohortService.listMyLearnerRequests as ReturnType<typeof vi.fn>;
const mockCancelRequest = cohortService.cancelLearnerRequest as ReturnType<typeof vi.fn>;
const mockAdminRequests = cohortService.listLearnerRequests as ReturnType<typeof vi.fn>;
const mockDecide = cohortService.decideLearnerRequest as ReturnType<typeof vi.fn>;
const mockSendReminder = cohortService.sendPaymentReminder as ReturnType<typeof vi.fn>;

const sampleCourses = [
  { id: 'c1', title: 'Test Course', tiersEnabled: 'both' },
];

const sampleCohort = {
  cohortId: 'coh1',
  name: 'Acme Cohort',
  courseId: 'c1',
  courseName: 'Test Course',
  selectedTier: 'free' as const,
  status: 'draft' as const,
  memberCount: 2,
  appliedCount: 0,
  paymentStatus: null,
  createdAt: '2026-08-05T00:00:00Z',
};

const samplePaidCohort = {
  ...sampleCohort,
  cohortId: 'coh2',
  name: 'Paid Cohort',
  selectedTier: 'paid' as const,
};

describe('CohortManagement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListCohorts.mockResolvedValue([sampleCohort]);
    mockGetStatusLog.mockResolvedValue([]);
  });

  // COH-F1: Cohort list renders with correct columns
  it('COH-F1 — renders cohort list with name, course, tier, members', async () => {
    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => {
      expect(screen.getByText('Acme Cohort')).toBeInTheDocument();
    });
    expect(screen.getByText('Test Course')).toBeInTheDocument();
    expect(screen.getByText('Free')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
  });

  // COH-F2: Create cohort modal submits
  it('COH-F2 — create cohort modal submits correct payload', async () => {
    const user = userEvent.setup();
    mockCreateCohort.mockResolvedValue(sampleCohort);

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Create Cohort'));
    await waitFor(() => expect(screen.getByPlaceholderText('e.g. Acme Corp Q3 2026')).toBeInTheDocument());

    const nameInput = screen.getByPlaceholderText('e.g. Acme Corp Q3 2026');
    await user.type(nameInput, 'New Cohort');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      expect(mockCreateCohort).toHaveBeenCalledWith({
        name: 'New Cohort',
        courseId: 'c1',
        selectedTier: 'free',
      });
    });
  });

  // COH-F3: Cohort detail shows members
  it('COH-F3 — shows members with enrollment status on expand', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [
        { userId: 'u1', userName: 'Alice', userEmail: 'alice@test.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 75, meetsRequirements: false, certificateStatus: 'none' },
        { userId: 'u2', userName: 'Bob', userEmail: 'bob@test.com', applicationId: null, applicationStatus: null, isEnrolled: false, addedAt: '2026-08-05', lessonProgress: 0, meetsRequirements: false, certificateStatus: 'none' },
      ],
      completionStats: { totalMembers: 2, completedCount: 0, certifiedCount: 0, avgLessonProgress: 38 },
    });

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => {
      expect(screen.getByText('Alice')).toBeInTheDocument();
      expect(screen.getByText('Bob')).toBeInTheDocument();
    });
    expect(screen.getByText('Yes')).toBeInTheDocument();
    expect(screen.getByText('No')).toBeInTheDocument();
  });

  // COH-F4: Bulk-apply shows result
  it('COH-F4 — bulk-apply button shows result summary', async () => {
    const user = userEvent.setup();
    const memberData = {
      cohort: sampleCohort,
      members: [{ userId: 'u1', userName: 'Alice', userEmail: 'a@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 50, meetsRequirements: false, certificateStatus: 'none' as const }],
      completionStats: { totalMembers: 1, completedCount: 0, certifiedCount: 0, avgLessonProgress: 50 },
    };
    mockGetCohort.mockResolvedValue(memberData);
    mockBulkApply.mockResolvedValue({ cohortId: 'coh1', applied: 1, skipped: [] });
    // After apply, listCohorts is called again for refresh
    mockListCohorts.mockResolvedValue([sampleCohort]);

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => expect(screen.getByText('Apply for All')).toBeInTheDocument());

    await user.click(screen.getByText('Apply for All'));
    await waitFor(() => {
      expect(mockBulkApply).toHaveBeenCalledWith('coh1');
    });
    // The summary must still be on screen after the list refresh that follows the apply.
    await waitFor(() => expect(mockListCohorts).toHaveBeenCalledTimes(2));
    const result = await screen.findByTestId('apply-result');
    expect(result).toHaveTextContent('Apply for All finished: 1 applied, 0 attached, 0 skipped.');
    expect(result).toHaveTextContent('Applied: 1 new certificate application created for this cohort.');
  });

  it('COH-F4b — bulk-apply summary shows applied, attached and skipped counts with reasons, and survives refreshes', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [{ userId: 'u1', userName: 'Alice', userEmail: 'a@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 100, meetsRequirements: true, certificateStatus: 'none' as const }],
      completionStats: { totalMembers: 5, completedCount: 1, certifiedCount: 0, avgLessonProgress: 60 },
    });
    mockBulkApply.mockResolvedValue({
      cohortId: 'coh1', applied: 2, linked: 1,
      skipped: [
        { userId: 'u3', reason: 'not_enrolled' },
        { userId: 'u4', reason: 'requirements_not_met' },
        { userId: 'u5', reason: 'requirements_not_met' },
      ],
    });
    mockListCohorts.mockResolvedValue([sampleCohort]);
    const onChanged = vi.fn();

    const { rerender } = render(<CohortManagement courses={sampleCourses} refreshTick={0} onChanged={onChanged} />);
    await user.click(await screen.findByText('Acme Cohort'));
    await user.click(await screen.findByText('Apply for All'));

    const result = await screen.findByTestId('apply-result');
    expect(result).toHaveTextContent('Apply for All finished: 2 applied, 1 attached, 3 skipped.');
    expect(result).toHaveTextContent('Attached: 1 member already had an application, now linked to this cohort.');
    expect(result).toHaveTextContent('1 member: not enrolled in the course');
    expect(result).toHaveTextContent('2 members: has not finished the course requirements yet');
    expect(onChanged).toHaveBeenCalled();

    // The sponsor dashboard bumps refreshTick after onChanged; the open cohort and its message must stay.
    rerender(<CohortManagement courses={sampleCourses} refreshTick={1} onChanged={onChanged} />);
    await waitFor(() => expect(mockListCohorts).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId('apply-result')).toHaveTextContent('2 applied, 1 attached, 3 skipped');
  });

  it('COH-F4c — bulk-apply with nobody applied says so and lists why', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [{ userId: 'u1', userName: 'Alice', userEmail: 'a@t.com', applicationId: 'app1', applicationStatus: 'pending', isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 100, meetsRequirements: true, certificateStatus: 'none' as const }],
      completionStats: { totalMembers: 1, completedCount: 1, certifiedCount: 0, avgLessonProgress: 100 },
    });
    mockBulkApply.mockResolvedValue({ cohortId: 'coh1', applied: 0, linked: 0, skipped: [{ userId: 'u1', reason: 'already_in_cohort' }] });
    mockListCohorts.mockResolvedValue([sampleCohort]);

    render(<CohortManagement courses={sampleCourses} />);
    await user.click(await screen.findByText('Acme Cohort'));
    await user.click(await screen.findByText('Apply for All'));

    const result = await screen.findByTestId('apply-result');
    expect(result).toHaveTextContent('Apply for All finished: 0 applied, 0 attached, 1 skipped.');
    expect(result).toHaveTextContent('1 member: already applied in this cohort');
  });

  // COH-F5: Payment button visible for paid tier
  it('COH-F5 — payment button visible for paid-tier cohorts', async () => {
    mockListCohorts.mockResolvedValue([samplePaidCohort]);
    mockGetCohort.mockResolvedValue({
      cohort: samplePaidCohort,
      members: [{ userId: 'u1', userName: 'Alice', userEmail: 'a@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 50, meetsRequirements: false, certificateStatus: 'none' as const }],
      completionStats: { totalMembers: 1, completedCount: 0, certifiedCount: 0, avgLessonProgress: 50 },
    });
    const user = userEvent.setup();

    render(<CohortManagement courses={sampleCourses} canRequestPlatformPayment />);
    await waitFor(() => expect(screen.getByText('Paid Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Paid Cohort'));
    await waitFor(() => {
      expect(screen.getByText('Create Payment')).toBeInTheDocument();
    });
  });

  // COH-F6: Free-tier hides payment button
  it('COH-F6 — free-tier cohort hides payment section', async () => {
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [{ userId: 'u1', userName: 'Alice', userEmail: 'a@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 50, meetsRequirements: false, certificateStatus: 'none' as const }],
      completionStats: { totalMembers: 1, completedCount: 0, certifiedCount: 0, avgLessonProgress: 50 },
    });
    const user = userEvent.setup();

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => expect(screen.getByText('Apply for All')).toBeInTheDocument());

    expect(screen.queryByText('Create Payment')).not.toBeInTheDocument();
  });

  // COH-F7: progress bars render for each member
  it('COH-F7 — shows progress bars per member', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [
        { userId: 'u1', userName: 'Alice', userEmail: 'alice@test.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 75, meetsRequirements: true, certificateStatus: 'badge' },
        { userId: 'u2', userName: 'Bob', userEmail: 'bob@test.com', applicationId: null, applicationStatus: null, isEnrolled: false, addedAt: '2026-08-05', lessonProgress: 30, meetsRequirements: false, certificateStatus: 'none' },
      ],
      completionStats: { totalMembers: 2, completedCount: 1, certifiedCount: 1, avgLessonProgress: 53 },
    });

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => {
      const progressBars = screen.getAllByTestId('progress-bar');
      expect(progressBars.length).toBe(2);
    });
    expect(screen.getByText('75%')).toBeInTheDocument();
    expect(screen.getByText('30%')).toBeInTheDocument();
  });

  // COH-F8: aggregate completion stats displayed
  it('COH-F8 — shows aggregate completion stats', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [
        { userId: 'u1', userName: 'Alice', userEmail: 'a@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 100, meetsRequirements: true, certificateStatus: 'nft' },
        { userId: 'u2', userName: 'Bob', userEmail: 'b@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 50, meetsRequirements: false, certificateStatus: 'none' },
      ],
      completionStats: { totalMembers: 2, completedCount: 1, certifiedCount: 1, avgLessonProgress: 75 },
    });

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => {
      const statsEl = screen.getByTestId('completion-stats');
      expect(statsEl).toBeInTheDocument();
    });
    // Stats are rendered with <strong> children, so check the container text content
    const statsEl = screen.getByTestId('completion-stats');
    expect(statsEl.textContent).toContain('1/2');
    expect(statsEl.textContent).toContain('75%');
  });

  // COH-F9: certificate status badge/nft indicators render
  it('COH-F9 — shows certificate status indicators (badge/nft)', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [
        { userId: 'u1', userName: 'Alice', userEmail: 'a@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 100, meetsRequirements: true, certificateStatus: 'nft' },
        { userId: 'u2', userName: 'Bob', userEmail: 'b@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 100, meetsRequirements: true, certificateStatus: 'badge' },
      ],
      completionStats: { totalMembers: 2, completedCount: 2, certifiedCount: 2, avgLessonProgress: 100 },
    });

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => {
      expect(screen.getByText('Verified certificate')).toBeInTheDocument();
      expect(screen.getByText('Free certificate')).toBeInTheDocument();
    });
  });

  // CST-F1: Mark Active button shows for draft cohorts
  it('CST-F1 — shows Mark Active button for draft cohorts', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [{ userId: 'u1', userName: 'Alice', userEmail: 'a@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 50, meetsRequirements: false, certificateStatus: 'none' as const }],
      completionStats: { totalMembers: 1, completedCount: 0, certifiedCount: 0, avgLessonProgress: 50 },
    });

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => {
      expect(screen.getByTestId('btn-mark-active')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('btn-mark-completed')).not.toBeInTheDocument();
  });

  // CST-F2: Mark Completed button shows for active cohorts
  it('CST-F2 — shows Mark Completed button for active cohorts', async () => {
    const activeCohort = { ...sampleCohort, status: 'active' as const };
    mockListCohorts.mockResolvedValue([activeCohort]);
    mockGetCohort.mockResolvedValue({
      cohort: activeCohort,
      members: [{ userId: 'u1', userName: 'Alice', userEmail: 'a@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 100, meetsRequirements: true, certificateStatus: 'badge' as const }],
      completionStats: { totalMembers: 1, completedCount: 1, certifiedCount: 1, avgLessonProgress: 100 },
    });
    const user = userEvent.setup();

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => {
      expect(screen.getByTestId('btn-mark-completed')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('btn-mark-active')).not.toBeInTheDocument();
  });

  // CST-F3: Transition button calls cohortService.transitionStatus
  it('CST-F3 — Mark Active calls transitionStatus with correct args', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [{ userId: 'u1', userName: 'Alice', userEmail: 'a@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 50, meetsRequirements: false, certificateStatus: 'none' as const }],
      completionStats: { totalMembers: 1, completedCount: 0, certifiedCount: 0, avgLessonProgress: 50 },
    });
    mockTransitionStatus.mockResolvedValue({ cohortId: 'coh1', status: 'active' });

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => expect(screen.getByTestId('btn-mark-active')).toBeInTheDocument());

    await user.click(screen.getByTestId('btn-mark-active'));
    await waitFor(() => {
      expect(mockTransitionStatus).toHaveBeenCalledWith('coh1', 'active');
    });
  });

  // CST-F4: Transition history renders when log entries exist
  it('CST-F4 — shows transition history when status log has entries', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [{ userId: 'u1', userName: 'Alice', userEmail: 'a@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 50, meetsRequirements: false, certificateStatus: 'none' as const }],
      completionStats: { totalMembers: 1, completedCount: 0, certifiedCount: 0, avgLessonProgress: 50 },
    });
    mockGetStatusLog.mockResolvedValue([
      { id: 'log1', fromStatus: 'draft', toStatus: 'active', triggeredBy: 'admin:u1', reason: 'Manual activation', createdAt: '2026-08-06T12:00:00Z' },
    ]);

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => {
      expect(screen.getByTestId('status-log')).toBeInTheDocument();
    });
    expect(screen.getByText('Transition History')).toBeInTheDocument();
    expect(screen.getByText('(Manual activation)')).toBeInTheDocument();
  });

  // SP-F1: Invite form renders in CohortDetail
  it('SP-F1 — invite form renders in expanded cohort detail', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [],
      completionStats: { totalMembers: 0, completedCount: 0, certifiedCount: 0, avgLessonProgress: 0 },
    });

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => {
      expect(screen.getByTestId('invite-form')).toBeInTheDocument();
      expect(screen.getByTestId('invite-emails-input')).toBeInTheDocument();
      expect(screen.getByTestId('btn-invite')).toBeInTheDocument();
    });
  });

  // User decision 29 Dec 2026: only administrators add learners; a sponsor's emails become requests.
  it('turns a sponsor invite into requests for an administrator, and lists and cancels them', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({ cohort: sampleCohort, members: [] });
    mockSponsorInvite.mockResolvedValue({ sent: 2, invalid: [] });
    mockMyRequests.mockResolvedValue([{ id: 'r1', status: 'pending', email: 'alice@test.com', createdAt: '2026-12-29', respondedAt: null }]);
    mockCancelRequest.mockResolvedValue(undefined);
    render(<CohortManagement courses={sampleCourses} ownerOnly />);
    await user.click(await screen.findByText('Acme Cohort'));

    expect(await screen.findByTestId('invite-form')).toBeInTheDocument();
    expect(screen.getByText(/Only administrators add learners to a cohort/)).toBeInTheDocument();
    expect(screen.getByTestId('btn-invite')).toHaveTextContent('Send request');
    await user.type(screen.getByTestId('invite-emails-input'), 'alice@test.com, bob@test.com');
    await user.click(screen.getByTestId('btn-invite'));
    await waitFor(() => expect(mockSponsorInvite).toHaveBeenCalledWith('coh1', ['alice@test.com', 'bob@test.com']));
    expect(mockBulkInvite).not.toHaveBeenCalled();
    expect(await screen.findByTestId('sponsor-invite-result')).toHaveTextContent('Sent 2 requests to an administrator. Learners are added once an administrator approves.');
    expect(await screen.findByTestId('my-learner-requests')).toHaveTextContent('Waiting for an administrator');
    await user.click(screen.getByText('Cancel request'));
    await waitFor(() => expect(mockCancelRequest).toHaveBeenCalledWith('coh1', 'r1'));
    expect(mockAdminRequests).not.toHaveBeenCalled();
  });

  it('shows administrators the sponsor requests and approves or declines them', async () => {
    const user = userEvent.setup();
    mockAdminRequests.mockResolvedValueOnce([
      { id: 'r1', cohortId: 'coh1', cohortName: 'Acme Cohort', courseTitle: 'Test Course', email: 'alice@test.com', learnerName: 'Alice',
        hasAccount: true, requestedBy: 'Sponsor A', status: 'pending', createdAt: '2026-12-29', decidedAt: null },
      { id: 'r2', cohortId: 'coh1', cohortName: 'Acme Cohort', courseTitle: 'Test Course', email: 'new@test.com', learnerName: null,
        hasAccount: false, requestedBy: 'Sponsor A', status: 'pending', createdAt: '2026-12-29', decidedAt: null },
    ]).mockResolvedValue([]);
    mockDecide.mockResolvedValue(undefined);
    render(<CohortManagement courses={sampleCourses} />);
    const panel = await screen.findByTestId('learner-requests');
    expect(panel).toHaveTextContent('Sponsor requests to add learners (2)');
    expect(panel).toHaveTextContent('no account yet');
    await user.click(screen.getAllByText('Approve and add')[0]);
    await waitFor(() => expect(mockDecide).toHaveBeenCalledWith('r1', 'approve'));
    await waitFor(() => expect(screen.queryByTestId('learner-requests')).not.toBeInTheDocument());
  });

  // SP-F2: Invite button calls bulkInviteToCohort
  it('SP-F2 — invite button calls bulkInviteToCohort with parsed emails', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [],
      completionStats: { totalMembers: 0, completedCount: 0, certifiedCount: 0, avgLessonProgress: 0 },
    });
    mockBulkInvite.mockResolvedValue({ added: 1, invited: 1, alreadyInCohort: 0, errors: [] });

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => expect(screen.getByTestId('invite-emails-input')).toBeInTheDocument());

    await user.type(screen.getByTestId('invite-emails-input'), 'alice@test.com, bob@test.com');
    await user.click(screen.getByTestId('btn-invite'));

    await waitFor(() => {
      expect(mockBulkInvite).toHaveBeenCalledWith('coh1', ['alice@test.com', 'bob@test.com']);
    });
  });

  // SP-F3: Reminder result displays sent count after clicking Send Reminders
  it('SP-F3 — reminder result displays sent count', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [{ userId: 'u1', userName: 'Alice', userEmail: 'a@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 50, meetsRequirements: false, certificateStatus: 'none' as const }],
      completionStats: { totalMembers: 1, completedCount: 0, certifiedCount: 0, avgLessonProgress: 50 },
    });
    mockSendReminder.mockResolvedValue({ sent: 3, cohortId: 'coh1' });

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => expect(screen.getByTestId('btn-send-reminders')).toBeInTheDocument());

    await user.click(screen.getByTestId('btn-send-reminders'));

    await waitFor(() => {
      expect(screen.getByTestId('reminder-result')).toBeInTheDocument();
    });
    expect(screen.getByTestId('reminder-result').textContent).toContain('Sent 3 reminder(s)');
  });

  // SP-F4: Reminder button calls sendPaymentReminder
  it('SP-F4 — reminder button calls sendPaymentReminder', async () => {
    const user = userEvent.setup();
    mockGetCohort.mockResolvedValue({
      cohort: sampleCohort,
      members: [{ userId: 'u1', userName: 'Alice', userEmail: 'a@t.com', applicationId: null, applicationStatus: null, isEnrolled: true, addedAt: '2026-08-05', lessonProgress: 50, meetsRequirements: false, certificateStatus: 'none' as const }],
      completionStats: { totalMembers: 1, completedCount: 0, certifiedCount: 0, avgLessonProgress: 50 },
    });
    mockSendReminder.mockResolvedValue({ sent: 1, cohortId: 'coh1' });

    render(<CohortManagement courses={sampleCourses} />);
    await waitFor(() => expect(screen.getByText('Acme Cohort')).toBeInTheDocument());

    await user.click(screen.getByText('Acme Cohort'));
    await waitFor(() => expect(screen.getByTestId('btn-send-reminders')).toBeInTheDocument());

    await user.click(screen.getByTestId('btn-send-reminders'));
    await waitFor(() => {
      expect(mockSendReminder).toHaveBeenCalledWith('coh1');
    });
  });
});
