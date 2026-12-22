import type { LessonProgress } from '@/services/courseCompletionService';
import type { SavedCourse } from '@/services/offlineLearning';

type Records = Record<string, LessonProgress>;

/** Combine two views of the same lessons: a lesson counts as completed if either says so, and progress only moves forward. */
export function mergeProgress(base: Records, overlay: Records): Records {
  const merged: Records = { ...base };
  for (const [itemId, row] of Object.entries(overlay)) {
    const old = merged[itemId];
    if (!old) { merged[itemId] = row; continue; }
    const completedAt = old.completedAt ?? row.completedAt ?? null;
    merged[itemId] = {
      itemId,
      completedAt,
      progressPct: completedAt ? 100 : Math.max(old.progressPct ?? 0, row.progressPct ?? 0) || null,
      lastPositionS: row.lastPositionS ?? old.lastPositionS ?? null,
    };
  }
  return merged;
}

/**
 * Lesson progress as the copy saved for offline use knows it: the progress saved with the course,
 * plus updates made offline that are still waiting to sync. Display only; the server stays the source of truth.
 */
export function savedProgressRecords(saved: SavedCourse | undefined, now: () => string = () => new Date().toISOString()): Records {
  if (!saved) return {};
  const base: Records = Object.fromEntries(saved.pack.progress.map((row) => [row.itemId, row]));
  const pending: Records = {};
  for (const op of saved.pending) {
    const previous = pending[op.itemId];
    pending[op.itemId] = op.kind === 'complete'
      ? { itemId: op.itemId, completedAt: previous?.completedAt ?? now(), progressPct: 100, lastPositionS: previous?.lastPositionS ?? null }
      : { itemId: op.itemId, completedAt: previous?.completedAt ?? null,
          progressPct: Math.max(previous?.progressPct ?? 0, op.progressPercent), lastPositionS: op.positionSeconds };
  }
  return mergeProgress(base, pending);
}
