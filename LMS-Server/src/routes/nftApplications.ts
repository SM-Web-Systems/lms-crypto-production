/**
 * NFT application routes (course-level certificate workflow).
 * Mounted at /api/v1 (full paths include /courses/:courseId/completions/...).
 *
 * POST   /courses/:courseId/completions/apply
 * GET    /courses/:courseId/completions/applications
 * GET    /courses/:courseId/completions/applications/:appId
 * POST   /courses/:courseId/completions/applications/:appId/recommend
 * PATCH  /courses/:courseId/completions/applications/:appId/approve
 * PATCH  /courses/:courseId/completions/applications/:appId/reject
 * POST   /courses/:courseId/completions/applications/:appId/mint
 */

import { Router, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { authenticate } from '../middleware/auth.js';
import { requireCourseScope, getUserPermissions } from '../middleware/rbac.js';
import { canAccessCourse } from '../services/courseAccessService.js';
import { requirePermission } from '../middleware/rbac.js';
import { db, queryOne, query, execute } from '../config/database.js';
import { mintCredential } from '../services/mintService.js';
import { isAccountDisabled } from '../services/accountStatusService.js';
import { getCourseProgress } from '../services/courseCompletionService.js';
import { AuthRequest, ErrorCodes } from '../types/index.js';
import { createNotification } from '../services/notificationService.js';
import { getCoursePricing, createPayment, isPaymentSatisfied } from '../services/paymentService.js';
import { getTiersEnabled, createBadge, tierOffered } from '../services/badgeService.js';
import logger from '../utils/logger.js';
import { sendCertificateMintedEmail } from '../services/emailService.js';
import { learnerSponsorship, attachToSponsorship } from '../services/cohortPaymentApprovalService.js';

/**
 * DEMO ONLY — records a pending demo_sponsor_transfer row when an NFT is minted.
 * This is NOT a real sponsor transfer. Network: Stellar TESTNET. Zero monetary value.
 * An admin must run scripts/demo-sponsor-flow.cjs to execute the actual testnet TX.
 */
function logDemoSponsorTrigger(applicationId: string, userId: string, courseId: string, courseTitle: string): void {
  try {
    const userRow = queryOne<{ email: string }>('SELECT email FROM users WHERE id = ?', [userId]);
    execute(
      `INSERT OR IGNORE INTO demo_sponsor_transfers
         (id, demo_label, trigger_event, trigger_user_id, trigger_course_id,
          trigger_user_email, trigger_course, source_wallet, dest_wallet, amount_xlm,
          stellar_network, status)
       VALUES (?, 'DEMO/SIMULATED-NOT-A-REAL-SPONSOR-GRANT',
               ?, ?, ?, ?, ?,
               'PENDING-DEMO-TREASURY-TESTNET', 'PENDING-DEMO-DEV-FUND-TESTNET',
               5.0, 'testnet', 'pending-admin-execution')`,
      [
        uuidv4(),
        'course_nft_application_minted:' + applicationId,
        userId, courseId, userRow?.email ?? '', courseTitle,
      ]
    );
    logger.info({ module: 'DEMO-SPONSOR-TRIGGER', applicationId }, 'Pending demo transfer logged — NOT a real grant');
  } catch (err) {
    // Never block the mint response for a demo hook failure
    logger.error({ module: 'DEMO-SPONSOR-TRIGGER', err }, 'Failed to log pending demo transfer (non-fatal)');
  }
}

/** The network course mints go to (mintService fails closed on any other NFT_STELLAR_NETWORK value). */
const mintNetwork = (): 'public' | 'testnet' => (process.env.NFT_STELLAR_NETWORK === 'testnet' ? 'testnet' : 'public');

const router = Router();

// ─── POST /courses/:courseId/completions/apply ────────────────────────────────
/**
 * @openapi
 * /courses/{courseId}/completions/apply:
 *   post:
 *     tags: [Certificates]
 *     summary: Apply for certificate
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: courseId
 *         required: true
 *         schema:
 *           type: string
 *         description: Course ID
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               selectedTier:
 *                 type: string
 *                 enum: [free, paid]
 *                 description: Certificate tier (defaults to 'paid')
 *     responses:
 *       '201':
 *         description: Application created successfully
 *       '400':
 *         description: Validation error or tier not available
 *       '403':
 *         description: Not enrolled in this course
 *       '409':
 *         description: Application already exists
 *       '422':
 *         description: Course requirements not met or wallet not linked
 */
router.post(
  '/courses/:courseId/completions/apply',
  authenticate,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = req.user!.userId;
    const { courseId } = req.params;

    const course = queryOne<{ id: string; title: string }>(
      'SELECT id, title FROM courses WHERE id = ?',
      [courseId]
    );
    if (!course) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Course not found' },
      });
      return;
    }

    // Self-application is a learner action. Staff review is a separate scoped API.
    const permissions = new Set(getUserPermissions(userId));
    if (!permissions.has('course.view') || !permissions.has('certificate.apply')) {
      res.status(403).json({success:false,error:{code:ErrorCodes.FORBIDDEN,message:'Certificate application capability required'}});
      return;
    }
    {
      const enrolled = queryOne<{ user_id: string }>(
        `SELECT uc.user_id FROM user_course_codes uc
         INNER JOIN courses c ON c.course_code = uc.course_code
         WHERE uc.user_id = ? AND c.id = ?`,
        [userId, courseId]
      );
      if (!enrolled) {
        res.status(403).json({
          success: false,
          error: { code: ErrorCodes.FORBIDDEN, message: 'Not enrolled in this course' },
        });
        return;
      }
    }

    // Requirements gate
    const progress = getCourseProgress(userId, courseId);
    if (!progress.meetsAllRequirements) {
      res.status(422).json({
        success: false,
        error: { code: ErrorCodes.REQUIREMENTS_NOT_MET, message: 'Course requirements not yet met' },
        data: { progress },
      });
      return;
    }

    // A learner in a sponsor cohort for this course gets the cohort's certificate (and its payment) when they
    // apply on their own, including a re-apply after a rejection: no tier carried over, no learner payment.
    // F20: a cohort's tier only counts while the course still offers it. A Free cohort on a course
    // that has since become Paid only applies for the course's tier, like any other learner.
    const tiersEnabled = getTiersEnabled(courseId);
    const cohortSponsorship = learnerSponsorship(userId, courseId);
    const sponsorship = cohortSponsorship && tierOffered(cohortSponsorship.tier, tiersEnabled) ? cohortSponsorship : null;
    // Phase 11 C2: Tier selection (default 'paid' for backward compat with pre-C2 callers)
    const selectedTier = (req.body.selectedTier as string) || sponsorship?.tier
      || (tiersEnabled === 'free_only' ? 'free' : 'paid');
    if (selectedTier !== 'free' && selectedTier !== 'paid') {
      res.status(400).json({
        success: false,
        error: { code: ErrorCodes.VALIDATION_ERROR, message: "selectedTier must be 'free' or 'paid'" },
      });
      return;
    }

    // Validate tier is available for this course
    if (
      (selectedTier === 'free' && tiersEnabled === 'paid_only') ||
      (selectedTier === 'paid' && tiersEnabled === 'free_only')
    ) {
      res.status(400).json({
        success: false,
        error: { code: ErrorCodes.TIER_NOT_AVAILABLE, message: 'This tier is not available for this course' },
      });
      return;
    }

    // Wallet must be linked (paid tier only)
    if (selectedTier === 'paid') {
      const userRow = queryOne<{ walletAddress: string | null; wallet_linking_status: string | null }>(
        'SELECT walletAddress, wallet_linking_status FROM users WHERE id = ?',
        [userId]
      );
      if (!userRow?.walletAddress || userRow.wallet_linking_status !== 'linked') {
        res.status(422).json({
          success: false,
          error: { code: ErrorCodes.WALLET_NOT_LINKED, message: 'Wallet not linked. Create a Stellar wallet in AmmaWallet, then sign in to the LMS again to link it.' },
        });
        return;
      }
    }

    // No active (non-rejected) application for this user+course
    const existingApp = queryOne<{ id: string }>(
      "SELECT id FROM course_nft_applications WHERE user_id = ? AND course_id = ? AND status NOT IN ('rejected')",
      [userId, courseId]
    );
    if (existingApp) {
      res.status(409).json({
        success: false,
        error: { code: ErrorCodes.APPLICATION_EXISTS, message: 'An application for this course already exists' },
      });
      return;
    }

    const walletAddress = selectedTier === 'paid'
      ? queryOne<{ walletAddress: string }>('SELECT walletAddress FROM users WHERE id = ?', [userId])!.walletAddress
      : null;

    const appId = uuidv4();
    execute(
      `INSERT INTO course_nft_applications (id, user_id, course_id, wallet_address, status, selected_tier, applied_at)
       VALUES (?, ?, ?, ?, 'pending', ?, datetime('now'))`,
      [appId, userId, courseId, walletAddress ?? '', selectedTier]
    );

    const inserted = queryOne<{ applied_at: string }>(
      'SELECT applied_at FROM course_nft_applications WHERE id = ?',
      [appId]
    );

    const sponsored = !!sponsorship && sponsorship.tier === selectedTier;
    if (sponsored) attachToSponsorship(sponsorship!, userId, courseId, appId);

    // Phase 11 C1a: create payment record for paid courses (paid tier only; a sponsor cohort pays for its members)
    let paymentData: { paymentId: string; amountCents: number; currency: string; status: string } | undefined;
    if (selectedTier === 'paid' && !sponsored) {
      const pricing = getCoursePricing(courseId);
      if (pricing && pricing.price_cents > 0) {
        const payment = createPayment(userId, courseId, appId, pricing.price_cents, pricing.currency);
        paymentData = {
          paymentId: payment.id,
          amountCents: payment.amount_cents,
          currency: payment.currency,
          status: payment.status,
        };
      }
    }

    res.status(201).json({
      success: true,
      data: {
        applicationId: appId,
        courseId,
        status: 'pending',
        selectedTier,
        walletAddress: walletAddress ?? null,
        appliedAt: inserted?.applied_at ?? new Date().toISOString(),
        ...(sponsored ? { sponsoredByCohort: true } : {}),
        ...(paymentData ? { payment: paymentData } : {}),
      },
    });
  }
);

// ─── GET /courses/:courseId/completions/applications ─────────────────────────
/**
 * @openapi
 * /courses/{courseId}/completions/applications:
 *   get:
 *     tags: [Certificates]
 *     summary: List certificate applications
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: courseId
 *         required: true
 *         schema:
 *           type: string
 *         description: Course ID
 *       - in: query
 *         name: status
 *         required: false
 *         schema:
 *           type: string
 *           enum: [pending, approved, rejected, minted]
 *         description: Filter by application status
 *     responses:
 *       '200':
 *         description: List of certificate applications
 *       '403':
 *         description: Not assigned to this course (lecturer)
 *       '404':
 *         description: Course not found
 */
router.get(
  '/courses/:courseId/completions/applications',
  authenticate,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const { courseId } = req.params;
    const { status } = req.query as { status?: string };
    const userId = req.user!.userId;
    const permissions = new Set(getUserPermissions(userId));
    const mayReview = permissions.has('certificate.approve') && canAccessCourse(userId, courseId, permissions, 'staff');

    const course = queryOne<{ id: string }>('SELECT id FROM courses WHERE id = ?', [courseId]);
    if (!course) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Course not found' },
      });
      return;
    }

    const conditions: string[] = ['a.course_id = ?'];
    const params: unknown[] = [courseId];

    if (permissions.has('certificate.approve') && !mayReview && req.query.view !== 'own') {
      res.status(403).json({success:false,error:{code:ErrorCodes.FORBIDDEN,message:'Not assigned to this course'}});
      return;
    }

    if (!mayReview || req.query.view === 'own') {
      conditions.push('a.user_id = ?');
      params.push(userId);
    }

    if (status && ['pending', 'approved', 'rejected', 'minted'].includes(status)) {
      conditions.push('a.status = ?');
      params.push(status);
    }

    const rows = query<{
      id: string; user_id: string; course_id: string; wallet_address: string;
      status: string; applied_at: string; reviewed_at: string | null;
      reviewed_by: string | null; review_notes: string | null;
      lecturer_rec: string | null; tx_hash: string | null;
      user_name: string; user_email: string; course_title: string;
      mint_error: string | null; network: string | null;
    }>(
      `SELECT a.*,
              u.name AS user_name, u.email AS user_email,
              c.title AS course_title,
              nc.error AS mint_error, nc.network AS network
       FROM course_nft_applications a
       INNER JOIN users u ON u.id = a.user_id
       INNER JOIN courses c ON c.id = a.course_id
       LEFT JOIN nft_credentials nc ON nc.application_id = a.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY a.applied_at DESC`,
      params
    );

    res.json({
      success: true,
      data: {
        applications: rows.map((r) => ({
          applicationId: r.id,
          userId: r.user_id,
          userName: r.user_name,
          userEmail: r.user_email,
          courseId: r.course_id,
          courseName: r.course_title,
          walletAddress: r.wallet_address,
          status: r.status,
          appliedAt: r.applied_at,
          reviewedAt: r.reviewed_at,
          reviewedBy: r.reviewed_by,
          reviewNotes: r.review_notes,
          lecturerRecommendation: r.lecturer_rec,
          txHash: r.tx_hash,
          mintError: r.mint_error,
          network: r.network,
        })),
      },
    });
  }
);

// ─── GET /courses/:courseId/completions/applications/:appId ──────────────────
/**
 * @openapi
 * /courses/{courseId}/completions/applications/{appId}:
 *   get:
 *     tags: [Certificates]
 *     summary: Get certificate application
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: courseId
 *         required: true
 *         schema:
 *           type: string
 *         description: Course ID
 *       - in: path
 *         name: appId
 *         required: true
 *         schema:
 *           type: string
 *         description: Application ID
 *     responses:
 *       '200':
 *         description: Certificate application detail
 *       '403':
 *         description: Access denied
 *       '404':
 *         description: Application not found
 */
router.get(
  '/courses/:courseId/completions/applications/:appId',
  authenticate,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const { courseId, appId } = req.params;
    const userId = req.user!.userId;
    const permissions = new Set(getUserPermissions(userId));
    const mayReview = permissions.has('certificate.approve') && canAccessCourse(userId, courseId, permissions, 'staff');

    const row = queryOne<{
      id: string; user_id: string; course_id: string; wallet_address: string;
      status: string; applied_at: string; reviewed_at: string | null;
      reviewed_by: string | null; review_notes: string | null;
      lecturer_rec: string | null; tx_hash: string | null;
      user_name: string; user_email: string; course_title: string;
    }>(
      `SELECT a.*,
              u.name AS user_name, u.email AS user_email,
              c.title AS course_title
       FROM course_nft_applications a
       INNER JOIN users u ON u.id = a.user_id
       INNER JOIN courses c ON c.id = a.course_id
       WHERE a.id = ? AND a.course_id = ?`,
      [appId, courseId]
    );

    if (!row) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Application not found' },
      });
      return;
    }

    if (row.user_id !== userId && !mayReview) {
      res.status(403).json({success:false,error:{code:ErrorCodes.FORBIDDEN,message:'Access denied'}});
      return;
    }

    res.json({
      success: true,
      data: {
        applicationId: row.id,
        userId: row.user_id,
        userName: row.user_name,
        userEmail: row.user_email,
        courseId: row.course_id,
        courseName: row.course_title,
        walletAddress: row.wallet_address,
        status: row.status,
        appliedAt: row.applied_at,
        reviewedAt: row.reviewed_at,
        reviewedBy: row.reviewed_by,
        reviewNotes: row.review_notes,
        lecturerRecommendation: row.lecturer_rec,
        txHash: row.tx_hash,
      },
    });
  }
);

// ─── POST /courses/:courseId/completions/applications/:appId/recommend ────────
// Admin or assigned lecturer can add a recommendation
/**
 * @openapi
 * /courses/{courseId}/completions/applications/{appId}/recommend:
 *   post:
 *     tags: [Certificates]
 *     summary: Recommend application
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: courseId
 *         required: true
 *         schema:
 *           type: string
 *         description: Course ID
 *       - in: path
 *         name: appId
 *         required: true
 *         schema:
 *           type: string
 *         description: Application ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [recommendation]
 *             properties:
 *               recommendation:
 *                 type: string
 *                 enum: [approved, not_ready]
 *                 description: Lecturer recommendation
 *               notes:
 *                 type: string
 *                 description: Optional recommendation notes
 *     responses:
 *       '200':
 *         description: Recommendation recorded
 *       '400':
 *         description: Invalid recommendation value
 *       '404':
 *         description: Application not found
 *       '409':
 *         description: Application is not in pending status
 */
router.post(
  '/courses/:courseId/completions/applications/:appId/recommend',
  authenticate,
  requireCourseScope,
  (req: AuthRequest, res: Response): void => {
    const { courseId, appId } = req.params;
    const { recommendation, notes } = req.body as { recommendation: string; notes?: string };
    const userId = req.user!.userId;

    if (!['approved', 'not_ready'].includes(recommendation)) {
      res.status(400).json({
        success: false,
        error: {
          code: ErrorCodes.VALIDATION_ERROR,
          message: 'recommendation must be "approved" or "not_ready"',
        },
      });
      return;
    }

    const app = queryOne<{ id: string; status: string }>(
      'SELECT id, status FROM course_nft_applications WHERE id = ? AND course_id = ?',
      [appId, courseId]
    );
    if (!app) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Application not found' },
      });
      return;
    }
    if (app.status !== 'pending') {
      res.status(409).json({
        success: false,
        error: { code: 'INVALID_STATUS', message: `Cannot recommend: status is ${app.status}` },
      });
      return;
    }

    execute(
      `UPDATE course_nft_applications
       SET lecturer_rec = ?, lecturer_rec_notes = ?, lecturer_rec_by = ?, lecturer_rec_at = datetime('now')
       WHERE id = ?`,
      [recommendation, notes ?? null, userId, appId]
    );

    res.json({
      success: true,
      data: { applicationId: appId, lecturerRecommendation: recommendation },
    });
  }
);

// ─── PATCH /courses/:courseId/completions/applications/:appId/approve ─────────
/**
 * @openapi
 * /courses/{courseId}/completions/applications/{appId}/approve:
 *   patch:
 *     tags: [Certificates]
 *     summary: Approve application
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: courseId
 *         required: true
 *         schema:
 *           type: string
 *         description: Course ID
 *       - in: path
 *         name: appId
 *         required: true
 *         schema:
 *           type: string
 *         description: Application ID
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               notes:
 *                 type: string
 *                 description: Optional review notes
 *     responses:
 *       '200':
 *         description: Application approved
 *       '404':
 *         description: Application not found
 *       '409':
 *         description: Application is not in pending status
 */
router.patch(
  '/courses/:courseId/completions/applications/:appId/approve',
  authenticate,
  requirePermission('certificate.approve'),
  (req: AuthRequest, res: Response): void => {
    const { courseId, appId } = req.params;
    // F21: holding the permission is not enough; the reviewer must manage this
    // course (admin in scope, or a lecturer of the course).
    if (!canAccessCourse(req.user!.userId, courseId, new Set(getUserPermissions(req.user!.userId)), 'manage')) {
      res.status(403).json({
        success: false,
        error: { code: ErrorCodes.FORBIDDEN, message: 'You can only approve certificates for courses you teach' },
      });
      return;
    }
    const { notes } = req.body as { notes?: string };
    const userId = req.user!.userId;

    const app = queryOne<{ id: string; status: string; user_id: string }>(
      'SELECT id, status, user_id FROM course_nft_applications WHERE id = ? AND course_id = ?',
      [appId, courseId]
    );
    if (!app) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Application not found' },
      });
      return;
    }
    if (app.status !== 'pending') {
      res.status(409).json({
        success: false,
        error: { code: 'INVALID_STATUS', message: `Cannot approve: status is ${app.status}` },
      });
      return;
    }

    execute(
      `UPDATE course_nft_applications
       SET status = 'approved', reviewed_by = ?, reviewed_at = datetime('now'), review_notes = ?
       WHERE id = ?`,
      [userId, notes ?? null, appId]
    );

    // Phase 11 C2: Auto-generate badge for free-tier applications
    const appRow = queryOne<{ selected_tier: string; user_id: string }>(
      'SELECT selected_tier, user_id FROM course_nft_applications WHERE id = ?',
      [appId]
    );
    if (appRow?.selected_tier === 'free') {
      try {
        createBadge(appRow.user_id, courseId, appId);
      } catch (err) {
        logger.error({ module: 'badge', err }, 'Failed to generate badge for free-tier approval');
      }
    }

    // C2: Notify student (best-effort)
    try {
      const courseRow = queryOne<{ title: string }>('SELECT title FROM courses WHERE id = ?', [courseId]);
      createNotification({
        userId: app.user_id,
        type: 'nft_approved',
        title: 'Certificate Approved',
        body: `Your certificate application for "${courseRow?.title ?? 'course'}" was approved`,
        link: '/student/badges',
      });
    } catch (err) {
      logger.error({ module: 'notification', err }, 'NFT approve emission error');
    }

    res.json({ success: true, data: { applicationId: appId, status: 'approved' } });
  }
);

// ─── PATCH /courses/:courseId/completions/applications/:appId/reject ──────────
/**
 * @openapi
 * /courses/{courseId}/completions/applications/{appId}/reject:
 *   patch:
 *     tags: [Certificates]
 *     summary: Reject application
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: courseId
 *         required: true
 *         schema:
 *           type: string
 *         description: Course ID
 *       - in: path
 *         name: appId
 *         required: true
 *         schema:
 *           type: string
 *         description: Application ID
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               notes:
 *                 type: string
 *                 description: Optional rejection notes
 *     responses:
 *       '200':
 *         description: Application rejected
 *       '404':
 *         description: Application not found
 *       '409':
 *         description: Application is not in pending status
 */
router.patch(
  '/courses/:courseId/completions/applications/:appId/reject',
  authenticate,
  requirePermission('certificate.reject'),
  (req: AuthRequest, res: Response): void => {
    const { courseId, appId } = req.params;
    // F21: holding the permission is not enough; the reviewer must manage this
    // course (admin in scope, or a lecturer of the course).
    if (!canAccessCourse(req.user!.userId, courseId, new Set(getUserPermissions(req.user!.userId)), 'manage')) {
      res.status(403).json({
        success: false,
        error: { code: ErrorCodes.FORBIDDEN, message: 'You can only reject certificates for courses you teach' },
      });
      return;
    }
    // The admin screen sends the reason as `reason`; older clients send `notes`. Either is the reason the learner sees.
    const body = req.body as { notes?: unknown; reason?: unknown };
    const given = typeof body.notes === 'string' && body.notes.trim() ? body.notes : body.reason;
    const notes = typeof given === 'string' && given.trim() ? given.trim().slice(0, 2000) : undefined;
    const userId = req.user!.userId;

    const app = queryOne<{ id: string; status: string; user_id: string }>(
      'SELECT id, status, user_id FROM course_nft_applications WHERE id = ? AND course_id = ?',
      [appId, courseId]
    );
    if (!app) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Application not found' },
      });
      return;
    }
    if (app.status !== 'pending') {
      res.status(409).json({
        success: false,
        error: { code: 'INVALID_STATUS', message: `Cannot reject: status is ${app.status}` },
      });
      return;
    }

    execute(
      `UPDATE course_nft_applications
       SET status = 'rejected', reviewed_by = ?, reviewed_at = datetime('now'), review_notes = ?
       WHERE id = ?`,
      [userId, notes ?? null, appId]
    );

    // F22: a rejected application no longer owes its fee. Close the unpaid manual
    // placeholder so it stops showing as "waiting". Card and Stellar attempts stay
    // pending, because money may still arrive for them and must be matched.
    execute(
      `UPDATE payments SET status = 'failed', notes = COALESCE(notes, 'Closed: certificate application rejected'),
              updated_at = datetime('now')
       WHERE application_id = ? AND status = 'pending' AND payment_method = 'manual'`,
      [appId]
    );

    // C2: Notify student (best-effort)
    try {
      const courseRow = queryOne<{ title: string }>('SELECT title FROM courses WHERE id = ?', [courseId]);
      createNotification({
        userId: app.user_id,
        type: 'nft_rejected',
        title: 'Certificate Rejected',
        body: `Your certificate application for "${courseRow?.title ?? 'course'}" was rejected${notes ? `. Reason: ${notes}` : ''}`,
        link: '/student/badges',
      });
    } catch (err) {
      logger.error({ module: 'notification', err }, 'NFT reject emission error');
    }

    res.json({
      success: true,
      data: { applicationId: appId, status: 'rejected', notes: notes ?? null },
    });
  }
);

// ─── POST /courses/:courseId/completions/applications/:appId/mint ─────────────
/**
 * @openapi
 * /courses/{courseId}/completions/applications/{appId}/mint:
 *   post:
 *     tags: [Certificates]
 *     summary: Mint NFT certificate
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: courseId
 *         required: true
 *         schema:
 *           type: string
 *         description: Course ID
 *       - in: path
 *         name: appId
 *         required: true
 *         schema:
 *           type: string
 *         description: Application ID
 *     responses:
 *       '200':
 *         description: NFT minted successfully
 *       '400':
 *         description: Free-tier applications cannot be minted as NFT
 *       '402':
 *         description: Payment required before minting
 *       '404':
 *         description: Application not found
 *       '409':
 *         description: NFT already minted or application not in approved status
 *       '422':
 *         description: Requirements not met or wallet no longer linked
 *       '502':
 *         description: Soroban mint transaction failed
 */
router.post(
  '/courses/:courseId/completions/applications/:appId/mint',
  authenticate,
  requirePermission('certificate.mint'),
  async (req: AuthRequest, res: Response): Promise<void> => {
    const { courseId, appId } = req.params;

    const app = queryOne<{
      id: string; status: string; user_id: string; wallet_address: string;
    }>(
      'SELECT id, status, user_id, wallet_address FROM course_nft_applications WHERE id = ? AND course_id = ?',
      [appId, courseId]
    );
    if (!app) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Application not found' },
      });
      return;
    }
    if (app.status !== 'approved') {
      res.status(409).json({
        success: false,
        error: { code: 'INVALID_STATUS', message: `Cannot mint: application status is ${app.status}` },
      });
      return;
    }

    // Phase 11 C2: Block free-tier applications from NFT minting
    const tierRow = queryOne<{ selected_tier: string }>(
      'SELECT selected_tier FROM course_nft_applications WHERE id = ?',
      [appId]
    );
    if (tierRow?.selected_tier === 'free') {
      res.status(400).json({
        success: false,
        error: { code: ErrorCodes.VALIDATION_ERROR, message: 'Free-tier applications cannot be minted as NFT' },
      });
      return;
    }

    // Phase 11 C1a: Payment gate — block mint if payment required but not confirmed
    const mintPricing = getCoursePricing(courseId);
    if (mintPricing && mintPricing.price_cents > 0) {
      if (!isPaymentSatisfied(appId)) {
        res.status(402).json({
          success: false,
          error: { code: ErrorCodes.PAYMENT_REQUIRED, message: 'Payment required. Certificate payment has not been confirmed.' },
        });
        return;
      }
    }

    // LMS-MINT-J2-001: Re-check eligibility at mint time
    const progress = getCourseProgress(app.user_id, courseId);
    if (!progress.meetsAllRequirements) {
      res.status(422).json({
        success: false,
        error: { code: ErrorCodes.REQUIREMENTS_NOT_MET, message: 'Student no longer meets course requirements' },
        data: { progress },
      });
      return;
    }

    // Re-verify wallet at mint time
    const userRow = queryOne<{ walletAddress: string | null; wallet_linking_status: string | null }>(
      'SELECT walletAddress, wallet_linking_status FROM users WHERE id = ?',
      [app.user_id]
    );
    if (!userRow?.walletAddress || userRow.wallet_linking_status !== 'linked') {
      res.status(422).json({
        success: false,
        error: { code: ErrorCodes.WALLET_NOT_LINKED, message: 'User wallet is no longer linked' },
      });
      return;
    }

    // Idempotency: no already-minted credential for (user, course)
    const existingCred = queryOne<{ id: string }>(
      "SELECT id FROM nft_credentials WHERE user_id = ? AND course_id = ? AND mint_status = 'minted'",
      [app.user_id, courseId]
    );
    if (existingCred) {
      res.status(409).json({
        success: false,
        error: { code: 'ALREADY_MINTED', message: 'NFT already minted for this user and course' },
      });
      return;
    }

    // A switched-off account gets no certificate. Refused before anything is sent or recorded.
    if (isAccountDisabled(app.user_id)) {
      res.status(409).json({
        success: false,
        error: { code: ErrorCodes.ACCOUNT_DISABLED, message: "This learner's account is switched off, so no certificate can be minted to it. Re-enable the account on the Users page first.", applicationId: appId },
      });
      return;
    }

    const contractId = process.env.NFT_CONTRACT_ID;
    if (!contractId) {
      // Not a gateway failure: nothing was sent. A 4xx keeps the reason visible, because the edge proxy
      // replaces 502 bodies and this case stores no failed credential row to read the reason back from.
      res.status(409).json({
        success: false,
        error: { code: 'NFT_NOT_CONFIGURED', message: 'Certificate minting is not set up on this server: no NFT contract is configured (NFT_CONTRACT_ID).', applicationId: appId },
      });
      return;
    }

    // The admin page shows the application's wallet, but the mint goes to the user's
    // current wallet. Say so in the log when they differ (e.g. after an AmmaWallet sign-in).
    if (app.wallet_address && app.wallet_address !== userRow.walletAddress) {
      logger.warn(
        { module: 'mint-course', applicationId: appId, courseId, applicationWallet: app.wallet_address, userWallet: userRow.walletAddress },
        'Application wallet differs from the user wallet; minting to the user wallet'
      );
    }

    // Synchronous mint — throws on any failure
    let txHash: string;
    let sorobanTokenId: number | null = null;
    try {
      const result = await mintCredential({
        userId: app.user_id,
        courseId,
        walletAddress: userRow.walletAddress,
        applicationId: appId,
      });
      txHash = result.txHash;
      sorobanTokenId = result.sorobanTokenId;
    } catch (err: unknown) {
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      // Log the cause so a failed mint can be diagnosed from the API log alone,
      // without a database read (the edge may replace this 502's JSON body).
      logger.error(
        { module: 'mint-course', applicationId: appId, courseId, userId: app.user_id, walletAddress: userRow.walletAddress, error: msg },
        'Course mint failed'
      );
      // Persist a failed credential row so students and admins can see the error state.
      // UPDATE if a failed row already exists (retry scenario), INSERT otherwise.
      const existingFailedCred = queryOne<{ id: string }>(
        "SELECT id FROM nft_credentials WHERE course_id = ? AND application_id = ?",
        [courseId, appId]
      );
      if (existingFailedCred) {
        execute(
          `UPDATE nft_credentials SET mint_status = 'failed', error = ?, updated_at = datetime('now') WHERE id = ?`,
          [msg, existingFailedCred.id]
        );
      } else {
        execute(
          `INSERT INTO nft_credentials
             (id, user_id, quiz_id, wallet_address, mint_status, error, contract_id, network, course_id, application_id)
           VALUES (?, ?, NULL, ?, 'failed', ?, ?, ?, ?, ?)`,
          [uuidv4(), app.user_id, userRow.walletAddress, msg, contractId, mintNetwork(), courseId, appId]
        );
      }
      res.status(502).json({
        success: false,
        error: { code: 'MINT_FAILED', message: `Soroban transaction failed: ${msg}`, applicationId: appId },
      });
      return;
    }

    // LMS-MINT-J2-004: wrap credential insert + application update in transaction
    // F27: a retry after a failed attempt turns that failed row into the minted one, so the
    // admin list does not keep a stale "failed" record next to the certificate.
    const failedRow = queryOne<{ id: string }>(
      "SELECT id FROM nft_credentials WHERE course_id = ? AND application_id = ? AND mint_status = 'failed' ORDER BY created_at DESC LIMIT 1",
      [courseId, appId]
    );
    const credId = failedRow?.id ?? uuidv4();
    const persistMint = db.transaction(() => {
      // Re-check idempotency inside transaction (TOCTOU guard)
      const dup = queryOne<{ id: string }>(
        "SELECT id FROM nft_credentials WHERE user_id = ? AND course_id = ? AND mint_status = 'minted'",
        [app.user_id, courseId]
      );
      if (dup) {
        throw new Error('ALREADY_MINTED');
      }

      if (failedRow) {
        execute(
          `UPDATE nft_credentials
           SET mint_status = 'minted', wallet_address = ?, tx_hash = ?, soroban_token_id = ?, contract_id = ?,
               network = ?, error = NULL, updated_at = datetime('now')
           WHERE id = ?`,
          [userRow.walletAddress, txHash, sorobanTokenId, contractId, mintNetwork(), credId]
        );
        // Older duplicate failed rows for the same application are just noise now.
        execute(
          "DELETE FROM nft_credentials WHERE application_id = ? AND course_id = ? AND mint_status = 'failed' AND id <> ?",
          [appId, courseId, credId]
        );
      } else {
        execute(
          `INSERT INTO nft_credentials
             (id, user_id, quiz_id, wallet_address, mint_status, tx_hash, soroban_token_id, contract_id, network, course_id, application_id)
           VALUES (?, ?, NULL, ?, 'minted', ?, ?, ?, ?, ?, ?)`,
          [credId, app.user_id, userRow.walletAddress, txHash, sorobanTokenId, contractId, mintNetwork(), courseId, appId]
        );
      }

      execute(
        `UPDATE course_nft_applications
         SET status = 'minted', tx_hash = ?, credential_id = ?, reviewed_at = datetime('now')
         WHERE id = ?`,
        [txHash, credId, appId]
      );
    });

    try {
      persistMint();
    } catch (txErr: unknown) {
      const txMsg = txErr instanceof Error ? txErr.message : String(txErr);
      if (txMsg === 'ALREADY_MINTED') {
        res.status(409).json({
          success: false,
          error: { code: 'ALREADY_MINTED', message: 'NFT already minted for this user and course' },
        });
        return;
      }
      throw txErr;
    }

    const courseRow = queryOne<{ title: string }>('SELECT title FROM courses WHERE id = ?', [courseId]);

    // DEMO: fire-and-forget DB hook — logs a pending demo sponsor transfer row.
    // NOT a real sponsor grant. An admin must run demo-sponsor-flow.cjs to execute the testnet TX.
    logDemoSponsorTrigger(appId, app.user_id, courseId, courseRow?.title ?? courseId);

    // C2: Notify student of successful mint (best-effort)
    try {
      createNotification({
        userId: app.user_id,
        type: 'nft_minted',
        title: 'Certificate Issued',
        body: `Your certificate for "${courseRow?.title ?? 'course'}" has been issued`,
        link: '/student/badges',
      });
    } catch (err) {
      logger.error({ module: 'notification', err }, 'NFT mint emission error');
    }

    // C4: Email notification (best-effort, fire-and-forget)
    const studentRow = queryOne<{ email: string; name: string }>(
      'SELECT email, name FROM users WHERE id = ?',
      [app.user_id]
    );
    if (studentRow?.email) {
      sendCertificateMintedEmail({
        to: studentRow.email,
        name: studentRow.name || 'Student',
        courseName: courseRow?.title ?? 'your course',
        credentialId: credId,
        txHash: txHash!,
        network: mintNetwork(),
        userId: app.user_id,
      }).catch((emailErr) => logger.error({ err: emailErr }, 'Failed to send certificate minted email'));
    }

    res.json({
      success: true,
      data: {
        applicationId: appId,
        status: 'minted',
        txHash,
        walletAddress: userRow.walletAddress,
        courseId,
        courseName: courseRow?.title ?? '',
      },
    });
  }
);

export default router;
