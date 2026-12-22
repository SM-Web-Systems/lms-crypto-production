import { createHash } from 'node:crypto';
import { addAbortSignal, type Readable } from 'node:stream';
import {
  CompleteMultipartUploadCommand, CreateMultipartUploadCommand, GetBucketVersioningCommand, GetObjectCommand,
  GetPublicAccessBlockCommand, HeadObjectCommand, ListPartsCommand, S3Client, S3ServiceException, UploadPartCommand,
  type Part,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { AppError } from '../middleware/errorHandler.js';

export const VIDEO_PART_BYTES = 16 * 1024 * 1024;
export const MAX_ORIGINAL_BYTES = 2 * 1024 * 1024 * 1024;
const MIME_TYPE = 'video/mp4';
const REQUEST_TIMEOUT_MS = 30_000;
export const ORIGINAL_VERIFICATION_TIMEOUT_MS = 10 * 60_000;

export function originalStorageKey(assetId: string): string {
  return `course-originals/v1/${assetId}.mp4`;
}

export function expectedPartBytes(total: number, partNumber: number): number {
  const offset = (partNumber - 1) * VIDEO_PART_BYTES;
  if (!Number.isSafeInteger(partNumber) || partNumber < 1 || offset >= total) {
    throw new AppError('Invalid upload part number', 400, 'COURSE_VIDEO_PART');
  }
  return Math.min(VIDEO_PART_BYTES, total - offset);
}

function wasNotFound(error: unknown): boolean {
  return error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404;
}

export class CourseVideoStore {
  constructor(private readonly client: S3Client, private readonly bucket: string, private readonly owner: string) {}

  private get target() {
    return { Bucket: this.bucket, ExpectedBucketOwner: this.owner };
  }

  async start(key: string): Promise<string> {
    const options = { abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
    const [versioning, access] = await Promise.all([
      this.client.send(new GetBucketVersioningCommand(this.target), options),
      this.client.send(new GetPublicAccessBlockCommand(this.target), options),
    ]);
    const policy = access.PublicAccessBlockConfiguration;
    if (versioning.Status !== 'Enabled' || policy?.BlockPublicAcls !== true || policy.IgnorePublicAcls !== true
      || policy.BlockPublicPolicy !== true || policy.RestrictPublicBuckets !== true) {
      throw new AppError('The private video bucket is unavailable', 503, 'COURSE_VIDEO_STORAGE');
    }
    const { UploadId } = await this.client.send(new CreateMultipartUploadCommand({
      ...this.target, Key: key, ContentType: MIME_TYPE,
    }), options);
    if (!UploadId) throw new AppError('Video upload could not start', 503, 'COURSE_VIDEO_STORAGE');
    return UploadId;
  }

  signPart(key: string, uploadId: string, partNumber: number, byteLength: number, expiresIn: number): Promise<string> {
    return getSignedUrl(this.client, new UploadPartCommand({
      ...this.target, Key: key, UploadId: uploadId, PartNumber: partNumber, ContentLength: byteLength,
    }), { expiresIn, signableHeaders: new Set(['content-length']) });
  }

  async parts(key: string, uploadId: string): Promise<Part[] | null> {
    try {
      const result = await this.client.send(new ListPartsCommand({ ...this.target, Key: key, UploadId: uploadId }),
        { abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (result.IsTruncated) throw new AppError('The upload has too many parts', 409, 'COURSE_VIDEO_PART');
      return result.Parts ?? [];
    } catch (error) {
      if (wasNotFound(error)) return null;
      throw error;
    }
  }

  async version(key: string): Promise<string | null> {
    try {
      const result = await this.client.send(new HeadObjectCommand({ ...this.target, Key: key }),
        { abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!result.VersionId || result.VersionId === 'null') {
        throw new AppError('Video storage must return an immutable object version', 503, 'COURSE_VIDEO_STORAGE');
      }
      return result.VersionId;
    } catch (error) {
      if (wasNotFound(error)) return null;
      throw error;
    }
  }

  async containsVersion(key: string, version: string, byteLength: number): Promise<boolean> {
    try {
      const result = await this.client.send(new HeadObjectCommand({ ...this.target, Key: key, VersionId: version }),
        { abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      return result.VersionId === version && result.ContentLength === byteLength && result.ContentType === MIME_TYPE;
    } catch (error) {
      if (wasNotFound(error)) return false;
      throw error;
    }
  }

  // Only the stream ingestion service receives this original URL.
  signOriginalForIngest(key: string, version: string): Promise<string> {
    return getSignedUrl(this.client, new GetObjectCommand({ ...this.target, Key: key, VersionId: version }), { expiresIn: 3600 });
  }

  async readUploadChunk(key: string, version: string, offset: number, length: number, total: number): Promise<Uint8Array<ArrayBuffer>> {
    const end = offset + length - 1;
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const response = await this.client.send(new GetObjectCommand({ ...this.target, Key: key, VersionId: version,
      Range: `bytes=${offset}-${end}` }), { abortSignal: signal });
    const stream = response.Body as Readable | undefined;
    try {
      if (!stream || response.VersionId !== version || response.ContentLength !== length
        || response.ContentRange !== `bytes ${offset}-${end}/${total}`) {
        throw new AppError('The pinned original range could not be read', 503, 'COURSE_VIDEO_STORAGE');
      }
      const result = new Uint8Array(length);
      let position = 0;
      for await (const chunk of addAbortSignal(signal, stream)) {
        if (position + chunk.length > length) throw new AppError('The original range changed', 503, 'COURSE_VIDEO_STORAGE');
        result.set(chunk, position);
        position += chunk.length;
      }
      if (position !== length) throw new AppError('The original range was incomplete', 503, 'COURSE_VIDEO_STORAGE');
      return result;
    } finally { stream?.destroy(); }
  }

  async complete(key: string, uploadId: string, parts: Part[]): Promise<void> {
    await this.client.send(new CompleteMultipartUploadCommand({
      ...this.target, Key: key, UploadId: uploadId, IfNoneMatch: '*',
      MultipartUpload: { Parts: parts.map(part => ({ PartNumber: part.PartNumber, ETag: part.ETag })) },
    }), { abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  }

  // Reads the pinned bytes and hashes the whole file. A multipart ETag is not a file fingerprint.
  async verify(key: string, version: string, byteLength: number, expectedSha256?: string): Promise<string> {
    const signal = AbortSignal.timeout(ORIGINAL_VERIFICATION_TIMEOUT_MS);
    const result = await this.client.send(new GetObjectCommand({ ...this.target, Key: key, VersionId: version }),
      { abortSignal: signal });
    const stream = result.Body as Readable | undefined;
    try {
      if (!stream || result.VersionId !== version || result.ContentLength !== byteLength || result.ContentType !== MIME_TYPE) {
        throw new AppError('The original version does not match the upload', 422, 'COURSE_VIDEO_ORIGINAL');
      }
      const hash = createHash('sha256');
      let prefix = Buffer.alloc(0);
      let bytes = 0;
      for await (const chunk of addAbortSignal(signal, stream)) {
        bytes += chunk.length;
        if (bytes > byteLength) throw new AppError('The original exceeds the reserved size', 422, 'COURSE_VIDEO_ORIGINAL');
        if (prefix.length < 12) prefix = Buffer.concat([prefix, chunk.subarray(0, 12 - prefix.length)]);
        hash.update(chunk);
      }
      const sha256 = hash.digest('hex');
      if (bytes !== byteLength || prefix.length < 12 || prefix.toString('ascii', 4, 8) !== 'ftyp'
        || (expectedSha256 !== undefined && sha256 !== expectedSha256)) {
        throw new AppError('The original file did not pass video integrity checks', 422, 'COURSE_VIDEO_ORIGINAL');
      }
      return sha256;
    } finally {
      stream?.destroy();
    }
  }
}

let configuredStore: { region: string; bucket: string; owner: string; store: CourseVideoStore } | undefined;

export function privateCourseVideoStore(): CourseVideoStore {
  const region = process.env.COURSE_VIDEO_AWS_REGION;
  const bucket = process.env.COURSE_VIDEO_AWS_BUCKET;
  const owner = process.env.COURSE_VIDEO_AWS_ACCOUNT_ID;
  if (!region || !bucket || !owner || !/^\d{12}$/.test(owner)) {
    throw new AppError('Private video storage is not configured', 503, 'COURSE_VIDEO_STORAGE');
  }
  if (!configuredStore || configuredStore.region !== region || configuredStore.bucket !== bucket || configuredStore.owner !== owner) {
    configuredStore = { region, bucket, owner, store: new CourseVideoStore(new S3Client({
      region, requestChecksumCalculation: 'WHEN_REQUIRED',
    }), bucket, owner) };
  }
  return configuredStore.store;
}
