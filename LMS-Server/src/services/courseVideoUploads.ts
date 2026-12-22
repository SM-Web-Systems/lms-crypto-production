import { randomUUID } from 'node:crypto';
import { db, execute, queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { hasPermission } from '../middleware/rbac.js';
import { tenantForCreator } from './courseCreationScope.js';
import {
  MAX_ORIGINAL_BYTES, ORIGINAL_VERIFICATION_TIMEOUT_MS, VIDEO_PART_BYTES, expectedPartBytes,
  originalStorageKey, privateCourseVideoStore,
} from './courseVideoStore.js';
import { isWriterHoldActive } from './writerHold.js';

const UPLOAD_TTL_MS = 24 * 60 * 60_000;
const FINISH_LEASE_MS = ORIGINAL_VERIFICATION_TIMEOUT_MS + 3 * 60_000;

interface Upload {
  id: string;
  byte_length: number;
  multipart_id: string | null;
  expires_at: number;
  finish_claim_expires_at: number | null;
}

interface Scope { ownerId: string; tenantId: string | null }

function getScope(ownerId: string): Scope {
  if (process.env.GITHUB_COURSE_VIDEO_ENABLED !== 'true') {
    throw new AppError('Video originals are unavailable', 404, 'COURSE_VIDEO_UNAVAILABLE');
  }
  const tenantId = tenantForCreator(ownerId);
  if (!hasPermission(ownerId, 'course.manage')) {
    throw new AppError('Course management permission is required', 403, 'COURSE_VIDEO_SCOPE');
  }
  return { ownerId, tenantId };
}

function assertWritable(scope: Scope): void {
  if (isWriterHoldActive()) throw new AppError('Video uploads are temporarily paused', 503, 'COURSE_VIDEO_PAUSED');
  if (getScope(scope.ownerId).tenantId !== scope.tenantId) {
    throw new AppError('Your course scope changed during the upload', 409, 'COURSE_VIDEO_SCOPE');
  }
}

function ready(assetId: string, scope: Scope) {
  const asset = queryOne<{ byte_length: number }>(`SELECT byte_length FROM course_video_assets
    WHERE id = ? AND owner_id = ? AND tenant_id IS ?`, [assetId, scope.ownerId, scope.tenantId]);
  return asset && { assetId, byteLength: asset.byte_length, state: 'ready' as const };
}

function pending(assetId: string, scope: Scope) {
  const upload = queryOne<Upload>(`SELECT id, byte_length, multipart_id, expires_at, finish_claim_expires_at
    FROM course_video_uploads WHERE id = ? AND owner_id = ? AND tenant_id IS ? AND expires_at > ?`,
  [assetId, scope.ownerId, scope.tenantId, Date.now()]);
  if (!upload?.multipart_id) throw new AppError('Video upload is unavailable', 404, 'COURSE_VIDEO_UNAVAILABLE');
  return { ...upload, multipart_id: upload.multipart_id };
}

export async function startCourseVideoUpload(ownerId: string, byteLength: unknown) {
  const scope = getScope(ownerId);
  if (typeof byteLength !== 'number' || !Number.isSafeInteger(byteLength) || byteLength < 12 || byteLength > MAX_ORIGINAL_BYTES) {
    throw new AppError('Choose an MP4 video of up to 2 GiB', 400, 'COURSE_VIDEO_SIZE');
  }
  const store = privateCourseVideoStore();
  const assetId = randomUUID();
  const expiresAt = Date.now() + UPLOAD_TTL_MS;
  db.transaction(() => {
    assertWritable(scope);
    execute('DELETE FROM course_video_uploads WHERE owner_id = ? AND expires_at <= ?', [ownerId, Date.now()]);
    const counts = queryOne<{ ownerCount: number; tenantCount: number }>(`SELECT
      (SELECT COUNT(*) FROM course_video_uploads WHERE owner_id = ? AND expires_at > ?) AS ownerCount,
      (SELECT COUNT(*) FROM course_video_uploads WHERE tenant_id IS ? AND expires_at > ?) AS tenantCount`,
    [ownerId, Date.now(), scope.tenantId, Date.now()])!;
    if (counts.ownerCount >= 3 || counts.tenantCount >= 20) {
      throw new AppError('Too many unfinished video uploads. Finish an existing upload or wait for it to expire', 429, 'COURSE_VIDEO_LIMIT');
    }
    execute('INSERT INTO course_video_uploads (id, owner_id, tenant_id, byte_length, expires_at) VALUES (?, ?, ?, ?, ?)',
      [assetId, ownerId, scope.tenantId, byteLength, expiresAt]);
  }).immediate();
  try {
    const uploadId = await store.start(originalStorageKey(assetId));
    db.transaction(() => {
      assertWritable(scope);
      const saved = execute('UPDATE course_video_uploads SET multipart_id = ? WHERE id = ? AND expires_at > ?',
        [uploadId, assetId, Date.now()]);
      if (!saved) throw new AppError('Video upload expired', 409, 'COURSE_VIDEO_UNAVAILABLE');
    }).immediate();
    return { assetId, byteLength, partBytes: VIDEO_PART_BYTES, expiresAt, state: 'uploading' as const };
  } catch (error) {
    if (!isWriterHoldActive()) execute('DELETE FROM course_video_uploads WHERE id = ? AND multipart_id IS NULL', [assetId]);
    throw error;
  }
}

export async function courseVideoUploadStatus(ownerId: string, assetId: string) {
  const scope = getScope(ownerId);
  const original = ready(assetId, scope);
  if (original) return original;
  const upload = pending(assetId, scope);
  const { byte_length: byteLength, expires_at: expiresAt } = upload;
  const details = { assetId, byteLength, partBytes: VIDEO_PART_BYTES, expiresAt };
  if ((upload.finish_claim_expires_at ?? 0) > Date.now()) return { ...details, state: 'verifying' as const };
  const parts = await privateCourseVideoStore().parts(originalStorageKey(assetId), upload.multipart_id);
  if (!parts) return { ...details, state: 'verifying' as const };
  return { ...details, state: 'uploading' as const, uploadedParts: parts.flatMap(({ PartNumber, Size }) => (
    PartNumber && PartNumber <= Math.ceil(byteLength / VIDEO_PART_BYTES) && Size === expectedPartBytes(byteLength, PartNumber)
      ? [PartNumber] : []
  )) };
}

export async function signCourseVideoPart(ownerId: string, assetId: string, partNumber: number) {
  const scope = getScope(ownerId);
  assertWritable(scope);
  const upload = pending(assetId, scope);
  if ((upload.finish_claim_expires_at ?? 0) > Date.now()) {
    throw new AppError('Video verification is in progress', 409, 'COURSE_VIDEO_VERIFYING');
  }
  const byteLength = expectedPartBytes(upload.byte_length, partNumber);
  const expiresIn = Math.min(900, Math.floor((upload.expires_at - Date.now()) / 1000));
  if (expiresIn < 1) throw new AppError('Video upload expired', 409, 'COURSE_VIDEO_UNAVAILABLE');
  const uploadUrl = await privateCourseVideoStore().signPart(originalStorageKey(assetId), upload.multipart_id, partNumber, byteLength, expiresIn);
  return { partNumber, byteLength, expiresIn, uploadUrl };
}

export async function completeCourseVideoUpload(ownerId: string, assetId: string) {
  const scope = getScope(ownerId);
  const existing = ready(assetId, scope);
  if (existing) return existing;
  const upload = pending(assetId, scope);
  const store = privateCourseVideoStore();
  const claim = randomUUID();
  const now = Date.now();
  assertWritable(scope);
  const acquired = execute(`UPDATE course_video_uploads SET finish_claim = ?, finish_claim_expires_at = ?
    WHERE id = ? AND owner_id = ? AND tenant_id IS ? AND expires_at > ?
      AND (finish_claim_expires_at IS NULL OR finish_claim_expires_at <= ?)`,
  [claim, now + FINISH_LEASE_MS, assetId, scope.ownerId, scope.tenantId, now, now]);
  if (!acquired) return ready(assetId, scope) ?? { assetId, state: 'verifying' as const };

  try {
    const key = originalStorageKey(assetId);
    let version = await store.version(key);
    if (!version) {
      const parts = await store.parts(key, upload.multipart_id);
      const partCount = Math.ceil(upload.byte_length / VIDEO_PART_BYTES);
      if (!parts || parts.length !== partCount || parts.some(({ PartNumber, Size, ETag }, index) => (
        PartNumber !== index + 1 || Size !== expectedPartBytes(upload.byte_length, index + 1) || !ETag
      ))) {
        throw new AppError('Upload every part before completing this video', 409, 'COURSE_VIDEO_PARTS_MISSING');
      }
      assertWritable(scope);
      await store.complete(key, upload.multipart_id, parts);
      version = await store.version(key);
    }
    if (!version) throw new AppError('The stored original could not be confirmed', 503, 'COURSE_VIDEO_STORAGE');
    const sha256 = await store.verify(key, version, upload.byte_length);
    const pinnedVersion = version;
    db.transaction(() => {
      assertWritable(scope);
      const released = execute(`DELETE FROM course_video_uploads
        WHERE id = ? AND finish_claim = ? AND finish_claim_expires_at > ?`, [assetId, claim, Date.now()]);
      if (!released) throw new AppError('Verification lease expired. Complete the upload again', 409, 'COURSE_VIDEO_VERIFYING');
      execute(`INSERT INTO course_video_assets
        (id, owner_id, tenant_id, storage_key, storage_version, sha256, byte_length, verified_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [assetId, ownerId, scope.tenantId, key, pinnedVersion, sha256, upload.byte_length, Date.now()]);
    }).immediate();
    return { assetId, byteLength: upload.byte_length, state: 'ready' as const };
  } finally {
    if (!isWriterHoldActive()) execute(`UPDATE course_video_uploads SET finish_claim = NULL, finish_claim_expires_at = NULL
      WHERE id = ? AND finish_claim = ?`, [assetId, claim]);
  }
}
