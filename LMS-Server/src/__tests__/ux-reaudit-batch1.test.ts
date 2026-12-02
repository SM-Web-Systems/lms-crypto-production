/**
 * UX re-audit batch 1 (30 Nov 2026):
 *  N1 the send-back note reaches the lecturer in the staff course list.
 *  N2 submit / approve / send back notify the right people.
 *  F6 an administrator can read the role audit log.
 */
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { v4 as uuidv4 } from 'uuid';
import './setup.js';
import app from '../app.js';
import { execute, query } from '../config/database.js';
import { generateToken } from '../config/jwt.js';

function createUserWithRole(roleId: string, roleName: string) {
  const userId = uuidv4();
  const email = `${roleName}-${userId.slice(0, 8)}@test.com`;
  execute("INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, '$2a$10$test', 'student')", [userId, `Test ${roleName}`, email]);
  execute('INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)', [userId, roleId]);
  return { userId, email, token: generateToken({ userId, email, role: 'student' as never }) };
}

function createCourse(status: string, lecturerId: string) {
  const id = uuidv4();
  execute("INSERT INTO courses (id, title, course_code, sections, approval_status) VALUES (?, ?, ?, '[]', ?)", [id, `Course ${id.slice(0, 6)}`, `UXB-${id.slice(0, 8).toUpperCase()}`, status]);
  execute('INSERT INTO course_lecturers (course_id, user_id) VALUES (?, ?)', [id, lecturerId]);
  return id;
}

const notes = (userId: string) => query<{ title: string; body: string; link: string | null }>('SELECT title, body, link FROM notifications WHERE user_id = ? AND type = ?', [userId, 'course_approval']);

describe('course approval: note and notifications', () => {
  it('notifies admins on submit, and the lecturer on send back, with the note visible in the list', async () => {
    const lecturer = createUserWithRole('role_instructor', 'instructor');
    const admin = createUserWithRole('role_admin', 'admin');
    const courseId = createCourse('draft', lecturer.userId);

    expect((await request(app).post(`/api/v1/courses/${courseId}/submit-for-approval`).set('Authorization', `Bearer ${lecturer.token}`)).status).toBe(200);
    expect(notes(admin.userId).some((n) => n.title === 'Course waiting for approval' && n.link?.includes(courseId))).toBe(true);
    expect(notes(lecturer.userId)).toHaveLength(0);

    const back = await request(app).post(`/api/v1/courses/${courseId}/reject`).set('Authorization', `Bearer ${admin.token}`).send({ reviewNote: 'Add week 3 videos' });
    expect(back.status).toBe(200);
    const mine = notes(lecturer.userId);
    expect(mine).toHaveLength(1);
    expect(mine[0].title).toBe('Course sent back');
    expect(mine[0].body).toContain('Add week 3 videos');

    const list = await request(app).get('/api/v1/courses?access=manage').set('Authorization', `Bearer ${lecturer.token}`);
    const row = list.body.data.courses.find((c: { id: string }) => c.id === courseId);
    expect(row.approvalStatus).toBe('rejected');
    expect(row.approvalNote).toBe('Add week 3 videos');
  });

  it('tells the lecturer when the course is approved, and drops the note after resubmitting', async () => {
    const lecturer = createUserWithRole('role_instructor', 'instructor');
    const admin = createUserWithRole('role_admin', 'admin');
    const courseId = createCourse('draft', lecturer.userId);
    await request(app).post(`/api/v1/courses/${courseId}/submit-for-approval`).set('Authorization', `Bearer ${lecturer.token}`);
    await request(app).post(`/api/v1/courses/${courseId}/reject`).set('Authorization', `Bearer ${admin.token}`).send({ reviewNote: 'Fix typos' });
    await request(app).post(`/api/v1/courses/${courseId}/submit-for-approval`).set('Authorization', `Bearer ${lecturer.token}`);
    expect((await request(app).post(`/api/v1/courses/${courseId}/approve`).set('Authorization', `Bearer ${admin.token}`)).status).toBe(200);
    expect(notes(lecturer.userId).map((n) => n.title)).toContain('Course approved');
    const list = await request(app).get('/api/v1/courses?access=manage').set('Authorization', `Bearer ${lecturer.token}`);
    expect(list.body.data.courses.find((c: { id: string }) => c.id === courseId)).not.toHaveProperty('approvalNote');
  });
});

describe('F6 audit log', () => {
  it('returns role changes with names for an administrator, and refuses a learner', async () => {
    const admin = createUserWithRole('role_admin', 'admin');
    const learner = createUserWithRole('role_student', 'student');
    execute("INSERT INTO audit_log (action, actor_id, target_id, details) VALUES ('rbac.role_assigned', ?, ?, 'roleId=role_instructor roleName=instructor')", [admin.userId, learner.userId]);
    execute("INSERT INTO audit_log (action, actor_id, target_id, details) VALUES ('payment.something', ?, ?, 'secret')", [admin.userId, learner.userId]);

    const res = await request(app).get('/api/v1/admin/audit-log').set('Authorization', `Bearer ${admin.token}`);
    expect(res.status).toBe(200);
    const entry = res.body.data.entries.find((e: { targetName: string }) => e.targetName === 'Test student');
    expect(entry).toMatchObject({ action: 'rbac.role_assigned', actorName: 'Test admin' });
    // Role changes and course archive actions only; nothing else (payments, messages) leaks into this screen.
    expect(res.body.data.entries.every((e: { action: string }) => e.action.startsWith('rbac.') || e.action.startsWith('course.'))).toBe(true);
    expect(res.body.data.entries.some((e: { action: string }) => e.action === 'payment.something')).toBe(false);

    expect((await request(app).get('/api/v1/admin/audit-log').set('Authorization', `Bearer ${learner.token}`)).status).toBe(403);
  });
});
