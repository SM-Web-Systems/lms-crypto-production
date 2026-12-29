/**
 * CohortManagement — Phase 11 C3: cohort tab in SponsorDashboard.
 */

import React, { useEffect, useState, useCallback } from 'react';
import { cohortService, type CohortLearnerRequest, type CohortRequestSummary } from '../services/cohortService';
import { courseCompletionService } from '../services/courseCompletionService';
import type { SponsorCohortSummary, CohortMemberDetail, CohortCompletionStats, BulkApplyResult, CertificateTier } from '../types/api';
import { Card, CardContent } from './Card';
import { Button } from './Button';
import { getErrorMessage } from '../utils/apiError';
import { useGeneration } from '../hooks/useGeneration';
import { useConfirmAction } from '../hooks/useConfirmAction';
import {
  Users,
  Plus,
  Play,
  CreditCard,
  ChevronDown,
  ChevronRight,
  Loader2,
  Trash2,
  AlertCircle,
  CheckCircle,
  Mail,
  Bell,
  Download,
} from 'lucide-react';

const REQUEST_STATUS: Record<string, string> = {
  pending: 'Waiting for an administrator', approved: 'Approved', rejected: 'Declined', cancelled: 'Cancelled',
};

/** Administrators: sponsors' requests to add learners, oldest first (admin-only adding, 29 Dec 2026). */
export const LearnerRequestsPanel: React.FC<{ onDecided?: () => void }> = ({ onDecided }) => {
  const [requests, setRequests] = useState<CohortLearnerRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setRequests(await cohortService.listLearnerRequests()); setError(null); } catch (err) { setError(getErrorMessage(err)); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const decide = async (id: string, decision: 'approve' | 'reject') => {
    setBusy(id); setError(null);
    try { await cohortService.decideLearnerRequest(id, decision); await load(); onDecided?.(); }
    catch (err) { setError(getErrorMessage(err)); }
    finally { setBusy(null); }
  };
  if (!error && (!requests || requests.length === 0)) return null;
  return (
    <section className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3" aria-labelledby="learner-requests-title" data-testid="learner-requests">
      <h4 id="learner-requests-title" className="text-sm font-semibold text-amber-900 mb-2">
        Sponsor requests to add learners{requests ? ` (${requests.length})` : ''}
      </h4>
      {error && <p role="alert" className="text-sm text-red-700 mb-2">{error} <button type="button" className="underline" onClick={load}>Try again</button></p>}
      <ul className="space-y-2">
        {(requests ?? []).map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">{r.learnerName ?? r.email}</span>
            {r.learnerName && <span className="text-gray-600">{r.email}</span>}
            {!r.hasAccount && <span className="text-xs text-gray-600">(no account yet: approving emails a course invite)</span>}
            <span className="text-gray-600">to {r.cohortName}{r.courseTitle ? ` (${r.courseTitle})` : ''}, asked by {r.requestedBy}</span>
            <Button size="sm" disabled={busy !== null} onClick={() => decide(r.id, 'approve')}>Approve and add</Button>
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => decide(r.id, 'reject')}>Decline</Button>
          </li>
        ))}
      </ul>
    </section>
  );
};

const SKIP_REASONS: Record<string, string> = {
  not_enrolled: 'not enrolled in the course',
  requirements_not_met: 'has not finished the course requirements yet (run Apply for All again once they have)',
  already_in_cohort: 'already applied in this cohort',
  in_other_cohort: 'their application belongs to another cohort',
  already_issued: 'certificate already issued',
  tier_mismatch: 'applied on a different certificate tier',
  already_paid: 'certificate already paid for',
  application_exists: 'already has an application',
};

/** One line per skip reason, e.g. "2 members: not enrolled in the course". */
function summarizeSkips(skipped: BulkApplyResult['skipped']): string[] {
  const counts = new Map<string, number>();
  for (const s of skipped) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
  return [...counts].map(([reason, n]) => `${n} member${n === 1 ? '' : 's'}: ${SKIP_REASONS[reason] ?? reason.replace(/_/g, ' ')}`);
}

// ─── Create Cohort Modal ────────────────────────────────────────────────────

interface CreateCohortModalProps {
  courses: { id: string; title: string; tiersEnabled: string }[];
  onCreated: () => void;
  onClose: () => void;
}

const CreateCohortModal: React.FC<CreateCohortModalProps> = ({ courses, onCreated, onClose }) => {
  const [name, setName] = useState('');
  const [courseId, setCourseId] = useState(courses[0]?.id ?? '');
  const [tier, setTier] = useState<CertificateTier>('free');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedCourse = courses.find((c) => c.id === courseId);
  const canFree = !selectedCourse || selectedCourse.tiersEnabled !== 'paid_only';
  const canPaid = !selectedCourse || selectedCourse.tiersEnabled !== 'free_only';

  // Reset tier when course changes and current tier becomes unavailable
  const handleCourseChange = (newCourseId: string) => {
    setCourseId(newCourseId);
    const newCourse = courses.find((c) => c.id === newCourseId);
    if (newCourse) {
      if (tier === 'paid' && newCourse.tiersEnabled === 'free_only') setTier('free');
      if (tier === 'free' && newCourse.tiersEnabled === 'paid_only') setTier('paid');
    }
  };

  const handleSubmit = async () => {
    if (!name.trim() || !courseId) return;
    setSubmitting(true);
    setError(null);
    try {
      await cohortService.createCohort({ name: name.trim(), courseId, selectedTier: tier });
      onCreated();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={onClose} role="dialog" aria-modal="true" aria-labelledby="cohort-dialog-title" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div className="bg-white rounded-lg p-6 w-full max-w-md" onClick={(e) => e.stopPropagation()}>
        <h3 id="cohort-dialog-title" className="text-lg font-semibold mb-4">Create Cohort</h3>
        {error && <div className="mb-3 p-2 bg-red-50 text-red-700 rounded text-sm">{error}</div>}
        <div className="space-y-3">
          <div>
            <label htmlFor="cohort-name" className="block text-sm font-medium mb-1">Name</label>
            <input id="cohort-name" className="w-full border rounded px-3 py-2 text-sm" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Acme Corp Q3 2026" />
          </div>
          <div>
            <label htmlFor="cohort-course" className="block text-sm font-medium mb-1">Course</label>
            <select id="cohort-course" className="w-full border rounded px-3 py-2 text-sm" value={courseId} onChange={(e) => handleCourseChange(e.target.value)}>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Certificate Tier</label>
            <div className="flex gap-3">
              {canFree && (
                <label className="flex items-center gap-1.5 text-sm">
                  <input type="radio" name="tier" value="free" checked={tier === 'free'} onChange={() => setTier('free')} /> Free certificate
                </label>
              )}
              {canPaid && (
                <label className="flex items-center gap-1.5 text-sm">
                  <input type="radio" name="tier" value="paid" checked={tier === 'paid'} onChange={() => setTier('paid')} /> Verified certificate
                </label>
              )}
            </div>
          </div>
        </div>
        <div className="flex justify-end gap-2 mt-4">
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={handleSubmit} disabled={submitting || !name.trim()}>
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Create'}
          </Button>
        </div>
      </div>
    </div>
  );
};

/** Cents in the cohort's own currency code, e.g. 5000 + 'EUR' → "50.00 EUR" (never a hard-coded "$"). */
const formatMoney = (cents: number, currency: string) => `${(cents / 100).toFixed(2)} ${currency}`;

// ─── Cohort Detail ──────────────────────────────────────────────────────────

interface CohortDetailProps {
  cohortId: string;
  selectedTier: CertificateTier;
  cohortStatus: string;
  allowRosterInvites: boolean;
  canRequestPayment: boolean;
  onRefresh: () => void;
}

const CohortDetail: React.FC<CohortDetailProps> = ({ cohortId, selectedTier, cohortStatus, allowRosterInvites, canRequestPayment, onRefresh }) => {
  const [members, setMembers] = useState<CohortMemberDetail[]>([]);
  const [completionStats, setCompletionStats] = useState<CohortCompletionStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [membersLoaded, setMembersLoaded] = useState(false);
  const [applyResult, setApplyResult] = useState<BulkApplyResult | null>(null);
  const [payResult, setPayResult] = useState<{ paymentId: string; amountCents: number; currency: string } | null>(null);
  const { ask, dialog: confirmDialog, busy: confirming } = useConfirmAction();
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusLog, setStatusLog] = useState<Array<{ id: string; fromStatus: string; toStatus: string; triggeredBy: string; reason: string | null; createdAt: string }>>([]);
  const [inviteEmails, setInviteEmails] = useState('');
  const [inviteResult, setInviteResult] = useState<{ added: number; invited: number; alreadyInCohort: number; errors: string[] } | null>(null);
  const [sponsorInviteResult, setSponsorInviteResult] = useState<{ sent: number; invalid: string[] } | null>(null);
  const [reminderResult, setReminderResult] = useState<{ sent: number } | null>(null);
  const [myRequests, setMyRequests] = useState<CohortRequestSummary[]>([]);

  // Sponsors see their own requests to administrators for this cohort (admin-only adding, 29 Dec 2026).
  const loadMyRequests = useCallback(async () => {
    if (allowRosterInvites) return;
    try { setMyRequests(await cohortService.listMyLearnerRequests(cohortId)); } catch { /* the list is extra; the form still works */ }
  }, [allowRosterInvites, cohortId]);
  useEffect(() => { loadMyRequests(); }, [loadMyRequests]);

  const handleCancelRequest = async (requestId: string) => {
    setError(null);
    try { await cohortService.cancelLearnerRequest(cohortId, requestId); await loadMyRequests(); } catch (err) { setError(getErrorMessage(err)); }
  };

  const loadMembers = useCallback(async () => {
    setLoading(true);
    try {
      const [data, log] = await Promise.all([
        cohortService.getCohort(cohortId),
        cohortService.getStatusLog(cohortId),
      ]);
      setMembers(data.members);
      setCompletionStats(data.completionStats);
      setStatusLog(log);
      setMembersLoaded(true);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [cohortId]);

  useEffect(() => { loadMembers(); }, [loadMembers]);

  const handleBulkApply = async () => {
    setActionLoading('apply');
    setError(null);
    setApplyResult(null);
    try {
      const result = await cohortService.bulkApply(cohortId);
      setApplyResult(result);
      loadMembers();
      onRefresh();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setActionLoading(null);
    }
  };

  // UX-001: quote first, then confirm the amount before the payment is created.
  const handleBulkPay = async () => {
    setActionLoading('pay');
    setError(null);
    let quote;
    try {
      quote = await cohortService.quoteBulkPay(cohortId);
    } catch (err) {
      setError(getErrorMessage(err));
      return;
    } finally {
      setActionLoading(null);
    }
    const amount = formatMoney(quote.amountCents, quote.currency);
    const learners = `${quote.memberCount} learner${quote.memberCount === 1 ? '' : 's'}`;
    const done = await ask({
      title: 'Create payment?',
      description: <>Create a pending payment of <strong>{amount}</strong> for <strong>{learners}</strong>. Nothing is charged now: this sends a payment request that an administrator reviews and approves.</>,
      confirmLabel: `Create payment of ${amount}`,
      variant: 'primary',
      action: async () => { setPayResult(await cohortService.bulkPay(cohortId)); },
    });
    if (done) onRefresh();
  };

  const handleRemoveMember = async (userId: string) => {
    try {
      await cohortService.removeMember(cohortId, userId);
      loadMembers();
      onRefresh();
    } catch (err) {
      setError(getErrorMessage(err));
    }
  };

  const handleTransition = async (toStatus: 'active' | 'completed') => {
    setActionLoading('transition');
    setError(null);
    try {
      await cohortService.transitionStatus(cohortId, toStatus);
      loadMembers();
      onRefresh();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setActionLoading(null);
    }
  };

  const handleInvite = async () => {
    const emails = inviteEmails.split(/[,\n]+/).map((e) => e.trim()).filter(Boolean);
    if (emails.length === 0) return;
    setActionLoading('invite');
    setError(null);
    setInviteResult(null);
    try {
      if (allowRosterInvites) {
        setInviteResult(await cohortService.bulkInviteToCohort(cohortId, emails));
      } else {
        // Only administrators add learners: a sponsor's emails become requests for an administrator.
        setSponsorInviteResult(await cohortService.sponsorRequestLearners(cohortId, emails));
        loadMyRequests();
      }
      setInviteEmails('');
      loadMembers();
      onRefresh();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setActionLoading(null);
    }
  };

  const handleSendReminders = async () => {
    setActionLoading('reminder');
    setError(null);
    setReminderResult(null);
    try {
      const result = await cohortService.sendPaymentReminder(cohortId);
      setReminderResult(result);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setActionLoading(null);
    }
  };

  const hasNftMembers = members.some((m) => m.certificateStatus === 'nft');

  const handleExportCertificates = async () => {
    setActionLoading('export');
    setError(null);
    try {
      const blob = await courseCompletionService.bulkExportCohort(cohortId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cohort-certificates-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 100);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setActionLoading(null);
    }
  };

  // Only the first load replaces the panel; later refreshes keep the result messages on screen.
  if (loading && !membersLoaded) return <div className="p-3 text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading members...</div>;

  return (
    <div className="p-3 bg-gray-50 border-t">
      {confirmDialog}
      {error && <div className="mb-2 p-2 bg-red-50 text-red-700 rounded text-sm flex items-center gap-1"><AlertCircle className="w-4 h-4" />{error}</div>}

      {applyResult && (() => {
        const linked = applyResult.linked ?? 0;
        const skipped = applyResult.skipped.length;
        const added = applyResult.applied + linked;
        return (
          <div role="status" data-testid="apply-result" className={`mb-2 p-2 rounded text-sm ${added > 0 ? 'bg-green-50 text-green-800' : 'bg-amber-50 text-amber-900'}`}>
            <p className="flex items-center gap-1 font-medium">
              {added > 0 ? <CheckCircle className="w-4 h-4 shrink-0" aria-hidden /> : <AlertCircle className="w-4 h-4 shrink-0" aria-hidden />}
              {added + skipped === 0
                ? <>Apply for All finished: there were no members to apply for.</>
                : <>Apply for All finished: {applyResult.applied} applied, {linked} attached, {skipped} skipped.</>}
            </p>
            <ul className="mt-1 list-disc pl-6 text-xs">
              {applyResult.applied > 0 && <li>Applied: {applyResult.applied} new certificate application{applyResult.applied === 1 ? '' : 's'} created for this cohort.</li>}
              {linked > 0 && <li>Attached: {linked} member{linked === 1 ? '' : 's'} already had an application, now linked to this cohort.</li>}
              {skipped > 0 && <li>Skipped: {skipped} member{skipped === 1 ? '' : 's'}, because:
                <ul className="list-[circle] pl-5">
                  {summarizeSkips(applyResult.skipped).map(line => <li key={line}>{line}</li>)}
                </ul>
              </li>}
            </ul>
          </div>
        );
      })()}

      {payResult && (
        <div className="mb-2 p-2 bg-blue-50 text-blue-800 rounded text-sm flex items-center gap-1">
          <CreditCard className="w-4 h-4 shrink-0" aria-hidden />
          <span>
            Payment created: {formatMoney(payResult.amountCents, payResult.currency)} (pending).{' '}
            {/* Cohorts have no online checkout; the payment is a request an administrator approves (UX-019). */}
            Nothing has been charged. An administrator reviews the request and approves or declines it; you can follow it under Billing.
          </span>
        </div>
      )}

      {allowRosterInvites && inviteResult && (
        <div className="mb-2 p-2 bg-green-50 text-green-800 rounded text-sm flex items-center gap-1" data-testid="invite-result">
          <Mail className="w-4 h-4" /> Added: {inviteResult.added}, Invited: {inviteResult.invited}, Already in cohort: {inviteResult.alreadyInCohort}
          {inviteResult.errors.length > 0 && <span className="text-red-600 ml-1">, Errors: {inviteResult.errors.length}</span>}
        </div>
      )}

      {reminderResult && (
        <div className="mb-2 p-2 bg-yellow-50 text-yellow-800 rounded text-sm flex items-center gap-1" data-testid="reminder-result">
          <Bell className="w-4 h-4" /> Sent {reminderResult.sent} reminder(s)
        </div>
      )}

      <div className="flex gap-2 mb-3">
        <Button size="sm" variant="outline" onClick={handleBulkApply} disabled={actionLoading !== null}>
          {actionLoading === 'apply' ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <Play className="w-3 h-3 mr-1" />}
          Apply for All
        </Button>
        {canRequestPayment && selectedTier === 'paid' && (
          <Button size="sm" variant="outline" onClick={handleBulkPay} disabled={actionLoading !== null || confirming}>
            {actionLoading === 'pay' ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <CreditCard className="w-3 h-3 mr-1" />}
            Create Payment
          </Button>
        )}
        {cohortStatus === 'draft' && (
          <Button size="sm" variant="primary" onClick={() => handleTransition('active')} disabled={actionLoading !== null} data-testid="btn-mark-active">
            {actionLoading === 'transition' ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <CheckCircle className="w-3 h-3 mr-1" />}
            Mark Active
          </Button>
        )}
        {cohortStatus === 'active' && (
          <Button size="sm" variant="success" onClick={() => handleTransition('completed')} disabled={actionLoading !== null} data-testid="btn-mark-completed">
            {actionLoading === 'transition' ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <CheckCircle className="w-3 h-3 mr-1" />}
            Mark Completed
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={handleSendReminders} disabled={actionLoading !== null} data-testid="btn-send-reminders">
          {actionLoading === 'reminder' ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <Bell className="w-3 h-3 mr-1" />}
          Send Reminders
        </Button>
        {hasNftMembers && (
          <Button size="sm" variant="outline" onClick={handleExportCertificates} disabled={actionLoading !== null} data-testid="btn-export-certificates">
            {actionLoading === 'export' ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <Download className="w-3 h-3 mr-1" />}
            {actionLoading === 'export' ? 'Preparing download...' : 'Export Certificates'}
          </Button>
        )}
      </div>

      {!allowRosterInvites && sponsorInviteResult && (
        <div className="mb-2 p-2 bg-green-50 text-green-800 rounded text-sm flex items-center gap-1" data-testid="sponsor-invite-result">
          <Mail className="w-4 h-4" /> Sent {sponsorInviteResult.sent} request{sponsorInviteResult.sent === 1 ? '' : 's'} to an administrator. Learners are added once an administrator approves.
          {sponsorInviteResult.invalid.length > 0 && <span className="text-red-600 ml-1"> {sponsorInviteResult.invalid.length} address(es) were not valid.</span>}
        </div>
      )}

      {/* Admins add straight away; a sponsor's emails go to an administrator as requests. */}
      <div className="mb-3" data-testid="invite-form">
          <label htmlFor={`invite-emails-${cohortId}`} className="block text-xs font-medium text-gray-600 mb-1">{allowRosterInvites ? 'Invite by Email' : 'Ask an administrator to add learners'}</label>
          <textarea
            id={`invite-emails-${cohortId}`}
            className="w-full border rounded px-2 py-1.5 text-sm"
            rows={2}
            placeholder="Enter emails, one per line or comma-separated"
            value={inviteEmails}
            onChange={(e) => setInviteEmails(e.target.value)}
            data-testid="invite-emails-input"
          />
          <Button size="sm" className="mt-1" onClick={handleInvite} disabled={actionLoading !== null || !inviteEmails.trim()} data-testid="btn-invite">
            {actionLoading === 'invite' ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <Mail className="w-3 h-3 mr-1" />}
            {allowRosterInvites ? 'Invite' : 'Send request'}
          </Button>
          {!allowRosterInvites && (
            <p className="mt-1 text-xs text-gray-500">Only administrators add learners to a cohort. An administrator reviews each email; once approved, the learner joins the cohort and its course.</p>
          )}
          {!allowRosterInvites && myRequests.length > 0 && (
            <ul className="mt-2 space-y-1 text-xs" data-testid="my-learner-requests" aria-label="Your requests">
              {myRequests.map((r) => (
                <li key={r.id} className="flex items-center gap-2">
                  <span className="text-gray-700">{r.email}</span>
                  <span className="text-gray-500">{REQUEST_STATUS[r.status] ?? r.status}</span>
                  {r.status === 'pending' && (
                    <button type="button" className="text-red-600 underline" onClick={() => handleCancelRequest(r.id)}>Cancel request</button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

      {completionStats && completionStats.totalMembers > 0 && (
        <div className="mb-3 flex gap-4 text-xs text-gray-600" data-testid="completion-stats">
          <span>Completed: <strong>{completionStats.completedCount}/{completionStats.totalMembers}</strong></span>
          <span>Certified: <strong>{completionStats.certifiedCount}/{completionStats.totalMembers}</strong></span>
          <span>Avg Progress: <strong>{completionStats.avgLessonProgress}%</strong></span>
        </div>
      )}

      {members.length === 0 ? (
        <p className="text-sm text-gray-500">No members yet.</p>
      ) : (
        <table className="w-full text-sm">
          <thead><tr className="text-left text-gray-500 border-b">
            <th className="py-1 pr-2">Name</th><th className="py-1 pr-2">Email</th>
            <th className="py-1 pr-2">Enrolled</th><th className="py-1 pr-2">Progress</th>
            <th className="py-1 pr-2">Certificate</th><th className="py-1 pr-2">Application</th><th className="py-1"></th>
          </tr></thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.userId} className="border-b last:border-0">
                <td className="py-1.5 pr-2">{m.userName}</td>
                <td className="py-1.5 pr-2 text-gray-600">{m.userEmail}</td>
                <td className="py-1.5 pr-2">
                  {m.isEnrolled ? <span className="text-green-600 text-xs font-medium">Yes</span> : <span className="text-red-500 text-xs font-medium">No</span>}
                </td>
                <td className="py-1.5 pr-2">
                  <div className="flex items-center gap-1.5">
                    <div className="w-16 h-1.5 bg-gray-200 rounded-full overflow-hidden" data-testid="progress-bar">
                      <div className={`h-full rounded-full ${m.meetsRequirements ? 'bg-green-500' : 'bg-blue-500'}`} style={{ width: `${m.lessonProgress}%` }} />
                    </div>
                    <span className="text-xs text-gray-500">{m.lessonProgress}%</span>
                  </div>
                </td>
                <td className="py-1.5 pr-2">
                  {m.certificateStatus === 'nft' ? (
                    <span className="text-xs font-medium px-1.5 py-0.5 rounded bg-purple-100 text-purple-800">Verified certificate</span>
                  ) : m.certificateStatus === 'badge' ? (
                    <span className="text-xs font-medium px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">Free certificate</span>
                  ) : (
                    <span className="text-gray-400 text-xs">—</span>
                  )}
                </td>
                <td className="py-1.5 pr-2">
                  {m.applicationStatus ? (
                    <span className={`text-xs font-medium px-1.5 py-0.5 rounded ${
                      m.applicationStatus === 'approved' ? 'bg-green-100 text-green-800' :
                      m.applicationStatus === 'pending' ? 'bg-yellow-100 text-yellow-800' :
                      m.applicationStatus === 'minted' ? 'bg-purple-100 text-purple-800' :
                      'bg-gray-100 text-gray-600'
                    }`}>{m.applicationStatus}</span>
                  ) : <span className="text-gray-400 text-xs">—</span>}
                </td>
                <td className="py-1.5 text-right">
                  <button onClick={() => handleRemoveMember(m.userId)} className="text-red-400 hover:text-red-600" title="Remove">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {statusLog.length > 0 && (
        <div className="mt-3 pt-3 border-t" data-testid="status-log">
          <h4 className="text-xs font-semibold text-gray-500 uppercase mb-2">Transition History</h4>
          <div className="space-y-1">
            {statusLog.map((entry) => (
              <div key={entry.id} className="flex items-center gap-2 text-xs text-gray-600">
                <span className="text-gray-400">{new Date(entry.createdAt).toLocaleString()}</span>
                <span className="font-medium">{entry.fromStatus}</span>
                <span aria-hidden="true">&rarr;</span>
                <span className="font-medium">{entry.toStatus}</span>
                <span className="text-gray-400">by {entry.triggeredBy}</span>
                {entry.reason && <span className="italic text-gray-400">({entry.reason})</span>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

// ─── Main CohortManagement ──────────────────────────────────────────────────

interface CohortManagementProps {
  currentUserId?: string;
  canRequestPlatformPayment?: boolean;
  ownerOnly?:boolean;refreshTick?:number;onChanged?:()=>void;courseOptionsLoading?:boolean;courseOptionsError?:boolean;
  courses: { id: string; title: string; tiersEnabled: string }[];
}

export const CohortManagement: React.FC<CohortManagementProps> = ({ courses, ownerOnly=false, currentUserId, canRequestPlatformPayment=false, refreshTick=0, onChanged, courseOptionsLoading=false, courseOptionsError=false }) => {
  const generation = useGeneration();
  const [cohorts, setCohorts] = useState<SponsorCohortSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async () => {
    const current = generation.next();
    setLoading(true);
    setError(null);
    try {
      const data = await cohortService.listCohorts(undefined,ownerOnly ? 'own' : undefined);
      if (generation.isCurrent(current)) { setCohorts(data); setLoaded(true); }
    } catch (err) {
      if (generation.isCurrent(current)) setError(getErrorMessage(err));
    } finally {
      if (generation.isCurrent(current)) setLoading(false);
    }
  }, [ownerOnly, generation]);

  useEffect(() => { load(); return () => { generation.next(); }; }, [load, refreshTick, generation]);

  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <h3 className="text-lg font-semibold flex items-center gap-2"><Users className="w-5 h-5" /> Cohorts</h3>
        <Button size="sm" disabled={courseOptionsLoading || courseOptionsError || !courses.length} onClick={() => setShowCreate(true)}><Plus className="w-4 h-4 mr-1" /> Create Cohort</Button>
      </div>

      {error && <div role="alert" className="mb-3 p-2 bg-red-50 text-red-700 rounded text-sm">{error}</div>}

      {!ownerOnly && <LearnerRequestsPanel onDecided={() => { load(); onChanged?.(); }} />}

      {showCreate && <CreateCohortModal courses={courses} onCreated={() => { setShowCreate(false); load(); onChanged?.(); }} onClose={() => setShowCreate(false)} />}

      {/* Only the first load swaps the table for a spinner. A refresh after an action (Apply for All, payment,
          invite) keeps the open cohort mounted, so its result message stays on screen. */}
      {loading && !loaded ? (
        <div className="flex items-center gap-2 text-gray-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading cohorts...</div>
      ) : error && !loaded ? <Button variant="outline" size="sm" onClick={load}>Retry cohorts</Button> : cohorts.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-gray-500">No cohorts yet. Create one to get started.</CardContent></Card>
      ) : (
        <div className="border rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="bg-gray-50 text-left text-gray-600 border-b">
              <th className="py-2 px-3"></th><th className="py-2 px-3">Name</th><th className="py-2 px-3">Course</th>
              <th className="py-2 px-3">Tier</th><th className="py-2 px-3">Members</th><th className="py-2 px-3">Applied</th>
              <th className="py-2 px-3">Status</th><th className="py-2 px-3">Payment</th>
            </tr></thead>
            <tbody>
              {cohorts.map((c) => (
                <React.Fragment key={c.cohortId}>
                  <tr className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => setExpanded(expanded === c.cohortId ? null : c.cohortId)}>
                    {/* WS-029: keyboard users open the row with this button. */}
                    <td className="py-2 px-3">
                      <button
                        type="button"
                        aria-expanded={expanded === c.cohortId}
                        aria-label={`Show details for ${c.name}`}
                        onClick={(e) => { e.stopPropagation(); setExpanded(expanded === c.cohortId ? null : c.cohortId); }}
                        className="inline-flex min-h-[24px] min-w-[24px] items-center justify-center rounded"
                      >
                        {expanded === c.cohortId ? <ChevronDown className="w-4 h-4" aria-hidden /> : <ChevronRight className="w-4 h-4" aria-hidden />}
                      </button>
                    </td>
                    <td className="py-2 px-3 font-medium">{c.name}</td>
                    <td className="py-2 px-3 text-gray-600">{c.courseName}</td>
                    <td className="py-2 px-3">
                      <span className={`text-xs font-semibold px-1.5 py-0.5 rounded ${c.selectedTier === 'paid' ? 'bg-violet-100 text-violet-800' : 'bg-emerald-100 text-emerald-800'}`}>
                        {c.selectedTier === 'paid' ? 'Verified' : 'Free'}
                      </span>
                    </td>
                    <td className="py-2 px-3">{c.memberCount}</td>
                    <td className="py-2 px-3">{c.appliedCount}</td>
                    <td className="py-2 px-3">
                      <span className={`text-xs font-medium px-1.5 py-0.5 rounded ${
                        c.status === 'active' ? 'bg-blue-100 text-blue-800' :
                        c.status === 'completed' ? 'bg-green-100 text-green-800' :
                        'bg-gray-100 text-gray-600'
                      }`}>{c.status}</span>
                    </td>
                    <td className="py-2 px-3 text-gray-500 text-xs">{c.paymentStatus ?? '—'}</td>
                  </tr>
                  {expanded === c.cohortId && (
                    <tr><td colSpan={8}>
                      <CohortDetail
                        cohortId={c.cohortId}
                        selectedTier={c.selectedTier}
                        cohortStatus={c.status}
                        allowRosterInvites={!ownerOnly}
                        canRequestPayment={ownerOnly || canRequestPlatformPayment || (!!currentUserId && c.sponsorUserId === currentUserId)}
                        onRefresh={() => { load(); onChanged?.(); }}
                      />
                    </td></tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
