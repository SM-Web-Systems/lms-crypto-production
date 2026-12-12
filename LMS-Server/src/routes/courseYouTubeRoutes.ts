import { Router, type NextFunction, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate } from '../middleware/auth.js';
import {
  YOUTUBE_LINK_TIMEOUT_MS, disconnectYouTubeConnection, finishYouTubeConnection, startYouTubeConnection, youtubeConnectionOverview,
} from '../services/courseYouTubeConnections.js';
import { YOUTUBE_CALLBACK_PATH, courseYouTubeConfig, youtubeFeatureEnabled } from '../services/courseYouTubeOAuth.js';
import type { AuthRequest } from '../types/index.js';

const router = Router();
const browserCookie = 'lms_course_youtube_oauth';
const authRate = rateLimit({ windowMs: 60_000, limit: process.env.NODE_ENV === 'production' ? 30 : 120,
  standardHeaders: 'draft-8', legacyHeaders: false });

function flowCookie(secure: boolean) {
  return { path: YOUTUBE_CALLBACK_PATH, httpOnly: true, sameSite: 'lax' as const, secure };
}

function browserToken(req: AuthRequest): string {
  const value = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${browserCookie}=`));
  return value?.slice(browserCookie.length + 1) ?? '';
}

router.use(authenticate);
router.get('/connections', (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const enabled = youtubeFeatureEnabled();
    const data = enabled ? youtubeConnectionOverview(req.user!.userId) : null;
    res.set('Cache-Control', 'no-store').json({ success: true, data: { enabled, ...data } });
  } catch (error) { next(error); }
});

router.post('/connections/:kind/start', authRate, (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const config = courseYouTubeConfig();
    const flow = startYouTubeConnection(req.user!.userId, req.authToken!, req.params.kind);
    res.cookie(browserCookie, flow.browser, { ...flowCookie(config.callbackUrl.startsWith('https:')), maxAge: YOUTUBE_LINK_TIMEOUT_MS });
    res.set('Cache-Control', 'no-store').json({ success: true, data: { url: flow.url } });
  } catch (error) { next(error); }
});

router.get('/callback', authRate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  try {
    const config = courseYouTubeConfig();
    const status = await finishYouTubeConnection(req.user!.userId, req.authToken!, req.query.state, browserToken(req), req.query.code);
    res.clearCookie(browserCookie, flowCookie(config.callbackUrl.startsWith('https:')));
    const redirect = new URL('/profile', config.frontendOrigin);
    redirect.searchParams.set('youtube', status);
    res.redirect(303, redirect.href);
  } catch (error) { next(error); }
});

router.delete('/connections/:kind', authRate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await disconnectYouTubeConnection(req.user!.userId, req.params.kind);
    res.set('Cache-Control', 'no-store').status(204).end();
  } catch (error) { next(error); }
});

export default router;
