import { Router, type NextFunction, type Response } from 'express';
import { authenticate } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { requirePermission } from '../middleware/rbac.js';
import {
  completeCourseVideoUpload, courseVideoUploadStatus, signCourseVideoPart, startCourseVideoUpload,
} from '../services/courseVideoUploads.js';
import { GitHubSourceError } from '../services/githubCourseSource.js';
import type { AuthRequest } from '../types/index.js';
import logger from '../utils/logger.js';

const router = Router();
router.use(authenticate, requirePermission('course.create'));

function endpoint<T>(run: (req: AuthRequest) => Promise<T>, status: number | ((data: T) => number) = 200) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const data = await run(req);
      res.status(typeof status === 'function' ? status(data) : status).set('Cache-Control', 'no-store')
        .json({ success: true, data });
    } catch (error) {
      if (error instanceof AppError) { next(error); return; }
      if (error instanceof GitHubSourceError) {
        next(new AppError(error.message, error.status, 'COURSE_VIDEO_SCOPE'));
        return;
      }
      logger.warn({ requestId: req.requestId, name: error instanceof Error ? error.name : 'unknown' }, 'Video original upload failed');
      next(new AppError('Private video storage is temporarily unavailable. Try again.', 503, 'COURSE_VIDEO_STORAGE'));
    }
  };
}

router.post('/', endpoint(req => startCourseVideoUpload(req.user!.userId, req.body?.byteLength), 201));
router.get('/:assetId', endpoint(req => courseVideoUploadStatus(req.user!.userId, req.params.assetId)));
router.post('/:assetId/parts/:partNumber', endpoint(req => signCourseVideoPart(req.user!.userId, req.params.assetId, Number(req.params.partNumber))));
router.post('/:assetId/complete', endpoint(req => completeCourseVideoUpload(req.user!.userId, req.params.assetId),
  data => data.state === 'verifying' ? 202 : 200));

export default router;
