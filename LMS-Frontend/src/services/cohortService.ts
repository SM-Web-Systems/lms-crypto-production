/**
 * cohortService — Phase 11 C3: frontend API for sponsor cohort management.
 */

import api from './api';
import type { SponsorCohortSummary, CohortMemberDetail, CohortCompletionStats, BulkApplyResult, CertificateTier } from '../types/api';

export interface CohortSpendingReport {
  totalSpentCents: number | null;
  currency: string | null;
  totalsByCurrency: Array<{ currency: string; amountCents: number }>;
  cohorts: Array<{ cohortId: string; cohortName: string; courseName: string; memberCount: number;
    amountCents: number; currency: string | null; paymentStatus: string | null; createdAt: string }>;
}

export const cohortService = {
  async createCohort(params: {
    name: string;
    courseId: string;
    selectedTier: CertificateTier;
    memberUserIds?: string[];
  }): Promise<SponsorCohortSummary> {
    const res = await api.post<{ success: boolean; data: SponsorCohortSummary }>('/admin/cohorts', params);
    return res.data.data;
  },

  async listCohorts(courseId?: string, view?: 'own'): Promise<SponsorCohortSummary[]> {
    const params=new URLSearchParams();if(courseId)params.set('courseId',courseId);if(view)params.set('view',view);
    const qs=params.size ? '?' + params.toString() : '';
    const res = await api.get<{ success: boolean; data: { cohorts: SponsorCohortSummary[] } }>(`/admin/cohorts${qs}`);
    return res.data.data?.cohorts ?? [];
  },

  async getCohort(cohortId: string): Promise<{ cohort: SponsorCohortSummary; members: CohortMemberDetail[]; completionStats: CohortCompletionStats }> {
    const res = await api.get<{ success: boolean; data: { cohort: SponsorCohortSummary; members: CohortMemberDetail[]; completionStats: CohortCompletionStats } }>(
      `/admin/cohorts/${cohortId}`,
    );
    return res.data.data;
  },

  async addMembers(cohortId: string, userIds: string[]): Promise<{ added: number; skipped: number }> {
    const res = await api.post<{ success: boolean; data: { added: number; skipped: number } }>(
      `/admin/cohorts/${cohortId}/members`,
      { userIds },
    );
    return res.data.data;
  },

  async removeMember(cohortId: string, userId: string): Promise<void> {
    await api.delete(`/admin/cohorts/${cohortId}/members/${userId}`);
  },

  async bulkApply(cohortId: string): Promise<BulkApplyResult> {
    const res = await api.post<{ success: boolean; data: BulkApplyResult }>(
      `/admin/cohorts/${cohortId}/apply`,
    );
    return res.data.data;
  },

  async bulkPay(cohortId: string): Promise<{ paymentId: string; amountCents: number; currency: string; memberCount: number; status: string }> {
    const res = await api.post<{ success: boolean; data: { paymentId: string; amountCents: number; currency: string; memberCount: number; status: string } }>(
      `/admin/cohorts/${cohortId}/pay`,
    );
    return res.data.data;
  },

  /** What bulkPay would charge, without creating anything (UX-001 confirm dialog). */
  async quoteBulkPay(cohortId: string): Promise<{ amountCents: number; currency: string; memberCount: number }> {
    const res = await api.get<{ success: boolean; data: { amountCents: number; currency: string; memberCount: number } }>(
      `/admin/cohorts/${cohortId}/pay/quote`,
    );
    return res.data.data;
  },

  async transitionStatus(cohortId: string, status: 'active' | 'completed', reason?: string): Promise<{ cohortId: string; status: string }> {
    const res = await api.patch<{ success: boolean; data: { cohortId: string; status: string } }>(
      `/admin/cohorts/${cohortId}/status`,
      { status, reason },
    );
    return res.data.data;
  },

  async getStatusLog(cohortId: string): Promise<Array<{ id: string; fromStatus: string; toStatus: string; triggeredBy: string; reason: string | null; createdAt: string }>> {
    const res = await api.get<{ success: boolean; data: { log: Array<{ id: string; fromStatus: string; toStatus: string; triggeredBy: string; reason: string | null; createdAt: string }> } }>(
      `/admin/cohorts/${cohortId}/status-log`,
    );
    return res.data.data.log;
  },

  async bulkInviteToCohort(cohortId: string, emails: string[]): Promise<{ added: number; invited: number; alreadyInCohort: number; errors: string[] }> {
    const res = await api.post<{ success: boolean; data: { added: number; invited: number; alreadyInCohort: number; errors: string[] } }>(
      `/admin/cohorts/${cohortId}/invite`,
      { emails },
    );
    return res.data.data;
  },

  /**
   * A sponsor asks administrators to add learners (admin-only adding, 29 Dec 2026). Every valid address counts as
   * sent; an administrator approves or rejects each request.
   */
  async sponsorRequestLearners(cohortId: string, emails: string[]): Promise<{ sent: number; invalid: string[] }> {
    const res = await api.post<{ success: boolean; data: { sent: number; invalid: string[] } }>(
      `/admin/cohorts/${cohortId}/invite`,
      { emails },
    );
    return res.data.data;
  },

  /** The sponsor's own requests for one cohort. */
  async listMyLearnerRequests(cohortId: string): Promise<CohortRequestSummary[]> {
    const res = await api.get<{ success: boolean; data: { invitations: CohortRequestSummary[] } }>(`/admin/cohorts/${cohortId}/invitations`);
    return res.data.data.invitations;
  },

  async cancelLearnerRequest(cohortId: string, requestId: string): Promise<void> {
    await api.delete(`/admin/cohorts/${cohortId}/invitations/${requestId}`);
  },

  /** Administrators: pending sponsor requests across all cohorts, oldest first. */
  async listLearnerRequests(): Promise<CohortLearnerRequest[]> {
    const res = await api.get<{ success: boolean; data: { requests: CohortLearnerRequest[] } }>('/admin/cohort-learner-requests');
    return res.data.data.requests;
  },

  async decideLearnerRequest(requestId: string, decision: 'approve' | 'reject'): Promise<void> {
    await api.post(`/admin/cohort-learner-requests/${requestId}/${decision}`);
  },

  async getSpendingReport(): Promise<CohortSpendingReport> {
    const res = await api.get<{ success: boolean; data: CohortSpendingReport }>(
      '/admin/cohorts/spending-report',
    );
    return res.data.data;
  },

  async sendPaymentReminder(cohortId: string): Promise<{ sent: number; cohortId: string }> {
    const res = await api.post<{ success: boolean; data: { sent: number; cohortId: string } }>(
      `/admin/cohorts/${cohortId}/send-reminder`,
    );
    return res.data.data;
  },
};

export interface CohortRequestSummary { id: string; status: 'pending' | 'approved' | 'rejected' | 'cancelled'; email: string; createdAt: string; respondedAt: string | null }
export interface CohortLearnerRequest {
  id: string; cohortId: string; cohortName: string; courseTitle: string | null; email: string; learnerName: string | null;
  hasAccount: boolean; requestedBy: string; status: string; createdAt: string; decidedAt: string | null;
}
