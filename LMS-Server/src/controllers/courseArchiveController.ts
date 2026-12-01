import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types/index.js';
import { archiveCourse, restoreCourse } from '../services/courseArchiveService.js';

/** POST /courses/:id/archive  body: { reason?, replacedByCourseId?, mode?: 'archived' | 'suspended', grantReplacement?: boolean } */
export async function archiveCourseHandler(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const body = (req.body ?? {}) as { reason?: unknown; replacedByCourseId?: unknown; mode?: unknown; grantReplacement?: unknown };
    const data = archiveCourse({
      actorId: req.user!.userId, courseId: req.params.id, reason: body.reason, replacedByCourseId: body.replacedByCourseId,
      mode: body.mode, grantReplacement: body.grantReplacement,
    });
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

/** POST /courses/:id/restore */
export async function restoreCourseHandler(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    res.json({ success: true, data: restoreCourse({ actorId: req.user!.userId, courseId: req.params.id }) });
  } catch (error) {
    next(error);
  }
}
