/** UX re-audit batch 3: owners can rename their own class or team; others cannot. */
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { v4 as uuidv4 } from 'uuid';
import './setup.js';
import app from '../app.js';
import { execute, queryOne } from '../config/database.js';
import { generateToken } from '../config/jwt.js';

function user(roleId: string, label: string) {
  const userId = uuidv4();
  const email = `${label}-${userId.slice(0, 8)}@test.com`;
  execute("INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, '$2a$10$test', 'student')", [userId, label, email]);
  execute('INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)', [userId, roleId]);
  return { userId, token: generateToken({ userId, email, role: 'student' as never }) };
}
function group(ownerId: string, type: 'class' | 'team') {
  const id = uuidv4();
  execute('INSERT INTO user_groups (id, name, group_type, owner_user_id) VALUES (?, ?, ?, ?)', [id, 'Old name', type, ownerId]);
  return id;
}
const nameOf = (id: string) => queryOne<{ name: string }>('SELECT name FROM user_groups WHERE id = ?', [id])?.name;

describe('rename a class or team', () => {
  it('lets the teacher rename their own class, and not someone else\'s', async () => {
    const owner = user('role_teacher', 'teacher');
    const other = user('role_teacher', 'teacher');
    const id = group(owner.userId, 'class');
    expect((await request(app).put(`/api/v1/teacher/classes/${id}`).set('Authorization', `Bearer ${other.token}`).send({ name: 'Hijack' })).status).toBe(404);
    expect(nameOf(id)).toBe('Old name');
    expect((await request(app).put(`/api/v1/teacher/classes/${id}`).set('Authorization', `Bearer ${owner.token}`).send({ name: '  ' })).status).toBe(400);
    const ok = await request(app).put(`/api/v1/teacher/classes/${id}`).set('Authorization', `Bearer ${owner.token}`).send({ name: 'Maths 2027' });
    expect(ok.status).toBe(200);
    expect(nameOf(id)).toBe('Maths 2027');
  });

  it('lets the employer rename their own team, and refuses another employer', async () => {
    const owner = user('role_employer', 'employer');
    const other = user('role_employer', 'employer');
    const id = group(owner.userId, 'team');
    expect((await request(app).put(`/api/v1/employer/teams/${id}`).set('Authorization', `Bearer ${other.token}`).send({ name: 'Hijack' })).status).toBe(403);
    expect((await request(app).put(`/api/v1/employer/teams/${id}`).set('Authorization', `Bearer ${owner.token}`).send({ name: 'Sales' })).status).toBe(200);
    expect(nameOf(id)).toBe('Sales');
    expect((await request(app).put(`/api/v1/employer/teams/${uuidv4()}`).set('Authorization', `Bearer ${owner.token}`).send({ name: 'X' })).status).toBe(404);
  });
});
