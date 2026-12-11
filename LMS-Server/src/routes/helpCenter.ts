import { Router } from 'express';
import * as help from '../controllers/helpCenterController.js';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { signedOutSupportContact } from '../config/supportContact.js';

const router = Router();
const admin = Router();

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
router.get('/contact', (_req, res) => {
  res.json({ success: true, data: signedOutSupportContact() });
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
