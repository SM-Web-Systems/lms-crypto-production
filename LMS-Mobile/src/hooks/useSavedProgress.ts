import { useEffect, useState, useSyncExternalStore } from 'react';
import type { LessonProgress } from '@/services/courseCompletionService';
import { offlineLearning, supportsOfflineLearning } from '@/services/offlineLearningNative';
import { savedProgressRecords } from '@/utils/savedProgress';

/**
 * Progress from the copy of this course saved for offline use, read only while `enabled`
 * (when the server's progress has not loaded, for example with no connection).
 */
export function useSavedProgress(courseId: string | undefined, enabled: boolean) {
  const revision = useSyncExternalStore(offlineLearning.subscribe, offlineLearning.getSnapshot, offlineLearning.getSnapshot);
  const [state, setState] = useState<{ courseId?: string; records: Record<string, LessonProgress> }>({ records: {} });
  useEffect(() => {
    if (!supportsOfflineLearning || !courseId || !enabled) return;
    let cancelled = false;
    offlineLearning.view()
      .then(({ courses }) => {
        if (!cancelled) setState({ courseId, records: savedProgressRecords(courses.find((saved) => saved.pack.course.id === courseId)) });
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [courseId, enabled, revision]);
  return state.courseId === courseId ? state.records : {};
}
