import { randomUUID } from 'node:crypto';
import { db, execute, queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { getUserPermissions } from '../middleware/rbac.js';
import { assertAccountActive } from './accountStatusService.js';
import { getCurrentAdminTier } from './administratorPolicy.js';
import { auditLog } from './auditService.js';
import { canAccessCourse } from './courseAccessService.js';
import { PRICING_CURRENCIES } from './paymentService.js';
import { isWriterHoldActive } from './writerHold.js';

export const VIDEO_RELEASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

interface CourseScope { tenantId: string | null; canApprove: boolean }
export interface VideoPricing { priceMinor: number; currency: string; revision: string }

export function requireCourseVideoScope(actorId: string, courseId: string): CourseScope {
  if (process.env.GITHUB_COURSE_VIDEO_ENABLED !== 'true') {
    throw new AppError('Course video controls are unavailable', 404, 'COURSE_VIDEO_UNAVAILABLE');
  }
  assertAccountActive(actorId);
  const account = queryOne<{ deletion_status: string | null }>('SELECT deletion_status FROM users WHERE id = ?', [actorId]);
  const permissions = new Set(getUserPermissions(actorId));
  if (!account || account.deletion_status === 'pending_deletion' || account.deletion_status === 'finalized'
    || !permissions.has('course.manage')) {
    throw new AppError('Course management permission is required', 403, 'COURSE_VIDEO_SCOPE');
  }
  const course = queryOne<{ tenant_id: string | null; archived_at: string | null; tenant_status: string | null }>(
    'SELECT c.tenant_id, c.archived_at, t.status AS tenant_status FROM courses c LEFT JOIN tenants t ON t.id = c.tenant_id WHERE c.id = ?',
    [courseId]);
  if (!course) throw new AppError('Course not found', 404, 'COURSE_VIDEO_UNAVAILABLE');
  const tenantAdmin = course.tenant_id !== null && queryOne(`SELECT 1 FROM tenant_users
    WHERE tenant_id = ? AND user_id = ? AND tenant_role = 'admin'`, [course.tenant_id, actorId]);
  const courseScope = canAccessCourse(actorId, courseId, permissions, 'manage');
  if (!courseScope && !tenantAdmin) throw new AppError('You cannot manage this course', 403, 'COURSE_VIDEO_SCOPE');
  if (course.archived_at || course.tenant_status === 'suspended'
    || !queryOne('SELECT 1 FROM course_import_videos WHERE course_id = ? LIMIT 1', [courseId])) {
    throw new AppError('Course video controls are unavailable for this course', 404, 'COURSE_VIDEO_UNAVAILABLE');
  }
  const tier = getCurrentAdminTier(actorId);
  return { tenantId: course.tenant_id, canApprove: courseScope && permissions.has('course.approve')
    && (tier === 'admin-2' || tier === 'super-admin') };
}

export function assertCourseVideoWritable(): void {
  if (isWriterHoldActive()) throw new AppError('Course video updates are temporarily paused', 503, 'COURSE_VIDEO_PAUSED');
}

export function getCourseVideoPrice(courseId: string): VideoPricing | null {
  return queryOne<VideoPricing>('SELECT price_minor AS priceMinor, currency, revision FROM course_video_pricing WHERE course_id = ?', [courseId]);
}

export function setCourseVideoPrice(actorId: string, courseId: string, input: unknown) {
  const { priceMinor, currency, expectedRevision } = (input ?? {}) as Record<string, unknown>;
  if (typeof priceMinor !== 'number' || !Number.isSafeInteger(priceMinor) || priceMinor < 0
    || typeof currency !== 'string' || !(PRICING_CURRENCIES as readonly string[]).includes(currency)
    || (expectedRevision !== null && (typeof expectedRevision !== 'string' || !VIDEO_RELEASE_ID.test(expectedRevision)))) {
    throw new AppError('Enter a non-negative price in minor units, a supported currency and the current price revision',
      400, 'COURSE_VIDEO_PRICE_INPUT');
  }
  return db.transaction(() => {
    assertCourseVideoWritable();
    const { tenantId } = requireCourseVideoScope(actorId, courseId);
    const current = getCourseVideoPrice(courseId);
    if ((current?.revision ?? null) !== expectedRevision) {
      throw new AppError('Course video pricing changed. Reload before saving', 409, 'COURSE_VIDEO_PRICE_CHANGED');
    }
    if (current?.priceMinor === priceMinor && current.currency === currency) return current;
    if (priceMinor > 0 && queryOne(`SELECT 1 FROM course_video_release_requests r
      JOIN course_video_release_targets t ON t.request_id = r.id
      WHERE r.course_id = ? AND t.classification = 'core' AND t.public_exposure = 1
      UNION ALL SELECT 1 FROM course_youtube_deliveries WHERE course_id = ? AND classification = 'core' AND public_possible = 1 LIMIT 1`,
    [courseId, courseId])) {
      throw new AppError('Confirm that public core videos have been withdrawn before switching this course to paid access',
        409, 'COURSE_VIDEO_PUBLIC_EXPOSURE');
    }
    const revision = randomUUID();
    execute(`INSERT INTO course_video_pricing (course_id, price_minor, currency, revision, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(course_id) DO UPDATE SET price_minor = excluded.price_minor,
      currency = excluded.currency, revision = excluded.revision, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    [courseId, priceMinor, currency, revision, actorId, Date.now()]);
    auditLog({ action: 'course_video.price_set', actorId, targetId: courseId,
      details: JSON.stringify({ tenantId, revision, priceMinor, currency }) });
    return { revision, priceMinor, currency };
  }).immediate();
}
