import { registerRewardFundingRoutes } from './rewardFunding.js';
/**
 * employer.ts — Phase B: Employer-scoped endpoints.
 *
 * Team management via user_groups (group_type = 'team') and billing.
 */

import { Router, type Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { authenticate } from '../middleware/auth.js';
import { requireWorkspace } from '../middleware/workspace.js';
import { requirePermission } from '../middleware/rbac.js';
import type { AuthRequest } from '../types/index.js';
import { ErrorCodes } from '../types/index.js';
import { execute, query, queryOne } from '../config/database.js';
import {
  createReward,
  fundRewardAsync,
  activateReward,
  approveReward,
  cancelReward,
  releaseAllocation,
  refundAllocation,
  getReward,
  listRewards,
  getRewardAllocations,
  getRewardTransactions,
} from '../services/rewards/rewardService.js';
import { RewardError } from '../services/rewards/rewardErrors.js';
import { validateScope } from '../services/rewards/rewardScopeService.js';
import type { ScopeType } from '../services/rewards/rewardTypes.js';
import { inviteLearner, listClassInvitations, cancelClassInvitation, ownsClassGroup } from '../services/classInvitationService.js';
import { deliverInvitationEmail, listEmailInvitations, cancelEmailInvitation } from '../services/emailInvitationService.js';

const router = Router();
// Only employer accounts (and admins) may use the /employer API, whatever permissions another role shares with it.
router.use('/employer', authenticate, requireWorkspace('employer'));
registerRewardFundingRoutes(router, '/employer');

// GET /employer/dashboard — team stats
router.get(
  '/employer/dashboard',
  authenticate,
  requirePermission('cohort.view_own'),
  (req: AuthRequest, res: Response): void => {
    const userId = req.user!.userId;

    const teams = query<{
      id: string;
      name: string;
      member_count: number;
    }>(
      `SELECT ug.id, ug.name,
              (SELECT COUNT(*) FROM user_group_members ugm WHERE ugm.group_id = ug.id) AS member_count
       FROM user_groups ug
       WHERE ug.owner_user_id = ? AND ug.group_type = 'team'`,
      [userId],
    );

    const totalTeams = teams.length;
    // Same double count as F30: someone in two of this employer's teams is one member.
    const totalMembers = queryOne<{ n: number }>(
      `SELECT COUNT(DISTINCT ugm.user_id) AS n FROM user_group_members ugm
       JOIN user_groups ug ON ug.id = ugm.group_id
       WHERE ug.owner_user_id = ? AND ug.group_type = 'team' AND ugm.user_id <> ?`,
      [userId, userId],
    )?.n ?? 0;

    res.json({
      success: true,
      data: {
        totalTeams,
        totalMembers,
        teams,
      },
    });
  },
);

// GET /employer/teams — list own teams
router.get(
  '/employer/teams',
  authenticate,
  requirePermission('group.manage'),
  (req: AuthRequest, res: Response): void => {
    const userId = req.user!.userId;

    const teams = query<{
      id: string;
      name: string;
      group_type: string;
      created_at: string;
      member_count: number;
    }>(
      `SELECT ug.id, ug.name, ug.group_type, ug.created_at,
              (SELECT COUNT(*) FROM user_group_members ugm WHERE ugm.group_id = ug.id) AS member_count
       FROM user_groups ug
       WHERE ug.owner_user_id = ? AND ug.group_type = 'team'
       ORDER BY ug.created_at DESC`,
      [userId],
    );

    res.json({
      success: true,
      data: { teams, total: teams.length },
    });
  },
);

// POST /employer/teams — create team
router.post(
  '/employer/teams',
  authenticate,
  requirePermission('group.create'),
  (req: AuthRequest, res: Response): void => {
    const { name } = req.body;

    if (!name || typeof name !== 'string' || name.trim().length === 0) {
      res.status(400).json({
        success: false,
        error: { code: ErrorCodes.VALIDATION_ERROR, message: 'name is required' },
      });
      return;
    }

    const id = uuidv4();
    execute(
      `INSERT INTO user_groups (id, name, group_type, owner_user_id)
       VALUES (?, ?, 'team', ?)`,
      [id, name.trim(), req.user!.userId],
    );

    res.status(201).json({
      success: true,
      data: { id, name: name.trim(), group_type: 'team', owner_user_id: req.user!.userId },
    });
  },
);

// PUT /employer/teams/:id — rename own team
router.put(
  '/employer/teams/:id',
  authenticate,
  requirePermission('group.manage'),
  (req: AuthRequest, res: Response): void => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 120) {
      res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'Team name is required (up to 120 characters)' } });
      return;
    }
    const team = queryOne<{ owner_user_id: string }>(
      `SELECT owner_user_id FROM user_groups WHERE id = ? AND group_type = 'team'`,
      [req.params.id],
    );
    if (!team) {
      res.status(404).json({ success: false, error: { code: ErrorCodes.NOT_FOUND, message: 'Team not found' } });
      return;
    }
    if (team.owner_user_id !== req.user!.userId) {
      res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'Not your team' } });
      return;
    }
    execute('UPDATE user_groups SET name = ? WHERE id = ?', [name, req.params.id]);
    res.json({ success: true, data: { id: req.params.id, name } });
  },
);

// DELETE /employer/teams/:id — delete own team
router.delete(
  '/employer/teams/:id',
  authenticate,
  requirePermission('group.manage'),
  (req: AuthRequest, res: Response): void => {
    const team = queryOne<{ id: string; owner_user_id: string }>(
      `SELECT id, owner_user_id FROM user_groups WHERE id = ? AND group_type = 'team'`,
      [req.params.id],
    );

    if (!team) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Team not found' },
      });
      return;
    }

    if (team.owner_user_id !== req.user!.userId) {
      res.status(403).json({
        success: false,
        error: { code: ErrorCodes.FORBIDDEN, message: 'Not your team' },
      });
      return;
    }

    execute('DELETE FROM user_groups WHERE id = ?', [req.params.id]);
    res.json({ success: true, data: { deleted: true } });
  },
);

// POST /employer/teams/:id/invite — invite a learner by email. The learner joins the team only after accepting.
// The answer never says whether the email belongs to an account, so the endpoint can't be used to find users.
router.post(
  '/employer/teams/:id/invite',
  authenticate,
  requirePermission('group.manage'),
  (req: AuthRequest, res: Response): void => {
    const userId = req.user!.userId;
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    if (!email || email.length > 254 || !email.includes('@')) {
      res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'A learner email is required' } });
      return;
    }
    if (!ownsClassGroup(req.params.id, userId, 'team')) {
      res.status(404).json({ success: false, error: { code: ErrorCodes.NOT_FOUND, message: 'Team not found' } });
      return;
    }
    const outcome = inviteLearner(req.params.id, userId, email, 'team');
    deliverInvitationEmail({ kind: 'team', targetId: req.params.id, inviterId: userId, email }, outcome);
    res.status(202).json({ success: true, message: 'If a learner account exists for that email, an invitation has been sent. They join the team when they accept it. A new address gets a sign-up link.' });
  },
);

// GET /employer/teams/:id/invitations — invitations sent for this team
router.get(
  '/employer/teams/:id/invitations',
  authenticate,
  requirePermission('group.manage'),
  (req: AuthRequest, res: Response): void => {
    const userId = req.user!.userId;
    const invitations = listClassInvitations(req.params.id, userId, 'team');
    if (!invitations) { res.status(404).json({ success: false, error: { code: ErrorCodes.NOT_FOUND, message: 'Team not found' } }); return; }
    res.json({ success: true, data: { invitations, emailed: listEmailInvitations('team', req.params.id, userId) } });
  },
);

// DELETE /employer/teams/:id/invitations/:invitationId — withdraw a pending invitation
router.delete(
  '/employer/teams/:id/invitations/:invitationId',
  authenticate,
  requirePermission('group.manage'),
  (req: AuthRequest, res: Response): void => {
    const userId = req.user!.userId;
    const { id, invitationId } = req.params;
    if (!cancelClassInvitation(id, userId, invitationId, 'team')
      && !(ownsClassGroup(id, userId, 'team') && cancelEmailInvitation('team', id, userId, invitationId))) {
      res.status(404).json({ success: false, error: { code: ErrorCodes.NOT_FOUND, message: 'Invitation not found' } });
      return;
    }
    res.json({ success: true });
  },
);

// GET /employer/teams/:id/members — team members
router.get(
  '/employer/teams/:id/members',
  authenticate,
  requirePermission('group.manage'),
  (req: AuthRequest, res: Response): void => {
    if (!ownsClassGroup(req.params.id, req.user!.userId, 'team')) {
      res.status(404).json({ success: false, error: { code: ErrorCodes.NOT_FOUND, message: 'Team not found' } });
      return;
    }
    const members = query<{ id: string; name: string; email: string }>(
      'SELECT u.id, u.name, u.email FROM users u JOIN user_group_members m ON m.user_id = u.id WHERE m.group_id = ? ORDER BY u.name',
      [req.params.id],
    );
    res.json({ success: true, data: { members } });
  },
);

// DELETE /employer/teams/:id/members/:userId — remove member
router.delete(
  '/employer/teams/:id/members/:userId',
  authenticate,
  requirePermission('group.manage'),
  (req: AuthRequest, res: Response): void => {
    const team = queryOne<{ id: string; owner_user_id: string }>(
      `SELECT id, owner_user_id FROM user_groups WHERE id = ? AND group_type = 'team'`,
      [req.params.id],
    );

    if (!team) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Team not found' },
      });
      return;
    }

    if (team.owner_user_id !== req.user!.userId) {
      res.status(403).json({
        success: false,
        error: { code: ErrorCodes.FORBIDDEN, message: 'Not your team' },
      });
      return;
    }

    const changes = execute(
      'DELETE FROM user_group_members WHERE group_id = ? AND user_id = ?',
      [req.params.id, req.params.userId],
    );

    if (changes === 0) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Member not found in team' },
      });
      return;
    }

    res.json({ success: true, data: { removed: true } });
  },
);

// GET /employer/billing — own payment history
router.get(
  '/employer/billing',
  authenticate,
  requirePermission('billing.view_own'),
  (req: AuthRequest, res: Response): void => {
    const userId = req.user!.userId;

    const payments = query<{
      id: string;
      course_id: string;
      amount_cents: number;
      currency: string;
      payment_method: string;
      status: string;
      created_at: string;
    }>(
      `SELECT id, course_id, amount_cents, currency, payment_method, status, created_at
       FROM payments
       WHERE user_id = ?
       ORDER BY created_at DESC`,
      [userId],
    );

    res.json({
      success: true,
      data: { payments, total: payments.length },
    });
  },
);

// ──── Reward Routes ────

function handleRewardError(err: unknown, res: Response): void {
  if (err instanceof RewardError) {
    res.status(err.statusCode).json({ success: false, error: { code: err.code, message: err.message } });
  } else {
    throw err;
  }
}

// POST /employer/rewards — create draft reward
router.post(
  '/employer/rewards',
  authenticate,
  requirePermission('reward.create'),
  (req: AuthRequest, res: Response): void => {
    try {
      const reward = createReward(req.user!.userId, {
        scopeType: 'employer_team',
        scopeId: req.body.scopeId,
        rewardType: req.body.rewardType,
        amountStroops: String(req.body.amountStroops),
        maxRecipients: req.body.maxRecipients,
        autoRelease: req.body.autoRelease,
        description: req.body.description,
        eligibilityConfig: req.body.eligibilityConfig,
        expiresAt: req.body.expiresAt,
        idempotencyKey: req.body.idempotencyKey,
      });
      res.status(201).json({ success: true, data: reward });
    } catch (err) {
      handleRewardError(err, res);
    }
  },
);

// POST /employer/rewards/:id/fund
router.post(
  '/employer/rewards/:id/fund',
  authenticate,
  requirePermission('reward.fund'),
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const reward = await fundRewardAsync(
        req.params.id,
        req.user!.userId,
        { type: req.body.sourceType, reference: req.body.reference, intentId: req.body.intentId },
        req.body.idempotencyKey,
      );
      res.json({ success: true, data: reward });
    } catch (err) {
      handleRewardError(err, res);
    }
  },
);

// POST /employer/rewards/:id/activate
router.post(
  '/employer/rewards/:id/activate',
  authenticate,
  requirePermission('reward.activate'),
  (req: AuthRequest, res: Response): void => {
    try {
      const reward = activateReward(req.params.id, req.user!.userId, req.body.idempotencyKey);
      res.json({ success: true, data: reward });
    } catch (err) {
      handleRewardError(err, res);
    }
  },
);

// POST /employer/rewards/:id/cancel
router.post(
  '/employer/rewards/:id/cancel',
  authenticate,
  requirePermission('reward.cancel'),
  (req: AuthRequest, res: Response): void => {
    try {
      const reward = cancelReward(
        req.params.id,
        req.user!.userId,
        req.body.reason ?? '',
        req.body.idempotencyKey,
      );
      res.json({ success: true, data: reward });
    } catch (err) {
      handleRewardError(err, res);
    }
  },
);

// POST /employer/rewards/:id/approve
router.post(
  '/employer/rewards/:id/approve',
  authenticate,
  requirePermission('reward.approve'),
  (req: AuthRequest, res: Response): void => {
    try {
      const reward = approveReward(req.params.id, req.user!.userId, req.body.idempotencyKey);
      res.json({ success: true, data: reward });
    } catch (err) {
      handleRewardError(err, res);
    }
  },
);

// POST /employer/rewards/:id/allocations/:allocId/release
router.post(
  '/employer/rewards/:id/allocations/:allocId/release',
  authenticate,
  requirePermission('reward.release'),
  (req: AuthRequest, res: Response): void => {
    try {
      // W02-R2 (F2): Pass URL reward :id so service can verify allocation.reward_id matches.
      const allocation = releaseAllocation(req.params.allocId, req.user!.userId, req.body.idempotencyKey, req.params.id);
      res.json({ success: true, data: allocation });
    } catch (err) {
      handleRewardError(err, res);
    }
  },
);

// POST /employer/rewards/:id/allocations/:allocId/refund
router.post(
  '/employer/rewards/:id/allocations/:allocId/refund',
  authenticate,
  requirePermission('reward.refund'),
  (req: AuthRequest, res: Response): void => {
    try {
      // W02-R2 (F2): Pass URL reward :id so service can verify allocation.reward_id matches.
      const result = refundAllocation(req.params.allocId, req.user!.userId, req.body.idempotencyKey, req.params.id);
      if ('blocked' in result) {
        res.status(409).json({ success: false, data: result });
        return;
      }
      res.json({ success: true, data: result });
    } catch (err) {
      handleRewardError(err, res);
    }
  },
);

// GET /employer/rewards — list rewards for a team
router.get(
  '/employer/rewards',
  authenticate,
  requirePermission('reward.view_assigned'),
  (req: AuthRequest, res: Response): void => {
    try {
      const scopeId = req.query.scopeId as string;
      if (!scopeId) {
        res.status(400).json({ success: false, error: { message: 'scopeId required' } });
        return;
      }
      const rewards = listRewards('employer_team', scopeId, req.user!.userId);
      res.json({ success: true, data: rewards });
    } catch (err) {
      handleRewardError(err, res);
    }
  },
);

// GET /employer/rewards/:id
router.get(
  '/employer/rewards/:id',
  authenticate,
  requirePermission('reward.view_assigned'),
  (req: AuthRequest, res: Response): void => {
    const reward = getReward(req.params.id);
    if (!reward) {
      res.status(404).json({ success: false, error: { message: 'Reward not found' } });
      return;
    }
    // W02: Scope validation — admin bypass, otherwise verify ownership. 404 contract.
    if (!req._permissions!.has('reward.manage')) {
      if (!validateScope(req.user!.userId, reward.scope_type as ScopeType, reward.scope_id)) {
        res.status(404).json({ success: false, error: { message: 'Reward not found' } });
        return;
      }
    }
    res.json({ success: true, data: reward });
  },
);

// GET /employer/rewards/:id/allocations
router.get(
  '/employer/rewards/:id/allocations',
  authenticate,
  requirePermission('reward.view_assigned'),
  (req: AuthRequest, res: Response): void => {
    const reward = getReward(req.params.id);
    if (!reward) {
      res.status(404).json({ success: false, error: { message: 'Reward not found' } });
      return;
    }
    if (!req._permissions!.has('reward.manage')) {
      if (!validateScope(req.user!.userId, reward.scope_type as ScopeType, reward.scope_id)) {
        res.status(404).json({ success: false, error: { message: 'Reward not found' } });
        return;
      }
    }
    const allocations = getRewardAllocations(req.params.id);
    res.json({ success: true, data: allocations });
  },
);

// GET /employer/rewards/:id/transactions
router.get(
  '/employer/rewards/:id/transactions',
  authenticate,
  requirePermission('reward.view_assigned'),
  (req: AuthRequest, res: Response): void => {
    const reward = getReward(req.params.id);
    if (!reward) {
      res.status(404).json({ success: false, error: { message: 'Reward not found' } });
      return;
    }
    if (!req._permissions!.has('reward.manage')) {
      if (!validateScope(req.user!.userId, reward.scope_type as ScopeType, reward.scope_id)) {
        res.status(404).json({ success: false, error: { message: 'Reward not found' } });
        return;
      }
    }
    const transactions = getRewardTransactions(req.params.id);
    res.json({ success: true, data: transactions });
  },
);

export default router;
