import { db, execute, queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { hasPermission } from '../middleware/rbac.js';
import { assertAccountActive } from './accountStatusService.js';
import { auditLog } from './auditService.js';
import { videoPlaybackEnabled } from './courseProtectedStream.js';
import { assertCourseVideoWritable, getCourseVideoPrice, requireCourseVideoScope } from './courseVideoPricing.js';

function billingScope(actorId: string, courseId: string) {
  if (!videoPlaybackEnabled()) throw new AppError('Video entitlements are unavailable', 404, 'COURSE_VIDEO_UNAVAILABLE');
  assertCourseVideoWritable();
  const scope = requireCourseVideoScope(actorId, courseId);
  if (!scope.canApprove || !hasPermission(actorId, 'billing.confirm')) {
    throw new AppError('A scoped billing administrator must confirm video access', 403, 'COURSE_VIDEO_ENTITLEMENT');
  }
  return scope;
}

export function grantCourseVideoEntitlement(actorId: string, courseId: string, userId: string, input: unknown) {
  const { paymentReference, priceRevision, expiresAt } = (input ?? {}) as Record<string, unknown>;
  if (typeof paymentReference !== 'string' || !/^[A-Za-z0-9._/-]{1,120}$/.test(paymentReference)
    || /^lms-video-/i.test(paymentReference) || typeof priceRevision !== 'string'
    || (expiresAt !== null && (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()))) {
    throw new AppError('Enter the confirmed receipt reference, price revision and expiry', 400, 'COURSE_VIDEO_ENTITLEMENT_INPUT');
  }
  return db.transaction(() => {
    const { tenantId } = billingScope(actorId, courseId);
    const price = getCourseVideoPrice(courseId);
    if (!price || price.priceMinor <= 0 || price.revision !== priceRevision) {
      throw new AppError('Confirm payment against the current paid video price', 409, 'COURSE_VIDEO_PRICE_CHANGED');
    }
    const enrolled = queryOne(`SELECT 1 FROM users u JOIN user_course_codes e ON e.user_id = u.id
      JOIN courses c ON c.course_code = e.course_code WHERE u.id = ? AND c.id = ?
      AND COALESCE(u.deletion_status, '') NOT IN ('pending_deletion', 'finalized')`, [userId, courseId]);
    if (!enrolled) throw new AppError('The learner must be enrolled in this course', 409, 'COURSE_VIDEO_ENTITLEMENT');
    assertAccountActive(userId);
    const prior = queryOne<{ user_id: string; price_revision: string; expires_at: number | null; revoked_at: number | null }>(
      'SELECT user_id, price_revision, expires_at, revoked_at FROM course_video_entitlements WHERE course_id = ? AND payment_reference = ?',
    [courseId, paymentReference]);
    if (prior) {
      if (prior.user_id === userId && prior.price_revision === price.revision && prior.revoked_at === null && prior.expires_at === expiresAt) {
        return { userId, courseId, expiresAt };
      }
      throw new AppError('This receipt has already been used. Confirm a new payment for changed access', 409, 'COURSE_VIDEO_ENTITLEMENT');
    }
    const now = Date.now();
    execute(`UPDATE course_video_entitlements SET revoked_at = ? WHERE course_id = ? AND user_id = ? AND revoked_at IS NULL
      AND payment_reference NOT LIKE 'lms-video-%'`,
      [now, courseId, userId]);
    execute(`INSERT INTO course_video_entitlements
      (course_id, user_id, tenant_id, granted_by, price_revision, price_minor, currency, payment_reference, granted_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [courseId, userId, tenantId, actorId, price.revision, price.priceMinor, price.currency, paymentReference, now, expiresAt]);
    auditLog({ action: 'course_video.entitlement_granted', actorId, targetId: userId,
      details: JSON.stringify({ courseId, tenantId, priceRevision, expiresAt }) });
    return { userId, courseId, expiresAt };
  }).immediate();
}

export function revokeCourseVideoEntitlement(actorId: string, courseId: string, userId: string): void {
  db.transaction(() => {
    const { tenantId } = billingScope(actorId, courseId);
    const changed = execute(`UPDATE course_video_entitlements SET revoked_at = ? WHERE course_id = ? AND user_id = ? AND revoked_at IS NULL`,
      [Date.now(), courseId, userId]);
    if (changed) auditLog({ action: 'course_video.entitlement_revoked', actorId, targetId: userId,
      details: JSON.stringify({ courseId, tenantId }) });
  }).immediate();
}
