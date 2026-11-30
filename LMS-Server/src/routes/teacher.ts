import { registerRewardFundingRoutes } from './rewardFunding.js';
import { Router, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { query, queryOne, execute } from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { requireWorkspace } from '../middleware/workspace.js';
import { requirePermission } from '../middleware/rbac.js';
import { AuthRequest } from '../types/index.js';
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
import { inviteLearner, listClassInvitations, cancelClassInvitation, ownsClassGroup } from '../services/classInvitationService.js';
import { removeFromOwnClass } from '../services/connectionService.js';
import { deliverInvitationEmail, listEmailInvitations, cancelEmailInvitation } from '../services/emailInvitationService.js';
import { validateScope } from '../services/rewards/rewardScopeService.js';
import type { ScopeType } from '../services/rewards/rewardTypes.js';

const router = Router();
// Only teacher accounts (and admins) may use the /teacher API, whatever permissions another role shares with it.
router.use('/teacher', authenticate, requireWorkspace('teacher'));
registerRewardFundingRoutes(router, '/teacher');

// GET /teacher/dashboard — class stats overview
router.get('/teacher/dashboard', authenticate, requirePermission('student.view_assigned'), (req, res: Response) => {
  const { userId } = (req as AuthRequest).user!;

  const classes = query<{ id: string; name: string; member_count: number }>(
    `SELECT ug.id, ug.name,
       (SELECT COUNT(*) FROM user_group_members ugm WHERE ugm.group_id = ug.id) AS member_count
     FROM user_groups ug
     WHERE ug.owner_user_id = ? AND ug.group_type = 'class'`,
    [userId]
  );

  // F30: a learner in two of the teacher's classes is still one student.
  const distinct = queryOne<{ n: number }>(
    `SELECT COUNT(DISTINCT ugm.user_id) AS n
     FROM user_group_members ugm JOIN user_groups ug ON ug.id = ugm.group_id
     WHERE ug.owner_user_id = ? AND ug.group_type = 'class' AND ugm.user_id <> ?`,
    [userId, userId]
  );

  res.json({
    success: true,
    data: {
      totalClasses: classes.length,
      totalStudents: distinct?.n ?? 0,
      classes: classes.map(c => ({ id: c.id, name: c.name, studentCount: c.member_count })),
    },
  });
});

// GET /teacher/classes — list own classes
router.get('/teacher/classes', authenticate, requirePermission('group.manage'), (req, res: Response) => {
  const { userId } = (req as AuthRequest).user!;

  const classes = query<{ id: string; name: string; created_at: string; member_count: number }>(
    `SELECT ug.id, ug.name, ug.created_at,
       (SELECT COUNT(*) FROM user_group_members ugm WHERE ugm.group_id = ug.id) AS member_count
     FROM user_groups ug
     WHERE ug.owner_user_id = ? AND ug.group_type = 'class'
     ORDER BY ug.created_at DESC`,
    [userId]
  );

  res.json({ success: true, data: { classes } });
});

// POST /teacher/classes — create class
router.post('/teacher/classes', authenticate, requirePermission('group.create'), (req, res: Response) => {
  const { userId } = (req as AuthRequest).user!;
  const { name } = req.body;

  if (!name || typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ success: false, error: 'Class name is required' });
    return;
  }

  const id = uuidv4();
  execute(
    "INSERT INTO user_groups (id, name, group_type, owner_user_id) VALUES (?, ?, 'class', ?)",
    [id, name.trim(), userId]
  );

  res.status(201).json({ success: true, data: { id, name: name.trim(), groupType: 'class' } });
});

// PUT /teacher/classes/:id — rename own class
router.put('/teacher/classes/:id', authenticate, requirePermission('group.manage'), (req, res: Response) => {
  const { userId } = (req as AuthRequest).user!;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 120) {
    res.status(400).json({ success: false, error: 'Class name is required (up to 120 characters)' });
    return;
  }
  const cls = queryOne<{ owner_user_id: string }>(
    "SELECT owner_user_id FROM user_groups WHERE id = ? AND group_type = 'class'",
    [req.params.id]
  );
  if (!cls || cls.owner_user_id !== userId) {
    res.status(404).json({ success: false, error: 'Class not found' });
    return;
  }
  execute('UPDATE user_groups SET name = ? WHERE id = ?', [name, req.params.id]);
  res.json({ success: true, data: { id: req.params.id, name } });
});

// DELETE /teacher/classes/:id — delete own class
router.delete('/teacher/classes/:id', authenticate, requirePermission('group.manage'), (req, res: Response) => {
  const { userId } = (req as AuthRequest).user!;
  const { id } = req.params;

  const cls = queryOne<{ owner_user_id: string }>(
    "SELECT owner_user_id FROM user_groups WHERE id = ? AND group_type = 'class'",
    [id]
  );
  if (!cls || cls.owner_user_id !== userId) {
    res.status(404).json({ success: false, error: 'Class not found' });
    return;
  }

  execute('DELETE FROM user_groups WHERE id = ?', [id]);
  res.json({ success: true });
});

// GET /teacher/classes/:id/students — list class members with progress
router.get('/teacher/classes/:id/students', authenticate, requirePermission('student.view_assigned'), (req, res: Response) => {
  const { userId } = (req as AuthRequest).user!;
  const { id } = req.params;

  const cls = queryOne<{ owner_user_id: string }>(
    "SELECT owner_user_id FROM user_groups WHERE id = ? AND group_type = 'class'",
    [id]
  );
  if (!cls || cls.owner_user_id !== userId) {
    res.status(404).json({ success: false, error: 'Class not found' });
    return;
  }

  const students = query<{ id: string; name: string; email: string; completed_lessons: number }>(
    `SELECT u.id, u.name, u.email,
       (SELECT COUNT(*) FROM lesson_completions lc WHERE lc.user_id = u.id AND lc.completed_at IS NOT NULL) AS completed_lessons
     FROM users u
     JOIN user_group_members ugm ON ugm.user_id = u.id
     WHERE ugm.group_id = ?`,
    [id]
  );

  res.json({ success: true, data: { students } });
});

// DELETE /teacher/classes/:id/students/:userId — remove one learner from own class
router.delete('/teacher/classes/:id/students/:userId', authenticate, requirePermission('group.manage'), (req, res: Response) => {
  const outcome = removeFromOwnClass((req as AuthRequest).user!.userId, req.params.id, req.params.userId);
  if (outcome !== 'removed') {
    res.status(404).json({ success: false, error: outcome === 'no_class' ? 'Class not found' : 'Learner not in this class' });
    return;
  }
  res.json({ success: true, data: { removed: true } });
});

// POST /teacher/classes/:id/invite — invite a learner by email. The learner joins only after accepting.
// The answer never says whether the email belongs to an account, so the endpoint can't be used to find users.
router.post('/teacher/classes/:id/invite', authenticate, requirePermission('student.view_assigned'), (req, res: Response) => {
  const { userId } = (req as AuthRequest).user!;
  const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
  if (!email || email.length > 254 || !email.includes('@')) {
    res.status(400).json({ success: false, error: 'A learner email is required' });
    return;
  }
  const outcome = inviteLearner(req.params.id, userId, email);
  if (outcome === 'not_found' && !ownsClassGroup(req.params.id, userId)) {
    res.status(404).json({ success: false, error: 'Class not found' });
    return;
  }
  deliverInvitationEmail({ kind: 'class', targetId: req.params.id, inviterId: userId, email }, outcome);
  res.status(202).json({ success: true, message: 'If a learner account exists for that email, an invitation has been sent. They join the class when they accept it.' });
});

// GET /teacher/classes/:id/invitations — invitations sent for this class
router.get('/teacher/classes/:id/invitations', authenticate, requirePermission('student.view_assigned'), (req, res: Response) => {
  const { userId } = (req as AuthRequest).user!;
  const invitations = listClassInvitations(req.params.id, userId);
  if (!invitations) { res.status(404).json({ success: false, error: 'Class not found' }); return; }
  res.json({ success: true, data: { invitations, emailed: listEmailInvitations('class', req.params.id, userId) } });
});

// DELETE /teacher/classes/:id/invitations/:invitationId — withdraw a pending invitation
router.delete('/teacher/classes/:id/invitations/:invitationId', authenticate, requirePermission('student.view_assigned'), (req, res: Response) => {
  const { userId } = (req as AuthRequest).user!;
  if (!cancelClassInvitation(req.params.id, userId, req.params.invitationId)
    && !(ownsClassGroup(req.params.id, userId) && cancelEmailInvitation('class', req.params.id, userId, req.params.invitationId))) {
    res.status(404).json({ success: false, error: 'Invitation not found' });
    return;
  }
  res.json({ success: true });
});

// GET /teacher/classes/:classId/students/:userId/login-history — scoped via class membership
router.get(
  '/teacher/classes/:classId/students/:userId/login-history',
  authenticate,
  requirePermission('student.login_history'),
  (req, res: Response) => {
    const teacherId = (req as AuthRequest).user!.userId;
    const { classId: groupId, userId: studentId } = req.params;

    // Verify teacher owns this class
    const group = queryOne<{ id: string }>(
      "SELECT id FROM user_groups WHERE id = ? AND owner_user_id = ? AND group_type = 'class'",
      [groupId, teacherId],
    );
    if (!group) {
      res.status(403).json({ success: false, error: { message: 'Not your class' } });
      return;
    }

    // Verify student is in this class
    const member = queryOne<{ user_id: string }>(
      'SELECT user_id FROM user_group_members WHERE group_id = ? AND user_id = ?',
      [groupId, studentId],
    );
    if (!member) {
      res.status(403).json({ success: false, error: { message: 'Student not in this class' } });
      return;
    }

    const history = query<{ login_at: string; ip_address: string; auth_method: string }>(
      'SELECT login_at, ip_address, auth_method FROM login_history WHERE user_id = ? ORDER BY login_at DESC LIMIT 50',
      [studentId],
    );
    res.json({ success: true, data: { history } });
  },
);

// GET /teacher/billing — own payment history
router.get('/teacher/billing', authenticate, requirePermission('billing.view_own'), (req, res: Response) => {
  const { userId } = (req as AuthRequest).user!;

  const payments = query<{ id: string; amount_cents: number; currency: string; payment_method: string; status: string; created_at: string }>(
    'SELECT id, amount_cents, currency, payment_method, status, created_at FROM payments WHERE user_id = ? ORDER BY created_at DESC',
    [userId]
  );

  res.json({ success: true, data: { payments } });
});

// GET /teacher/analytics — class completion analytics
router.get('/teacher/analytics', authenticate, requirePermission('student.view_assigned'), (req, res: Response) => {
  const { userId } = (req as AuthRequest).user!;

  const analytics = query<{ class_name: string; total_students: number; completed: number }>(
    `SELECT ug.name AS class_name,
       COUNT(DISTINCT ugm.user_id) AS total_students,
       COUNT(DISTINCT CASE WHEN lc.completed_at IS NOT NULL THEN ugm.user_id END) AS completed
     FROM user_groups ug
     JOIN user_group_members ugm ON ugm.group_id = ug.id
     LEFT JOIN lesson_completions lc ON lc.user_id = ugm.user_id AND lc.completed_at IS NOT NULL
     WHERE ug.owner_user_id = ? AND ug.group_type = 'class'
     GROUP BY ug.id`,
    [userId]
  );

  res.json({ success: true, data: { analytics } });
});

// ──── Reward Routes ────

function handleRewardError(err: unknown, res: Response): void {
  if (err instanceof RewardError) {
    res.status(err.statusCode).json({ success: false, error: { code: err.code, message: err.message } });
  } else {
    throw err;
  }
}

// POST /teacher/rewards
router.post('/teacher/rewards', authenticate, requirePermission('reward.create'), (req: AuthRequest, res: Response): void => {
  try {
    const reward = createReward(req.user!.userId, {
      scopeType: 'teacher_class',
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
});

// POST /teacher/rewards/:id/fund
router.post('/teacher/rewards/:id/fund', authenticate, requirePermission('reward.fund'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const reward = await fundRewardAsync(req.params.id, req.user!.userId,
      { type: req.body.sourceType, reference: req.body.reference, intentId: req.body.intentId },
      req.body.idempotencyKey);
    res.json({ success: true, data: reward });
  } catch (err) {
    handleRewardError(err, res);
  }
});

// POST /teacher/rewards/:id/activate
router.post('/teacher/rewards/:id/activate', authenticate, requirePermission('reward.activate'), (req: AuthRequest, res: Response): void => {
  try {
    const reward = activateReward(req.params.id, req.user!.userId, req.body.idempotencyKey);
    res.json({ success: true, data: reward });
  } catch (err) {
    handleRewardError(err, res);
  }
});

// POST /teacher/rewards/:id/cancel
router.post('/teacher/rewards/:id/cancel', authenticate, requirePermission('reward.cancel'), (req: AuthRequest, res: Response): void => {
  try {
    const reward = cancelReward(req.params.id, req.user!.userId, req.body.reason ?? '', req.body.idempotencyKey);
    res.json({ success: true, data: reward });
  } catch (err) {
    handleRewardError(err, res);
  }
});

// POST /teacher/rewards/:id/approve
router.post('/teacher/rewards/:id/approve', authenticate, requirePermission('reward.approve'), (req: AuthRequest, res: Response): void => {
  try {
    const reward = approveReward(req.params.id, req.user!.userId, req.body.idempotencyKey);
    res.json({ success: true, data: reward });
  } catch (err) {
    handleRewardError(err, res);
  }
});

// POST /teacher/rewards/:id/allocations/:allocId/release
router.post('/teacher/rewards/:id/allocations/:allocId/release', authenticate, requirePermission('reward.release'), (req: AuthRequest, res: Response): void => {
  try {
    // W02-R2 (F2): Pass URL reward :id so service can verify allocation.reward_id matches.
    const allocation = releaseAllocation(req.params.allocId, req.user!.userId, req.body.idempotencyKey, req.params.id);
    res.json({ success: true, data: allocation });
  } catch (err) {
    handleRewardError(err, res);
  }
});

// GET /teacher/rewards
router.get('/teacher/rewards', authenticate, requirePermission('reward.view_assigned'), (req: AuthRequest, res: Response): void => {
  try {
    const scopeId = req.query.scopeId as string;
    if (!scopeId) { res.status(400).json({ success: false, error: { message: 'scopeId required' } }); return; }
    const rewards = listRewards('teacher_class', scopeId, req.user!.userId);
    res.json({ success: true, data: rewards });
  } catch (err) {
    handleRewardError(err, res);
  }
});

// GET /teacher/rewards/:id
router.get('/teacher/rewards/:id', authenticate, requirePermission('reward.view_assigned'), (req: AuthRequest, res: Response): void => {
  const reward = getReward(req.params.id);
  if (!reward) { res.status(404).json({ success: false, error: { message: 'Reward not found' } }); return; }
  // W02: Scope validation — admin bypass, otherwise verify ownership. 404 contract.
  if (!req._permissions!.has('reward.manage')) {
    if (!validateScope(req.user!.userId, reward.scope_type as ScopeType, reward.scope_id)) {
      res.status(404).json({ success: false, error: { message: 'Reward not found' } });
      return;
    }
  }
  res.json({ success: true, data: reward });
});

// GET /teacher/rewards/:id/allocations
router.get('/teacher/rewards/:id/allocations', authenticate, requirePermission('reward.view_assigned'), (req: AuthRequest, res: Response): void => {
  const reward = getReward(req.params.id);
  if (!reward) { res.status(404).json({ success: false, error: { message: 'Reward not found' } }); return; }
  if (!req._permissions!.has('reward.manage')) {
    if (!validateScope(req.user!.userId, reward.scope_type as ScopeType, reward.scope_id)) {
      res.status(404).json({ success: false, error: { message: 'Reward not found' } });
      return;
    }
  }
  res.json({ success: true, data: getRewardAllocations(req.params.id) });
});

// GET /teacher/rewards/:id/transactions
router.get('/teacher/rewards/:id/transactions', authenticate, requirePermission('reward.view_assigned'), (req: AuthRequest, res: Response): void => {
  const reward = getReward(req.params.id);
  if (!reward) { res.status(404).json({ success: false, error: { message: 'Reward not found' } }); return; }
  if (!req._permissions!.has('reward.manage')) {
    if (!validateScope(req.user!.userId, reward.scope_type as ScopeType, reward.scope_id)) {
      res.status(404).json({ success: false, error: { message: 'Reward not found' } });
      return;
    }
  }
  res.json({ success: true, data: getRewardTransactions(req.params.id) });
});

export default router;
