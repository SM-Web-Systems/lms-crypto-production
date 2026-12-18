import { v4 as uuidv4 } from 'uuid';
import { prepareVerifiedFundingIntent, consumeFundingIntent, assertFundingIntentReplay, validateFundingRequest, fundingLedgerReference, stellarIntentForVerification, assertFunderNotRecipient } from './rewardFundingIntentService.js';
import { db } from '../../config/database.js';
import { RewardError } from './rewardErrors.js';
import { validateScope, resolveAudienceMembers, createAudienceSnapshot } from './rewardScopeService.js';
import { getOrCreateAccount, getAccount } from './rewardBalanceService.js';
import { writeLedgerEntry } from './rewardLedger.js';
import { assertTransition, validateTransition, deriveAggregateStatus } from './rewardStateMachine.js';
import { checkTransactionIdempotency, checkRewardIdempotency } from './rewardIdempotencyService.js';
import { parseStroops, calculateMaxExposure, validateCurrency, MAX_RECIPIENTS } from './currencyConfig.js';
import { enforceTreasuryLearnerCap } from './treasuryPilot.js';
import {
  verifyFundingSourceSync,
  verifyFundingSourceAsync,
  verifyInternalAuthorization,
  checkReferenceInTransaction,
  isFundingReferenceConstraintViolation,
} from './rewardFundingVerifier.js';
import type { VerifiedStellarFunding } from './stellarFundingVerification.js';
import type { PaystackBindingContext } from './rewardFundingVerifier.js';
import { hasPermission } from '../../middleware/rbac.js';
import { REWARD_TYPES } from './rewardTypes.js';
import type { ScopeType, RewardState, FundingSourceType, RewardRow, AllocationRow, AllocationState } from './rewardTypes.js';
import {
  notifyRewardReleased,
  notifyRewardRefunded,
  notifyRewardExpired,
  notifyRewardCancelled,
  notifyRefundBlocked,
  notifyRewardFunded,
  notifyRewardDeclined,
} from './rewardNotificationService.js';

// ──── Parameter Types ────

export interface CreateRewardParams {
  scopeType: ScopeType;
  scopeId: string;
  rewardType: string;
  amountStroops: string;
  currency?: string;
  maxRecipients?: number;
  autoRelease?: boolean;
  description?: string;
  eligibilityConfig?: string;
  expiresAt?: string;
  idempotencyKey: string;
}

export interface FundingSource {
  type: FundingSourceType;
  reference?: string;
  intentId?: string;
}

export interface RewardFilters {
  status?: RewardState;
  limit?: number;
  offset?: number;
}

// ──── Public Orchestration Methods ────

/**
 * Create a new reward in draft state.
 */
export function createReward(actorId: string, params: CreateRewardParams): RewardRow {
  // W05/W05-R1: Validate reward type before any other check so invalid types never reach DB.
  // Use a constant message — do not coerce, serialize or call methods on rejected input.
  if (typeof params.rewardType !== 'string' || !(REWARD_TYPES as ReadonlyArray<string>).includes(params.rewardType)) {
    throw new RewardError('INVALID_REWARD_TYPE', `Invalid reward type. Accepted values: ${REWARD_TYPES.join(', ')}`, 400);
  }

  const currency = params.currency ?? 'XLM';
  validateCurrency(currency);

  const amount = parseStroops(params.amountStroops);
  // W03: Validate max_recipients at creation boundary.
  // null/undefined is allowed (deferred cap; funding uses ?? 1 fallback).
  // 0, negative, fractional, non-numeric, and > MAX_RECIPIENTS are rejected.
  if (params.maxRecipients !== undefined && params.maxRecipients !== null) {
    if (!Number.isInteger(params.maxRecipients) || params.maxRecipients <= 0 || params.maxRecipients > MAX_RECIPIENTS) {
      throw new RewardError(
        'INVALID_RECIPIENT_COUNT',
        `max_recipients must be a positive integer no greater than ${MAX_RECIPIENTS}`,
        400,
      );
    }
    calculateMaxExposure(amount, BigInt(params.maxRecipients));
  }

  if (!validateScope(actorId, params.scopeType, params.scopeId)) {
    throw new RewardError('SCOPE_DENIED', `Actor does not have access to scope ${params.scopeType}:${params.scopeId}`, 403);
  }

  // Staging bug 21: a reward funded for fewer learners than its group has can never be activated
  // ("Audience has 2 members but effective cap is 1"). Refuse it now, with the numbers, instead of after funding.
  const audience = resolveAudienceMembers(params.scopeType, params.scopeId, actorId);
  const cap = params.maxRecipients ?? 1;
  if (audience.length > cap) {
    const self = audience.includes(actorId) ? ' (you are one of them)' : '';
    throw new RewardError('AUDIENCE_EXCEEDS_CAP',
      `This group has ${audience.length} learners${self}, but the reward is set for ${cap}. `
      + `Set the number of learners to at least ${audience.length}, so every learner can be paid.`, 400);
  }

  const existing = checkRewardIdempotency(params.idempotencyKey);
  if (existing.exists) {
    const cached = getReward(existing.rewardId!);
    if (!cached) throw new RewardError('REWARD_NOT_FOUND', 'Reward not found', 404);
    // W02: Scope check before returning idempotent result
    // (Scope of the REQUESTED params was already validated above the idempotency check;
    // this re-validates the actor can still read the stored reward's original scope.)
    if (!hasPermission(actorId, 'reward.manage') &&
        !validateScope(actorId, cached.scope_type as ScopeType, cached.scope_id)) {
      throw new RewardError('SCOPE_DENIED', `Actor does not have access to scope ${cached.scope_type}:${cached.scope_id}`, 403);
    }
    // W02-R1: Bind replay to the original scope — reject key reuse for a different scope.
    if (cached.scope_type !== params.scopeType || cached.scope_id !== params.scopeId) {
      throw new RewardError('IDEMPOTENCY_CONFLICT', 'Idempotency key already used for a different operation or resource', 409);
    }
    // W02-R1C (C1): Bind replay to canonical creation intent.
    // amount_stroops, reward_type, and currency_code are immutable financial/structural fields.
    // Intentionally non-binding: description (display), eligibility_config (operational),
    // expires_at (scheduling), auto_release (behavioral), max_recipients (configurable exposure).
    if (
      BigInt(cached.amount_stroops) !== amount ||
      cached.reward_type !== params.rewardType ||
      cached.currency_code !== currency
    ) {
      throw new RewardError('IDEMPOTENCY_CONFLICT', 'Idempotency key already used for a different operation or resource', 409);
    }
    return cached;
  }

  const id = uuidv4();
  db.prepare(
    `INSERT INTO rewards (id, creator_user_id, scope_type, scope_id, reward_type,
     amount_stroops, currency_code, max_recipients, auto_release, description,
     eligibility_config, expires_at, idempotency_key, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft')`
  ).run(
    id, actorId, params.scopeType, params.scopeId, params.rewardType,
    Number(amount), currency, params.maxRecipients ?? null,
    params.autoRelease ? 1 : 0,
    params.description ?? null,
    params.eligibilityConfig ?? null,
    params.expiresAt ?? null, params.idempotencyKey
  );

  return getReward(id)!;
}

function fundingReplay(rewardId: string, actorId: string, source: FundingSource, idempotencyKey: string): RewardRow | null {
  const idem = checkTransactionIdempotency(`${idempotencyKey}_fund`);
  if (idem.exists) {
    // W02-R1C (C2): Resolve and authorize the actual requested resource BEFORE revealing
    // any key association. A missing or unauthorized target must receive its normal
    // established response regardless of what key was presented.
    const cached = getReward(rewardId);
    if (!cached) throw new RewardError('REWARD_NOT_FOUND', `Reward ${rewardId} not found`, 404);
    if (!hasPermission(actorId, 'reward.manage') &&
        !validateScope(actorId, cached.scope_type as ScopeType, cached.scope_id)) {
      throw new RewardError('REWARD_NOT_FOUND', `Reward ${rewardId} not found`, 404);
    }
    // W02-R1: Bind replay to resource and action (generic 409, no prior-op details).
    // W02-R1C (C1): Also bind to funding source type and normalized reference.
    if (
      idem.rewardId !== rewardId ||
      idem.transactionType !== 'fund' ||
      idem.fundingSourceType !== source.type ||
      ((source.type === 'stellar' || source.type==='platform_credit') && !source.intentId) ||
      idem.fundingReference !== fundingLedgerReference(source)
    ) {
      throw new RewardError('IDEMPOTENCY_CONFLICT', 'Idempotency key already used for a different operation or resource', 409);
    }
    assertFundingIntentReplay(source.intentId, idem.transactionId!, actorId);
    return cached;
  }

  return null;
}

/**
 * Fund a reward: transitions draft → pending_funding → funded.
 * Creates 2 ledger entries (fund + reserve) atomically.
 *
 * W01: Verifies funding evidence before the state transition.
 * For external sources (stellar, paystack), use fundRewardAsync() which
 * performs async provider verification. This synchronous entry point
 * performs all checks that can be done synchronously.
 */
export function fundReward(
  rewardId: string,
  actorId: string,
  source: FundingSource,
  idempotencyKey: string
): RewardRow {
  validateFundingRequest(source, idempotencyKey);
  const replay = fundingReplay(rewardId, actorId, source, idempotencyKey);
  if (replay) return replay;

  // W01-R1: Look up reward creator for internal source authorization context.
  const rewardForAuth = getRewardRow(rewardId);
  if (!rewardForAuth) {
    throw new RewardError('REWARD_NOT_FOUND', `Reward ${rewardId} not found`, 404);
  }
  // Someone who would receive this reward cannot fund it (checked first, so the refusal says why).
  assertFunderNotRecipient(rewardForAuth, actorId);
  const authContext = { actorId, rewardCreatorId: rewardForAuth.creator_user_id };

  // W01: Synchronous verification gate — reference checks, source-type
  // validation, cross-reference idempotency, and internal source authorization.
  verifyFundingSourceSync(source, rewardId, authContext);

  let fundedNow = false;
  const txn = db.transaction(() => {
    const replay = fundingReplay(rewardId, actorId, source, idempotencyKey);
    if (replay) return replay;
    const reward = getRewardForUpdate(rewardId);

    // W01-R1 (F2 fix): Recheck internal-source authorization inside the
    // transaction using the current reward state. This is defense-in-depth
    // against TOCTOU: the outer verifier checked before the transaction,
    // but permissions or reward ownership may have changed.
    if (isInternalSource(source.type)) {
      verifyInternalAuthorization(
        { actorId, rewardCreatorId: reward.creator_user_id },
        source.type,
      );
    }

    // W01-R1: reward.manage holders bypass scope validation (e.g., admin
    // authorizing internal funding for a sponsor's reward).
    const hasManage = hasPermission(actorId, 'reward.manage');
    if (!hasManage && !validateScope(actorId, reward.scope_type as ScopeType, reward.scope_id)) {
      throw new RewardError('SCOPE_DENIED', 'Actor does not have access to this reward', 403);
    }

    const fundingIntent = prepareVerifiedFundingIntent(reward, actorId, source, idempotencyKey);

    assertTransition(reward.status as RewardState, 'pending_funding');
    updateRewardStatus(rewardId, 'pending_funding');

    const amount = BigInt(reward.amount_stroops);
    const maxRecipients = BigInt(reward.max_recipients ?? 1);
    const totalExposure = Number(calculateMaxExposure(amount, maxRecipients));

    // W01-R3: Normalize and atomically claim the funding reference inside
    // the transaction. The outer checkReferenceNotReused() is a pre-check
    // optimization; this is the authoritative claim.
    const normalizedRef = fundingLedgerReference(source);
    if (normalizedRef) {
      checkReferenceInTransaction(normalizedRef);
    }

    // W01-R1 (F1 fix): For internal sources, the intended funder/beneficiary
    // is the reward creator — not the authorizing admin. The admin is audited
    // as actorUserId but financial ownership belongs to the creator.
    const funderId = fundingIntent.owner_user_id;
    getOrCreateAccount(funderId, 'funder', reward.currency_code ?? 'XLM');

    // Ledger entry 1: fund (external → funder.available)
    try {
      writeLedgerEntry({
        rewardId,
        transactionType: 'fund',
        amountStroops: totalExposure,
        sourceAccountType: source.type === 'stellar' ? 'external' : source.type === 'paystack' ? 'external' : source.type === 'platform_credit' ? 'platform' : 'external',
        sourceBucket: null,
        sourceUserId: null,
        destinationAccountType: 'funder',
        destinationBucket: 'available',
        destinationUserId: funderId,
        actorType: 'user',
        actorUserId: actorId,
        previousState: 'draft',
        newState: 'pending_funding',
        fundingSourceType: source.type,
        fundingReference: normalizedRef,
        idempotencyKey: `${idempotencyKey}_fund`,
      });
    } catch (err) {
      // W01-R3: Belt-and-suspenders — catch UNIQUE constraint violation on
      // funding_reference and convert to a controlled DUPLICATE_REFERENCE error.
      if (isFundingReferenceConstraintViolation(err)) {
        throw new RewardError(
          'DUPLICATE_REFERENCE',
          'This funding reference has already been consumed by another operation',
          409,
        );
      }
      throw err;
    }

    // Ledger entry 2: reserve (funder.available → funder.reserved)
    writeLedgerEntry({
      rewardId,
      transactionType: 'reserve',
      amountStroops: totalExposure,
      sourceAccountType: 'funder',
      sourceBucket: 'available',
      sourceUserId: funderId,
      destinationAccountType: 'funder',
      destinationBucket: 'reserved',
      destinationUserId: funderId,
      actorType: 'user',
      actorUserId: actorId,
      previousState: 'pending_funding',
      newState: 'funded',
      idempotencyKey: `${idempotencyKey}_reserve`,
    });

    consumeFundingIntent(fundingIntent, `${idempotencyKey}_fund`);

    assertTransition('pending_funding', 'funded');
    updateRewardStatus(rewardId, 'funded');
    fundedNow = true;

    return getRewardRow(rewardId)!;
  });

  const result = txn.immediate();
  if (fundedNow) notifyIfFundedByOther(result, actorId);
  return result;
}

/** UX-017: someone else funded the reward, so its creator must be told the next step (Activate) is theirs. */
function notifyIfFundedByOther(reward: RewardRow, actorId: string): void {
  if (reward.creator_user_id !== actorId) notifyRewardFunded(reward.creator_user_id, reward.description ?? 'Reward');
}

/**
 * Async version of fundReward for external funding sources (paystack).
 * Performs async provider verification, then delegates to the synchronous
 * DB transaction. Route handlers use this for external source types.
 */
export async function fundRewardAsync(
  rewardId: string,
  actorId: string,
  source: FundingSource,
  idempotencyKey: string
): Promise<RewardRow> {
  validateFundingRequest(source, idempotencyKey);
  const replay = fundingReplay(rewardId, actorId, source, idempotencyKey);
  if (replay) return replay;

  // W01-R1: Look up reward creator for internal source authorization context.
  const rewardForAuth = getRewardRow(rewardId);
  if (!rewardForAuth) {
    throw new RewardError('REWARD_NOT_FOUND', `Reward ${rewardId} not found`, 404);
  }
  // Someone who would receive this reward cannot fund it (checked first, so the refusal says why).
  assertFunderNotRecipient(rewardForAuth, actorId);
  const authContext = { actorId, rewardCreatorId: rewardForAuth.creator_user_id };

  // W01-R2: Build Paystack binding context from the reward's authoritative state.
  // This supplies trusted expected values (amount, currency, actor identity) that
  // the verifier checks against the Paystack API response. The context is only
  // used for paystack source type but is built unconditionally to keep the lookup
  // outside the conditional (the reward row is already fetched above).
  let paystackContext: PaystackBindingContext | undefined;
  if (source.type === 'paystack') {
    const totalExposure = Number(calculateMaxExposure(
      BigInt(rewardForAuth.amount_stroops),
      BigInt(rewardForAuth.max_recipients ?? 1),
    ));
    const actorEmail = lookupUserEmail(actorId);
    paystackContext = {
      rewardId,
      expectedAmountMinorUnits: totalExposure,
      expectedCurrency: rewardForAuth.currency_code ?? 'XLM',
      actorEmail,
    };
  }

  // W01: Full async verification (includes external provider calls,
  // internal source authorization, and W01-R2 Paystack binding).
  const stellarContext = source.type === 'stellar' ? stellarIntentForVerification(rewardId, actorId, source) : undefined;
  const verified = await verifyFundingSourceAsync(source, rewardId, authContext, paystackContext, stellarContext);

  // Delegate to the synchronous DB transaction (skips sync verification
  // since async verification is a superset)
  return fundRewardVerified(rewardId, actorId, source, idempotencyKey, verified);
}

/**
 * Internal: fund a reward with pre-verified funding source.
 * Skips verification (caller must have already verified).
 * NOTE: This function is intentionally NOT exported. Its only caller
 * (fundRewardAsync) has already performed full async verification.
 * Do not export or add direct callers without verification.
 */
function fundRewardVerified(
  rewardId: string,
  actorId: string,
  source: FundingSource,
  idempotencyKey: string,
  verified?: VerifiedStellarFunding,
): RewardRow {
  validateFundingRequest(source, idempotencyKey);
  const replay = fundingReplay(rewardId, actorId, source, idempotencyKey);
  if (replay) return replay;

  let fundedNow = false;
  const txn = db.transaction(() => {
    const replay = fundingReplay(rewardId, actorId, source, idempotencyKey);
    if (replay) return replay;
    const reward = getRewardForUpdate(rewardId);

    // W01-R1 (F2 fix): Recheck internal-source authorization inside the
    // transaction using the current reward state. The async verifier ran
    // before this transaction; permissions or ownership may have changed.
    if (isInternalSource(source.type)) {
      verifyInternalAuthorization(
        { actorId, rewardCreatorId: reward.creator_user_id },
        source.type,
      );
    }

    // W01-R1: reward.manage holders bypass scope validation
    const hasManage = hasPermission(actorId, 'reward.manage');
    if (!hasManage && !validateScope(actorId, reward.scope_type as ScopeType, reward.scope_id)) {
      throw new RewardError('SCOPE_DENIED', 'Actor does not have access to this reward', 403);
    }

    const fundingIntent = prepareVerifiedFundingIntent(reward, actorId, source, idempotencyKey);

    assertTransition(reward.status as RewardState, 'pending_funding');
    updateRewardStatus(rewardId, 'pending_funding');

    const amount = BigInt(reward.amount_stroops);
    const maxRecipients = BigInt(reward.max_recipients ?? 1);
    const totalExposure = Number(calculateMaxExposure(amount, maxRecipients));

    // W01-R3: Normalize and atomically claim the funding reference inside
    // the transaction (same pattern as fundReward).
    const normalizedRef = fundingLedgerReference(source);
    if (normalizedRef) {
      checkReferenceInTransaction(normalizedRef);
    }

    // W01-R1 (F1 fix): For internal sources, the intended funder/beneficiary
    // is the reward creator. The admin is audited as actorUserId.
    const funderId = fundingIntent.owner_user_id;
    getOrCreateAccount(funderId, 'funder', reward.currency_code ?? 'XLM');

    try {
    writeLedgerEntry({
      rewardId,
      transactionType: 'fund',
      amountStroops: totalExposure,
      sourceAccountType: source.type === 'stellar' ? 'external' : source.type === 'paystack' ? 'external' : source.type === 'platform_credit' ? 'platform' : 'external',
      sourceBucket: null,
      sourceUserId: null,
      destinationAccountType: 'funder',
      destinationBucket: 'available',
      destinationUserId: funderId,
      actorType: 'user',
      actorUserId: actorId,
      previousState: 'draft',
      newState: 'pending_funding',
      fundingSourceType: source.type,
      fundingReference: normalizedRef,
      idempotencyKey: `${idempotencyKey}_fund`,
    });
    } catch (err) {
      // W01-R3: Belt-and-suspenders — catch UNIQUE constraint violation on
      // funding_reference and convert to a controlled DUPLICATE_REFERENCE error.
      if (isFundingReferenceConstraintViolation(err)) {
        throw new RewardError(
          'DUPLICATE_REFERENCE',
          'This funding reference has already been consumed by another operation',
          409,
        );
      }
      throw err;
    }

    writeLedgerEntry({
      rewardId,
      transactionType: 'reserve',
      amountStroops: totalExposure,
      sourceAccountType: 'funder',
      sourceBucket: 'available',
      sourceUserId: funderId,
      destinationAccountType: 'funder',
      destinationBucket: 'reserved',
      destinationUserId: funderId,
      actorType: 'user',
      actorUserId: actorId,
      previousState: 'pending_funding',
      newState: 'funded',
      idempotencyKey: `${idempotencyKey}_reserve`,
    });

    consumeFundingIntent(fundingIntent, `${idempotencyKey}_fund`, verified);

    assertTransition('pending_funding', 'funded');
    updateRewardStatus(rewardId, 'funded');
    fundedNow = true;

    return getRewardRow(rewardId)!;
  });

  const result = txn.immediate();
  if (fundedNow) notifyIfFundedByOther(result, actorId);
  return result;
}

/**
 * Activate a funded reward: funded → active.
 * Creates audience snapshot and allocations for each member.
 */
export function activateReward(rewardId: string, actorId: string, _idempotencyKey: string): RewardRow {
  const current = getReward(rewardId);
  if (current && current.status !== 'funded') {
    // W02: Scope check before returning cached/fast-return result
    if (!hasPermission(actorId, 'reward.manage') &&
        !validateScope(actorId, current.scope_type as ScopeType, current.scope_id)) {
      throw new RewardError('REWARD_NOT_FOUND', `Reward ${rewardId} not found`, 404);
    }
    return current;
  }

  const txn = db.transaction(() => {
    const reward = getRewardForUpdate(rewardId);

    // W04: Course binding validation for course_completion rewards.
    // Runs BEFORE scope validation so that COURSE_NOT_FOUND takes priority when
    // the scope entity (e.g. cohort) was cascade-deleted together with the course.
    // Error codes are used as the message so toThrow('CODE') assertions pass.
    if (reward.reward_type === 'course_completion') {
      const config = reward.eligibility_config
        ? (JSON.parse(reward.eligibility_config) as Record<string, unknown>)
        : null;
      const configCourseId = typeof config?.requiredCourseId === 'string'
        ? config.requiredCourseId
        : null;

      let boundCourseId: string | null = null;

      if (reward.scope_type === 'sponsor_cohort') {
        const cohort = db.prepare('SELECT course_id FROM sponsor_cohorts WHERE id = ?')
          .get(reward.scope_id) as { course_id: string } | undefined;
        // Cohort deleted (likely cascade-deleted with the course) — treat as COURSE_NOT_FOUND.
        if (!cohort) throw new RewardError('COURSE_NOT_FOUND', undefined, 404);
        boundCourseId = cohort.course_id;
        // Conflict: requiredCourseId in config must match cohort's course
        if (configCourseId && configCourseId !== boundCourseId) {
          throw new RewardError('CONFLICTING_COURSE_BINDING', undefined, 400);
        }
      } else {
        // Non-cohort scopes require an explicit requiredCourseId in eligibility_config
        if (!configCourseId) {
          throw new RewardError('MISSING_COURSE_BINDING', undefined, 400);
        }
        boundCourseId = configCourseId;
      }

      // Verify the bound course still exists
      const courseExists = db.prepare('SELECT id FROM courses WHERE id = ?').get(boundCourseId);
      if (!courseExists) {
        throw new RewardError('COURSE_NOT_FOUND', undefined, 404);
      }
    }

    // Whoever activates must hold the scope (administrators with reward.manage may fund but not activate: CAP-AUTH-3).
    // The audience is resolved for THAT actor, not for the creator, who may no longer hold the scope (a class that changed teacher).
    if (!validateScope(actorId, reward.scope_type as ScopeType, reward.scope_id)) {
      throw new RewardError('SCOPE_DENIED', 'Actor does not have access to this reward', 403);
    }

    assertTransition(reward.status as RewardState, 'active');

    const members = resolveAudienceMembers(
      reward.scope_type as ScopeType,
      reward.scope_id,
      actorId
    );

    if (members.length === 0) {
      throw new RewardError('NO_AUDIENCE', 'No audience members found for this scope', 400);
    }

    // W03: Enforce allocation cap against funded capacity.
    // effectiveCap = max_recipients ?? 1 mirrors the funding formula in fundReward/fundRewardVerified.
    // A null cap reserves for 1 recipient; activating against a larger audience would
    // create monetary obligations exceeding the reservation.
    const effectiveCap = reward.max_recipients ?? 1;
    if (members.length > effectiveCap) {
      throw new RewardError(
        'AUDIENCE_EXCEEDS_CAP',
        `Audience has ${members.length} members but effective cap is ${effectiveCap}`,
        400,
      );
    }

    enforceTreasuryLearnerCap(rewardId, members, reward.amount_stroops, true);
    createAudienceSnapshot(rewardId, members);

    const insertAlloc = db.prepare(
      `INSERT OR IGNORE INTO reward_allocations (id, reward_id, student_user_id, amount_stroops, idempotency_key, status)
       VALUES (?, ?, ?, ?, ?, 'pending')`
    );
    for (const memberId of members) {
      insertAlloc.run(uuidv4(), rewardId, memberId, reward.amount_stroops, `alloc-${rewardId}-${memberId}`);
    }

    updateRewardStatus(rewardId, 'active');
    return getRewardRow(rewardId)!;
  });

  return txn.immediate();
}

/**
 * Approve an eligible reward for release: eligible_pending_approval → approved.
 */
export function approveReward(rewardId: string, actorId: string, _idempotencyKey: string): RewardRow {
  const current = getReward(rewardId);
  if (current && current.status === 'approved') {
    // W02: Scope check before returning cached/fast-return result
    if (!hasPermission(actorId, 'reward.manage') &&
        !validateScope(actorId, current.scope_type as ScopeType, current.scope_id)) {
      throw new RewardError('REWARD_NOT_FOUND', `Reward ${rewardId} not found`, 404);
    }
    return current;
  }

  const txn = db.transaction(() => {
    const reward = getRewardForUpdate(rewardId);
    if (!validateScope(actorId, reward.scope_type as ScopeType, reward.scope_id)) {
      throw new RewardError('SCOPE_DENIED', 'Actor does not have access to this reward', 403);
    }

    assertTransition(reward.status as RewardState, 'approved');
    updateRewardStatus(rewardId, 'approved');

    return getRewardRow(rewardId)!;
  });

  return txn();
}

/**
 * Cancel a reward: returns reserved funds to available.
 */
export function cancelReward(
  rewardId: string,
  actorId: string,
  reason: string,
  idempotencyKey: string
): RewardRow {
  const idem = checkTransactionIdempotency(`${idempotencyKey}_cancel`);
  if (idem.exists) {
    // W02-R1C (C2): Resolve and authorize the actual requested resource first.
    const cached = getReward(rewardId);
    if (!cached) throw new RewardError('REWARD_NOT_FOUND', `Reward ${rewardId} not found`, 404);
    if (!hasPermission(actorId, 'reward.manage') &&
        !validateScope(actorId, cached.scope_type as ScopeType, cached.scope_id)) {
      throw new RewardError('REWARD_NOT_FOUND', `Reward ${rewardId} not found`, 404);
    }
    // W02-R1: Bind replay to resource and action (generic 409, no prior-op details).
    if (idem.rewardId !== rewardId || idem.transactionType !== 'cancel') {
      throw new RewardError('IDEMPOTENCY_CONFLICT', 'Idempotency key already used for a different operation or resource', 409);
    }
    return cached;
  }

  const txn = db.transaction(() => {
    const reward = getRewardForUpdate(rewardId);
    if (!validateScope(actorId, reward.scope_type as ScopeType, reward.scope_id)) {
      throw new RewardError('SCOPE_DENIED', 'Actor does not have access to this reward', 403);
    }

    assertTransition(reward.status as RewardState, 'cancelled');

    // W01-R1: Look up actual funder (may differ from creator with independent authorizer)
    const funderId = getRewardFunderId(rewardId, reward.creator_user_id);
    const funderAccount = getAccount(funderId, 'funder', reward.currency_code ?? 'XLM');
    if (funderAccount && Number(funderAccount.reserved_stroops) > 0) {
      const totalExposure = Number(calculateMaxExposure(
        BigInt(reward.amount_stroops),
        BigInt(reward.max_recipients ?? 1)
      ));

      // W03-R1 note: this formula is only reached from states where no
      // 'release_unused' entry can exist yet (state machine forbids
      // cancelled from 'released'). If that precondition ever changes,
      // the query must also subtract 'cancel', 'expire', 'release_unused' debits.
      const released = db.prepare(
        `SELECT COALESCE(SUM(amount_stroops), 0) as total
         FROM reward_transactions WHERE reward_id = ? AND transaction_type = 'release'`
      ).get(rewardId) as { total: number };
      const remainingReserved = totalExposure - released.total;

      if (remainingReserved > 0) {
        writeLedgerEntry({
          rewardId,
          transactionType: 'cancel',
          amountStroops: remainingReserved,
          sourceAccountType: 'funder',
          sourceBucket: 'reserved',
          sourceUserId: funderId,
          destinationAccountType: 'funder',
          destinationBucket: 'available',
          destinationUserId: funderId,
          actorType: 'user',
          actorUserId: actorId,
          previousState: reward.status,
          newState: 'cancelled',
          idempotencyKey: `${idempotencyKey}_cancel`,
          reason,
        });
      }
    }

    // Capture affected students before cancelling
    const affectedStudents = db.prepare(
      `SELECT student_user_id FROM reward_allocations
       WHERE reward_id = ? AND status IN ('pending', 'eligible')`
    ).all(rewardId) as Array<{ student_user_id: string }>;

    db.prepare(
      `UPDATE reward_allocations SET status = 'cancelled'
       WHERE reward_id = ? AND status IN ('pending', 'eligible')`
    ).run(rewardId);

    updateRewardStatus(rewardId, 'cancelled');
    return { reward: getRewardRow(rewardId)!, affectedStudentIds: affectedStudents.map(s => s.student_user_id) };
  });

  const { reward: result, affectedStudentIds } = txn();

  // Best-effort notification for cancellation
  try {
    notifyRewardCancelled(result.creator_user_id, result.description ?? 'Reward', affectedStudentIds);
  } catch { /* notification failure is non-fatal */ }

  return result;
}

/**
 * Release a single allocation: moves funds from funder.reserved to recipient.available.
 */
export function releaseAllocation(
  allocationId: string,
  actorId: string,
  idempotencyKey: string,
  requestedRewardId: string
): AllocationRow {
  const idem = checkTransactionIdempotency(idempotencyKey);
  if (idem.exists) {
    // W02-R1C (C2): Resolve and authorize the actual requested allocation (and its
    // parent reward) before revealing any key association.
    const cachedAlloc = getAllocation(allocationId);
    if (!cachedAlloc) throw new RewardError('ALLOCATION_NOT_FOUND', `Allocation ${allocationId} not found`, 404);
    // W02-R2 (F2): Fail closed on missing parent — no if(parentReward &&) skip.
    const parentReward = getRewardRow(cachedAlloc.reward_id);
    if (!parentReward) throw new RewardError('ALLOCATION_NOT_FOUND', `Allocation ${allocationId} not found`, 404);
    // W02-R2 (F2): Bind to requested URL parent before revealing any binding information.
    if (cachedAlloc.reward_id !== requestedRewardId) {
      throw new RewardError('ALLOCATION_NOT_FOUND', `Allocation ${allocationId} not found`, 404);
    }
    if (!hasPermission(actorId, 'reward.manage') &&
        !validateScope(actorId, parentReward.scope_type as ScopeType, parentReward.scope_id)) {
      throw new RewardError('ALLOCATION_NOT_FOUND', `Allocation ${allocationId} not found`, 404);
    }
    // W02-R1: Bind replay to resource and action (generic 409, no prior-op details).
    if (idem.allocationId !== allocationId || idem.transactionType !== 'release') {
      throw new RewardError('IDEMPOTENCY_CONFLICT', 'Idempotency key already used for a different operation or resource', 409);
    }
    return cachedAlloc;
  }

  const txn = db.transaction(() => {
    const allocation = getAllocationForUpdate(allocationId);
    const reward = getRewardForUpdate(allocation.reward_id);

    // W02-R2 (F2): Allocation must belong to the requested URL reward.
    if (allocation.reward_id !== requestedRewardId) {
      throw new RewardError('ALLOCATION_NOT_FOUND', `Allocation ${allocationId} not found`, 404);
    }

    if (!validateScope(actorId, reward.scope_type as ScopeType, reward.scope_id)) {
      throw new RewardError('SCOPE_DENIED', 'Actor does not have access to this reward', 403);
    }

    if (allocation.status !== 'eligible') {
      throw new RewardError('INVALID_STATE_TRANSITION', `Cannot release allocation in status '${allocation.status}'`);
    }

    enforceTreasuryLearnerCap(reward.id, [allocation.student_user_id], allocation.amount_stroops, false);
    // W01-R1: Look up actual funder (may differ from creator with independent authorizer)
    const funderId = getRewardFunderId(reward.id, reward.creator_user_id);
    writeLedgerEntry({
      rewardId: reward.id,
      allocationId,
      transactionType: 'release',
      amountStroops: allocation.amount_stroops,
      sourceAccountType: 'funder',
      sourceBucket: 'reserved',
      sourceUserId: funderId,
      destinationAccountType: 'recipient',
      destinationBucket: 'available',
      destinationUserId: allocation.student_user_id,
      actorType: 'user',
      actorUserId: actorId,
      previousState: allocation.status,
      newState: 'released',
      idempotencyKey,
    });

    db.prepare(
      `UPDATE reward_allocations SET status = 'released', released_at = datetime('now') WHERE id = ?`
    ).run(allocationId);

    updateRewardAggregateStatus(reward.id);
    return getAllocationRow(allocationId)!;
  });

  const result = txn.immediate();

  // Best-effort notification — must not roll back financial state
  try {
    const amountXlm = (result.amount_stroops / 10_000_000).toFixed(7);
    const reward = getReward(result.reward_id);
    notifyRewardReleased(result.student_user_id, reward?.description ?? 'Reward', amountXlm);
  } catch { /* notification failure is non-fatal */ }

  return result;
}

/**
 * Refund a released allocation: moves funds from recipient.available back to funder.available.
 */
export function refundAllocation(
  allocationId: string,
  actorId: string,
  idempotencyKey: string,
  requestedRewardId: string
): AllocationRow | { blocked: true; attemptId: string } {
  const idem = checkTransactionIdempotency(idempotencyKey);
  if (idem.exists) {
    // W02-R1C (C2): Resolve and authorize the actual requested allocation first.
    const cachedAlloc = getAllocation(allocationId);
    if (!cachedAlloc) throw new RewardError('ALLOCATION_NOT_FOUND', `Allocation ${allocationId} not found`, 404);
    // W02-R2 (F2): Fail closed on missing parent — no if(parentReward &&) skip.
    const parentReward = getRewardRow(cachedAlloc.reward_id);
    if (!parentReward) throw new RewardError('ALLOCATION_NOT_FOUND', `Allocation ${allocationId} not found`, 404);
    // W02-R2 (F2): Bind to requested URL parent before revealing any binding information.
    if (cachedAlloc.reward_id !== requestedRewardId) {
      throw new RewardError('ALLOCATION_NOT_FOUND', `Allocation ${allocationId} not found`, 404);
    }
    if (!hasPermission(actorId, 'reward.manage') &&
        !validateScope(actorId, parentReward.scope_type as ScopeType, parentReward.scope_id)) {
      throw new RewardError('ALLOCATION_NOT_FOUND', `Allocation ${allocationId} not found`, 404);
    }
    // W02-R1: Bind replay to resource and action (generic 409, no prior-op details).
    if (idem.allocationId !== allocationId || idem.transactionType !== 'refund') {
      throw new RewardError('IDEMPOTENCY_CONFLICT', 'Idempotency key already used for a different operation or resource', 409);
    }
    return cachedAlloc;
  }

  const txn = db.transaction(() => {
    const allocation = getAllocationForUpdate(allocationId);
    const reward = getRewardForUpdate(allocation.reward_id);

    // W02-R2 (F2): Allocation must belong to the requested URL reward.
    if (allocation.reward_id !== requestedRewardId) {
      throw new RewardError('ALLOCATION_NOT_FOUND', `Allocation ${allocationId} not found`, 404);
    }

    // W02-R2C: Add reward.manage bypass to the fresh write path — consistent with the
    // replay path above and all other service operations. This allows admin reviewers
    // (who hold reward.manage via role_admin+) to retry blocked refunds as the actual
    // caller, without substituting the historical attempted_by_user_id for authority.
    if (!hasPermission(actorId, 'reward.manage') &&
        !validateScope(actorId, reward.scope_type as ScopeType, reward.scope_id)) {
      throw new RewardError('SCOPE_DENIED', 'Actor does not have access to this reward', 403);
    }

    if (allocation.status !== 'released') {
      throw new RewardError('INVALID_STATE_TRANSITION', `Cannot refund allocation in status '${allocation.status}'`);
    }

    const recipientAccount = getAccount(allocation.student_user_id, 'recipient', reward.currency_code ?? 'XLM');

    if (!recipientAccount || Number(recipientAccount.available_stroops) < allocation.amount_stroops) {
      const attemptId = uuidv4();
      db.prepare(
        `INSERT INTO reward_refund_attempts (id, reward_id, allocation_id, attempted_by_user_id,
         attempted_amount_stroops, recipient_available_stroops, status)
         VALUES (?, ?, ?, ?, ?, ?, 'blocked')`
      ).run(
        attemptId, reward.id, allocationId, actorId,
        allocation.amount_stroops,
        recipientAccount ? Number(recipientAccount.available_stroops) : 0
      );

      // Best-effort notification for blocked refund
      try {
        const amountXlm = (allocation.amount_stroops / 10_000_000).toFixed(7);
        notifyRefundBlocked(attemptId, amountXlm);
      } catch { /* notification failure is non-fatal */ }

      return { blocked: true, attemptId } as const;
    }

    // W01-R1: Look up actual funder (may differ from creator with independent authorizer)
    const funderId = getRewardFunderId(reward.id, reward.creator_user_id);
    writeLedgerEntry({
      rewardId: reward.id,
      allocationId,
      transactionType: 'refund',
      amountStroops: allocation.amount_stroops,
      sourceAccountType: 'recipient',
      sourceBucket: 'available',
      sourceUserId: allocation.student_user_id,
      destinationAccountType: 'funder',
      destinationBucket: 'available',
      destinationUserId: funderId,
      actorType: 'user',
      actorUserId: actorId,
      previousState: 'released',
      newState: 'refunded',
      idempotencyKey,
    });

    db.prepare(
      `UPDATE reward_allocations SET status = 'refunded' WHERE id = ?`
    ).run(allocationId);

    updateRewardAggregateStatus(reward.id);
    return { ...getAllocationRow(allocationId)!, _creatorUserId: reward.creator_user_id, _description: reward.description };
  });

  const result = txn();
  if ('blocked' in result && result.blocked) return result;

  // Best-effort notification for successful refund
  try {
    const amountXlm = (result.amount_stroops / 10_000_000).toFixed(7);
    notifyRewardRefunded(result.student_user_id, result._creatorUserId, amountXlm, result._description ?? 'Reward');
  } catch { /* notification failure is non-fatal */ }

  // Strip internal fields before returning
  const { _creatorUserId, _description, ...cleanResult } = result;
  return cleanResult;
}

/**
 * Expire an active reward: returns reserved funds to funder.available (system actor).
 * Cancels all pending/eligible allocations. Idempotent.
 */
export function expireReward(
  rewardId: string,
  idempotencyKey: string,
  metadata?: Record<string, unknown>,
): RewardRow {
  const idem = checkTransactionIdempotency(`${idempotencyKey}_expire`);
  if (idem.exists) {
    // W02-R1C (C2): Resolve resource first (system actor — no scope check, but resource
    // must exist before revealing key association, consistent with other paths).
    const cached = getReward(rewardId);
    if (!cached) throw new RewardError('REWARD_NOT_FOUND', `Reward ${rewardId} not found`, 404);
    // W02-R1: Bind replay to resource and action.
    if (idem.rewardId !== rewardId || idem.transactionType !== 'expire') {
      throw new RewardError('IDEMPOTENCY_CONFLICT', 'Idempotency key already used for a different operation or resource', 409);
    }
    return cached;
  }

  const txn = db.transaction(() => {
    const reward = getRewardForUpdate(rewardId);

    assertTransition(reward.status as RewardState, 'expired');

    // W01-R1: Look up actual funder (may differ from creator with independent authorizer)
    const funderId = getRewardFunderId(rewardId, reward.creator_user_id);
    const funderAccount = getAccount(funderId, 'funder', reward.currency_code ?? 'XLM');
    if (funderAccount && Number(funderAccount.reserved_stroops) > 0) {
      const totalExposure = Number(calculateMaxExposure(
        BigInt(reward.amount_stroops),
        BigInt(reward.max_recipients ?? 1)
      ));

      // W03-R1 note: this formula is only reached from states where no
      // 'release_unused' entry can exist yet (state machine forbids
      // expired from 'released'). If that precondition ever changes,
      // the query must also subtract 'cancel', 'expire', 'release_unused' debits.
      const released = db.prepare(
        `SELECT COALESCE(SUM(amount_stroops), 0) as total
         FROM reward_transactions WHERE reward_id = ? AND transaction_type = 'release'`
      ).get(rewardId) as { total: number };
      const remainingReserved = totalExposure - released.total;

      if (remainingReserved > 0) {
        writeLedgerEntry({
          rewardId,
          transactionType: 'expire',
          amountStroops: remainingReserved,
          sourceAccountType: 'funder',
          sourceBucket: 'reserved',
          sourceUserId: funderId,
          destinationAccountType: 'funder',
          destinationBucket: 'available',
          destinationUserId: funderId,
          actorType: 'system',
          actorUserId: null,
          previousState: reward.status,
          newState: 'expired',
          idempotencyKey: `${idempotencyKey}_expire`,
          reason: 'Reward expired',
          metadata: metadata ? JSON.stringify(metadata) : null,
        });
      }
    }

    db.prepare(
      `UPDATE reward_allocations SET status = 'cancelled'
       WHERE reward_id = ? AND status IN ('pending', 'eligible')`
    ).run(rewardId);

    updateRewardStatus(rewardId, 'expired');
    return getRewardRow(rewardId)!;
  });

  const result = txn();

  // Best-effort notification for expiry
  try {
    notifyRewardExpired(result.creator_user_id, result.description ?? 'Reward');
  } catch { /* notification failure is non-fatal */ }

  return result;
}

/**
 * UX-018: an independent authorizer sends a draft back to its creator with a reason. A draft holds no funds,
 * so nothing moves; the reward ends as cancelled and the creator is notified.
 * Refused while a funding intent is still open, so a late Stellar payment cannot land on a cancelled reward.
 */
export function declineDraftReward(rewardId: string, actorId: string, reason: string): RewardRow {
  const result = db.transaction(() => {
    const reward = getRewardRow(rewardId);
    if (!reward) throw new RewardError('REWARD_NOT_FOUND', 'Reward not found', 404);
    if (reward.creator_user_id === actorId) {
      throw new RewardError('CONFLICT_OF_INTEREST', 'You cannot decline a reward you created. Another administrator must review it.', 403);
    }
    // Not via assertTransition: adding draft → cancelled to the shared map would let cancelReward run its
    // reserved-funds release on a draft that never reserved anything. Here nothing moves.
    if (reward.status !== 'draft') throw new RewardError('INVALID_STATE_TRANSITION', 'This reward is no longer awaiting funding.', 409);
    const open = (db.prepare("SELECT expires_at FROM reward_funding_intents WHERE reward_id = ? AND status = 'pending'").all(rewardId) as Array<{ expires_at: string }>)
      .some(i => Date.parse(i.expires_at.includes('T') ? i.expires_at : `${i.expires_at.replace(' ', 'T')}Z`) > Date.now());
    if (open) {
      throw new RewardError('FUNDING_IN_PROGRESS', 'A funding payment for this reward is still open. Try again once it is finished or has expired.', 409);
    }
    db.prepare(`UPDATE rewards SET status = 'cancelled', cancelled_at = datetime('now'), updated_at = datetime('now'),
      decline_reason = ?, declined_by_user_id = ? WHERE id = ? AND status = 'draft'`).run(reason, actorId, rewardId);
    return getRewardRow(rewardId)!;
  }).immediate();
  notifyRewardDeclined(result.creator_user_id, result.description ?? 'Reward', reason);
  return result;
}

/**
 * Get a reward by ID.
 */
export function getReward(rewardId: string): RewardRow | null {
  return getRewardRow(rewardId);
}

/**
 * List rewards for a scope.
 */
export function listRewards(
  scopeType: ScopeType,
  scopeId: string,
  actorId: string,
  filters?: RewardFilters
): RewardRow[] {
  if (!validateScope(actorId, scopeType, scopeId)) {
    throw new RewardError('SCOPE_DENIED', 'Actor does not have access to this scope', 403);
  }

  let sql = `SELECT * FROM rewards WHERE scope_type = ? AND scope_id = ?`;
  const params: unknown[] = [scopeType, scopeId];

  if (filters?.status) {
    sql += ` AND status = ?`;
    params.push(filters.status);
  }

  sql += ` ORDER BY created_at DESC`;

  if (filters?.limit) {
    sql += ` LIMIT ?`;
    params.push(filters.limit);
  }
  if (filters?.offset) {
    sql += ` OFFSET ?`;
    params.push(filters.offset);
  }

  return db.prepare(sql).all(...params) as RewardRow[];
}

/**
 * Get allocations for a reward, with each learner's name (UX-001: confirmations say who is paid).
 */
export function getRewardAllocations(rewardId: string): Array<AllocationRow & { student_name: string | null }> {
  return db.prepare(
    `SELECT ra.*, u.name AS student_name
       FROM reward_allocations ra LEFT JOIN users u ON u.id = ra.student_user_id
      WHERE ra.reward_id = ? ORDER BY ra.created_at ASC`
  ).all(rewardId) as Array<AllocationRow & { student_name: string | null }>;
}

/**
 * Get transactions for a reward.
 */
export function getRewardTransactions(rewardId: string): unknown[] {
  return db.prepare(
    `SELECT * FROM reward_transactions WHERE reward_id = ? ORDER BY created_at ASC`
  ).all(rewardId);
}

// ──── Internal Helpers ────

/** Internal funding sources where the funder is the reward creator, not the actor. */
function isInternalSource(sourceType: FundingSourceType): boolean {
  return sourceType === 'admin_grant' || sourceType === 'platform_credit';
}

function getRewardRow(rewardId: string): RewardRow | null {
  return (db.prepare('SELECT * FROM rewards WHERE id = ?').get(rewardId) as RewardRow | undefined) ?? null;
}

function getRewardForUpdate(rewardId: string): RewardRow {
  const reward = getRewardRow(rewardId);
  if (!reward) {
    throw new RewardError('REWARD_NOT_FOUND', `Reward ${rewardId} not found`, 404);
  }
  return reward;
}

function getAllocationRow(allocationId: string): AllocationRow | null {
  return (db.prepare('SELECT * FROM reward_allocations WHERE id = ?').get(allocationId) as AllocationRow | undefined) ?? null;
}

function getAllocation(allocationId: string): AllocationRow | null {
  return getAllocationRow(allocationId);
}

function getAllocationForUpdate(allocationId: string): AllocationRow {
  const alloc = getAllocationRow(allocationId);
  if (!alloc) {
    throw new RewardError('ALLOCATION_NOT_FOUND', `Allocation ${allocationId} not found`, 404);
  }
  return alloc;
}

/**
 * W01-R1: Look up who actually funded a reward from the ledger.
 * With independent authorizer support, the funder may differ from the creator.
 * Falls back to creator_user_id for rewards funded before this change.
 */
function getRewardFunderId(rewardId: string, creatorUserId: string): string {
  const fundEntry = db.prepare(
    `SELECT destination_user_id FROM reward_transactions
     WHERE reward_id = ? AND transaction_type = 'fund'
     ORDER BY created_at ASC LIMIT 1`
  ).get(rewardId) as { destination_user_id: string } | undefined;
  return fundEntry?.destination_user_id ?? creatorUserId;
}

/**
 * W01-R2: Look up a user's email address for Paystack ownership binding.
 * Returns empty string if user not found or has no email (verification
 * will fail with FUNDING_OWNERSHIP_MISMATCH, which is correct).
 */
function lookupUserEmail(userId: string): string {
  const row = db.prepare('SELECT email FROM users WHERE id = ?').get(userId) as { email: string } | undefined;
  return row?.email ?? '';
}

// The rewards row has one timestamp per milestone state. Record the first time the reward reaches each one.
const REWARD_STATE_TIMESTAMP: Partial<Record<RewardState, string>> = {
  funded: 'funded_at', active: 'activated_at', eligible_pending_approval: 'eligible_at', eligible_auto_release: 'eligible_at',
  approved: 'approved_at',
  released: 'released_at', cancelled: 'cancelled_at', refunded: 'refunded_at',
};

function updateRewardStatus(rewardId: string, status: RewardState): void {
  const column = REWARD_STATE_TIMESTAMP[status];
  if (column) {
    db.prepare(`UPDATE rewards SET status = ?, ${column} = COALESCE(${column}, datetime('now')), updated_at = datetime('now') WHERE id = ?`)
      .run(status, rewardId);
  } else {
    db.prepare(`UPDATE rewards SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(status, rewardId);
  }
}

function updateRewardAggregateStatus(rewardId: string): void {
  const allocations = db.prepare(
    `SELECT status FROM reward_allocations WHERE reward_id = ?`
  ).all(rewardId) as Array<{ status: AllocationState }>;

  const reward = getRewardRow(rewardId);
  if (!reward) return;

  const aggregateStatus = deriveAggregateStatus(allocations);
  if (!aggregateStatus) return;

  const currentStatus = reward.status as RewardState;
  if (!validateTransition(currentStatus, aggregateStatus)) return;

  updateRewardStatus(rewardId, aggregateStatus);

  // W03-R1: When all allocations resolve and the reward reaches 'released',
  // return any unused reservation (capacity reserved for below-cap slots) to
  // the funder's available bucket. This fires exactly once — inside the same
  // transaction as the status transition — keyed on the reward ID.
  if (aggregateStatus === 'released') {
    reconcileUnusedReservation(rewardId, reward, currentStatus);
  }
}

/**
 * W03-R1: Return any remaining reserved balance for this reward to the funder's
 * available bucket when the reward reaches 'released' state.
 *
 * Computes the outstanding reservation from reward-specific ledger history — not
 * from the cap formula — to remain correct regardless of any prior partial returns
 * and independent of another reward's account balance.
 *
 * Must be called inside an active db.transaction() (the caller's outer transaction).
 */
function reconcileUnusedReservation(
  rewardId: string,
  reward: RewardRow,
  previousStatus: RewardState,
): void {
  // Sum all 'reserve' credits for this reward (the total that was reserved at funding).
  const { total: totalReserved } = db.prepare(
    `SELECT COALESCE(SUM(amount_stroops), 0) as total
     FROM reward_transactions WHERE reward_id = ? AND transaction_type = 'reserve'`
  ).get(rewardId) as { total: number };

  // Sum all reservation debits: releases, cancels, expires, and any prior release_unused.
  const { total: totalDebited } = db.prepare(
    `SELECT COALESCE(SUM(amount_stroops), 0) as total
     FROM reward_transactions
     WHERE reward_id = ? AND transaction_type IN ('release', 'cancel', 'expire', 'release_unused')`
  ).get(rewardId) as { total: number };

  const remainingReserved = totalReserved - totalDebited;
  if (remainingReserved <= 0) return;

  // W01-R1: use the actual funder from the ledger (may differ from creator with independent authorizer).
  const funderId = getRewardFunderId(rewardId, reward.creator_user_id);

  writeLedgerEntry({
    rewardId,
    transactionType: 'release_unused',
    amountStroops: remainingReserved,
    sourceAccountType: 'funder',
    sourceBucket: 'reserved',
    sourceUserId: funderId,
    destinationAccountType: 'funder',
    destinationBucket: 'available',
    destinationUserId: funderId,
    actorType: 'system',
    actorUserId: null,
    previousState: previousStatus,
    newState: 'released',
    idempotencyKey: `release-unused-${rewardId}`,
    reason: 'Unused reservation returned on below-cap completion',
  });
}
