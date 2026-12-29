/**
 * cohorts — Phase 11 C3: sponsor cohort admin endpoints.
 */

import { Router, type Response, type NextFunction } from 'express';
import { authenticate } from '../middleware/auth.js';
import { getRequestPermissions, requireAdministrator, requirePermission } from '../middleware/rbac.js';
import type { AuthRequest } from '../types/index.js';
import { ErrorCodes } from '../types/index.js';
import { isAdminTier, isPlatformBillingAdmin } from '../services/administratorPolicy.js';
import { sponsorCourseOptions } from '../services/sponsorPortalService.js';
import { queryOne } from '../config/database.js';
import { ARCHIVED_COURSE_MESSAGE, isCourseArchived } from '../services/courseArchiveService.js';
import { createNotification } from '../services/notificationService.js';
import {
  sponsorRequestLearners, listCohortInvitations, cancelCohortInvitation, listCohortLearnerRequests, decideCohortLearnerRequest,
} from '../services/cohortInvitationService.js';
import {
  createCohort,
  listCohorts,
  getCohort,
  addMembers,
  removeMember,
  bulkApply,
  bulkPay,
  quoteBulkPay,
  transitionCohortStatus,
  getStatusLog,
  bulkInviteToCohort,
  getSpendingReport,
  sendPaymentReminders,
} from '../services/cohortService.js';

const router = Router();

/** A cohort whose course is archived takes no new members or invitations (existing members keep the course). */
function refuseArchivedCohortCourse(cohortId: string, res: Response): boolean {
  const archived = queryOne<{ archived_at: string | null }>(
    'SELECT c.archived_at FROM sponsor_cohorts sc JOIN courses c ON c.id = sc.course_id WHERE sc.id = ?', [cohortId],
  );
  if (!archived?.archived_at) return false;
  res.status(409).json({ success: false, error: { code: ErrorCodes.COURSE_ARCHIVED, message: ARCHIVED_COURSE_MESSAGE } });
  return true;
}

/**
 * Verify cohort ownership for sponsor-tier users.
 * Returns the cohort's sponsor_user_id if the cohort exists, or null if not found.
 */
function getCohortOwner(cohortId: string): string | null {
  const row = queryOne<{ sponsor_user_id: string }>(
    'SELECT sponsor_user_id FROM sponsor_cohorts WHERE id = ?',
    [cohortId],
  );
  return row ? row.sponsor_user_id : null;
}

// POST /admin/cohorts — create cohort
/**
 * @openapi
 * /admin/cohorts:
 *   post:
 *     tags: [Cohorts]
 *     summary: Create cohort
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, courseId]
 *             properties:
 *               name:
 *                 type: string
 *                 description: Cohort name
 *               courseId:
 *                 type: string
 *                 description: Course ID for this cohort
 *               selectedTier:
 *                 type: string
 *                 enum: [free, paid]
 *                 description: Certificate tier for cohort members (defaults to 'free')
 *               memberUserIds:
 *                 type: array
 *                 items:
 *                   type: string
 *                 description: Optional initial member user IDs. Requires administrator access.
 *               startDate:
 *                 type: string
 *                 format: date
 *                 description: Optional cohort start date
 *               endDate:
 *                 type: string
 *                 format: date
 *                 description: Optional cohort end date
 *     responses:
 *       '201':
 *         description: Cohort created successfully
 *       '400':
 *         description: Validation error or tier not available
 *       '404':
 *         description: Course not found
 */
router.post('/admin/cohorts', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response): void => {
  const { name, courseId, selectedTier, memberUserIds, startDate, endDate } = req.body;

  if (!name || !courseId) {
    res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'name and courseId are required' } });
    return;
  }

  if (selectedTier && selectedTier !== 'free' && selectedTier !== 'paid') {
    res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: "selectedTier must be 'free' or 'paid'" } });
    return;
  }

  if (memberUserIds != null && (!Array.isArray(memberUserIds) || memberUserIds.some(id => typeof id !== 'string'))) {
    res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'memberUserIds must be an array of user IDs' } });
    return;
  }
  // Membership delegates access to learner records. Only an administrator can grant it.
  if (memberUserIds?.length && !isAdminTier(req)) {
    res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'An administrator must add cohort members' } });
    return;
  }

  // An archived course (suspended or replaced) takes no new cohorts.
  if (typeof courseId === 'string' && isCourseArchived(courseId)) {
    res.status(409).json({ success: false, error: { code: ErrorCodes.COURSE_ARCHIVED, message: ARCHIVED_COURSE_MESSAGE } });
    return;
  }
  if (!isAdminTier(req) && !sponsorCourseOptions(req.user!.userId).some(c => c.id === courseId)) {
    res.status(403).json({success:false,error:{code:ErrorCodes.FORBIDDEN,message:'Course is not available for sponsorship'}});return;
  }
  // An administrator may create the cohort for a sponsor, for example one who signs in with AmmaWallet.
  let sponsorUserId = req.user!.userId;
  if (req.body.sponsorUserId != null && req.body.sponsorUserId !== req.user!.userId) {
    if (!isAdminTier(req)) {
      res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'Only an administrator can create a cohort for another sponsor' } });
      return;
    }
    const isSponsor = typeof req.body.sponsorUserId === 'string'
      && !!queryOne('SELECT 1 FROM user_roles WHERE user_id = ? AND role_id = ?', [req.body.sponsorUserId, 'role_sponsor']);
    if (!isSponsor) {
      res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'sponsorUserId must be a user with the sponsor role' } });
      return;
    }
    sponsorUserId = req.body.sponsorUserId;
  }
  try {
    const cohort = createCohort({
      name,
      sponsorUserId,
      courseId,
      selectedTier: selectedTier || 'free',
      memberUserIds,
      startDate,
      endDate,
    });
    res.status(201).json({ success: true, data: cohort });
  } catch (err: any) {
    if (err.code === 'NOT_FOUND') {
      res.status(404).json({ success: false, error: { code: ErrorCodes.NOT_FOUND, message: err.message } });
    } else if (err.code === 'TIER_NOT_AVAILABLE') {
      res.status(400).json({ success: false, error: { code: ErrorCodes.TIER_NOT_AVAILABLE, message: err.message } });
    } else {
      res.status(500).json({ success: false, error: { code: ErrorCodes.INTERNAL_ERROR, message: 'Internal error' } });
    }
  }
});

// GET /admin/cohorts — list cohorts
/**
 * @openapi
 * /admin/cohorts:
 *   get:
 *     tags: [Cohorts]
 *     summary: List cohorts
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: courseId
 *         required: false
 *         schema:
 *           type: string
 *         description: Filter cohorts by course ID
 *     responses:
 *       '200':
 *         description: List of cohorts with total count
 */
router.get('/admin/cohorts', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response): void => {
  const courseId = req.query.courseId as string | undefined;
  const filters: { courseId?: string; sponsorUserId?: string } = {};
  if (courseId) filters.courseId = courseId;
  if (!isAdminTier(req) || req.query.view === 'own') {
    filters.sponsorUserId = req.user!.userId;
  }
  const cohorts = listCohorts(Object.keys(filters).length > 0 ? filters : undefined);
  res.json({ success: true, data: { cohorts, total: cohorts.length } });
});

// GET /admin/cohorts/spending-report — spending report (MUST be before :cohortId)
/**
 * @openapi
 * /admin/cohorts/spending-report:
 *   get:
 *     tags: [Cohorts]
 *     summary: Get spending report
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       '200':
 *         description: Aggregated sponsor spending report across all cohorts
 */
router.get('/admin/cohorts/spending-report', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response): void => {
  const canReadPlatformBilling = isPlatformBillingAdmin(req) && getRequestPermissions(req).has('billing.view_all');
  const sponsorUserId = canReadPlatformBilling ? undefined : req.user!.userId;
  const report = getSpendingReport(sponsorUserId);
  res.json({ success: true, data: report });
});

// GET /admin/cohorts/:cohortId — get cohort detail
/**
 * @openapi
 * /admin/cohorts/{cohortId}:
 *   get:
 *     tags: [Cohorts]
 *     summary: Get cohort detail
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: cohortId
 *         required: true
 *         schema:
 *           type: string
 *         description: Cohort ID
 *     responses:
 *       '200':
 *         description: Cohort details including members and completion stats
 *       '404':
 *         description: Cohort not found
 */
router.get('/admin/cohorts/:cohortId', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response): void => {
  const owner = getCohortOwner(req.params.cohortId);
  if (owner === null) {
    res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: 'Cohort not found' } });
    return;
  }
  if (!isAdminTier(req) && owner !== req.user!.userId) {
    res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'Not authorized to access this cohort' } });
    return;
  }
  const result = getCohort(req.params.cohortId);
  if (!result) {
    res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: 'Cohort not found' } });
    return;
  }
  res.json({ success: true, data: result });
});

// POST /admin/cohorts/:cohortId/members — add members
/**
 * @openapi
 * /admin/cohorts/{cohortId}/members:
 *   post:
 *     tags: [Cohorts]
 *     summary: Add members to cohort
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: cohortId
 *         required: true
 *         schema:
 *           type: string
 *         description: Cohort ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userIds]
 *             properties:
 *               userIds:
 *                 type: array
 *                 items:
 *                   type: string
 *                 description: Array of user IDs to add to the cohort
 *     responses:
 *       '200':
 *         description: Members added successfully
 *       '403':
 *         description: Administrator role required
 *       '400':
 *         description: userIds array is required
 *       '404':
 *         description: Cohort not found
 */
router.post('/admin/cohorts/:cohortId/members', authenticate, requirePermission('cohort.manage'), requireAdministrator, (req: AuthRequest, res: Response): void => {
  const { userIds } = req.body;
  if (!Array.isArray(userIds) || userIds.length === 0) {
    res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'userIds array is required' } });
    return;
  }
  if (refuseArchivedCohortCourse(req.params.cohortId, res)) return;
  try {
    const result = addMembers(req.params.cohortId, userIds);
    res.json({ success: true, data: result });
  } catch (err: any) {
    if (err.code === 'COHORT_NOT_FOUND') {
      res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: err.message } });
    } else {
      res.status(500).json({ success: false, error: { code: ErrorCodes.INTERNAL_ERROR, message: 'Internal error' } });
    }
  }
});

// DELETE /admin/cohorts/:cohortId/members/:userId — remove member
/**
 * @openapi
 * /admin/cohorts/{cohortId}/members/{userId}:
 *   delete:
 *     tags: [Cohorts]
 *     summary: Remove member from cohort
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: cohortId
 *         required: true
 *         schema:
 *           type: string
 *         description: Cohort ID
 *       - in: path
 *         name: userId
 *         required: true
 *         schema:
 *           type: string
 *         description: User ID to remove
 *     responses:
 *       '200':
 *         description: Member removed successfully
 *       '404':
 *         description: Member not found in cohort
 */
router.delete('/admin/cohorts/:cohortId/members/:userId', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response): void => {
  const owner = getCohortOwner(req.params.cohortId);
  if (owner === null) {
    res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: 'Cohort not found' } });
    return;
  }
  if (!isAdminTier(req) && owner !== req.user!.userId) {
    res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'Not authorized to access this cohort' } });
    return;
  }
  const removed = removeMember(req.params.cohortId, req.params.userId);
  if (!removed) {
    res.status(404).json({ success: false, error: { code: ErrorCodes.NOT_FOUND, message: 'Member not found in cohort' } });
    return;
  }
  res.json({ success: true, data: { removed: true } });
});

// POST /admin/cohorts/:cohortId/apply — bulk-apply
/**
 * @openapi
 * /admin/cohorts/{cohortId}/apply:
 *   post:
 *     tags: [Cohorts]
 *     summary: Bulk apply for certificates
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: cohortId
 *         required: true
 *         schema:
 *           type: string
 *         description: Cohort ID
 *     responses:
 *       '200':
 *         description: Bulk certificate applications created for all eligible cohort members
 *       '400':
 *         description: Cohort is empty
 *       '404':
 *         description: Cohort not found
 */
router.post('/admin/cohorts/:cohortId/apply', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response): void => {
  const owner = getCohortOwner(req.params.cohortId);
  if (owner === null) {
    res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: 'Cohort not found' } });
    return;
  }
  if (!isAdminTier(req) && owner !== req.user!.userId) {
    res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'Not authorized to access this cohort' } });
    return;
  }
  try {
    const result = bulkApply(req.params.cohortId, req.user!.userId);
    res.json({ success: true, data: result });
  } catch (err: any) {
    if (err.code === 'COHORT_NOT_FOUND') {
      res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: err.message } });
    } else if (err.code === 'COHORT_EMPTY') {
      res.status(400).json({ success: false, error: { code: ErrorCodes.COHORT_EMPTY, message: err.message } });
    } else {
      res.status(500).json({ success: false, error: { code: ErrorCodes.INTERNAL_ERROR, message: 'Internal error' } });
    }
  }
});

// GET /admin/cohorts/:cohortId/pay/quote — what Create Payment would charge (UX-001)
/**
 * @openapi
 * /admin/cohorts/{cohortId}/pay/quote:
 *   get:
 *     tags: [Cohorts]
 *     summary: Quote the bulk payment before creating it
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: cohortId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: amountCents, currency and memberCount, as bulk-pay would charge them
 *       '400':
 *         description: Free-tier cohort or no applied members
 *       '404':
 *         description: Cohort not found
 *       '409':
 *         description: Cohort payment already processed
 */
router.get('/admin/cohorts/:cohortId/pay/quote', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response): void => {
  const owner = getCohortOwner(req.params.cohortId);
  if (owner === null) {
    res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: 'Cohort not found' } });
    return;
  }
  const canRequestPlatformPayment = isPlatformBillingAdmin(req) && getRequestPermissions(req).has('billing.confirm');
  if (owner !== req.user!.userId && !canRequestPlatformPayment) {
    res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'Not authorized to access this cohort' } });
    return;
  }
  try {
    res.json({ success: true, data: quoteBulkPay(req.params.cohortId) });
  } catch (err: any) {
    sendBulkPayError(res, err);
  }
});

// POST /admin/cohorts/:cohortId/pay — bulk payment
/**
 * @openapi
 * /admin/cohorts/{cohortId}/pay:
 *   post:
 *     tags: [Cohorts]
 *     summary: Record bulk payment
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: cohortId
 *         required: true
 *         schema:
 *           type: string
 *         description: Cohort ID
 *     responses:
 *       '201':
 *         description: Bulk payment recorded for all cohort members
 *       '400':
 *         description: Validation error or cohort is empty
 *       '404':
 *         description: Cohort not found
 *       '409':
 *         description: Cohort payment already processed
 */
router.post('/admin/cohorts/:cohortId/pay', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response): void => {
  const owner = getCohortOwner(req.params.cohortId);
  if (owner === null) {
    res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: 'Cohort not found' } });
    return;
  }
  const canRequestPlatformPayment = isPlatformBillingAdmin(req) && getRequestPermissions(req).has('billing.confirm');
  if (owner !== req.user!.userId && !canRequestPlatformPayment) {
    res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'Not authorized to access this cohort' } });
    return;
  }
  try {
    const result = bulkPay(req.params.cohortId, req.user!.userId);
    res.status(201).json({ success: true, data: result });
  } catch (err: any) {
    sendBulkPayError(res, err);
  }
});

function sendBulkPayError(res: Response, err: any): void {
  if (err.code === 'COHORT_NOT_FOUND') {
    res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: err.message } });
  } else if (err.code === 'VALIDATION_ERROR') {
    res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: err.message } });
  } else if (err.code === 'COHORT_ALREADY_PAID') {
    res.status(409).json({ success: false, error: { code: ErrorCodes.COHORT_ALREADY_PAID, message: err.message } });
  } else if (err.code === 'COHORT_EMPTY') {
    res.status(400).json({ success: false, error: { code: ErrorCodes.COHORT_EMPTY, message: err.message } });
  } else {
    res.status(500).json({ success: false, error: { code: ErrorCodes.INTERNAL_ERROR, message: 'Internal error' } });
  }
}

// PATCH /admin/cohorts/:cohortId/status — admin override
/**
 * @openapi
 * /admin/cohorts/{cohortId}/status:
 *   patch:
 *     tags: [Cohorts]
 *     summary: Override cohort status
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: cohortId
 *         required: true
 *         schema:
 *           type: string
 *         description: Cohort ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status:
 *                 type: string
 *                 enum: [active, completed]
 *                 description: Target status to transition to
 *               reason:
 *                 type: string
 *                 description: Optional reason for the status override
 *     responses:
 *       '200':
 *         description: Cohort status updated
 *       '400':
 *         description: Invalid status value or invalid transition
 */
router.patch('/admin/cohorts/:cohortId/status', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response): void => {
  const owner = getCohortOwner(req.params.cohortId);
  if (owner === null) {
    res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: 'Cohort not found' } });
    return;
  }
  if (!isAdminTier(req) && owner !== req.user!.userId) {
    res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'Not authorized to access this cohort' } });
    return;
  }
  const { status, reason } = req.body;
  if (!status || (status !== 'active' && status !== 'completed')) {
    res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: "status must be 'active' or 'completed'" } });
    return;
  }

  const transitioned = transitionCohortStatus(
    req.params.cohortId,
    status,
    `admin:${req.user!.userId}`,
    reason,
  );

  if (!transitioned) {
    res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'Invalid status transition' } });
    return;
  }

  res.json({ success: true, data: { cohortId: req.params.cohortId, status } });
});

// GET /admin/cohorts/:cohortId/status-log — transition history
/**
 * @openapi
 * /admin/cohorts/{cohortId}/status-log:
 *   get:
 *     tags: [Cohorts]
 *     summary: Get status transition history
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: cohortId
 *         required: true
 *         schema:
 *           type: string
 *         description: Cohort ID
 *     responses:
 *       '200':
 *         description: Chronological log of all status transitions for the cohort
 */
router.get('/admin/cohorts/:cohortId/status-log', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response): void => {
  const owner = getCohortOwner(req.params.cohortId);
  if (owner === null) {
    res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: 'Cohort not found' } });
    return;
  }
  if (!isAdminTier(req) && owner !== req.user!.userId) {
    res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'Not authorized to access this cohort' } });
    return;
  }
  const log = getStatusLog(req.params.cohortId);
  res.json({ success: true, data: { log } });
});

// POST /admin/cohorts/:cohortId/invite — bulk invite emails to cohort
/**
 * @openapi
 * /admin/cohorts/{cohortId}/invite:
 *   post:
 *     tags: [Cohorts]
 *     summary: Bulk email invite
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: cohortId
 *         required: true
 *         schema:
 *           type: string
 *         description: Cohort ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [emails]
 *             properties:
 *               emails:
 *                 type: array
 *                 items:
 *                   type: string
 *                   format: email
 *                 description: Array of email addresses to invite
 *     responses:
 *       '200':
 *         description: Invitations sent to all provided email addresses
 *       '403':
 *         description: Administrator role required
 *       '400':
 *         description: emails array is required
 *       '404':
 *         description: Cohort not found
 */
// Admin-only adding (user decision 29 Dec 2026): a sponsor's invite becomes a request that an administrator approves
// (which adds the learner) or rejects. Administrators fall through to the direct invite below.
router.post('/admin/cohorts/:cohortId/invite', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response, next: NextFunction): void => {
  // Applies to the sponsor request and the administrator invite alike.
  if (refuseArchivedCohortCourse(req.params.cohortId, res)) return;
  if (isAdminTier(req)) { next(); return; }
  const { emails } = req.body ?? {};
  if (!Array.isArray(emails) || emails.length === 0) {
    res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'emails array is required' } });
    return;
  }
  const result = sponsorRequestLearners(req.params.cohortId, req.user!.userId, emails);
  if (!result) {
    // Same contract as the other cohort routes: 404 when it doesn't exist, 403 when it is another sponsor's.
    const exists = getCohortOwner(req.params.cohortId) !== null;
    res.status(exists ? 403 : 404).json({ success: false, error: exists
      ? { code: ErrorCodes.FORBIDDEN, message: 'Not your cohort' }
      : { code: ErrorCodes.COHORT_NOT_FOUND, message: 'Cohort not found' } });
    return;
  }
  res.json({ success: true, data: { ...result, pendingAdminApproval: true } });
});

/** Administrators: sponsors' requests to add learners. ?status=all includes decided ones. */
router.get('/admin/cohort-learner-requests', authenticate, requirePermission('cohort.manage'), requireAdministrator, (req: AuthRequest, res: Response): void => {
  res.json({ success: true, data: { requests: listCohortLearnerRequests(req.query.status === 'all' ? 'all' : 'pending') } });
});

router.post('/admin/cohort-learner-requests/:requestId/:decision', authenticate, requirePermission('cohort.manage'), requireAdministrator, (req: AuthRequest, res: Response): void => {
  const { requestId, decision } = req.params;
  if (decision !== 'approve' && decision !== 'reject') {
    res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'Use approve or reject' } });
    return;
  }
  const pending = queryOne<{ cohort_id: string }>("SELECT cohort_id FROM cohort_learner_requests WHERE id = ? AND status = 'pending'", [requestId]);
  if (!pending) {
    res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Request not found or already decided.' } });
    return;
  }
  if (decision === 'approve' && refuseArchivedCohortCourse(pending.cohort_id, res)) return;
  const decided = decideCohortLearnerRequest(requestId, req.user!.userId, decision === 'approve');
  if (!decided) {
    res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Request not found or already decided.' } });
    return;
  }
  let result: ReturnType<typeof bulkInviteToCohort> | null = null;
  if (decision === 'approve') {
    result = bulkInviteToCohort(decided.cohortId, [decided.email]);
    try {
      const learner = queryOne<{ id: string }>('SELECT id FROM users WHERE LOWER(email) = ?', [decided.email]);
      if (learner && result.added > 0) {
        createNotification({ userId: learner.id, type: 'cohort_invited', title: 'Added to a cohort',
          body: `You have been added to the sponsored cohort "${decided.cohortName}".`, link: '/student' });
      }
    } catch { /* best-effort */ }
  }
  try {
    createNotification({ userId: decided.requestedBy, type: 'cohort_learner_request',
      title: decision === 'approve' ? 'Learner request approved' : 'Learner request declined',
      body: decision === 'approve'
        ? `An administrator approved your request for "${decided.cohortName}".`
        : `An administrator declined your request for "${decided.cohortName}".`,
      link: '/sponsor/cohorts' });
  } catch { /* best-effort */ }
  res.json({ success: true, data: { status: decision === 'approve' ? 'approved' : 'rejected', result } });
});

router.get('/admin/cohorts/:cohortId/invitations', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response): void => {
  const rows = listCohortInvitations(req.params.cohortId, req.user!.userId);
  if (!rows) { res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: 'Cohort not found' } }); return; }
  res.json({ success: true, data: { invitations: rows } });
});

router.delete('/admin/cohorts/:cohortId/invitations/:invitationId', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response): void => {
  if (!cancelCohortInvitation(req.params.cohortId, req.user!.userId, req.params.invitationId)) {
    res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Invitation not found or already answered.' } });
    return;
  }
  res.json({ success: true, data: { status: 'cancelled' } });
});

router.post('/admin/cohorts/:cohortId/invite', authenticate, requirePermission('cohort.manage'), requireAdministrator, (req: AuthRequest, res: Response): void => {
  if (getCohortOwner(req.params.cohortId) === null) {
    res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: 'Cohort not found' } });
    return;
  }
  const { emails } = req.body;
  if (!Array.isArray(emails) || emails.length === 0) {
    res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'emails array is required' } });
    return;
  }
  try {
    const result = bulkInviteToCohort(req.params.cohortId, emails);

    // Phase 23 C3: Emit cohort_invited notifications (best-effort)
    try {
      const cohortInfo = queryOne<{ name: string }>(
        'SELECT name FROM sponsor_cohorts WHERE id = ?',
        [req.params.cohortId]
      );
      for (const email of emails) {
        const user = queryOne<{ id: string }>('SELECT id FROM users WHERE email = ?', [email]);
        if (user) {
          createNotification({
            userId: user.id,
            type: 'cohort_invited',
            title: 'Cohort Invitation',
            body: `You have been invited to cohort "${cohortInfo?.name ?? 'a cohort'}"`,
          });
        }
      }
    } catch {
      // best-effort
    }

    res.json({ success: true, data: result });
  } catch (err: any) {
    if (err.code === 'COHORT_NOT_FOUND') {
      res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: err.message } });
    } else {
      res.status(500).json({ success: false, error: { code: ErrorCodes.INTERNAL_ERROR, message: 'Internal error' } });
    }
  }
});

// POST /admin/cohorts/:cohortId/send-reminder — send payment reminders
/**
 * @openapi
 * /admin/cohorts/{cohortId}/send-reminder:
 *   post:
 *     tags: [Cohorts]
 *     summary: Send payment reminders
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: cohortId
 *         required: true
 *         schema:
 *           type: string
 *         description: Cohort ID
 *     responses:
 *       '200':
 *         description: Payment reminder emails sent to cohort members with pending payments
 *       '404':
 *         description: Cohort not found
 */
router.post('/admin/cohorts/:cohortId/send-reminder', authenticate, requirePermission('cohort.manage'), (req: AuthRequest, res: Response): void => {
  const owner = getCohortOwner(req.params.cohortId);
  if (owner === null) {
    res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: 'Cohort not found' } });
    return;
  }
  if (!isAdminTier(req) && owner !== req.user!.userId) {
    res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'Not authorized to access this cohort' } });
    return;
  }
  try {
    const result = sendPaymentReminders(req.params.cohortId);
    res.json({ success: true, data: result });
  } catch (err: any) {
    if (err.code === 'COHORT_NOT_FOUND') {
      res.status(404).json({ success: false, error: { code: ErrorCodes.COHORT_NOT_FOUND, message: err.message } });
    } else {
      res.status(500).json({ success: false, error: { code: ErrorCodes.INTERNAL_ERROR, message: 'Internal error' } });
    }
  }
});

export default router;
