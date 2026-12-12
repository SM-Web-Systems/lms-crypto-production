import { Router, type NextFunction, type Response } from 'express';
import { requirePermission } from '../middleware/rbac.js';
import { setCourseVideoPrice } from '../services/courseVideoPricing.js';
import { courseVideoReleaseOverview, decideCourseVideoRelease, requestCourseVideoRelease } from '../services/courseVideoRelease.js';
import type { AuthRequest } from '../types/index.js';

const router = Router({ mergeParams: true });
router.use(requirePermission('course.manage'));

function endpoint(run: (req: AuthRequest) => unknown, status = 200) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const data = run(req);
      res.status(status).set('Cache-Control', 'no-store').json({ success: true, data });
    } catch (error) { next(error); }
  };
}

router.get('/', endpoint(req => courseVideoReleaseOverview(req.user!.userId, req.params.id)));
router.put('/price', endpoint(req => setCourseVideoPrice(req.user!.userId, req.params.id, req.body)));
router.post('/requests', endpoint(req => requestCourseVideoRelease(req.user!.userId, req.params.id, req.body), 201));
router.post('/requests/:requestId/approve', requirePermission('course.approve'),
  endpoint(req => decideCourseVideoRelease(req.user!.userId, req.params.id, req.params.requestId, 'approved')));
router.post('/requests/:requestId/reject', requirePermission('course.approve'),
  endpoint(req => decideCourseVideoRelease(req.user!.userId, req.params.id, req.params.requestId, 'rejected')));
router.post('/requests/:requestId/revoke',
  endpoint(req => decideCourseVideoRelease(req.user!.userId, req.params.id, req.params.requestId, 'revoked')));

export default router;
