import { useCallback, useState } from 'react';
import { getErrorMessage } from '../utils/apiError';

/**
 * An in-page message for the result of an action, in place of the browser's alert() pop-up.
 * Errors are announced to screen readers (role="alert"); success text uses role="status".
 * Render `banner` near the top of the page; the person can dismiss it.
 */
export function usePageNotice() {
  const [notice, setNotice] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const showError = useCallback((err: unknown, fallback: string) => {
    setNotice({ kind: 'error', text: typeof err === 'string' ? err : getErrorMessage(err, fallback) });
  }, []);
  const showSuccess = useCallback((text: string) => setNotice({ kind: 'success', text }), []);
  const clear = useCallback(() => setNotice(null), []);

  const banner = notice ? (
    <div
      role={notice.kind === 'error' ? 'alert' : 'status'}
      className={`mb-4 flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${
        notice.kind === 'error' ? 'border-red-200 bg-red-50 text-red-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'
      }`}
    >
      <span>{notice.text}</span>
      <button type="button" onClick={clear} className="shrink-0 underline" aria-label="Dismiss message">Dismiss</button>
    </div>
  ) : null;

  return { showError, showSuccess, clear, banner };
}
