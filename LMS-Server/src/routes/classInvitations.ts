import { Router, Response } from 'express';
import { authenticate } from '../middleware/auth.js';
import type { AuthRequest } from '../types/index.js';
import { myPendingInvitations, respondToInvitation } from '../services/classInvitationService.js';
import { cohortInvitationCourseArchived, myPendingCohortInvitations, respondToCohortInvitation } from '../services/cohortInvitationService.js';
import { ARCHIVED_COURSE_MESSAGE } from '../services/courseArchiveService.js';

const router = Router();

// GET /students/me/class-invitations — classes I have been invited to and not yet answered
router.get('/students/me/class-invitations', authenticate, (req: AuthRequest, res: Response): void => {
  res.setHeader('Cache-Control', 'no-store');
  // Class, team and (F7) sponsor-cohort invitations share one list; ids are unique across them.
  res.json({ success: true, data: { invitations: [...myPendingInvitations(req.user!.userId), ...myPendingCohortInvitations(req.user!.userId)] } });
});

for (const action of ['accept', 'decline'] as const) {
  router.post(`/students/me/class-invitations/:id/${action}`, authenticate, (req: AuthRequest, res: Response): void => {
    res.setHeader('Cache-Control', 'no-store');
    if (action === 'accept' && cohortInvitationCourseArchived(req.user!.userId, req.params.id)) {
      res.status(409).json({ success: false, error: { code: 'COURSE_ARCHIVED', message: ARCHIVED_COURSE_MESSAGE } });
      return;
    }
    if (!respondToInvitation(req.user!.userId, req.params.id, action === 'accept')
      && !respondToCohortInvitation(req.user!.userId, req.params.id, action === 'accept')) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Invitation not found or already answered.' } });
      return;
    }
    res.json({ success: true, data: { status: action === 'accept' ? 'accepted' : 'declined' } });
  });
}

export default router;
