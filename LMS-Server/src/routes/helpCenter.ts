import { Router } from 'express';
import * as help from '../controllers/helpCenterController.js';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import rateLimit from 'express-rate-limit';
import { signedOutSupportContact } from '../config/supportContact.js';
import { createSupportContact, parseSupportContact } from '../services/supportContactService.js';

const router = Router();
const admin = Router();

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
router.get('/contact', (_req, res) => {
  res.json({ success: true, data: signedOutSupportContact() });
});
function contactLimit(): number {
  const value = Number.parseInt(process.env.SUPPORT_CONTACT_RATE_MAX ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : 5;
}

/** At most a few signed-out messages per address each hour; the form is public. */
export const contactLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: contactLimit(),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many messages. Please try again in an hour.' } },
});

router.post('/contact-requests', contactLimiter, (req, res) => {
  const body = req.body as Record<string, unknown> | undefined;
  // Spam trap: people never see or fill the "website" field, so accept quietly and store nothing.
  if (body && typeof body === 'object' && typeof body.website === 'string' && body.website.trim() !== '') {
    res.status(201).json({ success: true, data: { received: true } });
    return;
  }
  createSupportContact(parseSupportContact(body));
  res.status(201).json({ success: true, data: { received: true } });
});
router.get('/categories', help.listCategories);
router.get('/articles', help.listArticles);
router.post('/articles/search', help.searchArticles);
router.get('/articles/:slug', help.getArticle);
router.post('/articles/:slug/vote', help.vote);
router.post('/sessions', help.startSession);
router.post('/sessions/:id/context', authenticate, help.bindSession);

admin.use(authenticate, requirePermission('support.manage'));
admin.get('/categories', help.listAdminCategories);
admin.post('/categories', help.saveCategory);
admin.put('/categories/:id', help.saveCategory);
admin.delete('/categories/:id', help.deleteCategory);
admin.get('/articles', help.listAdminArticles);
admin.get('/articles/:id', help.getAdminArticle);
admin.post('/articles', help.saveArticle);
admin.patch('/articles/:id', help.saveArticle);
admin.delete('/articles/:id', help.deleteArticle);
router.use('/admin', admin);

export default router;
