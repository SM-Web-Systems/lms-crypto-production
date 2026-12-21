import { awardSuperStudentIfEligible } from '../services/earnedRoleService.js';
/**
 * Lesson completion routes.
 * Mounted at /api/v1 (full paths include /courses/:courseId/lessons/...).
 *
 * POST /courses/:courseId/lessons/:itemId/complete
 *   — authenticated user marks own lesson item complete
 * POST /courses/:courseId/students/:userId/lessons/:itemId/complete
 *   — admin or assigned lecturer marks an item complete for a specific student
 * GET  /courses/:courseId/lessons/completions
 *   — student: own completions; admin/lecturer: all (or ?userId= filtered)
 */

import { Router, Response, type NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { authenticate } from '../middleware/auth.js';
import { requireCourseScope, getUserPermissions } from '../middleware/rbac.js';
import { canAccessCourse } from '../services/courseAccessService.js';
import { requirePermission } from '../middleware/rbac.js';
import { db, queryOne, query, execute } from '../config/database.js';
import { AuthRequest, ErrorCodes } from '../types/index.js';
import { findSectionForItem, parseFlatSections } from '../utils/courseHelpers.js';
import { createNotification } from '../services/notificationService.js';
import { produceOutboxEvent, processPendingEvents } from '../services/rewards/rewardEligibilityService.js';
import { isCourseCompleteForReward } from '../services/courseCompletionService.js';
import {
  OfflineLearningError, inspectOfflineLease, issueOfflineLease, prepareOfflineReadings, syncOfflineProgress,
} from '../services/offlineLearningService.js';
import logger from '../utils/logger.js';
import rateLimit from 'express-rate-limit';

// Reconnecting phones send queued progress one action at a time; cap each learner so a burst of
// reconnects (or a tampered client) cannot flood the server. Clients back off on 429 using Retry-After.
const offlineSyncLimiter = rateLimit({
  windowMs: 60_000,
  limit: process.env.NODE_ENV === 'production' ? 60 : 5000,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => (req as AuthRequest).user?.userId ?? 'anonymous',
  message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many offline updates. The app will retry shortly.' } },
});

/**
 * Phase E4: Super-Student auto-unlock.
 * After each lesson completion, check if the user has completed enough courses
 * to earn the super-student role. Threshold is tenant-configurable (default 3).
 */
function checkSuperStudentPromotion(userId:string):void {
  try { awardSuperStudentIfEligible(userId); }
  catch { /* Award transaction rolled back; preserve the successful lesson write. */ }
}

const router = Router();

function completeOwnLesson(userId: string, courseId: string, itemId: string, sectionId: string): boolean {
  const changed = execute(
    `INSERT INTO lesson_completions (id, user_id, course_id, item_id, section_id, marked_by, progress_pct)
     VALUES (?, ?, ?, ?, ?, ?, 100)
     ON CONFLICT (user_id, course_id, item_id)
     DO UPDATE SET completed_at = datetime('now'), marked_by = excluded.marked_by, progress_pct = 100
     WHERE completed_at IS NULL`,
    [uuidv4(), userId, courseId, itemId, sectionId, userId],
  );
  // The caller commits completion and its reward event in the same transaction.
  if (isCourseCompleteForReward(userId, courseId)) produceOutboxEvent('course_completion', courseId, userId);
  return changed > 0;
}

function saveOwnLessonProgress(
  userId: string, courseId: string, itemId: string, sectionId: string,
  positionSeconds: number, progressPercent: number, offline = false,
) {
  execute(
    `INSERT INTO lesson_completions (id, user_id, course_id, item_id, section_id, marked_by, completed_at, progress_pct, last_position_s)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
     ON CONFLICT (user_id, course_id, item_id)
     DO UPDATE SET progress_pct = CASE WHEN completed_at IS NOT NULL THEN 100
       ELSE MAX(COALESCE(progress_pct, 0), excluded.progress_pct) END,
       last_position_s = CASE WHEN ? THEN MAX(COALESCE(last_position_s, 0), excluded.last_position_s)
         ELSE excluded.last_position_s END`,
    [uuidv4(), userId, courseId, itemId, sectionId, userId, progressPercent, positionSeconds, Number(offline)],
  );
}

function afterOwnLessonCompletion(courseId: string, callerId: string, sectionsJson: string) {
  // Phase E4: check super-student auto-unlock (best-effort, outside transaction)
  checkSuperStudentPromotion(callerId);

  // Process pending outbox events (retryable, outside transaction)
  try {
    processPendingEvents();
  } catch (err) {
    logger.error({ module: 'reward-eligibility', err, courseId, callerId }, 'Reward event processing failed');
  }

  // F6: Notify teachers when a class member completes an entire course (best-effort)
  try {
    // Count total items in the course from sections JSON
    let totalItems = 0;
    try {
      const sections = parseFlatSections(sectionsJson || '[]');
      for (const section of sections) {
        totalItems += section.items.length;
      }
    } catch { /* invalid JSON */ }

    // Count completed items for this user+course
    const completedRow = queryOne<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM lesson_completions
       WHERE user_id = ? AND course_id = ? AND completed_at IS NOT NULL`,
      [callerId, courseId],
    );
    const completedItems = completedRow?.cnt ?? 0;

    // Only fire the notification when the student has completed ALL items in the course
    if (totalItems > 0 && completedItems >= totalItems) {
      const memberships = query<{ group_id: string; owner_user_id: string }>(
        `SELECT ug.id as group_id, ug.owner_user_id FROM user_groups ug
         JOIN user_group_members ugm ON ug.id = ugm.group_id
         WHERE ugm.user_id = ? AND ug.group_type = 'class'`,
        [callerId],
      );
      const studentRow = queryOne<{ name: string }>('SELECT name FROM users WHERE id = ?', [callerId]);
      for (const membership of memberships) {
        createNotification({
          userId: membership.owner_user_id,
          type: 'class_completion',
          title: 'Class Member Completed Course',
          body: `${studentRow?.name ?? 'A student'} completed the course in your class.`,
        });
      }
    }
  } catch { /* best-effort */ }
}

function offlineResponse(res: Response, work: () => unknown) {
  res.set('Cache-Control', 'no-store');
  try {
    res.json({success: true, data: work()});
  } catch (error) {
    if (!(error instanceof OfflineLearningError)) throw error;
    res.status(error.status).json({success: false, error: {code: error.code, message: error.message}});
  }
}

router.post('/courses/:courseId/offline-lease', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  const token = (req as AuthRequest).authToken!;
  try {
    // GitHub readings are fetched (or read from the content cache) before the lease transaction, which must stay synchronous.
    const readings = await prepareOfflineReadings(req.user!, token, req.params.courseId).catch((error: unknown) => {
      if (error instanceof OfflineLearningError) return new Map<string, string>();
      throw error;
    });
    offlineResponse(res, () => issueOfflineLease(req.user!, token, req.params.courseId, readings));
  } catch (error) { next(error); }
});

router.get('/courses/:courseId/offline-lease/:leaseId', authenticate, (req: AuthRequest, res: Response) => {
  offlineResponse(res, () => inspectOfflineLease(
    req.user!, (req as AuthRequest).authToken!, req.params.courseId, req.params.leaseId,
  ));
});

router.put('/courses/:courseId/offline-progress', authenticate, offlineSyncLimiter, (req: AuthRequest, res: Response) => {
  const actor = req.user!;
  const courseId = req.params.courseId;
  offlineResponse(res, () => {
    const result = syncOfflineProgress(actor, (req as AuthRequest).authToken!, courseId, req.body,
      (sectionId, operation) => {
        if (operation.kind === 'complete') return completeOwnLesson(actor.userId, courseId, operation.itemId, sectionId);
        saveOwnLessonProgress(actor.userId, courseId, operation.itemId, sectionId,
          operation.positionSeconds, operation.progressPercent, true);
        return false;
      });
    if (result.completed) afterOwnLessonCompletion(courseId, actor.userId, result.sections);
    return result.progress;
  });
});

// ─── POST /courses/:courseId/lessons/:itemId/complete (self-mark) ──────────────
/**
 * @openapi
 * /courses/{courseId}/lessons/{itemId}/complete:
 *   post:
 *     tags: [Lessons]
 *     summary: Mark lesson item complete
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: courseId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: itemId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Lesson marked complete }
 *       403: { description: Not enrolled in course }
 *       404: { description: Course or lesson item not found }
 */
router.post(
  '/courses/:courseId/lessons/:itemId/complete',
  authenticate,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const callerId = req.user!.userId;
    const permissions = new Set(getUserPermissions(callerId));
    const { courseId, itemId } = req.params;

    const course = queryOne<{ id: string; course_code: string; sections: string }>(
      'SELECT id, course_code, sections FROM courses WHERE id = ?',
      [courseId]
    );
    if (!course) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Course not found' },
      });
      return;
    }

    if (!permissions.has('course.view') || !(canAccessCourse(callerId, courseId, permissions, 'enrolled')
      || canAccessCourse(callerId, courseId, permissions, 'staff'))) {
      res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'You do not have learning access to this course' } });
      return;
    }

    const sectionId = findSectionForItem(course.sections, itemId);
    if (!sectionId) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Lesson item not found in course' },
      });
      return;
    }

    const item = parseFlatSections(course.sections).flatMap((section) => section.items).find((item) => item.id === itemId);
    if (item?.type === 'quiz' || item?.type === 'assignment') {
      res.status(409).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'Assessment lessons complete after a quiz pass or instructor approval' } });
      return;
    }

    const atomicWrite = db.transaction(() => completeOwnLesson(callerId, courseId, itemId, sectionId));

    try {
      atomicWrite();
    } catch (err) {
      logger.error({ module: 'lesson-completion', err, courseId, callerId }, 'Atomic lesson completion + outbox write failed');
      res.status(500).json({
        success: false,
        error: { code: ErrorCodes.INTERNAL_ERROR, message: 'Failed to complete lesson' },
      });
      return;
    }

    afterOwnLessonCompletion(courseId, callerId, course.sections);

    res.json({ success: true, data: { userId: callerId, courseId, itemId, sectionId } });
  }
);

// ─── POST /courses/:courseId/students/:userId/lessons/:itemId/complete ─────────
/**
 * @openapi
 * /courses/{courseId}/students/{userId}/lessons/{itemId}/complete:
 *   post:
 *     tags: [Lessons]
 *     summary: Admin/lecturer marks lesson complete for student
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: courseId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: itemId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Lesson marked complete for student }
 *       403: { description: Requires course.grade }
 *       404: { description: Course, user, or lesson item not found }
 */
router.post(
  '/courses/:courseId/students/:userId/lessons/:itemId/complete',
  authenticate,
  requirePermission('course.grade'),
  requireCourseScope,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const callerId = req.user!.userId;
    const { courseId, userId, itemId } = req.params;

    const course = queryOne<{ id: string; sections: string }>(
      'SELECT id, sections FROM courses WHERE id = ?',
      [courseId]
    );
    if (!course) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Course not found' },
      });
      return;
    }

    const targetUser = queryOne<{ id: string }>(
      'SELECT id FROM users WHERE id = ?',
      [userId]
    );
    if (!targetUser) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'User not found' },
      });
      return;
    }

    const sectionId = findSectionForItem(course.sections, itemId);
    if (!sectionId) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Lesson item not found in course' },
      });
      return;
    }

    // W04-R1 F1: Atomic transaction — primary write + course_completion outbox event
    const staffMarkWrite = db.transaction(() => {
      execute(
        `INSERT INTO lesson_completions (id, user_id, course_id, item_id, section_id, marked_by, progress_pct)
         VALUES (?, ?, ?, ?, ?, ?, 100)
         ON CONFLICT (user_id, course_id, item_id)
         DO UPDATE SET completed_at = datetime('now'), marked_by = excluded.marked_by, progress_pct = 100
         WHERE completed_at IS NULL`,
        [uuidv4(), userId, courseId, itemId, sectionId, callerId]
      );

      // W04-R1 F1: Only emit course_completion when the TARGET LEARNER's course is genuinely complete.
      // Use userId (the learner) not callerId (the staff reviewer) — critical identity invariant.
      if (isCourseCompleteForReward(userId, courseId)) {
        produceOutboxEvent('course_completion', courseId, userId);
      }
    });

    try {
      staffMarkWrite();
    } catch (err) {
      logger.error({ module: 'staff-lesson-completion', err, courseId, userId }, 'Atomic staff lesson completion + outbox write failed');
      res.status(500).json({
        success: false,
        error: { code: ErrorCodes.INTERNAL_ERROR, message: 'Failed to complete lesson' },
      });
      return;
    }

    // Process pending outbox events (retryable, outside transaction)
    try {
      processPendingEvents();
    } catch (err) {
      logger.error({ module: 'reward-eligibility', err, courseId, userId }, 'Reward event processing failed');
    }

    res.json({ success: true, data: { userId, courseId, itemId, sectionId } });
  }
);

// ─── PUT /courses/:courseId/lessons/:itemId/progress ─────────────────────────
/**
 * @openapi
 * /courses/{courseId}/lessons/{itemId}/progress:
 *   put:
 *     tags: [Lessons]
 *     summary: Save audio playback position
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: courseId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: itemId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [positionSeconds, progressPercent]
 *             properties:
 *               positionSeconds: { type: number, description: Playback position in seconds }
 *               progressPercent: { type: number, minimum: 0, maximum: 100 }
 *     responses:
 *       200: { description: Progress saved }
 *       400: { description: Invalid positionSeconds or progressPercent }
 *       403: { description: Not enrolled in course }
 *       404: { description: Course or lesson item not found }
 */
router.put(
  '/courses/:courseId/lessons/:itemId/progress',
  authenticate,
  (req: AuthRequest, res: Response): void => {
    const callerId = req.user!.userId;
    const permissions = new Set(getUserPermissions(callerId));
    const { courseId, itemId } = req.params;
    const { positionSeconds, progressPercent } = req.body;

    if (typeof positionSeconds !== 'number' || !Number.isSafeInteger(positionSeconds) || positionSeconds < 0) {
      res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'positionSeconds must be an integer >= 0' } });
      return;
    }
    if (typeof progressPercent !== 'number' || !Number.isInteger(progressPercent) || progressPercent < 0 || progressPercent > 100) {
      res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'progressPercent must be an integer 0-100' } });
      return;
    }

    const course = queryOne<{ id: string; course_code: string; sections: string }>(
      'SELECT id, course_code, sections FROM courses WHERE id = ?', [courseId]);
    if (!course) {
      res.status(404).json({ success: false, error: { code: ErrorCodes.NOT_FOUND, message: 'Course not found' } });
      return;
    }

    if (!permissions.has('course.view') || !(canAccessCourse(callerId, courseId, permissions, 'enrolled')
      || canAccessCourse(callerId, courseId, permissions, 'staff'))) {
      res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'You do not have learning access to this course' } });
      return;
    }

    const sectionId = findSectionForItem(course.sections, itemId);
    if (!sectionId) {
      res.status(404).json({ success: false, error: { code: ErrorCodes.NOT_FOUND, message: 'Lesson item not found in course' } });
      return;
    }

    const item = parseFlatSections(course.sections).flatMap((section) => section.items).find((item) => item.id === itemId);
    if (item?.type === 'quiz' || item?.type === 'assignment') {
      res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: 'Playback progress is not supported for assessments' } });
      return;
    }

    saveOwnLessonProgress(callerId, courseId, itemId, sectionId, positionSeconds, progressPercent);

    res.json({ success: true, data: { userId: callerId, courseId, itemId, progressPercent, positionSeconds } });
  }
);

// ─── GET /courses/:courseId/lessons/completions ────────────────────────────────
/**
 * @openapi
 * /courses/{courseId}/lessons/completions:
 *   get:
 *     tags: [Lessons]
 *     summary: List lesson completions
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: courseId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: userId
 *         required: false
 *         schema: { type: string }
 *         description: Filter by student userId (admin/lecturer only)
 *     responses:
 *       200: { description: Lesson completions }
 *       403: { description: Lecturer not assigned to course }
 *       404: { description: Course not found }
 */
router.get(
  '/courses/:courseId/lessons/completions',
  authenticate,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const callerId = req.user!.userId;
    const permissions = new Set(getUserPermissions(callerId));
    const { courseId } = req.params;

    const course = queryOne<{ id: string }>(
      'SELECT id FROM courses WHERE id = ?',
      [courseId]
    );
    if (!course) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Course not found' },
      });
      return;
    }

    if (!permissions.has('course.view') || !canAccessCourse(callerId, courseId, permissions)) {
      res.status(403).json({success:false,error:{code:ErrorCodes.FORBIDDEN,message:'You do not have access to this course'}});
      return;
    }
    type CompletionRow = {
      user_id: string;
      course_id: string;
      item_id: string;
      section_id: string;
      completed_at: string | null;
      marked_by: string | null;
      progress_pct: number | null;
      last_position_s: number | null;
    };

    const staff = (permissions.has('course.grade') || permissions.has('course.grade_pending') || permissions.has('course.delete'))
      && canAccessCourse(callerId, courseId, permissions, 'staff');
    const filterUserId = !staff || req.query.view === 'own' ? callerId : req.query.userId;
    const completions = query<CompletionRow>(
      'SELECT user_id, course_id, item_id, section_id, completed_at, marked_by, progress_pct, last_position_s FROM lesson_completions WHERE course_id = ?'
        + (filterUserId ? ' AND user_id = ?' : '') + ' ORDER BY completed_at',
      filterUserId ? [courseId, filterUserId] : [courseId]
    );

    res.json({ success: true, data: { completions } });
  }
);

export default router;
