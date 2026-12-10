/**
 * Support helpdesk RBAC (C1): support.* permission grants, restricted-permission block for custom
 * roles, and removal of payment visibility from plain admin.
 */
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { v4 as uuidv4 } from 'uuid';
import app from '../app.js';
import { db, query, execute, seedRbacData } from '../config/database.js';
import { updateCustomRolePermissions } from '../services/roleSecurityService.js';
import { makeToken } from './helpers/auth.js';

const SUPPORT = ['support.create', 'support.view_own', 'support.course_queue', 'support.system_queue', 'support.billing_queue', 'support.manage'];

function grants(roleId: string, prefix: string): string[] {
  return query<{ name: string }>(
    `SELECT p.name FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ? AND p.name LIKE ? ORDER BY p.name`,
    [roleId, prefix]
  ).map(r => r.name);
}

describe('support permissions seed', () => {
  it('defines six support.* permissions', () => {
    const names = query<{ name: string }>("SELECT name FROM permissions WHERE category = 'support' ORDER BY name").map(r => r.name);
    expect(names).toEqual([...SUPPORT].sort());
  });

  it.each([
    'role_student', 'role_supporter_student', 'role_parent', 'role_teacher', 'role_employer', 'role_sponsor',
    'role_instructor', 'role_ta', 'role_admin', 'role_admin2', 'role_super_admin', 'role_custom',
  ])('%s can create and view own tickets', roleId => {
    const g = grants(roleId, 'support.%');
    expect(g).toContain('support.create');
    expect(g).toContain('support.view_own');
  });

  it('routes queues to the right roles', () => {
    expect(grants('role_instructor', 'support.%')).toContain('support.course_queue');
    expect(grants('role_ta', 'support.%')).toContain('support.course_queue');
    for (const r of ['role_admin', 'role_admin2', 'role_super_admin']) expect(grants(r, 'support.%')).toContain('support.system_queue');
    for (const r of ['role_admin2', 'role_super_admin']) {
      expect(grants(r, 'support.%')).toEqual(expect.arrayContaining(['support.billing_queue', 'support.manage']));
    }
    for (const r of ['role_student', 'role_instructor', 'role_ta', 'role_admin']) {
      const g = grants(r, 'support.%');
      expect(g).not.toContain('support.billing_queue');
      expect(g).not.toContain('support.manage');
    }
    expect(grants('role_student', 'support.%')).not.toContain('support.course_queue');
    expect(grants('role_admin', 'support.%')).not.toContain('support.course_queue');
  });

  it('is idempotent', () => {
    const before = query('SELECT role_id, permission_id FROM role_permissions ORDER BY 1, 2');
    seedRbacData();
    expect(query('SELECT role_id, permission_id FROM role_permissions ORDER BY 1, 2')).toEqual(before);
  });
});

describe('plain admin loses payment visibility', () => {
  it('fresh seed: admin has no view_all/confirm/waive, admin-2 and super-admin keep them', () => {
    const admin = grants('role_admin', 'billing.%');
    expect(admin).toEqual(['billing.view_own']);
    for (const r of ['role_admin2', 'role_super_admin']) {
      expect(grants(r, 'billing.%')).toEqual(expect.arrayContaining(['billing.view_all', 'billing.confirm', 'billing.waive']));
    }
  });

  it('upgrade: stale admin grants are removed by seedRbacData and the result matches a fresh seed', () => {
    const fresh = grants('role_admin', 'billing.%');
    for (const pid of ['perm_billing_view_all', 'perm_billing_confirm', 'perm_billing_waive']) {
      execute('INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)', ['role_admin', pid]);
    }
    expect(grants('role_admin', 'billing.%')).not.toEqual(fresh);
    seedRbacData();
    expect(grants('role_admin', 'billing.%')).toEqual(fresh);
    seedRbacData();
    expect(grants('role_admin', 'billing.%')).toEqual(fresh);
  });

  function userWithRole(roleId: string, legacy: 'admin') {
    const id = uuidv4();
    db.prepare(`INSERT INTO users (id, name, email, password_hash, role) VALUES (?, 'S', ?, 'x', ?)`).run(id, `${id}@t.com`, legacy);
    execute('INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)', [id, roleId]);
    return makeToken({ userId: id, email: `${id}@t.com`, role: legacy });
  }

  it('GET admin payments listing: 403 for admin, 200 for admin-2 and super-admin', async () => {
    const admin = await request(app).get('/api/v1/admin/payments').set('Authorization', `Bearer ${userWithRole('role_admin', 'admin')}`);
    expect(admin.status).toBe(403);
    for (const r of ['role_admin2', 'role_super_admin']) {
      const res = await request(app).get('/api/v1/admin/payments').set('Authorization', `Bearer ${userWithRole(r, 'admin')}`);
      expect(res.status).toBe(200);
    }
  });
});

describe('custom roles cannot hold restricted support permissions', () => {
  it('rejects support.manage and support.billing_queue, allows other support permissions', () => {
    const actor = uuidv4();
    db.prepare(`INSERT INTO users (id, name, email, password_hash, role) VALUES (?, 'A', ?, 'x', 'admin')`).run(actor, `${actor}@t.com`);
    execute('INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)', [actor, 'role_super_admin']);
    const roleId = `role_custom_${uuidv4().slice(0, 8)}`;
    execute("INSERT INTO roles (id, name, label, description, is_system) VALUES (?, ?, 'C', 'c', 0)", [roleId, roleId]);
    expect(() => updateCustomRolePermissions(actor, roleId, ['perm_support_manage'])).toThrow(/restricted support/);
    expect(() => updateCustomRolePermissions(actor, roleId, ['perm_support_billing_queue'])).toThrow(/restricted support/);
    expect(() => updateCustomRolePermissions(actor, roleId, ['perm_support_create', 'perm_support_system_queue'])).not.toThrow();
  });
});
