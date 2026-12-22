import { Router, type NextFunction, type Response } from 'express';
import { requirePermission } from '../middleware/rbac.js';
import { setCourseVideoPrice } from '../services/courseVideoPricing.js';
import { courseVideoReleaseOverview, decideCourseVideoRelease, requestCourseVideoRelease } from '../services/courseVideoRelease.js';
import { enqueueYouTubeDelivery, youtubeDeliveries } from '../services/courseYouTubeDelivery.js';
import { prepareCourseVideoStream } from '../services/courseVideoPlayback.js';
import { grantCourseVideoEntitlement, revokeCourseVideoEntitlement } from '../services/courseVideoEntitlements.js';
import type { AuthRequest } from '../types/index.js';

const router = Router({ mergeParams: true });
router.use(requirePermission('course.manage'));

function endpoint(run: (req: AuthRequest) => unknown, status = 200) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const data = await run(req);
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
router.get('/requests/:requestId/youtube',
  endpoint(req => youtubeDeliveries(req.user!.userId, req.params.id, req.params.requestId)));
router.post('/requests/:requestId/youtube',
  endpoint(req => enqueueYouTubeDelivery(req.user!.userId, req.params.id, req.params.requestId, req.body), 202));
router.post('/requests/:requestId/playback',
  endpoint(req => prepareCourseVideoStream(req.user!.userId, req.params.id, req.params.requestId, req.body)));
router.put('/entitlements/:userId', requirePermission('billing.confirm'),
  endpoint(req => grantCourseVideoEntitlement(req.user!.userId, req.params.id, req.params.userId, req.body)));
router.delete('/entitlements/:userId', requirePermission('billing.confirm'),
  endpoint(req => revokeCourseVideoEntitlement(req.user!.userId, req.params.id, req.params.userId), 204));

export default router;
