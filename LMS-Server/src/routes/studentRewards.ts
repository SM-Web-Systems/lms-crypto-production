/**
 * GET /api/v1/students/me/rewards
 *
 * Returns the authenticated student's received reward allocations.
 * Privacy: no funder data (no creator_user_id, no sponsor/employer names).
 * Only shows allocations with status 'released' or 'refunded'.
 */

import { Router, Response, NextFunction } from 'express';
import { authenticate } from '../middleware/auth.js';
import type { AuthRequest } from '../types/index.js';
import { query } from '../config/database.js';
import { RewardError } from '../services/rewards/rewardErrors.js';
import { cancelFailedClaim, claimableStroops, createRewardClaim, listRewardClaims, verifyRewardClaim, walletCoolingOffUntil } from '../services/rewards/rewardClaimService.js';
import { payoutConfiguration, payoutStatus, payRewardClaim, perClaimCapStroops, resolveStalePayouts } from '../services/rewards/rewardPayoutService.js';
import logger from '../utils/logger.js';

const router = Router();

/**
 * @openapi
 * /students/me/rewards:
 *   get:
 *     tags: [Students]
 *     summary: Get own received rewards (privacy-safe)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: List of received reward allocations }
 */
router.get('/students/me/rewards', authenticate, (req: AuthRequest, res: Response): void => {
  const userId = req.user!.userId;

  const allocations = query<{
    allocation_id: string;
    reward_type: string;
    amount_stroops: number;
    currency_code: string;
    status: string;
    released_at: string | null;
    created_at: string;
  }>(
    `SELECT
       ra.id AS allocation_id,
       r.reward_type,
       ra.amount_stroops,
       ra.currency_code,
       ra.status,
       ra.released_at,
       ra.created_at
     FROM reward_allocations ra
     JOIN rewards r ON r.id = ra.reward_id
     WHERE ra.student_user_id = ?
       AND ra.status IN ('released', 'refunded')
     ORDER BY COALESCE(ra.released_at, ra.created_at) DESC`,
    [userId],
  );

  const data = allocations.map((a) => ({
    allocationId: a.allocation_id,
    rewardType: a.reward_type,
    amountStroops: a.amount_stroops,
    currencyCode: a.currency_code,
    status: a.status,
    releasedAt: a.released_at,
    createdAt: a.created_at,
  }));

  res.json({ success: true, data });
});

const errorBody = (err: RewardError) => ({ success: false, error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });

const claimHandler = (work: (req: AuthRequest) => unknown) => (req: AuthRequest, res: Response): void => {
  res.setHeader('Cache-Control', 'no-store');
  try { res.json({ success: true, data: work(req) }); }
  catch (err) {
    if (err instanceof RewardError) { res.status(err.statusCode).json(errorBody(err)); return; }
    throw err;
  }
};

/** Claimable released balance (not yet committed to a verified claim), and the most one claim may be (null: no limit). */
router.get('/students/me/reward-claims/balance', authenticate, claimHandler(req => {
  const cap = perClaimCapStroops();
  const coolingOff = walletCoolingOffUntil(req.user!.userId);
  return {
    claimableStroops: String(claimableStroops(req.user!.userId)),
    maxClaimStroops: cap === null ? null : String(cap),
    // Set while the learner's new wallet is in its cooling-off period, so the app can hold the claim button until then.
    walletReadyAt: coolingOff === null ? null : new Date(coolingOff).toISOString(),
  };
}));
/** Start a claim: returns a one-time challenge for the learner's wallet to sign. Nothing is paid. */
router.post('/students/me/reward-claims', authenticate, claimHandler(req => createRewardClaim(req.user!.userId, req.body?.amountStroops)));
/** My claims to my wallet, with whether each one was actually paid. */
router.get('/students/me/reward-claims', authenticate, async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  // A payout left unresolved past its time bound is settled first (read-only check on the network), so it is never shown as
  // "Sending" for good. If the network cannot be reached the list is still shown, with the last known state.
  try { await resolveStalePayouts(Date.now(), req.user!.userId); }
  catch (err) { logger.warn({ module: 'reward-claims', err }, 'Could not check unresolved payouts before listing claims'); }
  try { claimHandler(r => listRewardClaims(r.user!.userId))(req, res); } catch (err) { next(err); }
});


/**
 * What the learner is told when a verified claim's payout was not sent. A RewardError is a refusal by a rule (the per-claim or
 * daily cap, the reward pool budget, payouts switched off): it is logged with the claim id and code so the team can see it, and
 * reported as 'refused' with the reason, never as paid. Anything else is an unexpected failure and is reported as 'pending'.
 */
export function payoutNotSent(claimId: string, err: unknown, route: 'verify' | 'payout') {
  if (err instanceof RewardError) {
    logger.warn({ module: 'reward-claims', claimId, code: err.code, route }, 'Reward claim payout refused');
    return { status: 'refused' as const, code: err.code, message: err.message };
  }
  logger.error({ module: 'reward-claims', err, claimId, route }, 'reward claim payout failed');
  return { status: 'pending' as const, code: 'PAYOUT_UNAVAILABLE', message: PAYOUT_UNAVAILABLE_MESSAGE };
}
const PAYOUT_UNAVAILABLE_MESSAGE = 'The payout could not be sent. Your claim is saved; try again shortly.';

/**
 * Verify the wallet's ed25519 signature over the exact challenge text. When payouts are enabled, the verified claim is paid
 * straight away; a payout problem never undoes the verification, and the learner can retry it. A refused payout comes back as
 * payout { status: 'refused', code, message } so no screen can show it as paid.
 */
router.post('/students/me/reward-claims/:id/verify', authenticate, async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  res.setHeader('Cache-Control', 'no-store');
  const userId = req.user!.userId;
  try {
    const verified = verifyRewardClaim(userId, req.params.id, req.body?.message, req.body?.signature);
    let payout: unknown = null;
    try {
      if (payoutConfiguration()) payout = await payRewardClaim(userId, verified.claimId);
    } catch (err) {
      payout = payoutNotSent(verified.claimId, err, 'verify');
    }
    res.json({ success: true, data: { ...verified, payout } });
  } catch (err) {
    if (err instanceof RewardError) { res.status(err.statusCode).json(errorBody(err)); return; }
    next(err);
  }
});

/** Pay a verified claim (or retry its payout). Returns the payout's state; never pays twice. */
router.post('/students/me/reward-claims/:id/payout', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  res.setHeader('Cache-Control', 'no-store');
  try { res.json({ success: true, data: await payRewardClaim(req.user!.userId, req.params.id) }); }
  catch (err) {
    const notSent = payoutNotSent(req.params.id, err, 'payout');
    if (err instanceof RewardError) { res.status(err.statusCode).json(errorBody(err)); return; }
    res.status(502).json({ success: false, error: { code: notSent.code, message: notSent.message } });
  }
});

/** Release a verified claim whose payout failed for good, so the balance is claimable again. */
router.post('/students/me/reward-claims/:id/cancel', authenticate, claimHandler(req => cancelFailedClaim(req.user!.userId, req.params.id)));

/** Payout state for one of my claims. */
router.get('/students/me/reward-claims/:id/payout', authenticate,
  claimHandler(req => payoutStatus(req.user!.userId, req.params.id) ?? { claimId: req.params.id, status: 'none' }));

export default router;
