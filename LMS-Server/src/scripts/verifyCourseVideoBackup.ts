import { readFile } from 'node:fs/promises';
import type { CourseVideoOriginal } from '../services/courseImportVideos.js';
import { MAX_ORIGINAL_BYTES, originalStorageKey, privateCourseVideoStore } from '../services/courseVideoStore.js';

function isVideoOriginal(value: unknown): value is CourseVideoOriginal {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<CourseVideoOriginal>;
  return typeof item.assetId === 'string' && /^[0-9a-f-]{36}$/.test(item.assetId)
    && item.storageKey === originalStorageKey(item.assetId) && typeof item.storageVersion === 'string'
    && item.storageVersion.length > 0 && item.storageVersion !== 'null'
    && typeof item.byteLength === 'number' && Number.isSafeInteger(item.byteLength)
    && item.byteLength >= 12 && item.byteLength <= MAX_ORIGINAL_BYTES
    && typeof item.sha256 === 'string' && /^[0-9a-f]{64}$/.test(item.sha256);
}

async function main() {
  const backupPath = process.argv[2];
  if (!backupPath || process.argv.length !== 3) throw new Error('Usage: verifyCourseVideoBackup <lms-backup.json>');
  const backup = JSON.parse(await readFile(backupPath, 'utf8')) as { videoOriginals?: unknown };
  if (!Array.isArray(backup.videoOriginals) || backup.videoOriginals.length > 100 || !backup.videoOriginals.every(isVideoOriginal)) {
    throw new Error('The backup must contain valid video original provenance');
  }
  const store = privateCourseVideoStore();
  for (const original of backup.videoOriginals) {
    await store.verify(original.storageKey, original.storageVersion, original.byteLength, original.sha256);
  }
  console.log(`Verified ${backup.videoOriginals.length} pinned video original(s).`);
}

main().catch(error => {
  console.error(`Video backup verification failed (${error instanceof Error ? error.name : 'unknown'}). Check the provenance and storage access.`);
  process.exitCode = 1;
});
