import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  CompleteMultipartUploadCommand, CreateMultipartUploadCommand, GetBucketVersioningCommand, GetObjectCommand,
  GetPublicAccessBlockCommand, HeadObjectCommand, ListPartsCommand, S3Client, S3ServiceException, type Part,
} from '@aws-sdk/client-s3';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { db } from '../config/database.js';
import { originalStorageKey, privateCourseVideoStore } from '../services/courseVideoStore.js';
import { makeToken } from './helpers/auth.js';

const api = '/api/v1/course-video-originals';
const bytes = Buffer.from('000000146674797069736f6d0000000069736f6d', 'hex');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const version = 'fixture-version-1';
const bucket = 'synthetic-course-originals';

function actor(role: 'lecturer' | 'student' = 'lecturer') {
  const id = randomUUID();
  const email = `${id}@example.invalid`;
  db.prepare('INSERT INTO users (id, email, name, password_hash, role) VALUES (?, ?, ?, ?, ?)')
    .run(id, email, 'Original upload fixture', 'fixture', role);
  return { id, Authorization: `Bearer ${makeToken({ userId: id, email, role })}` };
}

describe('Private course video originals', () => {
  let parts: Part[];
  let remoteComplete: boolean;
  let unknownCompletion: boolean;
  let bucketVersioning: 'Enabled' | 'Suspended';
  let bucketPrivate: boolean;
  let completedUploads: number;
  let storedBytes: Buffer;

  beforeEach(() => {
    parts = [];
    remoteComplete = false;
    unknownCompletion = false;
    bucketVersioning = 'Enabled';
    bucketPrivate = true;
    completedUploads = 0;
    storedBytes = bytes;
    const env = {
      GITHUB_COURSE_VIDEO_ENABLED: 'true', COURSE_VIDEO_AWS_REGION: 'us-east-1',
      COURSE_VIDEO_AWS_BUCKET: bucket, COURSE_VIDEO_AWS_ACCOUNT_ID: '123456789012',
      AWS_ACCESS_KEY_ID: 'SYNTHETICKEY00000000', AWS_SECRET_ACCESS_KEY: 'synthetic-credential-for-local-signing',
      AWS_SESSION_TOKEN: 'synthetic-session',
    };
    Object.entries(env).forEach(([name, value]) => vi.stubEnv(name, value));
    vi.spyOn(S3Client.prototype, 'send').mockImplementation(async command => {
      if (command instanceof GetBucketVersioningCommand) return { Status: bucketVersioning };
      if (command instanceof GetPublicAccessBlockCommand) return { PublicAccessBlockConfiguration: {
        BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: bucketPrivate,
      } };
      if (command instanceof CreateMultipartUploadCommand) return { UploadId: 'synthetic-upload' };
      if (command instanceof ListPartsCommand) return { Parts: parts };
      if (command instanceof HeadObjectCommand) {
        if (remoteComplete && (!command.input.VersionId || command.input.VersionId === version)) {
          return { VersionId: version, ContentLength: storedBytes.length, ContentType: 'video/mp4' };
        }
        throw new S3ServiceException({ name: 'NotFound', $fault: 'client', $metadata: { httpStatusCode: 404 } });
      }
      if (command instanceof CompleteMultipartUploadCommand) {
        expect(command.input.IfNoneMatch).toBe('*');
        completedUploads++;
        remoteComplete = true;
        if (unknownCompletion) throw new Error('Provider closed the connection after completing the object');
        return { VersionId: version };
      }
      if (command instanceof GetObjectCommand) {
        expect(command.input.VersionId).toBe(version);
        return { VersionId: version, ContentLength: storedBytes.length, ContentType: 'video/mp4',
          Body: Readable.from([storedBytes.subarray(0, 5), storedBytes.subarray(5)]) };
      }
      throw new Error('Unexpected S3 command');
    });
  });

  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it('resumes a scoped upload, signs only the reserved part size, and verifies the pinned version for restore', async () => {
    const creator = actor();
    const other = actor();
    const started = await request(app).post(api).set('Authorization', creator.Authorization).send({ byteLength: bytes.length }).expect(201);
    const { assetId } = started.body.data;
    const statusUrl = `${api}/${assetId}`;
    expect(started.body.data.state).toBe('uploading');
    await request(app).get(statusUrl).set('Authorization', other.Authorization).expect(404);
    await request(app).post(`${statusUrl}/parts/1`).set('Authorization', other.Authorization).expect(404);
    await request(app).post(`${statusUrl}/complete`).set('Authorization', other.Authorization).expect(404);
    await request(app).post(`${statusUrl}/parts/2`).set('Authorization', creator.Authorization).expect(400);

    const signed = (await request(app).post(`${statusUrl}/parts/1`).set('Authorization', creator.Authorization).expect(200)).body.data;
    const signedUrl = new URL(signed.uploadUrl);
    expect(signed).toMatchObject({ partNumber: 1, byteLength: bytes.length });
    expect(signedUrl.hostname).toBe(`${bucket}.s3.us-east-1.amazonaws.com`);
    expect(signedUrl.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toContain('content-length');
    expect(signedUrl.searchParams.get('x-amz-expected-bucket-owner')).toBe('123456789012');
    const finish = () => request(app).post(`${statusUrl}/complete`).set('Authorization', creator.Authorization);
    await finish().expect(409);
    parts = [{ PartNumber: 1, Size: bytes.length, ETag: 'fixture-etag' }];
    expect((await request(app).get(statusUrl).set('Authorization', creator.Authorization).expect(200)).body.data.uploadedParts)
      .toEqual([1]);
    const finalized = (await finish().expect(200)).body.data;
    expect(finalized).toEqual({ assetId, byteLength: bytes.length, state: 'ready' });
    expect((await finish().expect(200)).body.data).toEqual(finalized);
    expect(completedUploads).toBe(1);
    const original = db.prepare(`SELECT owner_id, storage_key, storage_version, sha256 FROM course_video_assets WHERE id = ?`).get(assetId);
    expect(original).toEqual({ owner_id: creator.id, storage_key: originalStorageKey(assetId), storage_version: version, sha256 });
    await expect(privateCourseVideoStore().containsVersion(originalStorageKey(assetId), version, bytes.length)).resolves.toBe(true);
    await expect(privateCourseVideoStore().containsVersion(originalStorageKey(assetId), 'removed-version', bytes.length)).resolves.toBe(false);
    await expect(privateCourseVideoStore().verify(originalStorageKey(assetId), version, bytes.length, sha256)).resolves.toBe(sha256);
    storedBytes = Buffer.concat([bytes.subarray(0, -1), Buffer.from([0x00])]);
    await expect(privateCourseVideoStore().verify(originalStorageKey(assetId), version, bytes.length, sha256))
      .rejects.toMatchObject({ code: 'COURSE_VIDEO_ORIGINAL' });
  });

  it('reconciles a lost completion response without creating a second object', async () => {
    const creator = actor();
    const started = await request(app).post(api).set('Authorization', creator.Authorization).send({ byteLength: bytes.length }).expect(201);
    const { assetId } = started.body.data;
    const finish = () => request(app).post(`${api}/${assetId}/complete`).set('Authorization', creator.Authorization);
    parts = [{ PartNumber: 1, Size: bytes.length, ETag: 'fixture-etag' }];
    unknownCompletion = true;
    await finish().expect(503);
    expect(db.prepare('SELECT 1 FROM course_video_assets WHERE id = ?').get(assetId)).toBeUndefined();
    expect((await finish().expect(200)).body.data.state).toBe('ready');
    expect(completedUploads).toBe(1);
  });

  it('denies disabled, unauthorized, oversize, and improperly configured storage requests', async () => {
    const creator = actor();
    const student = actor('student');
    const start = () => request(app).post(api).set('Authorization', creator.Authorization);
    await request(app).post(api).set('Authorization', student.Authorization).send({ byteLength: bytes.length }).expect(403);
    await start().send({ byteLength: 2 * 1024 ** 3 + 1 }).expect(400);
    bucketPrivate = false;
    await start().send({ byteLength: bytes.length }).expect(503);
    bucketPrivate = true;
    bucketVersioning = 'Suspended';
    await start().send({ byteLength: bytes.length }).expect(503);
    expect(db.prepare('SELECT id FROM course_video_uploads').all()).toEqual([]);
    vi.stubEnv('GITHUB_COURSE_VIDEO_ENABLED', 'false');
    await start().send({ byteLength: bytes.length }).expect(404);
  });
});
