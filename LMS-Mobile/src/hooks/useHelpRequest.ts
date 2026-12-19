import { useEffect, useState } from 'react';
import { getErrorMessage } from '@/utils/apiError';

export function useHelpRequest<T>(load: () => Promise<T>, fallback: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    load: () => Promise<T>;
    attempt: number;
    data?: T;
    error?: string;
  }>();

  useEffect(() => {
    let active = true;
    void load().then(data => {
      if (active) setResult({ load, attempt, data });
    }).catch(error => {
      if (active) setResult({ load, attempt, error: getErrorMessage(error, fallback) });
    });
    return () => { active = false; };
  }, [load, attempt, fallback]);

  const current = result?.load === load && result.attempt === attempt ? result : undefined;
  return { data: current?.data, error: current?.error, loading: !current, retry: () => setAttempt(n => n + 1) };
}
