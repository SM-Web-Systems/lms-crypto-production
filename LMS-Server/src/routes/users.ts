import { Router } from 'express';
import { getMyCourses, getUser, getUsers, patchUser, patchUserRole } from '../controllers/usersController.js';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { disableUsers, enableUsers } from '../controllers/accountStatusController.js';

const router = Router();

router.use(authenticate);

/**
 * @openapi
 * /users/me/courses:
 *   get:
 *     tags: [Users]
 *     summary: Get own enrolled courses
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: List of enrolled courses }
 */
router.get('/me/courses', getMyCourses);
/**
 * @openapi
 * /users:
 *   get:
 *     tags: [Users]
 *     summary: List all users (admin)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: List of users }
 *       403: { description: Requires user.view_all permission }
 */
router.get('/', requirePermission('user.view_all'), getUsers);
/**
 * @openapi
 * /users/{id}:
 *   get:
 *     tags: [Users]
 *     summary: Get single user
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: User data }
 *       404: { description: User not found }
 */
router.get('/:id', getUser);
// Role management — Phase C (must be before /:id to avoid param swallowing)
/**
 * @openapi
 * /users/{id}/role:
 *   patch:
 *     tags: [Users]
 *     summary: Retired legacy role endpoint (410); use RBAC role assignment/replacement
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [role]
 *             properties:
 *               role: { type: string, enum: [student, lecturer, admin] }
 *     responses:
 *       200: { description: Role updated }
 *       403: { description: Requires user.manage permission }
 */
router.patch('/:id/role', requirePermission('user.manage'), patchUserRole);
/**
 * @openapi
 * /users/{id}:
 *   patch:
 *     tags: [Users]
 *     summary: Update user fields
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string }
 *               email: { type: string }
 *     responses:
 *       200: { description: User updated }
 *       403: { description: Requires user.manage permission }
 */
router.patch('/:id', requirePermission('user.manage'), patchUser);

/**
 * @openapi
 * /users/disable:
 *   post:
 *     tags: [Users]
 *     summary: Switch one or many accounts off (reversible; roles are kept)
 *     description: >
 *       Revokes every session of each account at once and refuses sign-in, every request, reward
 *       claims, payouts and certificate mints until the account is re-enabled or the optional
 *       return date passes. Only accounts below your own level; never your own. Audited as
 *       rbac.account_disabled. Each account gets its own outcome.
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userIds, reason]
 *             properties:
 *               userIds: { type: array, items: { type: string }, maxItems: 200 }
 *               reason: { type: string, maxLength: 500 }
 *               until: { type: string, description: 'Optional ISO 8601 return date, future, at most a year ahead' }
 *     responses:
 *       200: { description: Outcome per account (disabled, updated, refused, not_found) }
 *       403: { description: Requires user.suspend permission }
 */
router.post('/disable', requirePermission('user.suspend'), disableUsers);
/**
 * @openapi
 * /users/enable:
 *   post:
 *     tags: [Users]
 *     summary: Switch one or many accounts back on, with the same roles as before
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userIds]
 *             properties:
 *               userIds: { type: array, items: { type: string }, maxItems: 200 }
 *               reason: { type: string, maxLength: 500 }
 *     responses:
 *       200: { description: Outcome per account (enabled, already_active, refused, not_found) }
 *       403: { description: Requires user.suspend permission }
 */
router.post('/enable', requirePermission('user.suspend'), enableUsers);

export default router;
