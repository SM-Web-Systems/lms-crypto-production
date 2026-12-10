import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { db } from '../config/database.js';
import { validateDatabase } from '../config/databaseBootstrap.js';
import { generateToken } from '../config/jwt.js';
import { supportTicketSchema, supportTicketTables } from '../config/supportTicketSchema.js';
import { seedHelpCenter } from '../scripts/seedHelpCenter.js';
import { supportCalendarKey, supportDeadline } from '../services/supportBusinessHours.js';

const api = '/api/v1/support/tickets';
const courseCategory = 'help-category-course-content';
const billingCategory = 'help-category-billing-payments';
const technicalCategory = 'help-category-technical-error';
const png = Buffer.from('89504e470d0a1a0a', 'hex');

function actor(id: string, ...roles: string[]) {
  db.prepare('INSERT INTO users (id, name, email, password_hash) VALUES (?, ?, ?, ?)').run(id, id, id + '@test.invalid', 'unused');
  db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(id);
  for (const role of roles) {
    db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(id, role);
  }
  return id;
}

function auth(id: string) {
  const token = generateToken({ userId: id, email: id + '@test.invalid', role: 'student' });
  return { Authorization: 'Bearer ' + token };
}

function fixtures() {
  actor('learner', 'role_student');
  actor('other', 'role_student');
  actor('ta', 'role_ta');
  actor('lecturer', 'role_instructor');
  actor('plain', 'role_admin');
  actor('both', 'role_admin', 'role_ta');
  actor('extended', 'role_admin2');
  actor('wrong-extended', 'role_admin2');
  actor('super', 'role_super_admin');
  db.exec(`
    INSERT INTO tenants (id, name, slug) VALUES ('a', 'A', 'a'), ('b', 'B', 'b');
    INSERT INTO tenant_users (tenant_id, user_id, tenant_role) VALUES
      ('a', 'learner', 'member'), ('a', 'ta', 'member'), ('a', 'lecturer', 'lecturer'),
      ('a', 'plain', 'admin'), ('a', 'extended', 'admin'), ('b', 'wrong-extended', 'admin'), ('b', 'both', 'member');
    INSERT INTO courses (id, title, course_code, tenant_id) VALUES
      ('alpha', 'Alpha', 'ALPHA', 'a'), ('beta', 'Beta', 'BETA', 'b'), ('unstaffed', 'Unstaffed', 'NONE', 'a');
    INSERT INTO user_course_codes (user_id, course_code) VALUES ('learner', 'ALPHA'), ('learner', 'NONE'), ('other', 'BETA');
    INSERT INTO course_tas (course_id, user_id, assigned_by) VALUES ('alpha', 'ta', 'lecturer'),
      ('beta', 'both', 'lecturer'), ('unstaffed', 'both', 'lecturer');
    INSERT INTO course_lecturers (course_id, user_id) VALUES ('alpha', 'lecturer');
    INSERT INTO payments (id, user_id, course_id, amount_cents) VALUES
      ('payment-a', 'learner', 'alpha', 1000), ('payment-b', 'other', 'beta', 1000);
  `);
}

function intake(id = 'learner', overrides: Record<string, unknown> = {}) {
  return request(app).post(api).set(auth(id)).send({
    categoryId: courseCategory, subcategory: 'Lesson unclear', courseId: 'alpha',
    subject: 'Help with the lesson', body: 'The first exercise is unclear.', ...overrides,
  });
}

function staffDetail(id: string, staff: string) {
  return request(app).get(api + '/' + id).query({ view: 'staff' }).set(auth(staff));
}

function row(id: string) {
  return db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(id) as Record<string, unknown>;
}

function events(id: string) {
  return db.prepare('SELECT * FROM support_ticket_events WHERE ticket_id = ? ORDER BY rowid').all(id) as Array<Record<string, unknown>>;
}

beforeEach(() => {
  seedHelpCenter(db);
  fixtures();
});
afterEach(() => vi.useRealTimers());

describe('ticket database upgrade', () => {
  it('passes bootstrap validation before and after an idempotent pre-ticket upgrade', () => {
    const canonical = readFileSync(new URL('../../database/schema.sql', import.meta.url), 'utf8');
    const boundary = canonical.indexOf('-- Helpdesk ticket lifecycle, messages, events and ratings.');
    expect(boundary).toBeGreaterThan(0);
    const upgraded = new Database(':memory:');
    const definitions = `SELECT name, sql FROM sqlite_master WHERE tbl_name IN (${supportTicketTables.map(() => '?').join(',')})
      AND sql IS NOT NULL ORDER BY name`;
    try {
      upgraded.exec(canonical.slice(0, boundary));
      upgraded.exec("INSERT INTO users (id, name, email, password_hash) VALUES ('legacy', 'Legacy', 'legacy@test.invalid', 'unused')");
      const foreignKeyBaseline = validateDatabase(upgraded);
      expect(upgraded.prepare(definitions).all(...supportTicketTables)).toEqual([]);
      upgraded.exec(supportTicketSchema);
      upgraded.exec(supportTicketSchema);
      validateDatabase(upgraded, true, foreignKeyBaseline);
      const normalized = (database: Database.Database) =>
        (database.prepare(definitions).all(...supportTicketTables) as Array<{ name: string; sql: string }>)
          .map(record => ({ ...record, sql: record.sql.replace(/\r\n/g, '\n') }));
      expect(normalized(upgraded)).toEqual(normalized(db));
      expect(upgraded.prepare("SELECT name FROM users WHERE id = 'legacy'").get()).toEqual({ name: 'Legacy' });
    } finally {
      upgraded.close();
    }
  });
});

describe('ticket intake and scope', () => {
  it('uses the authenticated requester, routes to a staffed TA, and links an existing help session', async () => {
    const session = await request(app).post('/api/v1/help/sessions').expect(201);
    const response = await intake('learner', { requesterId: 'other', helpSessionId: session.body.data.id }).expect(201);
    const id = response.body.data.id;
    expect(row(id)).toMatchObject({
      requester_id: 'learner', tenant_id: 'a', queue: 'course', assignee_id: 'ta', escalation_level: 1,
      help_session_id: session.body.data.id,
    });
    await request(app).get(api + '/' + id).set(auth('other')).expect(404);
    await staffDetail(id, 'ta').expect(200);
    await staffDetail(id, 'lecturer').expect(200);
    await staffDetail(id, 'plain').expect(404);
    await staffDetail(id, 'both').expect(404);
    await staffDetail(id, 'wrong-extended').expect(404);
    await staffDetail(id, 'extended').expect(200);
    const queue = await request(app).get(api).query({ view: 'staff', courseId: 'alpha' }).set(auth('both')).expect(200);
    expect(queue.body.data.tickets).toEqual([]);
    await intake('learner', { helpSessionId: 'missing' }).expect(400);
    await intake('learner', { courseId: 'beta' }).expect(403);
    await intake('learner', { tenantId: 'b' }).expect(403);
    await intake('learner', { courseId: null }).expect(400);
    await intake('learner', { categoryId: 'help-category-access-login', subcategory: 'Password reset' }).expect(409);
  });

  it('records staffed fallback and keeps course ticket scope after a course changes tenant', async () => {
    const response = await intake('learner', { courseId: 'unstaffed' }).expect(201);
    const id = response.body.data.id;
    expect(row(id)).toMatchObject({ assignee_id: 'extended', escalation_level: 3, tenant_id: 'a' });
    expect(events(id)).toContainEqual(expect.objectContaining({ type: 'routing_fallback', to_value: 'extended' }));
    db.prepare("UPDATE courses SET tenant_id = 'b' WHERE id = 'unstaffed'").run();
    await staffDetail(id, 'both').expect(404);
    await staffDetail(id, 'wrong-extended').expect(404);
    await staffDetail(id, 'extended').expect(200);
    db.prepare("DELETE FROM tenant_users WHERE tenant_id = 'a' AND user_id = 'extended'").run();
    db.prepare("UPDATE courses SET tenant_id = 'a' WHERE id = 'unstaffed'").run();
    const next = await intake('learner', { courseId: 'unstaffed' }).expect(201);
    expect(row(next.body.data.id)).toMatchObject({ assignee_id: 'super', escalation_level: 3 });
  });

  it('enforces assignment and escalation separately', async () => {
    const id = (await intake().expect(201)).body.data.id;
    await request(app).patch(api + '/' + id + '/assignment').set(auth('ta')).send({ assigneeId: 'lecturer' }).expect(403);
    await request(app).patch(api + '/' + id + '/assignment').set(auth('lecturer')).send({ assigneeId: 'both' }).expect(403);
    await request(app).patch(api + '/' + id + '/assignment').set(auth('lecturer')).send({ assigneeId: 'ta' }).expect(204);
    await request(app).post(api + '/' + id + '/escalations').set(auth('ta')).send({ reason: 'Needs a lecturer' }).expect(204);
    expect(row(id)).toMatchObject({ assignee_id: 'lecturer', escalation_level: 2 });
    expect(events(id)).toContainEqual(expect.objectContaining({ type: 'escalated', reason: 'Needs a lecturer' }));
  });

  it('restricts payment links and keeps billing history and attachments private after moving queues', async () => {
    await intake('learner', { paymentId: 'payment-a' }).expect(400);
    const fields = { categoryId: billingCategory, subcategory: 'Wrong charge', courseId: null, subject: 'Private payment issue' };
    await intake('learner', { ...fields, paymentId: 'payment-b' }).expect(403);
    const result = await intake('learner', { ...fields, paymentId: 'payment-a', body: 'Original private history' }).expect(201);
    const id = result.body.data.id;
    const url = api + '/' + id;
    expect(row(id)).toMatchObject({ payment_id: 'payment-a', tenant_id: 'a' });
    await staffDetail(id, 'plain').expect(404);
    await staffDetail(id, 'wrong-extended').expect(404);
    const note = await request(app).post(url + '/notes').set(auth('extended')).field('body', 'Private billing note')
      .attach('attachment', png, 'billing.png').expect(201);
    const noteFile = url + '/attachments/' + note.body.data.id;
    await request(app).get(noteFile).set(auth('learner')).expect(404);
    await request(app).get(noteFile).set(auth('extended')).query({ view: 'staff' }).expect(200);
    await request(app).patch(url + '/category').set(auth('extended'))
      .send({ categoryId: technicalCategory, subcategory: 'Page error' }).expect(204);
    expect(row(id)).toMatchObject({ payment_id: null, queue: 'system', context_json: '{}' });
    const newQueue = await staffDetail(id, 'plain').expect(200);
    expect(newQueue.body.data.subject).toMatch(/^Support request #/);
    expect(newQueue.body.data.messages).toEqual([]);
    expect(newQueue.body.data.paymentId).toBeUndefined();
    await request(app).get(noteFile).set(auth('plain')).query({ view: 'staff' }).expect(404);
    const own = await request(app).get(url).set(auth('learner')).expect(200);
    expect(own.body.data.messages.map((message: { body: string }) => message.body)).toEqual(['Original private history']);
    const previous = await staffDetail(id, 'extended').expect(200);
    expect(previous.body.data.messages).toHaveLength(2);
    await request(app).patch(url + '/category').set(auth('plain')).send(fields).expect(403);
  });
});

describe('ticket SLA and rating lifecycle', () => {
  it('computes configurable Johannesburg business time across a weekend and an explicit Monday holiday', () => {
    db.prepare('INSERT INTO system_config (key, value) VALUES (?, ?)').run(supportCalendarKey, JSON.stringify({
      weekdays: [1, 2, 3, 4, 5], opens: '08:30', closes: '16:00', holidays: ['2026-12-14'],
    }));
    expect(supportDeadline(new Date('2026-12-11T13:30:00Z'), 120)).toBe('2026-12-15T08:00:00.000Z');
  });

  it('keeps internal notes from satisfying first response, pauses resolution, and starts a fresh resolution cycle on reopen', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T08:00:00Z'));
    const id = (await intake().expect(201)).body.data.id;
    const url = api + '/' + id;
    const initial = row(id);
    await request(app).post(url + '/notes').set(auth('ta')).send({ body: 'Internal only' }).expect(201);
    expect(row(id).first_responded_at).toBeNull();
    vi.setSystemTime(new Date('2026-12-11T09:00:00Z'));
    await request(app).post(url + '/replies').query({ view: 'staff' }).set(auth('ta')).send({ body: 'Please clarify' }).expect(201);
    const firstResponse = row(id).first_responded_at;
    await request(app).patch(url + '/status').set(auth('ta')).send({ status: 'waiting_on_user' }).expect(204);
    expect(row(id)).toMatchObject({ resolve_due: null, first_response_due: initial.first_response_due });
    expect(Number(row(id).resolution_remaining_ms)).toBeGreaterThan(0);
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'));
    await request(app).post(url + '/replies').set(auth('learner')).send({ body: 'I have more detail' }).expect(201);
    expect(row(id)).toMatchObject({ status: 'in_progress', resolution_remaining_ms: null, resolution_cycle: 1 });
    expect(row(id).resolve_due).not.toEqual(initial.resolve_due);
    await request(app).put(url + '/rating').set(auth('learner')).send({ score: 4 }).expect(409);
    await request(app).patch(url + '/status').set(auth('ta')).send({ status: 'resolved' }).expect(204);
    await request(app).put(url + '/rating').set(auth('ta')).send({ score: 4 }).expect(404);
    await request(app).put(url + '/rating').set(auth('learner')).send({ score: 4 }).expect(204);
    await request(app).put(url + '/rating').set(auth('learner')).send({ score: 4 }).expect(204);
    expect(events(id).filter(event => event.type === 'rated')).toHaveLength(1);

    vi.setSystemTime(new Date('2026-12-15T10:00:00Z'));
    await request(app).post(url + '/replies').set(auth('learner')).send({ body: 'Problem came back' }).expect(201);
    expect(row(id)).toMatchObject({ status: 'in_progress', first_responded_at: firstResponse, resolution_cycle: 2,
      resolved_at: null, first_response_due: initial.first_response_due });
    expect(events(id)).toContainEqual(expect.objectContaining({ type: 'status_changed', to_value: 'resolved', resolution_cycle: 1 }));
    expect(events(id)).toContainEqual(expect.objectContaining({ type: 'status_changed', from_value: 'resolved', resolution_cycle: 2 }));
  });

  it('preserves a missed resolution deadline when entering requester wait and rejects reopening after seven days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T08:00:00Z'));
    const id = (await intake().expect(201)).body.data.id;
    const url = api + '/' + id;
    const due = row(id).resolve_due;
    vi.setSystemTime(new Date('2027-01-01T10:00:00Z'));
    await request(app).patch(url + '/status').set(auth('ta')).send({ status: 'waiting_on_user' }).expect(204);
    expect(row(id)).toMatchObject({ resolve_due: due, resolution_remaining_ms: null });
    await request(app).patch(url + '/status').set(auth('ta')).send({ status: 'resolved' }).expect(204);
    vi.setSystemTime(new Date('2027-01-09T10:00:00Z'));
    await request(app).post(url + '/replies').set(auth('learner')).send({ body: 'Please reopen this' }).expect(409);
    expect(row(id)).toMatchObject({ status: 'resolved', resolution_cycle: 1 });
  });
});
