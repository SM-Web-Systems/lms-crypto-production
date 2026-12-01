/**
 * Account access pause (staff holidays, internal team breaks).
 *
 * AP-1 Pausing now refuses the account's open sessions and any new sign-in; admins see it in /users.
 * AP-2 Resume restores sign-in; both changes are in the audit log.
 * AP-3 A scheduled pause leaves access alone until it starts, then refuses the same session.
 * AP-4 Access comes back by itself when the end passes.
 * AP-5 Only user.suspend holders, never their own account, only below their level.
 * AP-6 Validation: reason required, end in the future and after the start.
 * AP-7 Bulk pause is all or nothing.
 * AP-8 Logout still works while paused; an account above you doesn't show its pause.
 */
import { describe, it, expect } from 'vitest';
import './setup.js';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import app from '../app.js';
import { execute, queryOne } from '../config/database.js';
import { generateToken } from '../config/jwt.js';

function actor(roleId: string, legacy: 'student' | 'lecturer' | 'admin' = 'student') {
  const id = randomUUID();
  const email = `${id}@ap.invalid`;
  execute("INSERT INTO users (id,name,email,password_hash,role) VALUES (?, ?, ?, 'unused', ?)", [id, `AP ${roleId} ${id.slice(0, 6)}`, email, legacy]);
  execute('DELETE FROM user_roles WHERE user_id = ?', [id]);
  execute('INSERT INTO user_roles (user_id,role_id) VALUES (?,?)', [id, roleId]);
  return { id, email, legacy, token: generateToken({ userId: id, email, role: legacy }) };
}
type Actor = ReturnType<typeof actor>;
const me = (who: { token: string }) => request(app).get('/api/v1/auth/me').auth(who.token, { type: 'bearer' });
const pause = (by: Actor, target: string, body: Record<string, unknown>) =>
  request(app).put(`/api/v1/admin/users/${target}/access`).auth(by.token, { type: 'bearer' }).send(body);
const resume = (by: Actor, target: string) =>
  request(app).delete(`/api/v1/admin/users/${target}/access`).auth(by.token, { type: 'bearer' });
const sql = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ');
const inHours = (h: number) => new Date(Date.now() + h * 3600_000);

describe('account access pause', () => {
  it('AP-1: pausing now ends open sessions and blocks new sign-ins; admins see it', async () => {
    const admin = actor('role_admin', 'admin');
    const staff = actor('role_instructor', 'lecturer');
    expect((await me(staff)).status).toBe(200);

    const res = await pause(admin, staff.id, { until: inHours(24 * 14).toISOString(), reason: 'Annual leave' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('paused');

    const refused = await me(staff);
    expect(refused.status).toBe(401);
    expect(refused.body.error.code).toBe('ACCOUNT_PAUSED');
    // Its sessions were also revoked, so they stay dead after the pause is lifted.
    expect(queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM active_sessions WHERE user_id = ? AND revoked_at IS NULL', [staff.id])!.n).toBe(0);
    expect(() => generateToken({ userId: staff.id, email: staff.email, role: 'lecturer' })).toThrow(/paused/);

    const list = await request(app).get('/api/v1/users').auth(admin.token, { type: 'bearer' });
    const row = list.body.data.users.find((u: { id: string }) => u.id === staff.id);
    expect(row.accessPause.status).toBe('paused');
    expect(row.accessPause.until).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain('Annual leave');

    const detail = await request(app).get(`/api/v1/admin/users/${staff.id}/access`).auth(admin.token, { type: 'bearer' });
    expect(detail.body.data).toMatchObject({ status: 'paused', reason: 'Annual leave', canManage: true });
  });

  it('AP-2: resume restores sign-in and both changes are audited', async () => {
    const admin = actor('role_admin', 'admin');
    const staff = actor('role_ta');
    await pause(admin, staff.id, { reason: 'Team break' });
    const back = await resume(admin, staff.id);
    expect(back.status).toBe(200);
    expect(back.body.data.status).toBe('active');
    const fresh = { token: generateToken({ userId: staff.id, email: staff.email, role: 'student' }) };
    expect((await me(fresh)).status).toBe(200);
    const actions = (a: string) => queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM audit_log WHERE action = ? AND target_id = ? AND actor_id = ?', [a, staff.id, admin.id])!.n;
    expect(actions('user.access_paused')).toBe(1);
    expect(actions('user.access_resumed')).toBe(1);
  });

  it('AP-3: a scheduled pause starts by itself, refusing the same session', async () => {
    const admin = actor('role_admin', 'admin');
    const staff = actor('role_teacher');
    const res = await pause(admin, staff.id, { from: inHours(48).toISOString(), until: inHours(24 * 10).toISOString(), reason: 'Holiday' });
    expect(res.body.data.status).toBe('scheduled');
    expect((await me(staff)).status).toBe(200);
    // The start arrives.
    execute('UPDATE users SET access_paused_from = ? WHERE id = ?', [sql(inHours(-1)), staff.id]);
    const refused = await me(staff);
    expect(refused.status).toBe(401);
    expect(refused.body.error.code).toBe('ACCOUNT_PAUSED');
    expect(refused.body.error.message).toMatch(/paused until/);
  });

  it('AP-4: access returns when the end passes', async () => {
    const admin = actor('role_admin', 'admin');
    const staff = actor('role_sponsor');
    await pause(admin, staff.id, { from: inHours(1).toISOString(), until: inHours(5).toISOString(), reason: 'Break' });
    execute('UPDATE users SET access_paused_from = ?, access_paused_until = ? WHERE id = ?', [sql(inHours(-5)), sql(inHours(-1)), staff.id]);
    expect((await me(staff)).status).toBe(200);
    const detail = await request(app).get(`/api/v1/admin/users/${staff.id}/access`).auth(admin.token, { type: 'bearer' });
    expect(detail.body.data.status).toBe('active');
  });

  it('AP-5: who may pause whom', async () => {
    const admin = actor('role_admin', 'admin');
    const extended = actor('role_admin2', 'admin');
    const lecturer = actor('role_instructor', 'lecturer');
    const learner = actor('role_student');
    expect((await pause(lecturer, learner.id, { reason: 'x' })).status).toBe(403);
    expect((await pause(admin, admin.id, { reason: 'x' })).status).toBe(403);
    expect((await pause(admin, extended.id, { reason: 'x' })).status).toBe(403);
    expect((await me(extended)).status).toBe(200);
    expect((await pause(extended, admin.id, { reason: 'Leave' })).status).toBe(200);
    expect((await me(admin)).status).toBe(401);
  });

  it('AP-6: validation', async () => {
    const admin = actor('role_admin', 'admin');
    const staff = actor('role_instructor', 'lecturer');
    expect((await pause(admin, staff.id, {})).status).toBe(400);
    expect((await pause(admin, staff.id, { reason: 'x', until: inHours(-1).toISOString() })).status).toBe(400);
    expect((await pause(admin, staff.id, { reason: 'x', from: inHours(10).toISOString(), until: inHours(5).toISOString() })).status).toBe(400);
    expect((await pause(admin, staff.id, { reason: 'x', until: 'next week' })).status).toBe(400);
    expect((await me(staff)).status).toBe(200);
  });

  it('AP-7: bulk pause is all or nothing', async () => {
    const admin = actor('role_admin', 'admin');
    const a = actor('role_instructor', 'lecturer');
    const b = actor('role_teacher');
    const extended = actor('role_admin2', 'admin');
    const bulk = (ids: string[]) => request(app).post('/api/v1/admin/users/access/pause').auth(admin.token, { type: 'bearer' })
      .send({ userIds: ids, reason: 'Team break', until: inHours(72).toISOString() });

    const refused = await bulk([a.id, extended.id]);
    expect(refused.status).toBe(403);
    expect((await me(a)).status).toBe(200);

    const ok = await bulk([a.id, b.id]);
    expect(ok.status).toBe(200);
    expect(ok.body.data.paused).toBe(2);
    expect((await me(a)).status).toBe(401);
    expect((await me(b)).status).toBe(401);
  });

  it('AP-8: logout works while paused; a pause above your level is not shown', async () => {
    const admin = actor('role_admin', 'admin');
    const extended = actor('role_admin2', 'admin');
    const superAdmin = actor('role_super_admin', 'admin');
    const staff = actor('role_instructor', 'lecturer');
    execute('UPDATE users SET access_paused_from = ? WHERE id = ?', [sql(inHours(1)), staff.id]);
    const session = { token: generateToken({ userId: staff.id, email: staff.email, role: 'lecturer' }) };
    execute('UPDATE users SET access_paused_from = ? WHERE id = ?', [sql(inHours(-1)), staff.id]);
    const out = await request(app).post('/api/v1/auth/logout').auth(session.token, { type: 'bearer' });
    expect(out.status).not.toBe(401);

    expect((await pause(superAdmin, extended.id, { reason: 'Leave', until: inHours(24).toISOString() })).status).toBe(200);
    const list = await request(app).get('/api/v1/users').auth(admin.token, { type: 'bearer' });
    const row = list.body.data.users.find((u: { id: string }) => u.id === extended.id);
    expect(row.restricted).toBe(true);
    expect(row.accessPause).toBeUndefined();
  });
});
