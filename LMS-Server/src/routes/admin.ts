import { Router, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import type { AuthRequest } from '../types/index.js';
import {
  integrationStatus,
  listCertificates,
  listIssuedCredentials,
  listDemoSponsorTransfers,
  remintCredential,
  handleReconcile,
} from '../controllers/adminController.js';
import { db } from '../config/database.js';
import { getMinterBalance } from '../services/minterBalanceService.js';
import logger from '../utils/logger.js';
import { reconcileAccount } from '../services/rewards/rewardLedger.js';
import type { AccountType } from '../services/rewards/rewardTypes.js';

const router = Router();

/**
 * Tight rate limiter for admin diagnostics GET endpoints.
 * 20 requests per IP per 15 minutes — enough for any monitoring script,
 * blocks abuse without affecting legitimate admin use.
 * writeLimiter skips GETs, so we apply this dedicated limiter explicitly.
 */
const diagLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: 'RATE_LIMITED', message: 'Too many diagnostics requests, please try again later' },
  },
});

/**
 * @openapi
 * /admin/integration-status:
 *   get:
 *     tags: [Admin]
 *     summary: AmmaWallet integration diagnostics
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Integration status data }
 *       403: { description: Requires system.view_audit_log }
 */
// GET /admin/integration-status — admin only, read-only, rate-limited
router.get(
  '/integration-status',
  diagLimiter,
  authenticate,
  requirePermission('system.view_audit_log'),
  integrationStatus,
);

/**
 * @openapi
 * /admin/certificates:
 *   get:
 *     tags: [Admin]
 *     summary: List all NFT certificate applications
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: All applications across courses }
 *       403: { description: Requires certificate.approve }
 */
// GET /admin/certificates — all course NFT applications across all courses
router.get(
  '/certificates',
  diagLimiter,
  authenticate,
  requirePermission('certificate.approve'),
  listCertificates,
);

/**
 * @openapi
 * /admin/issued-credentials:
 *   get:
 *     tags: [Admin]
 *     summary: List all issued credentials
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: All credential rows }
 *       403: { description: Requires certificate.approve }
 */
// GET /admin/issued-credentials — all nft_credentials rows (legacy + application-workflow)
// Admins see all; lecturers see only credentials for their assigned courses.
router.get(
  '/issued-credentials',
  diagLimiter,
  authenticate,
  requirePermission('certificate.approve'),
  listIssuedCredentials,
);

/**
 * @openapi
 * /admin/demo-sponsor-transfers:
 *   get:
 *     tags: [Admin]
 *     summary: List demo sponsor transfers (testnet only)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Simulated transfer log }
 *       403: { description: Requires system.view_audit_log }
 */
// GET /admin/demo-sponsor-transfers — DEMO ONLY, clearly labeled in response
// Returns all rows from demo_sponsor_transfers with a prominent warning that
// these are simulated testnet transfers, NOT real sponsor grants.
router.get(
  '/demo-sponsor-transfers',
  diagLimiter,
  authenticate,
  requirePermission('system.view_audit_log'),
  listDemoSponsorTransfers,
);

/**
 * @openapi
 * /admin/credentials/{credentialId}/remint:
 *   post:
 *     tags: [Admin]
 *     summary: Re-mint NFT credential
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: credentialId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Credential re-minted }
 *       403: { description: Requires certificate.mint }
 */
// POST /admin/credentials/:credentialId/remint — L-013 re-mint correction flow
// Admin-only. Marks old credential as superseded, mints new NFT to corrected wallet.
router.post(
  '/credentials/:credentialId/remint',
  authenticate,
  requirePermission('certificate.mint'),
  remintCredential,
);

/**
 * @openapi
 * /admin/credentials/{id}/reconcile:
 *   post:
 *     tags: [Admin]
 *     summary: Reconcile failed credential against Horizon
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Reconciliation result }
 *       403: { description: Requires certificate.approve }
 */
router.post(
  '/credentials/:id/reconcile',
  authenticate,
  requirePermission('certificate.approve'),
  handleReconcile,
);

// GET /admin/rewards/reconcile — safe summary reconciliation
router.get(
  '/rewards/reconcile',
  authenticate,
  requirePermission('reward.manage'),
  (req: AuthRequest, res: Response): void => {
    const accounts = db.prepare(
      `SELECT user_id, account_type FROM reward_accounts`
    ).all() as Array<{ user_id: string; account_type: AccountType }>;

    let mismatchCount = 0;
    for (const acct of accounts) {
      const result = reconcileAccount(acct.user_id, acct.account_type);
      if (!result.matches) {
        mismatchCount++;
      }
    }

    res.json({
      success: true,
      data: {
        totalAccounts: accounts.length,
        mismatches: mismatchCount,
        allMatch: mismatchCount === 0,
        checkedAt: new Date().toISOString(),
      },
    });
  },
);

// GET /admin/minter-balance — F24: the NFT minter wallet's XLM balance, for whoever can mint.
// The secret never leaves the server; only the public key and balance are returned.
router.get(
  '/minter-balance',
  diagLimiter,
  authenticate,
  requirePermission('certificate.mint'),
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const balance = await getMinterBalance({ fresh: req.query.fresh === '1' });
      res.json({ success: true, data: balance });
    } catch (err) {
      logger.warn({ module: 'minter-balance', error: err instanceof Error ? err.message : String(err) }, 'Minter balance lookup failed');
      res.status(503).json({ success: false, error: { code: 'MINTER_BALANCE_UNAVAILABLE', message: 'Could not read the minter wallet balance right now.' } });
    }
  },
);

// GET /admin/audit-log — F6: who changed whose roles and permissions, newest first.
// Only role and permission actions (rbac.*) and course archive actions (course.*) are returned; names are resolved server-side so the
// screen never shows bare ids. Paged: ?page=1&limit=50 (max 100), optional ?action=rbac.role_assigned.
router.get(
  '/audit-log',
  diagLimiter,
  authenticate,
  requirePermission('system.view_audit_log'),
  (req: AuthRequest, res: Response): void => {
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? '50'), 10) || 50));
    const action = typeof req.query.action === 'string' && /^(rbac|course)\.[a-z_]+$/.test(req.query.action) ? req.query.action : null;
    const where = action ? 'WHERE a.action = ?' : "WHERE (a.action LIKE 'rbac.%' OR a.action LIKE 'course.%')";
    const params = action ? [action] : [];
    const total = (db.prepare(`SELECT COUNT(*) AS n FROM audit_log a ${where}`).get(...params) as { n: number }).n;
    const rows = db.prepare(
      `SELECT a.id, a.action, a.actor_id, a.target_id, a.details, a.created_at,
              (SELECT u.name FROM users u WHERE u.id = a.actor_id) AS actor_name,
              COALESCE((SELECT u.name FROM users u WHERE u.id = a.target_id),
                       (SELECT r.name FROM roles r WHERE r.id = a.target_id),
                       (SELECT c.title FROM courses c WHERE c.id = a.target_id)) AS target_name
         FROM audit_log a ${where}
        ORDER BY a.id DESC LIMIT ? OFFSET ?`,
    ).all(...params, limit, (page - 1) * limit) as Array<{
      id: number; action: string; actor_id: string; target_id: string | null; details: string | null;
      created_at: string; actor_name: string | null; target_name: string | null;
    }>;
    res.json({
      success: true,
      data: {
        entries: rows.map((r) => ({
          id: r.id,
          action: r.action,
          actorName: r.actor_name ?? (r.actor_id === 'trusted-console' ? 'Server console' : r.actor_id === 'system:return-date' ? 'LMS (return date reached)' : 'Unknown user'),
          targetName: r.target_name ?? null,
          details: r.details,
          createdAt: r.created_at,
        })),
        pagination: { page, limit, total },
      },
    });
  },
);

export default router;
