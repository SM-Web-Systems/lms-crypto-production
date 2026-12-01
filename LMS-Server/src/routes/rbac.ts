import { Router, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { query, queryOne, execute } from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { AuthRequest, ErrorCodes } from '../types/index.js';
import { auditLog } from '../services/auditService.js';
import { RESTRICTED_ROLE } from '../services/directoryVisibilityService.js';
import { getAccountPause, pauseAccount, pauseAccounts, resumeAccount } from '../services/accountAccessService.js';
import { privilegeLevel, roleLevelsById, revokeUserRole, getRoleManagementOptions, assignUserRole, replaceUserRoles, updateCustomRolePermissions, deleteCustomRole } from '../services/roleSecurityService.js';

const router = Router();

router.get('/users/:id/role-options', authenticate, requirePermission('user.assign_role'), (req: AuthRequest, res: Response, next) => {
  try { res.json({success: true, data: getRoleManagementOptions(req.user!.userId, req.params.id)}); }
  catch (error) { next(error); }
});

/**
 * @openapi
 * /admin/users/{id}/roles:
 *   put:
 *     tags: [RBAC]
 *     summary: Atomically replace the complete RBAC role set and revoke existing sessions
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
 *             required: [roleIds]
 *             properties:
 *               roleIds:
 *                 type: array
 *                 maxItems: 100
 *                 description: Canonical/custom role identifiers. An empty array intentionally removes all grants.
 *                 items: { type: string }
 *     responses:
 *       200: { description: Roles replaced; previous sessions invalidated on change }
 *       400: { description: Invalid roleIds }
 *       401: { description: Authentication required }
 *       403: { description: Missing user.assign_role or hierarchy/self/super-admin boundary }
 *       404: { description: User or role not found }
 */
router.put('/users/:id/roles',authenticate,requirePermission('user.assign_role'),(req:AuthRequest,res:Response,next)=>{
  try { replaceUserRoles(req.user!.userId,req.params.id,req.body?.roleIds); res.json({success:true,message:'Roles replaced'}); }
  catch(error) { next(error); }
});

// ─── Account access pause (holidays, team breaks) ──────────────────────────

/**
 * @openapi
 * /admin/users/{id}/access:
 *   get:
 *     tags: [RBAC]
 *     summary: Pause state of an account (active, paused or scheduled) and whether you may change it
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Pause state }
 *       403: { description: Requires user.suspend }
 *   put:
 *     tags: [RBAC]
 *     summary: Pause an account from a start (default now) until an optional end; revokes its sessions when it starts now
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               from: { type: string, format: date-time, description: Start; omitted or past means now }
 *               until: { type: string, format: date-time, description: End; access returns by itself. Omit to pause until resumed }
 *               reason: { type: string, maxLength: 300, description: Shown to administrators only }
 *     responses:
 *       200: { description: Paused or scheduled }
 *       400: { description: Invalid dates or missing reason }
 *       403: { description: Own account, account at or above your level, or missing user.suspend }
 *   delete:
 *     tags: [RBAC]
 *     summary: Lift a pause or cancel a scheduled one
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Access restored }
 */
router.get('/users/:id/access', authenticate, requirePermission('user.suspend'), (req: AuthRequest, res: Response, next) => {
  try { res.json({ success: true, data: getAccountPause(req.user!.userId, req.params.id) }); }
  catch (error) { next(error); }
});
router.put('/users/:id/access', authenticate, requirePermission('user.suspend'), (req: AuthRequest, res: Response, next) => {
  try { res.json({ success: true, data: pauseAccount(req.user!.userId, req.params.id, req.body ?? {}) }); }
  catch (error) { next(error); }
});
router.delete('/users/:id/access', authenticate, requirePermission('user.suspend'), (req: AuthRequest, res: Response, next) => {
  try { res.json({ success: true, data: resumeAccount(req.user!.userId, req.params.id) }); }
  catch (error) { next(error); }
});

/**
 * @openapi
 * /admin/users/access/pause:
 *   post:
 *     tags: [RBAC]
 *     summary: Pause several accounts with the same dates and reason (all or nothing, at most 200)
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
 *               from: { type: string, format: date-time }
 *               until: { type: string, format: date-time }
 *               reason: { type: string, maxLength: 300 }
 *     responses:
 *       200: { description: All paused }
 *       403: { description: At least one account can't be paused by you; nothing changed }
 */
router.post('/users/access/pause', authenticate, requirePermission('user.suspend'), (req: AuthRequest, res: Response, next) => {
  try {
    const { userIds, ...input } = req.body ?? {};
    res.json({ success: true, data: pauseAccounts(req.user!.userId, userIds, input) });
  } catch (error) { next(error); }
});

// ─── Role CRUD ──────────────────────────────────────────────────────────────

/**
 * @openapi
 * /admin/roles:
 *   get:
 *     tags: [RBAC]
 *     summary: List all roles
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: List of roles }
 *       403: { description: Requires system.manage_roles }
 */
// GET /api/v1/admin/roles — List all roles
router.get(
  '/roles',
  authenticate,
  requirePermission('system.manage_roles'),
  (req: AuthRequest, res: Response) => {
    const roles = query<{
      id: string; name: string; label: string; description: string | null;
      is_system: number; created_at: string;
    }>('SELECT id, name, label, description, is_system, created_at FROM roles ORDER BY name');
    res.json({ success: true, data: roles });
  },
);

/**
 * @openapi
 * /admin/roles:
 *   post:
 *     tags: [RBAC]
 *     summary: Create custom role
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, label]
 *             properties:
 *               name: { type: string }
 *               label: { type: string }
 *               description: { type: string }
 *     responses:
 *       201: { description: Role created }
 *       409: { description: Name already exists }
 */
// POST /api/v1/admin/roles — Create custom role
router.post(
  '/roles',
  authenticate,
  requirePermission('system.manage_roles'),
  (req: AuthRequest, res: Response) => {
    const { name, label, description } = req.body;
    if (!name || !label) {
      res.status(400).json({
        success: false,
        error: { code: ErrorCodes.VALIDATION_ERROR, message: 'name and label are required' },
      });
      return;
    }

    // Check duplicate
    const existing = queryOne<{ id: string }>('SELECT id FROM roles WHERE name = ?', [name]);
    if (existing) {
      res.status(409).json({
        success: false,
        error: { code: ErrorCodes.DUPLICATE_ENTRY, message: 'Role name already exists' },
      });
      return;
    }

    const id = `role_${uuidv4().replace(/-/g, '').slice(0, 12)}`;
    execute(
      'INSERT INTO roles (id, name, label, description, is_system, created_by) VALUES (?, ?, ?, ?, 0, ?)',
      [id, name, label, description ?? null, req.user!.userId],
    );

    auditLog({
      action: 'rbac.role_created',
      actorId: req.user!.userId,
      targetId: id,
      details: `name=${name} label=${label}`,
    });

    res.status(201).json({ success: true, data: { id, name, label } });
  },
);

/**
 * @openapi
 * /admin/roles/{id}:
 *   put:
 *     tags: [RBAC]
 *     summary: Update custom role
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
 *               label: { type: string }
 *               description: { type: string }
 *     responses:
 *       200: { description: Role updated }
 *       400: { description: Cannot modify system roles }
 */
// PUT /api/v1/admin/roles/:id — Update custom role
router.put(
  '/roles/:id',
  authenticate,
  requirePermission('system.manage_roles'),
  (req: AuthRequest, res: Response) => {
    const role = queryOne<{ id: string; is_system: number }>(
      'SELECT id, is_system FROM roles WHERE id = ?', [req.params.id],
    );
    if (!role) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Role not found' },
      });
      return;
    }
    if (role.is_system) {
      res.status(400).json({
        success: false,
        error: { code: ErrorCodes.VALIDATION_ERROR, message: 'Cannot modify system roles' },
      });
      return;
    }

    const { label, description } = req.body;
    if (label) execute('UPDATE roles SET label = ? WHERE id = ?', [label, req.params.id]);
    if (description !== undefined) execute('UPDATE roles SET description = ? WHERE id = ?', [description, req.params.id]);

    auditLog({
      action: 'rbac.role_updated',
      actorId: req.user!.userId,
      targetId: req.params.id,
      details: `label=${label ?? '(unchanged)'} description=${description !== undefined ? '(set)' : '(unchanged)'}`,
    });

    res.json({ success: true, data: { id: req.params.id } });
  },
);

/**
 * @openapi
 * /admin/roles/{id}:
 *   delete:
 *     tags: [RBAC]
 *     summary: Delete custom role
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Role deleted }
 *       400: { description: Cannot delete system roles }
 */
// DELETE /api/v1/admin/roles/:id — Delete custom role (non-system only)
router.delete(
  '/roles/:id',
  authenticate,
  requirePermission('system.manage_roles'),
  (req: AuthRequest, res: Response, next) => {
    try { deleteCustomRole(req.user!.userId,req.params.id); res.json({success:true,message:'Role deleted'}); } catch(error) { next(error); }
  },
);

// ─── Permissions ────────────────────────────────────────────────────────────

/**
 * @openapi
 * /admin/permissions:
 *   get:
 *     tags: [RBAC]
 *     summary: List all permissions
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: List of permissions }
 */
// GET /api/v1/admin/permissions — List all permissions
router.get(
  '/permissions',
  authenticate,
  requirePermission('system.manage_roles'),
  (req: AuthRequest, res: Response) => {
    const perms = query<{
      id: string; name: string; category: string; label: string;
    }>('SELECT id, name, category, label FROM permissions ORDER BY category, name');
    res.json({ success: true, data: perms });
  },
);

/**
 * @openapi
 * /admin/roles/{id}/permissions:
 *   get:
 *     tags: [RBAC]
 *     summary: Get role permissions
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: List of role permissions }
 *       404: { description: Role not found }
 */
// GET /api/v1/admin/roles/:id/permissions — List role's permissions
router.get(
  '/roles/:id/permissions',
  authenticate,
  requirePermission('system.manage_roles'),
  (req: AuthRequest, res: Response) => {
    const role = queryOne<{ id: string }>('SELECT id FROM roles WHERE id = ?', [req.params.id]);
    if (!role) {
      res.status(404).json({
        success: false,
        error: { code: ErrorCodes.NOT_FOUND, message: 'Role not found' },
      });
      return;
    }

    const perms = query<{ id: string; name: string; category: string; label: string }>(
      `SELECT p.id, p.name, p.category, p.label
       FROM permissions p
       JOIN role_permissions rp ON p.id = rp.permission_id
       WHERE rp.role_id = ?
       ORDER BY p.category, p.name`,
      [req.params.id],
    );
    res.json({ success: true, data: perms });
  },
);

/**
 * @openapi
 * /admin/roles/{id}/permissions:
 *   put:
 *     tags: [RBAC]
 *     summary: Set role permissions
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
 *             required: [permissionIds]
 *             properties:
 *               permissionIds: { type: array, items: { type: string } }
 *     responses:
 *       200: { description: Permissions updated }
 *       400: { description: Cannot modify system role permissions }
 */
// PUT /api/v1/admin/roles/:id/permissions — Set role's permissions
router.put(
  '/roles/:id/permissions',
  authenticate,
  requirePermission('system.manage_roles'),
  (req: AuthRequest, res: Response, next) => {
    try { updateCustomRolePermissions(req.user!.userId,req.params.id,req.body?.permissionIds); res.json({success:true,message:'Permissions updated'}); } catch(error) { next(error); }
  },
);

// ─── User Role Assignment ───────────────────────────────────────────────────

/**
 * @openapi
 * /admin/users/{id}/roles:
 *   get:
 *     tags: [RBAC]
 *     summary: Get user roles
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: User role list }
 */
// GET /api/v1/admin/users/:id/roles — List user's roles
router.get(
  '/users/:id/roles',
  authenticate,
  requirePermission('user.assign_role'),
  (req: AuthRequest, res: Response) => {
    const roles = query<{ role_id: string; role_name: string; role_label: string; granted_at: string }>(
      `SELECT r.id AS role_id, r.name AS role_name, r.label AS role_label,
              ur.created_at AS granted_at
       FROM roles r
       JOIN user_roles ur ON r.id = ur.role_id
       WHERE ur.user_id = ?`,
      [req.params.id],
    );
    // Roles above the viewer's own level are not shown; one "Higher access" entry stands in.
    const levels = roleLevelsById();
    const viewerLevel = privilegeLevel(req.user!.userId, levels);
    if (req.params.id === req.user!.userId || privilegeLevel(req.params.id, levels) <= viewerLevel) {
      res.json({ success: true, data: roles });
      return;
    }
    const visible = roles.filter(r => (levels.get(r.role_id) ?? 0) <= viewerLevel);
    res.json({ success: true, data: [...visible, {
      role_id: RESTRICTED_ROLE.id, role_name: RESTRICTED_ROLE.name, role_label: RESTRICTED_ROLE.label, granted_at: null,
    }] });
  },
);

/**
 * @openapi
 * /admin/users/{id}/roles:
 *   post:
 *     tags: [RBAC]
 *     summary: Assign role to user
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
 *             required: [roleId]
 *             properties:
 *               roleId: { type: string }
 *     responses:
 *       201: { description: Role assigned }
 *       403: { description: Privilege escalation blocked }
 */
// POST /api/v1/admin/users/:id/roles — Assign role to user
router.post(
  '/users/:id/roles',
  authenticate,
  requirePermission('user.assign_role'),
  (req: AuthRequest, res: Response, next) => {
    try { assignUserRole(req.user!.userId,req.params.id,req.body?.roleId); res.status(201).json({success:true,message:'Role assigned'}); } catch(error) { next(error); }
  },
);

/**
 * @openapi
 * /admin/users/{id}/roles/{roleId}:
 *   delete:
 *     tags: [RBAC]
 *     summary: Remove role from user
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: roleId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Role removed }
 *       403: { description: Cannot modify own roles }
 */
// DELETE /api/v1/admin/users/:id/roles/:roleId — Remove role from user
router.delete(
  '/users/:id/roles/:roleId',
  authenticate,
  requirePermission('user.assign_role'),
  (req: AuthRequest, res: Response, next) => {
    // ESC-5: Cannot modify own roles
    if (req.params.id === req.user!.userId) {
      res.status(403).json({
        success: false,
        error: { code: ErrorCodes.FORBIDDEN, message: 'Cannot remove roles from yourself' },
      });
      return;
    }

    let removedRole: string;
    try {
      removedRole = revokeUserRole(req.user!.userId, req.params.id, req.params.roleId);
    } catch (error) {
      next(error);
      return;
    }

    res.json({ success: true, message: 'Role removed' });
  },
);

export default router;
