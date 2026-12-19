/**
 * InvitationRequests — parent, class and team requests waiting for the learner's answer.
 * If the learner arrived through an emailed sign-up link, the link is claimed first so its request shows here.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ParentInvitationsPanel } from './ParentInvitationsPanel';
import { ClassInvitationsPanel } from './ClassInvitationsPanel';
import { MyConnectionsPanel } from './MyConnectionsPanel';
import { parentInvitationService } from '../services/parentInvitationService';
import { takeJoinToken } from '../utils/pendingJoin';
import { getErrorMessage } from '../utils/apiError';

export const InvitationRequests: React.FC<React.PropsWithChildren> = ({ children }) => {
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState('');
  const claim = useRef<Promise<unknown> | null>(null);
  // Bumped when a request is answered, so "Who can see your progress" shows the new link without a reload.
  const [answered, setAnswered] = useState(0);
  const onAnswered = () => setAnswered((n) => n + 1);

  useEffect(() => {
    let live = true;
    if (!claim.current) {
      const token = takeJoinToken();
      if (!token) { setReady(true); return; }
      claim.current = parentInvitationService.claim(token);
    }
    claim.current
      .catch((err) => { if (live) setNotice(getErrorMessage(err, 'That invitation link could not be used.')); })
      .finally(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, []);

  return (
    <>
      {notice ? <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">{notice}</p> : null}
      {ready && <>
        <ParentInvitationsPanel onAnswered={onAnswered} />
        <ClassInvitationsPanel onAnswered={onAnswered} />
      </>}
      {children}
      {ready && <MyConnectionsPanel refreshKey={answered} />}
    </>
  );
};
