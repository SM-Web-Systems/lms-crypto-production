/**
 * RewardDashboard — R14: Shared reward management panel for sponsor/employer/parent/teacher.
 *
 * Displays rewards list with status badges, expandable allocations,
 * and lifecycle action buttons based on current state.
 */

import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { Card, CardContent, CardTitle } from './Card';
import { Button } from './Button';
import { RewardFundingDialog } from './RewardFundingDialog';
import { RewardStatusBadge } from './RewardStatusBadge';
import { useXlmUsdcPrice } from '../hooks/useXlmUsdcPrice';
import { formatXlm } from '../utils/xlmAmount';
import { useConfirmAction, type ConfirmActionOptions } from '../hooks/useConfirmAction';
import {
  rewardService,
  type Reward,
  type RewardAllocation,
  type CreateRewardParams,
  type RewardType,
  type ParentTargetType,
} from '../services/rewardService';
import { getErrorMessage } from '../utils/apiError';
import { useGeneration } from '../hooks/useGeneration';
import { useAuth } from '../context/useAuth';
import { hasCapability } from '../utils/authorization';
import {
  Gift,
  RefreshCw,
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Loader2,
  Plus,
  X,
  Play,
  XCircle,
  Check,
  Send,
  Undo2,
} from 'lucide-react';

// ──── Types ────

interface RewardDashboardProps {
  /** The user's role — determines API prefix */
  role: 'sponsor' | 'employer' | 'parent' | 'teacher';
  /** Scope ID (cohort, team, family, or class) to fetch rewards for */
  scopeId: string;
  /** Human label for scope (e.g., "Alpha Cohort") */
  scopeLabel?: string;
  /** Whether to show refund button (sponsor/employer only) */
  canRefund?: boolean;
  /** W06: parent role only — 'child' or 'family'. Omit for legacy parent_child behavior. */
  targetType?: ParentTargetType;
}

type ViewState = 'loading' | 'error' | 'empty' | 'data';

// W09-R1: expanded row can hold data, a loading sentinel, or an error to display.
type ExpandedEntry = RewardAllocation[] | 'loading' | { error: string };

// Actions available per reward state.
// draft/pending_funding omitted: platform_credit is the only funded source and is
// unconditionally rejected server-side (INSUFFICIENT_CREDIT). Portal roles also lack
// reward.manage → SCOPE_DENIED before reaching funding. Deferred: FOLLOW-UP(reward-funding-workflow)
const ACTIONS: Record<string, Array<{ key: string; label: string; icon: typeof Play }>> = {
  funded:                    [{ key: 'activate', label: 'Activate', icon: Play }, { key: 'cancel', label: 'Cancel', icon: XCircle }],
  active:                    [{ key: 'cancel', label: 'Cancel', icon: XCircle }],
  eligible_pending_approval: [{ key: 'approve', label: 'Approve', icon: Check }],
};

// Required capability for each lifecycle action.
// Unknown action keys → no capability required (safe default: blocked by hasCapability miss).
const ACTION_CAPABILITY: Record<string, string> = {
  activate: 'reward.activate',
  cancel:   'reward.cancel',
  approve:  'reward.approve',
  release:  'reward.release',
  refund:   'reward.refund',
};

/** UX-001 Rev 2 copy for each confirmed action. Amounts keep full precision in the reward's own currency. */
function confirmCopy(action: string, reward: Reward, alloc: RewardAllocation | undefined, scopeLabel: string | undefined, xlmUsdc: number | null): Omit<ConfirmActionOptions, 'action'> {
  const amount = formatXlm(alloc?.amount_stroops ?? reward.amount_stroops, xlmUsdc, alloc?.currency_code ?? reward.currency_code);
  const learner = alloc?.student_name || 'this learner';
  switch (action) {
    case 'release':
      return { title: 'Release payment?', description: <>Send <strong>{amount}</strong> to <strong>{learner}</strong>. This cannot be undone.</>, confirmLabel: `Release ${amount}`, variant: 'danger' };
    case 'refund':
      return { title: 'Refund payment?', description: <>Take back <strong>{amount}</strong> from this reward. This cannot be undone.</>, confirmLabel: `Refund ${amount}`, variant: 'danger' };
    case 'activate':
      return { title: 'Activate reward?', description: 'Make this reward live. Learners can start earning it.', confirmLabel: `Activate ${amount} reward`, variant: 'primary' };
    case 'cancel':
      return { title: 'Cancel reward?', description: 'Stop this reward. Funds not yet earned are returned.', confirmLabel: 'Cancel reward', cancelLabel: 'Keep reward', variant: 'danger' };
    default: // approve
      return { title: 'Approve reward?', description: `Approve ${scopeLabel ? `${scopeLabel}'s reward` : 'this reward'} for payment.`, confirmLabel: `Approve ${amount}`, variant: 'primary' };
  }
}

// ──── Create Reward Modal ────

const RewardCreateForm: React.FC<{
  role: string;
  scopeId: string;
  targetType?: ParentTargetType;
  onCreated: () => void;
  onClose: () => void;
}> = ({ role, scopeId, targetType, onCreated, onClose }) => {
  // WS-056: focus moves in, Tab stays inside, Escape closes, focus returns to "Create reward".
  const createPanel = useRef<HTMLDivElement>(null);
  useDialogFocus(createPanel, true, onClose);
  const { user } = useAuth();
  const [rewardType, setRewardType] = useState<RewardType>('custom');
  const [amount, setAmount] = useState('');
  const [recipients, setRecipients] = useState('');
  const [description, setDescription] = useState('');
  const [autoRelease, setAutoRelease] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Revocation guard: check capability at submission time in case it was
    // revoked while the form was open. Close form rather than surface an error.
    if (!hasCapability(user, 'reward.create')) { onClose(); return; }
    setError('');

    const xlm = parseFloat(amount);
    if (isNaN(xlm) || xlm <= 0) {
      setError('Amount must be a positive number');
      return;
    }
    if (xlm > 922337203685) {
      setError('Amount exceeds maximum');
      return;
    }

    const stroops = Math.round(xlm * 10_000_000);
    if (stroops === 0) {
      setError('Amount too small');
      return;
    }

    const count = recipients.trim() === '' ? undefined : Number(recipients);
    if (count !== undefined && (!Number.isInteger(count) || count < 1 || count > 10_000)) {
      setError('Number of learners must be a whole number from 1 to 10,000');
      return;
    }

    setSubmitting(true);
    try {
      const params: CreateRewardParams = {
        scopeId,
        rewardType,
        amountStroops: String(stroops),
        ...(count !== undefined && { maxRecipients: count }),
        autoRelease,
        description: description || undefined,
        idempotencyKey: `create-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        ...(targetType !== undefined && { targetType }),
      };
      await rewardService.createReward(role, params);
      onCreated();
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to create reward'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-neutral-900/50 z-50 flex items-center justify-center p-4">
      <div ref={createPanel} role="dialog" aria-modal="true" aria-label="Create Reward" tabIndex={-1} className="bg-white rounded-xl shadow-xl max-w-md w-full p-6 outline-none">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-neutral-900">Create Reward</h3>
          <button type="button" onClick={onClose} className="text-neutral-400 hover:text-neutral-600" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="reward-type" className="block text-sm font-medium text-neutral-700 mb-1">Type</label>
            <select
              id="reward-type"
              value={rewardType}
              onChange={(e) => setRewardType(e.target.value as RewardType)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            >
              {/* W05: Only canonical DB types. course_completion and grade require
                  eligibilityConfig inputs (course/grade binding) not present in this form.
                  FOLLOW-UP(course-grade-form-inputs): expose course_completion and grade
                  only after adding requiredCourseId / grade-config fields. This is separate
                  from W06 (parent child/family discriminator). */}
              <option value="custom">Custom</option>
              <option value="individual">Individual Achievement</option>
              <option value="milestone">Milestone</option>
            </select>
          </div>

          <div>
            <label htmlFor="reward-amount" className="block text-sm font-medium text-neutral-700 mb-1">Amount (XLM)</label>
            <input
              id="reward-amount"
              type="number"
              step="0.0000001"
              min="0.0000001"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
              placeholder="1.0"
              required
            />
          </div>

          <div>
            <label htmlFor="reward-recipients" className="block text-sm font-medium text-neutral-700 mb-1">Number of learners (optional)</label>
            <input
              id="reward-recipients"
              type="number"
              step="1"
              min="1"
              max="10000"
              value={recipients}
              onChange={(e) => setRecipients(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
              placeholder="1"
            />
            <p className="mt-1 text-xs text-neutral-500">The amount above is paid to each learner. Funding must cover this many learners. Leave empty for one learner.</p>
          </div>

          <div>
            <label htmlFor="reward-description" className="block text-sm font-medium text-neutral-700 mb-1">Description (optional)</label>
            <input
              id="reward-description"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
              placeholder="Course completion reward"
            />
          </div>

          <label className="flex items-center gap-2 text-sm text-neutral-700">
            <input
              type="checkbox"
              checked={autoRelease}
              onChange={(e) => setAutoRelease(e.target.checked)}
              className="rounded border-neutral-300"
            />
            Auto-release when eligible
          </label>

          {error && (
            <p role="alert" className="text-sm text-red-600" data-testid="create-error">{error}</p>
          )}

          <div className="flex gap-2 justify-end pt-2">
            <Button variant="outline" size="sm" type="button" onClick={onClose}>Cancel</Button>
            <Button variant="primary" size="sm" type="submit" disabled={submitting}>
              {submitting ? <Loader2 className="h-4 w-4 animate-spin mr-1" aria-hidden /> : <Plus className="h-4 w-4 mr-1" aria-hidden />}
              Create
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
};

// ──── Main Component ────

export const RewardDashboard: React.FC<RewardDashboardProps> = ({
  role,
  scopeId,
  scopeLabel,
  canRefund = false,
  targetType,
}) => {
  const { user } = useAuth();
  const [state, setState] = useState<ViewState>('loading');
  const [rewards, setRewards] = useState<Reward[]>([]);
  const xlmUsdc = useXlmUsdcPrice();
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<Record<string, ExpandedEntry>>({});
  const [showCreate, setShowCreate] = useState(false);
  const [fundingReward, setFundingReward] = useState<string | null>(null);
  const fundingOpener = useRef<HTMLButtonElement | null>(null);
  // UX-001: every lifecycle action is confirmed in this dialog; `actionBusy` replaces the per-row flag.
  const { ask, dialog: confirmDialog, busy: actionBusy, reset: resetConfirm } = useConfirmAction();

  // Current effective capability checks — re-derived on every render so
  // capability changes propagate immediately without stale closures.
  const canCreate = hasCapability(user, 'reward.create');

  // W08-R2: keep a ref to the current user so performAction always reads the
  // latest auth state at invocation time without adding user to useCallback deps.
  // Adding user directly to deps would recreate performAction on every background
  // token refresh (every 60 s + tab-focus), even when permissions are unchanged.
  // The ref is updated synchronously every render, so by the time any click handler
  // fires, userRef.current holds the user from the most recent render.
  const userRef = useRef(user);
  userRef.current = user;

  // W06-R1: monotonic request counter — incremented at the start of every load() call.
  // Each invocation captures its generation; state is only committed when
  // reqGen still holds its generation, guarding against stale responses from prior targets
  // or superseded same-target refreshes. Effect cleanup also increments on target change
  // and unmount so any pending promise from the previous identity is invalidated.
  const reqGen = useGeneration();

  // W06-R1: current target identity key for performAction post-mutation guards.
  // Kept current on every render so performAction can detect a target switch that
  // occurred while its mutation was in flight.
  const targetKey = `${role}|${scopeId}|${targetType ?? ''}`;
  const targetKeyRef = useRef(targetKey);
  targetKeyRef.current = targetKey;

  // W06-R2: target epoch — incremented ONLY in useEffect cleanup (target change / unmount).
  // Unlike reqGen (advanced on every load()), epoch changes only when the target identity
  // changes. Callbacks capture capturedEpoch at render time; if epoch advanced before the
  // callback fires, the callback is from a prior target visit and is silently dropped.
  const targetEpoch = useGeneration();
  const capturedEpoch = targetEpoch.current();

  const load = useCallback(async (opts?: { reopen?: string[] }) => {
    // Increment first: invalidates any outstanding request for the previous identity.
    const myReqId = reqGen.next();
    if (!scopeId) { setState('empty'); return; }
    // F36: a refresh after an action keeps the open rows open (and the table on screen), so a parent can
    // release several learners in a row without re-opening the reward each time.
    const reopen = opts?.reopen ?? [];
    if (reopen.length === 0) {
      setState('loading');
      setExpanded({});
    }
    setError('');
    try {
      // W06: pass targetType so parent child/family list uses the correct scope
      const data = await rewardService.listRewards(role, scopeId, targetType);
      // Guard: discard if a newer request superseded this one (target switch or refresh)
      if (!reqGen.isCurrent(myReqId)) return;
      setRewards(data);
      setState(data.length > 0 ? 'data' : 'empty');
      const stillThere = reopen.filter((id) => data.some((r) => r.id === id));
      setExpanded((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => stillThere.includes(id))));
      await Promise.all(stillThere.map(async (id) => {
        try {
          const allocs = await rewardService.getAllocations(role, id);
          if (reqGen.isCurrent(myReqId)) setExpanded((prev) => (id in prev ? { ...prev, [id]: allocs } : prev));
        } catch (err) {
          if (reqGen.isCurrent(myReqId)) setExpanded((prev) => (id in prev ? { ...prev, [id]: { error: getErrorMessage(err, 'Could not load allocations.') } } : prev));
        }
      }));
    } catch (err) {
      if (!reqGen.isCurrent(myReqId)) return;
      setError(getErrorMessage(err, 'Could not load rewards'));
      setState('error');
    }
  }, [role, scopeId, targetType, reqGen]);

  // Cleanup invalidates any pending load when deps change (target switch) or on unmount.
  // W06-R2: also increments epoch so stale callbacks from the old target are silenced,
  // and resets form + spinner state so neither leaks into the new target's render.
  useEffect(() => {
    load();
    return () => {
      reqGen.next();
      targetEpoch.next();
      setShowCreate(false);
      setFundingReward(null);
      // UX-001: close an open confirm for the old target; its in-flight request cannot touch the new one.
      resetConfirm();
    };
  }, [load, resetConfirm, reqGen, targetEpoch]);

  // W08-R1: close create form immediately if reward.create is revoked while it is open.
  // This prevents a pending form submission after capability revocation.
  useEffect(() => {
    if (showCreate && !canCreate) {
      setShowCreate(false);
    }
  }, [showCreate, canCreate]);

  // F36: performAction reads the open rows at the time it reloads, without re-creating itself on every toggle.
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  const toggleAllocations = useCallback(async (rewardId: string) => {
    const current = expanded[rewardId];
    // If currently loading, don't start a duplicate fetch.
    if (current === 'loading') return;
    // If data is already loaded, collapse (toggle behavior).
    if (Array.isArray(current)) {
      setExpanded((prev) => { const next = { ...prev }; delete next[rewardId]; return next; });
      return;
    }
    // No entry or error entry → fetch (initial expand or retry after error).
    // W06-R2: capture epoch so async success/error can verify they're still on the same target.
    const myEpoch = targetEpoch.current();
    setExpanded((prev) => ({ ...prev, [rewardId]: 'loading' }));
    try {
      const allocs = await rewardService.getAllocations(role, rewardId);
      // Guard: only apply if still loading (reqId guard discards via setExpanded({}));
      // W06-R2: also discard if target switched since this call started.
      setExpanded((prev) => (prev[rewardId] === 'loading' && targetEpoch.isCurrent(myEpoch) ? { ...prev, [rewardId]: allocs } : prev));
    } catch (err) {
      // W09-R1: surface error in allocation row instead of silently collapsing.
      // W06-R2: epoch guard — don't mutate new target's expansion state on old target's error.
      if (targetEpoch.isCurrent(myEpoch)) {
        setExpanded((prev) => ({ ...prev, [rewardId]: { error: getErrorMessage(err, 'Could not load allocations.') } }));
      }
    }
  }, [expanded, role, targetEpoch]);

  const performAction = useCallback(async (action: string, reward: Reward, alloc?: RewardAllocation) => {
    // W08-R1/R2: submission guard — verify capability at invocation time.
    // userRef.current is always the user from the latest render (updated every render
    // via `userRef.current = user`), so this guard reflects current permissions even
    // though user is not in the dep array.  Excluding user from deps avoids recreating
    // performAction on every background token refresh (N1 finding, independent review).
    // Explicit !requiredCap guard makes unknown-action fail-closed behaviour clear (N2).
    const requiredCap = ACTION_CAPABILITY[action] ?? '';
    const allowed = () => !!requiredCap && hasCapability(userRef.current, requiredCap);
    if (!allowed()) return;

    const rewardId = reward.id;
    const allocId = alloc?.id;
    const idem = `${action}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    // W06-R1: capture target identity at action start.
    // If the target changes while the mutation is in flight, we skip the post-mutation
    // load and error-set — the mutation itself is preserved on the original target.
    const myTargetKey = targetKey;
    // W06-R2: capture epoch at action start so post-mutation work can be guarded.
    const myEpoch = targetEpoch.current();
    const sameTarget = () => targetKeyRef.current === myTargetKey && targetEpoch.isCurrent(myEpoch);

    let blocked = false;
    const run = async () => {
      // Re-check at confirm time: capability may have been revoked while the dialog was open.
      // Throw so the dialog says nothing was sent, instead of closing as if it worked.
      if (!allowed()) throw new Error('You no longer have permission to do this. Nothing was sent.');
      switch (action) {
        case 'activate':
          await rewardService.activateReward(role, rewardId, idem);
          break;
        case 'cancel':
          await rewardService.cancelReward(role, rewardId, '', idem);
          break;
        case 'approve':
          await rewardService.approveReward(role, rewardId, idem);
          break;
        case 'release':
          if (allocId) await rewardService.releaseAllocation(role, rewardId, allocId, idem);
          break;
        case 'refund':
          if (allocId) {
            const refundResult = await rewardService.refundAllocation(role, rewardId, allocId, idem);
            blocked = !!(refundResult && 'blocked' in refundResult && refundResult.blocked);
            if (blocked && sameTarget()) {
              // W06-R3: epoch guard so A→B→A old blocked response does not fire on new visit.
              setError('Refund blocked — the recipient has insufficient available balance. The attempt has been recorded for admin review.');
            }
          }
          break;
      }
    };

    // UX-001: say what will happen, to whom and how much, before anything is sent.
    // Errors stay in the dialog so the person can retry.
    const done = await ask({ ...confirmCopy(action, reward, alloc, scopeLabel, xlmUsdc), action: run });
    // W06-R1+R2: only reload if still on the same target (key) AND same target visit (epoch).
    // A blocked refund changed nothing, so keep its message instead of reloading.
    if (done && !blocked && sameTarget()) {
      await load({ reopen: Object.keys(expandedRef.current).filter((id) => Array.isArray(expandedRef.current[id])) });
    }
  }, [role, targetKey, load, ask, scopeLabel, xlmUsdc, targetEpoch]);

  return (
    <div data-testid="reward-dashboard">
    <Card className="overflow-hidden shadow-card ring-1 ring-neutral-900/[0.04]">
      <div className="border-b border-neutral-200/90 bg-gradient-to-r from-neutral-50 via-white to-primary-50/30 px-5 py-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Gift className="h-5 w-5 text-accent-teal" aria-hidden />
          <CardTitle className="border-0 p-0 text-neutral-900 text-sm">
            Rewards{scopeLabel ? ` — ${scopeLabel}` : ''}
          </CardTitle>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" type="button" onClick={() => load()} disabled={state === 'loading'}>
            <RefreshCw className={`h-3.5 w-3.5 mr-1 ${state === 'loading' ? 'animate-spin' : ''}`} aria-hidden />
            Refresh
          </Button>
          {canCreate && (
            <Button variant="primary" size="sm" type="button" onClick={() => setShowCreate(true)}>
              <Plus className="h-3.5 w-3.5 mr-1" aria-hidden />
              New Reward
            </Button>
          )}
        </div>
      </div>

      <CardContent className="p-5">
        {error && (
          <div role="alert" className="flex gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-red-900 mb-4">
            <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" aria-hidden />
            <p className="text-sm">{error}</p>
          </div>
        )}

        {state === 'loading' && (
          <div className="py-12 text-center text-neutral-500 text-sm">
            <Loader2 className="h-6 w-6 animate-spin mx-auto mb-2" aria-hidden />
            Loading rewards...
          </div>
        )}

        {state === 'empty' && (
          <div className="py-12 text-center">
            <Gift className="h-10 w-10 text-neutral-300 mx-auto mb-3" aria-hidden />
            <p className="text-neutral-500 text-sm">No rewards yet. Create one to get started.</p>
          </div>
        )}

        {state === 'error' && !error && (
          <div className="py-12 text-center">
            <Button variant="outline" size="sm" type="button" onClick={() => load()}>
              <RefreshCw className="h-4 w-4 mr-1" aria-hidden />
              Retry
            </Button>
          </div>
        )}

        {state === 'data' && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-neutral-50 border-b border-neutral-100 text-left text-xs text-neutral-500 uppercase tracking-wide">
                  <th className="px-3 py-2.5 font-medium w-6" />
                  <th className="px-3 py-2.5 font-medium">Type</th>
                  <th className="px-3 py-2.5 font-medium">Amount</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-3 py-2.5 font-medium">Created</th>
                  <th className="px-3 py-2.5 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {rewards.map((r) => {
                  const exp = expanded[r.id];
                  const isExpanded = !!exp;
                  const isAllocLoading = exp === 'loading';
                  const allocs = Array.isArray(exp) ? exp : [];
                  // W09-R1: detect error entry so the row shows a message+retry instead of collapsing.
                  const allocError = !Array.isArray(exp) && exp !== 'loading' && exp != null
                    ? (exp as { error: string }).error
                    : null;
                  // W08-R1: filter to only actions the current user is capable of performing.
                  // ACTION_CAPABILITY[key] ?? '' ensures unknown keys fail closed.
                  const actions = (ACTIONS[r.status] ?? []).filter(
                    (a) => hasCapability(user, ACTION_CAPABILITY[a.key] ?? ''),
                  );

                  return (
                    <React.Fragment key={r.id}>
                      <tr className="hover:bg-neutral-50/60 transition-colors">
                        <td className="px-3 py-3">
                          <button
                            type="button"
                            className="text-neutral-400 hover:text-neutral-600"
                            onClick={() => toggleAllocations(r.id)}
                            aria-label={isExpanded ? 'Collapse allocations' : 'Expand allocations'}
                          >
                            {isAllocLoading ? (
                              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                            ) : isExpanded ? (
                              <ChevronDown className="h-4 w-4" aria-hidden />
                            ) : (
                              <ChevronRight className="h-4 w-4" aria-hidden />
                            )}
                          </button>
                        </td>
                        <td className="px-3 py-3">
                          <p className="font-medium text-neutral-900 capitalize">{r.reward_type}</p>
                          {r.description && (
                            <p className="text-xs text-neutral-400 truncate max-w-[200px]">{r.description}</p>
                          )}
                        </td>
                        <td className="px-3 py-3 tabular-nums text-neutral-700">
                          {formatXlm(r.amount_stroops, xlmUsdc, r.currency_code)}
                        </td>
                        <td className="px-3 py-3">
                          <RewardStatusBadge status={r.status} />
                          {/* UX-017/018: say whose turn it is. */}
                          {r.status === 'draft' && <p className="mt-1 text-xs text-neutral-500">Waiting for an administrator to fund it.</p>}
                          {r.status === 'funded' && <p className="mt-1 text-xs font-medium text-blue-800">Funded. Press Activate to make it live.</p>}
                          {r.status === 'cancelled' && r.decline_reason && <p className="mt-1 text-xs text-red-800 max-w-[220px] break-words">Sent back: {r.decline_reason}</p>}
                        </td>
                        <td className="px-3 py-3 text-xs text-neutral-500">
                          {new Date(r.created_at).toLocaleDateString()}
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex gap-1 flex-wrap">
                            {r.status === 'draft' && hasCapability(user, 'reward.fund') && (
                              <Button type="button" variant="outline" size="sm" onClick={event => {fundingOpener.current = event.currentTarget; setFundingReward(r.id);}}>Funding options</Button>
                            )}
                            {actions.map((a) => {
                              return (
                                <Button
                                  key={a.key}
                                  variant="outline"
                                  size="sm"
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() => performAction(a.key, r)}
                                >
                                  <a.icon className="h-3 w-3 mr-1" aria-hidden />
                                  {a.label}
                                </Button>
                              );
                            })}
                          </div>
                        </td>
                      </tr>

                      {/* Expanded allocations */}
                      {isExpanded && !isAllocLoading && (
                        <tr>
                          <td colSpan={6} className="px-0 py-0">
                            <div className="bg-neutral-50/80 border-t border-neutral-100 px-8 py-3">
                              {allocError ? (
                                // W09-R1: show error + retry instead of silently collapsing.
                                <div className="flex items-start gap-3 py-2" role="alert">
                                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-500" aria-hidden />
                                  <div>
                                    <p className="text-sm text-red-700">{allocError}</p>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      type="button"
                                      className="mt-1.5"
                                      onClick={() => toggleAllocations(r.id)}
                                    >
                                      Try again
                                    </Button>
                                  </div>
                                </div>
                              ) : allocs.length === 0 ? (
                                <p className="text-sm text-neutral-400 italic py-2">No allocations yet</p>
                              ) : (
                                <table className="w-full text-xs">
                                  <thead>
                                    <tr className="text-left text-neutral-500 uppercase tracking-wide">
                                      <th className="pb-2 font-medium">Student</th>
                                      <th className="pb-2 font-medium">Amount</th>
                                      <th className="pb-2 font-medium">Status</th>
                                      <th className="pb-2 font-medium">Actions</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-neutral-100">
                                    {allocs.map((a) => (
                                      <tr key={a.id}>
                                        <td className="py-1.5 text-neutral-700 text-xs">
                                          {a.student_name || 'Unnamed learner'}
                                        </td>
                                        <td className="py-1.5 tabular-nums text-neutral-700">
                                          {formatXlm(a.amount_stroops, xlmUsdc, a.currency_code)}
                                        </td>
                                        <td className="py-1.5">
                                          <RewardStatusBadge status={a.status} />
                                        </td>
                                        <td className="py-1.5">
                                          <div className="flex gap-1">
                                            {a.status === 'eligible' && hasCapability(user, 'reward.release') && (
                                              <Button
                                                variant="outline"
                                                size="sm"
                                                type="button"
                                                disabled={actionBusy}
                                                onClick={() => performAction('release', r, a)}
                                              >
                                                <Send className="h-3 w-3 mr-1" aria-hidden />
                                                Release
                                              </Button>
                                            )}
                                            {a.status === 'released' && canRefund && hasCapability(user, 'reward.refund') && (
                                              <Button
                                                variant="outline"
                                                size="sm"
                                                type="button"
                                                disabled={actionBusy}
                                                onClick={() => performAction('refund', r, a)}
                                              >
                                                <Undo2 className="h-3 w-3 mr-1" aria-hidden />
                                                Refund
                                              </Button>
                                            )}
                                          </div>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>

      {fundingReward && hasCapability(user, 'reward.fund') && (
        <RewardFundingDialog key={`${targetKey}|${user?.id}|${fundingReward}`}
          role={role} rewardId={fundingReward} rewardName={rewards.find(x => x.id === fundingReward)?.description} returnFocus={fundingOpener.current} onClose={() => setFundingReward(null)}
          onFunded={() => {
            if (!targetEpoch.isCurrent(capturedEpoch)) return;
            setFundingReward(null);
            load();
          }} />
      )}
      {confirmDialog}
      {showCreate && (
        <RewardCreateForm
          role={role}
          scopeId={scopeId}
          targetType={targetType}
          onCreated={() => {
            // W06-R2: capturedEpoch was snapshotted at render time. If the target changed
            // since this render, the epoch advanced and this callback is stale — drop it.
            if (!targetEpoch.isCurrent(capturedEpoch)) return;
            setShowCreate(false);
            load();
          }}
          onClose={() => setShowCreate(false)}
        />
      )}
    </Card>
    </div>
  );
};

export default RewardDashboard;
