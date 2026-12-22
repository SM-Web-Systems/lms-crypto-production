import { createHash, randomUUID } from 'node:crypto';
import { db, execute, query, queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { hasPermission } from '../middleware/rbac.js';
import { assertAccountActive } from './accountStatusService.js';
import { auditLog } from './auditService.js';
import { protectedStream, videoPlaybackEnabled } from './courseProtectedStream.js';
import { courseHasPaidPlayback, courseVideosReady } from './courseVideoPlayback.js';
import { assertCourseVideoWritable, getCourseVideoPrice } from './courseVideoPricing.js';
import { initializeTransaction, isPaystackConfigured, verifyTransaction } from './paystackService.js';
import { isWriterHoldActive } from './writerHold.js';

const COURSE_VIDEO_REFERENCE = /^lms-video-[0-9a-f]{32}$/;
const PURPOSE = 'course_video_access';

interface Order {
  reference: string;
  course_id: string | null;
  user_id: string | null;
  metadata_digest: string;
  tenant_id: string | null;
  price_revision: string;
  amount_minor: number;
  currency: string;
  state: 'open' | 'paid' | 'refunded';
  checkout_url: string | null;
}

export function isCourseVideoOrderReference(value: unknown): value is string {
  return typeof value === 'string' && COURSE_VIDEO_REFERENCE.test(value);
}

export function courseVideoCheckoutEnabled() {
  if (process.env.COURSE_VIDEO_CHECKOUT_ENABLED !== 'true' || !videoPlaybackEnabled() || !isPaystackConfigured()) return false;
  try { protectedStream(); return true; }
  catch { return false; }
}

function blocked(message: string, status = 409): never {
  throw new AppError(message, status, 'COURSE_VIDEO_CHECKOUT');
}

function orderByReference(reference: string) {
  return queryOne<Order>('SELECT * FROM course_video_checkout_orders WHERE reference = ?', [reference]);
}

function orderView(order: Order) {
  return { reference: order.reference, priceMinor: order.amount_minor, currency: order.currency, priceRevision: order.price_revision,
    state: order.state, checkoutUrl: order.state === 'open' ? order.checkout_url : null };
}

function enrolledBuyer(userId: string, courseId: string) {
  assertAccountActive(userId);
  const buyer = queryOne<{ email: string; tenant_id: string | null }>(`SELECT u.email, c.tenant_id FROM users u
    JOIN user_course_codes e ON e.user_id = u.id JOIN courses c ON c.course_code = e.course_code
    LEFT JOIN tenants t ON t.id = c.tenant_id WHERE u.id = ? AND c.id = ? AND c.approval_status IN ('approved', 'published')
    AND c.archived_at IS NULL AND COALESCE(t.status, 'active') = 'active'
    AND COALESCE(u.deletion_status, '') NOT IN ('pending_deletion', 'finalized')`, [userId, courseId]);
  if (!buyer || !hasPermission(userId, 'course.view')) blocked('An active enrollment is required to buy course video access', 403);
  return buyer;
}

function hasEntitlement(userId: string, courseId: string, tenantId: string | null): boolean {
  return !!queryOne(`SELECT 1 FROM course_video_entitlements WHERE user_id = ? AND course_id = ? AND tenant_id IS ?
    AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`, [userId, courseId, tenantId, Date.now()]);
}

function metadata(courseId: string, userId: string, priceRevision: string) {
  return { purpose: PURPOSE, courseId, userId, priceRevision };
}

function digestMetadata(value: unknown): string | null {
  try {
    const data = (typeof value === 'string' ? JSON.parse(value) : value) as Record<string, unknown> | null;
    if (data?.purpose !== PURPOSE || typeof data.courseId !== 'string' || typeof data.userId !== 'string'
      || typeof data.priceRevision !== 'string') return null;
    return createHash('sha256').update(JSON.stringify(metadata(data.courseId, data.userId, data.priceRevision))).digest('hex');
  } catch { return null; }
}

function returnUrl(courseId: string): string {
  const frontend = URL.parse(process.env.FRONTEND_URL ?? '');
  if (!frontend || frontend.username || frontend.password || (frontend.protocol !== 'https:'
    && !(process.env.NODE_ENV !== 'production' && frontend.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(frontend.hostname)))) {
    blocked('The video checkout return page is unavailable', 503);
  }
  const url = new URL('/student/course', frontend.origin);
  url.searchParams.set('course', courseId);
  url.searchParams.set('videoCheckout', 'return');
  return url.href;
}

export function courseVideoCheckoutQuote(userId: string, courseId: string) {
  const buyer = enrolledBuyer(userId, courseId);
  const price = getCourseVideoPrice(courseId);
  const available = courseVideoCheckoutEnabled() && !!price && price.priceMinor > 0 && courseHasPaidPlayback(courseId) && courseVideosReady(courseId);
  const order = queryOne<Order>(`SELECT * FROM course_video_checkout_orders WHERE course_id = ? AND user_id = ? AND tenant_id IS ?
    ORDER BY (state = 'open') DESC, created_at DESC LIMIT 1`, [courseId, userId, buyer.tenant_id]);
  const entitled = hasEntitlement(userId, courseId, buyer.tenant_id);
  return { available, price, entitled, order: order ? { ...orderView(order), checkoutUrl: available && !entitled ? order.checkout_url : null } : null };
}

export async function startCourseVideoCheckout(userId: string, courseId: string, suppliedRevision: unknown) {
  if (!courseVideoCheckoutEnabled()) blocked('Video checkout is unavailable', 404);
  if (typeof suppliedRevision !== 'string') blocked('Confirm the displayed video price', 400);
  const callback = returnUrl(courseId);
  const claim = randomUUID();
  const pending = db.transaction(() => {
    assertCourseVideoWritable();
    const buyer = enrolledBuyer(userId, courseId);
    const price = getCourseVideoPrice(courseId);
    if (!price || price.priceMinor <= 0 || !courseHasPaidPlayback(courseId) || !courseVideosReady(courseId)) {
      blocked('Paid video access is not available for this course');
    }
    if (hasEntitlement(userId, courseId, buyer.tenant_id)) blocked('You already have access to this course video');
    const existing = queryOne<Order>("SELECT * FROM course_video_checkout_orders WHERE course_id = ? AND user_id = ? AND state = 'open'",
      [courseId, userId]);
    if ((existing?.price_revision ?? price.revision) !== suppliedRevision) blocked('The checkout price changed. Review it before continuing');
    if (existing && existing.tenant_id !== buyer.tenant_id) blocked('This order belongs to a previous course scope. Contact billing');
    const reference = existing?.reference ?? `lms-video-${randomUUID().replaceAll('-', '')}`;
    const now = Date.now();
    if (!existing) execute(`INSERT INTO course_video_checkout_orders
      (reference, course_id, user_id, metadata_digest, tenant_id, price_revision, amount_minor, currency, state, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`, [reference, courseId, userId, digestMetadata(metadata(courseId, userId, price.revision)),
      buyer.tenant_id, price.revision, price.priceMinor, price.currency, now, now]);
    const order = existing ?? orderByReference(reference)!;
    const acquired = !order.checkout_url && execute(`UPDATE course_video_checkout_orders SET init_claim = ?, init_claim_expires_at = ?
      WHERE reference = ? AND state = 'open' AND checkout_url IS NULL AND (init_claim_expires_at IS NULL OR init_claim_expires_at <= ?)`,
    [claim, now + 30_000, reference, now]);
    return { order, acquired, email: buyer.email };
  }).immediate();
  const { order } = pending;
  if (!pending.acquired) return orderView(order);
  try {
    const payment = await initializeTransaction(pending.email, order.amount_minor, order.currency, order.reference, callback,
      metadata(courseId, userId, order.price_revision));
    assertCourseVideoWritable();
    const current = enrolledBuyer(userId, courseId);
    if (current.tenant_id !== order.tenant_id) blocked('The course scope changed while opening checkout');
    execute(`UPDATE course_video_checkout_orders SET checkout_url = ?, init_claim = NULL, init_claim_expires_at = NULL, updated_at = ?
      WHERE reference = ? AND state = 'open' AND init_claim = ?`, [payment.authorization_url, Date.now(), order.reference, claim]);
    return orderView(orderByReference(order.reference)!);
  } catch (error) {
    if (!isWriterHoldActive()) execute('UPDATE course_video_checkout_orders SET init_claim = NULL WHERE reference = ? AND init_claim = ?',
      [order.reference, claim]);
    if (error instanceof AppError) throw error;
    blocked('Paystack could not open checkout. Retry the same order shortly', 503);
  }
}

function applySuccess(order: Order, evidence: Record<string, unknown>): boolean {
  if (evidence.status !== 'success' || evidence.reference !== order.reference || evidence.amount !== order.amount_minor
    || evidence.currency !== order.currency || digestMetadata(evidence.metadata) !== order.metadata_digest) return false;
  if (order.state !== 'open') return true;
  const now = Date.now();
  execute(`UPDATE course_video_checkout_orders SET state = 'paid', checkout_url = NULL, init_claim = NULL,
    init_claim_expires_at = NULL, updated_at = ? WHERE reference = ? AND state = 'open'`, [now, order.reference]);
  if (order.course_id && order.user_id) {
    execute(`INSERT INTO course_video_entitlements (course_id, user_id, tenant_id, price_revision, price_minor, currency,
      payment_reference, granted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [order.course_id, order.user_id, order.tenant_id,
      order.price_revision, order.amount_minor, order.currency, order.reference, now]);
  }
  auditLog({ action: 'course_video.payment_confirmed', actorId: 'system:paystack', targetId: order.user_id ?? undefined,
    details: JSON.stringify({ courseId: order.course_id, reference: order.reference, priceRevision: order.price_revision }) });
  return true;
}

export async function verifyCourseVideoCheckout(userId: string, courseId: string, reference: unknown) {
  if (!isCourseVideoOrderReference(reference)) blocked('The video checkout reference is invalid', 400);
  const buyer = enrolledBuyer(userId, courseId);
  const order = orderByReference(reference);
  if (!order || order.user_id !== userId || order.course_id !== courseId || order.tenant_id !== buyer.tenant_id) {
    blocked('Video checkout order not found', 404);
  }
  if (order.state !== 'open') return orderView(order);
  let evidence: Awaited<ReturnType<typeof verifyTransaction>>;
  try { evidence = await verifyTransaction(reference); }
  catch { return blocked('Payment verification is temporarily unavailable', 503); }
  return db.transaction(() => {
    assertCourseVideoWritable();
    const current = orderByReference(reference);
    const latestBuyer = enrolledBuyer(userId, courseId);
    if (!current || current.user_id !== userId || current.course_id !== courseId || current.tenant_id !== latestBuyer.tenant_id) {
      blocked('Video checkout order not found', 404);
    }
    if (evidence?.status === 'success' && !applySuccess(current, evidence)) blocked('Paystack returned different payment evidence', 409);
    return { ...orderView(orderByReference(reference)!), checkoutUrl: null };
  }).immediate();
}

function refundIdentity(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === 'string' && /^[A-Za-z0-9._/-]{1,128}$/.test(value) ? value : null;
}

function closeRefundedOrder(order: Order, now: number): string {
  const closed = execute(`UPDATE course_video_checkout_orders SET state = 'refunded', checkout_url = NULL, init_claim = NULL,
    init_claim_expires_at = NULL, updated_at = ? WHERE reference = ? AND state <> 'refunded'`, [now, order.reference]);
  execute(`UPDATE course_video_entitlements SET revoked_at = ? WHERE course_id = ? AND user_id = ?
    AND payment_reference = ? AND revoked_at IS NULL`, [now, order.course_id, order.user_id, order.reference]);
  if (closed) auditLog({ action: 'course_video.payment_refunded', actorId: 'system:paystack', targetId: order.user_id ?? undefined,
    details: JSON.stringify({ courseId: order.course_id, reference: order.reference }) });
  return 'Video refund recorded';
}

// The caller has verified the webhook signature and owns the surrounding transaction.
export function handleCourseVideoOrderEvent(event: string, reference: string, amount: number, data: Record<string, unknown>) {
  const order = orderByReference(reference);
  if (!order) return 'No matching video order';
  assertCourseVideoWritable();
  if (event === 'charge.success') return applySuccess(order, data) ? 'Video payment recorded' : 'Video payment evidence mismatch';
  if (event !== 'refund.processed') return 'Video payment attempt acknowledged';
  if (data.transaction_reference !== reference || data.status !== 'processed' || data.currency !== order.currency
    || !Number.isSafeInteger(amount) || amount <= 0 || amount > order.amount_minor) return 'Video refund evidence mismatch';
  const providerId = refundIdentity(data.id);
  const providerRef = refundIdentity(data.refund_reference);
  if (!providerId && !providerRef) {
    if (amount === order.amount_minor) return closeRefundedOrder(order, Date.now());
    return 'Partial video refund requires a provider identifier';
  }
  const matches = query<{ rowid: number; amount_minor: number; provider_refund_id: string | null; provider_refund_reference: string | null }>(
    `SELECT rowid, amount_minor, provider_refund_id, provider_refund_reference FROM course_video_checkout_refunds
      WHERE order_reference = ? AND (provider_refund_id = ? OR provider_refund_reference = ?)`, [reference, providerId, providerRef]);
  if (matches.length > 1) return 'Video refund evidence mismatch';
  const [prior] = matches;
  if (prior) {
    if (prior.amount_minor !== amount || (providerId && prior.provider_refund_id && providerId !== prior.provider_refund_id)
      || (providerRef && prior.provider_refund_reference && providerRef !== prior.provider_refund_reference)) return 'Video refund evidence mismatch';
    execute(`UPDATE course_video_checkout_refunds SET provider_refund_id = COALESCE(provider_refund_id, ?),
      provider_refund_reference = COALESCE(provider_refund_reference, ?) WHERE rowid = ?`, [providerId, providerRef, prior.rowid]);
    return 'Video refund already recorded';
  }
  const now = Date.now();
  execute(`INSERT INTO course_video_checkout_refunds (order_reference, provider_refund_id, provider_refund_reference, amount_minor, created_at)
    VALUES (?, ?, ?, ?, ?)`, [reference, providerId, providerRef, amount, now]);
  const { total } = queryOne<{ total: number }>('SELECT COALESCE(SUM(amount_minor), 0) AS total FROM course_video_checkout_refunds WHERE order_reference = ?',
    [reference])!;
  if (total < order.amount_minor) return 'Partial video refund recorded';
  return closeRefundedOrder(order, now);
}
