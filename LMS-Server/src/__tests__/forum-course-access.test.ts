/**
 * Course forum channels are open only to people who can open the course roster (WL-91 follow-up).
 * The General channel stays open to every signed-in user; forum moderators keep access.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { v4 as uuidv4 } from 'uuid';
import app from '../app.js';
import { db } from '../config/database.js';
import { seedTestData, type TestIds } from './helpers/seed.js';
import { makeToken } from './helpers/auth.js';

let ids: TestIds;
let adminToken: string;
let studentToken: string;
let otherTopic: string;
let ownTopic: string;
let generalTopic: string;

function topic(authorId: string, courseId: string | null): string {
  const id = uuidv4();
  db.prepare('INSERT INTO forum_topics (id, title, body, author_id, course_id) VALUES (?, ?, ?, ?, ?)')
    .run(id, 'Topic', 'Body', authorId, courseId);
  return id;
}

beforeEach(() => {
  ids = seedTestData();
  adminToken = makeToken({ userId: ids.adminId, email: 'admin@test.com', role: 'admin' });
  studentToken = makeToken({ userId: ids.studentUserId, email: 'student@test.com', role: 'student', studentId: ids.studentId });
  ownTopic = topic(ids.adminId, ids.courseId); // the student is enrolled in courseId
  otherTopic = topic(ids.adminId, ids.course2Id); // ...and not in course2Id
  generalTopic = topic(ids.adminId, null);
});

const asStudent = (r: request.Test) => r.set('Authorization', `Bearer ${studentToken}`);

describe('forum course channel access', () => {
  it('a learner reads their own course channel and General', async () => {
    expect((await asStudent(request(app).get(`/api/v1/forum/topics?courseId=${ids.courseId}`))).status).toBe(200);
    expect((await asStudent(request(app).get(`/api/v1/forum/topics/${ownTopic}/posts`))).status).toBe(200);
    expect((await asStudent(request(app).get('/api/v1/forum/topics?courseId=general'))).status).toBe(200);
    expect((await asStudent(request(app).get(`/api/v1/forum/topics/${generalTopic}`))).status).toBe(200);
  });

  it('a learner cannot list, open, read or post in another course channel', async () => {
    expect((await asStudent(request(app).get(`/api/v1/forum/topics?courseId=${ids.course2Id}`))).status).toBe(404);
    expect((await asStudent(request(app).get(`/api/v1/forum/topics/${otherTopic}`))).status).toBe(404);
    expect((await asStudent(request(app).get(`/api/v1/forum/topics/${otherTopic}/posts`))).status).toBe(404);
    expect((await asStudent(request(app).post(`/api/v1/forum/topics/${otherTopic}/posts`).send({ body: 'hi' }))).status).toBe(404);
    expect((await asStudent(request(app).post('/api/v1/forum/topics').send({ title: 'T', body: 'B', courseId: ids.course2Id }))).status).toBe(404);
  });

  it('an admin reads any course channel', async () => {
    const res = await request(app).get(`/api/v1/forum/topics?courseId=${ids.course2Id}`).set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
  });
});
