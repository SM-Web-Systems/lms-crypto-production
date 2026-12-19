import { createContext, useCallback, useContext, useEffect, useRef, type ReactNode } from 'react';
import { supportService } from '@/services/supportService';

type HelpVisit = {
  getHelpSessionId: () => Promise<string>;
  searchArticles: typeof supportService.searchArticles;
  recordedVotes: Map<string, boolean>;
};

const HelpVisitContext = createContext<HelpVisit | null>(null);

export function HelpVisitProvider({ children }: { children: ReactNode }) {
  const session = useRef<Promise<string> | null>(null);
  const recordedVotes = useRef(new Map<string, boolean>());
  const getHelpSessionId = useCallback(() => {
    if (!session.current) {
      session.current = supportService.startHelpSession().catch(error => {
        session.current = null;
        throw error;
      });
    }
    return session.current;
  }, []);

  const searchArticles = useCallback(async (input: Parameters<typeof supportService.searchArticles>[0]) => {
    const helpSessionId = await getHelpSessionId().catch(() => undefined);
    return supportService.searchArticles({ ...input, helpSessionId });
  }, [getHelpSessionId]);

  return <HelpVisitContext.Provider value={{ getHelpSessionId, searchArticles, recordedVotes: recordedVotes.current }}>
    {children}
  </HelpVisitContext.Provider>;
}

export function useHelpVisit() {
  const visit = useContext(HelpVisitContext);
  if (!visit) throw new Error('A Help Centre visit must be inside the help route.');
  return visit;
}

export function useStartHelpVisit() {
  const { getHelpSessionId } = useHelpVisit();
  useEffect(() => {
    // Browsing stays available if session creation fails. A vote or ticket can retry it.
    void getHelpSessionId().catch(() => undefined);
  }, [getHelpSessionId]);
}
