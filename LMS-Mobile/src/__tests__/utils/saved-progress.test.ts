import { mergeProgress, savedProgressRecords } from '@/utils/savedProgress';
import type { SavedCourse } from '@/services/offlineLearning';

const op = { idempotencyKey: 'k', leaseId: 'l', contentVersion: 'v' };
const saved = (progress: SavedCourse['pack']['progress'], pending: SavedCourse['pending']): SavedCourse => ({
  deadline: 0, pending,
  pack: { issuedAt: 0, expiresAt: 0, serverTime: 0, leaseId: 'l', contentVersion: 'v', course: { id: 'c', title: 'C', sections: [] }, progress } as any,
});

describe('savedProgressRecords', () => {
  it('returns nothing when the course is not saved', () => {
    expect(savedProgressRecords(undefined)).toEqual({});
  });

  it('uses the progress saved with the course', () => {
    const records = savedProgressRecords(saved([
      { itemId: 'a', completedAt: '2026-12-01T00:00:00Z', progressPct: 100, lastPositionS: null },
      { itemId: 'b', completedAt: null, progressPct: 40, lastPositionS: 12 },
    ], []));
    expect(records.a.completedAt).toBe('2026-12-01T00:00:00Z');
    expect(records.b).toEqual({ itemId: 'b', completedAt: null, progressPct: 40, lastPositionS: 12 });
  });

  it('adds updates made offline that have not synced yet, never moving progress backwards', () => {
    const records = savedProgressRecords(saved(
      [{ itemId: 'b', completedAt: null, progressPct: 60, lastPositionS: 30 }],
      [
        { ...op, itemId: 'a', kind: 'complete' },
        { ...op, itemId: 'b', kind: 'progress', positionSeconds: 20, progressPercent: 50 },
        { ...op, itemId: 'c', kind: 'progress', positionSeconds: 5, progressPercent: 25 },
      ],
    ), () => 'now');
    expect(records.a).toEqual({ itemId: 'a', completedAt: 'now', progressPct: 100, lastPositionS: null });
    expect(records.b.progressPct).toBe(60);
    expect(records.c.progressPct).toBe(25);
  });
});

describe('mergeProgress', () => {
  it('keeps a lesson completed if either side says so', () => {
    const merged = mergeProgress(
      { a: { itemId: 'a', completedAt: 'then', progressPct: 100, lastPositionS: null } },
      { a: { itemId: 'a', completedAt: null, progressPct: 30, lastPositionS: 9 }, b: { itemId: 'b', completedAt: null, progressPct: 10, lastPositionS: null } },
    );
    expect(merged.a).toEqual({ itemId: 'a', completedAt: 'then', progressPct: 100, lastPositionS: 9 });
    expect(merged.b.progressPct).toBe(10);
  });
});
