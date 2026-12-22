import { createECDH, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { db, hashToken } from '../config/database.js';
import { validateDatabase } from '../config/databaseBootstrap.js';
import { generateToken } from '../config/jwt.js';
import { supportTicketSchema, supportTicketTables } from '../config/supportTicketSchema.js';
import { seedHelpCenter } from '../scripts/seedHelpCenter.js';
import { supportCalendarKey, supportDeadline } from '../services/supportBusinessHours.js';
import { enqueueSupportEvent, supportEmailCanBeDelivered } from '../services/supportNotificationService.js';
import { processEmailRetryQueue } from '../services/emailRetryWorker.js';
import { processPushOutbox, type PushMessage } from '../services/pushDeliveryService.js';
import { processWebPushOutbox } from '../services/webPushService.js';
import { runSupportSla, supportSlaLock } from '../services/supportSlaWorker.js';
import { acquireLock, releaseLock } from '../services/rewards/rewardSchedulerLock.js';
import { enqueueSupportDigest } from '../services/supportDigestService.js';

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock('nodemailer', () => {
  const createTransport = () => ({ sendMail });
  return { createTransport, default: { createTransport } };
});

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
  // The scenarios fix JavaScript's clock, while SQLite checks session expiry against wall time.
  db.prepare(`UPDATE active_sessions SET expires_at = datetime('now', '+1 day')
    WHERE token_hash = ? AND datetime(expires_at) <= datetime('now')`).run(hashToken(token));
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

describe('SLA scheduler', () => {
  it('honors the lease and business-time spacing and queues each escalation once', async () => {
    vi.setSystemTime(new Date('2026-12-11T06:00:00.000Z'));
    db.prepare('UPDATE support_categories SET sla_first_response_min = 60 WHERE id = ?').run(courseCategory);
    const created = await intake().expect(201);
    const id = created.body.data.id as string;
    const firstRun = new Date('2026-12-11T07:15:00.000Z');
    expect(acquireLock(supportSlaLock, 'other-worker', 60000)).toBe(true);
    expect(runSupportSla(firstRun)).toBe(false);
    expect(row(id).escalation_level).toBe(1);
    expect(releaseLock(supportSlaLock, 'other-worker')).toBe(true);
    expect(runSupportSla(firstRun)).toBe(true);
    runSupportSla(firstRun);
    expect(row(id)).toMatchObject({ assignee_id: 'lecturer', escalation_level: 2 });
    const first = events(id).filter(event => event.type === 'escalated');
    expect(first).toHaveLength(1);
    expect(db.prepare('SELECT user_id FROM support_event_deliveries WHERE event_id = ?').all(first[0].id))
      .toEqual([{ user_id: 'lecturer' }]);
    runSupportSla(new Date('2026-12-11T08:14:00.000Z'));
    expect(row(id).escalation_level).toBe(2);
    runSupportSla(new Date('2026-12-11T08:15:00.000Z'));
    runSupportSla(new Date('2026-12-11T09:15:00.000Z'));
    expect(row(id)).toMatchObject({ assignee_id: 'extended', escalation_level: 3 });
    expect(events(id).filter(event => event.type === 'first_response_breached')).toHaveLength(1);
    expect(events(id).filter(event => event.type === 'escalated')).toHaveLength(2);
  });

  it('alerts for a late resolution before the tick and keeps reopened cycles distinct', async () => {
    vi.setSystemTime(new Date('2026-12-11T06:00:00.000Z'));
    db.prepare('UPDATE support_categories SET sla_resolve_min = 30 WHERE id = ?').run(courseCategory);
    const created = await intake().expect(201);
    const id = created.body.data.id as string;
    await request(app).post(`${api}/${id}/replies`).query({ view: 'staff' }).set(auth('ta'))
      .send({ body: 'I can help.' }).expect(201);
    vi.setSystemTime(new Date('2026-12-11T06:40:00.000Z'));
    await request(app).patch(`${api}/${id}/status`).set(auth('ta')).send({ status: 'resolved' }).expect(204);
    await request(app).post(`${api}/${id}/replies`).set(auth('learner')).send({ body: 'It still happens.' }).expect(201);
    runSupportSla(new Date('2026-12-11T07:30:00.000Z'));
    runSupportSla(new Date('2026-12-11T08:30:00.000Z'));
    const breaches = events(id).filter(event => event.type === 'resolution_breached');
    expect(breaches.map(event => event.resolution_cycle)).toEqual([1, 2]);
    expect(events(id).filter(event => event.type === 'first_response_breached')).toHaveLength(0);
    for (const breach of breaches) {
      expect(db.prepare('SELECT user_id FROM support_event_deliveries WHERE event_id = ?').all(breach.id))
        .toEqual([{ user_id: 'ta' }]);
    }
  });
});

describe('support reporting', () => {
  const report = '/api/v1/analytics/support';
  const period = { from: '2026-12-07', to: '2026-12-13' };
  const help = '/api/v1/help';

  it('scopes counts and CSV to assignments and recorded tenant and calculates known lifecycle metrics', async () => {
    vi.setSystemTime(new Date('2026-12-11T06:00:00.000Z'));
    const id = (await intake().expect(201)).body.data.id as string;
    await intake('other', { courseId: 'beta', channel: 'mobile' }).expect(201);
    vi.setSystemTime(new Date('2026-12-11T06:15:00.000Z'));
    await request(app).post(`${api}/${id}/replies`).query({ view: 'staff' }).set(auth('ta')).send({ body: 'Reply' }).expect(201);
    vi.setSystemTime(new Date('2026-12-11T07:00:00.000Z'));
    await request(app).patch(`${api}/${id}/status`).set(auth('ta')).send({ status: 'resolved' }).expect(204);
    await request(app).put(`${api}/${id}/rating`).set(auth('learner')).send({ score: 4 }).expect(204);

    const scope = (path: string, who: string, query: Record<string, string> = period) =>
      request(app).get(report + path).query(query).set(auth(who));
    await scope('', 'plain').expect(403);
    await scope('/mine', 'learner').expect(403);
    const own = await scope('/mine', 'ta').expect(200);
    expect(own.body.data.options.courses).toEqual([{ id: 'alpha', label: 'Alpha' }]);
    expect(own.body.data).toMatchObject({
      total: 1, firstResponse: { median: 15, p90: 15 }, timeToClose: { median: 60, p90: 60 },
      slaCompliance: 100, csat: 100, reopenRate: 0,
    });
    expect((await scope('/mine', 'ta', { ...period, course: 'beta' }).expect(200)).body.data.total).toBe(0);
    const csv = await scope('/mine/export', 'ta').expect(200).expect('Content-Type', /text\/csv/);
    expect(csv.text).toContain('"Course","Alpha",1,60,');
    expect(csv.text).not.toContain('Beta');
    expect((await scope('', 'super', { ...period, tenant: 'b' }).expect(200)).body.data.total).toBe(1);
    expect((await scope('', 'extended', { ...period, tenant: 'b' }).expect(200)).body.data.total).toBe(0);
    db.prepare("UPDATE courses SET tenant_id = 'b' WHERE id = 'alpha'").run();
    expect((await scope('/mine', 'ta').expect(200)).body.data.total).toBe(0);
    expect((await scope('', 'super', { ...period, tenant: 'a' }).expect(200)).body.data.total).toBe(1);
    await scope('', 'super', { ...period, from: '2026-02-30' }).expect(400);
  });

  it('tracks scoped deflection, discards sensitive search terms, and queues one restricted weekly digest', async () => {
    vi.setSystemTime(new Date('2026-12-11T09:00:00.000Z'));
    async function visit() {
      const session = (await request(app).post(help + '/sessions').expect(201)).body.data.id as string;
      // Set the SQLite-generated start time inside the scenario's reporting period.
      db.prepare('UPDATE support_help_sessions SET started_at = ? WHERE id = ?').run(new Date().toISOString(), session);
      await request(app).post(help + '/sessions/' + session + '/context')
        .set(auth('learner')).send({ courseId: 'alpha' }).expect(204);
      return session;
    }
    const deflected = await visit();
    const converted = await visit();
    const find = (q: string) => request(app).post(help + '/articles/search')
      .send({ helpSessionId: deflected, category: 'course-content', q }).expect(200);
    await find('sponsor wallet pin'); // A safe phrase with no matching article.
    await find('private-marker@example.invalid');
    for (const session of [deflected, converted]) {
      await request(app).post(help + '/articles/cannot-sign-in/vote')
        .send({ helpSessionId: session, helpful: true }).expect(200);
    }
    await intake('learner', { helpSessionId: converted }).expect(201);
    await request(app).post(help + '/sessions/' + deflected + '/context')
      .set(auth('other')).send({ courseId: 'beta' }).expect(403);
    const { body } = await request(app).get(report + '/mine').query(period).set(auth('ta')).expect(200);
    expect(body.data.deflection).toEqual({ total: 2, deflected: 1, rate: 50 });
    const filtered = await request(app).get(report + '/mine').query({ ...period, handler: 'ta' }).set(auth('ta')).expect(200);
    expect(filtered.body.data).toMatchObject({ deflection: null, articles: null });
    const stored = db.prepare('SELECT term, tenant_id, total FROM support_help_search_misses').all();
    expect(stored).toEqual([{ term: 'sponsor wallet pin', tenant_id: 'a', total: 1 }]);
    const monday = new Date('2026-12-14T06:00:00.000Z');
    enqueueSupportDigest(monday);
    enqueueSupportDigest(monday);
    const digests = db.prepare("SELECT recipient, html_body FROM email_outbox WHERE email_type = 'support_weekly_digest'")
      .all() as Array<{ recipient: string; html_body: string }>;
    expect(digests.map(d => d.recipient)).toEqual(['super@test.invalid']);
    expect(digests[0].html_body).toContain('sponsor wallet pin');
    expect(digests[0].html_body).not.toContain('private-marker');
  });
});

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
      validateDatabase(upgraded);
      expect(upgraded.prepare(definitions).all(...supportTicketTables)).toEqual([]);
      upgraded.exec(supportTicketSchema);
      upgraded.exec(supportTicketSchema);
      validateDatabase(upgraded);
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
  it('only offers signed-out contact and access/login intake with an approved HTTPS destination', async () => {
    const contact = '/api/v1/help/contact';
    const fields = { categoryId: 'help-category-access-login', subcategory: "Can't sign in", courseId: null };
    try {
      for (const value of ['', 'http://help.example.invalid', 'https://name:secret@help.example.invalid']) {
        vi.stubEnv('SUPPORT_SIGNED_OUT_CONTACT_URL', value);
        const response = await request(app).get(contact).expect(200);
        expect(response.body.data).toEqual({ signedOutUrl: null, accessLoginEnabled: false });
        await intake('learner', fields).expect(409);
      }
      vi.stubEnv('SUPPORT_SIGNED_OUT_CONTACT_URL', 'https://help.example.invalid/contact');
      const response = await request(app).get(contact).expect(200);
      expect(response.body.data).toEqual({ signedOutUrl: 'https://help.example.invalid/contact', accessLoginEnabled: true });
      const created = await intake('learner', { ...fields, context: { emailUsed: 'learner@example.invalid' } }).expect(201);
      expect(JSON.parse(String(row(created.body.data.id).context_json))).toEqual({ emailUsed: 'learner@example.invalid' });
      await request(app).post(api).send(fields).expect(401);
    } finally {
      vi.unstubAllEnvs();
    }
  });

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
    const disputeRequest = (staff: string) => request(app).post(url + '/dispute').set(auth(staff)).send({ reason: 'Review this charge' });
    await disputeRequest('learner').expect(404);
    await disputeRequest('plain').expect(404);
    await disputeRequest('wrong-extended').expect(404);
    const opened = await disputeRequest('extended').expect(200);
    const retried = await disputeRequest('extended').expect(200);
    expect(retried.body.data).toEqual(opened.body.data);
    expect(db.prepare('SELECT id, payment_id, created_by FROM disputes').all()).toEqual([
      { id: opened.body.data.disputeId, payment_id: 'payment-a', created_by: 'extended' },
    ]);
    expect(events(id).filter(event => event.type === 'dispute_opened')).toEqual([
      expect.objectContaining({ to_value: opened.body.data.disputeId, queue: 'billing' }),
    ]);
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
    await disputeRequest('plain').expect(403);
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

describe('support notification delivery', () => {
  const deliveries = (eventId: unknown) => db.prepare(`
    SELECT d.user_id, d.notification_id, d.email_outbox_id, n.link, n.body, e.recipient, e.html_body, e.status
    FROM support_event_deliveries d
    JOIN notifications n ON n.id = d.notification_id
    JOIN email_outbox e ON e.id = d.email_outbox_id
    WHERE d.event_id = ? ORDER BY d.user_id
  `).all(eventId) as {
    user_id: string; notification_id: string; email_outbox_id: number; link: string;
    body: string; recipient: string; html_body: string; status: string;
  }[];

  it('queues one generic, durable staff notification and email per event-recipient on retry', async () => {
    const id = (await intake('learner', { subject: 'PRIVATE SUBJECT', body: 'PRIVATE MESSAGE' }).expect(201)).body.data.id;
    const event = events(id).find(item => item.type === 'created')!;
    const [delivery] = deliveries(event.id);
    expect(deliveries(event.id)).toHaveLength(1);
    expect(delivery).toMatchObject({ user_id: 'ta', link: '/support/queue/' + id, status: 'pending' });
    expect(delivery.body + delivery.html_body).not.toMatch(/PRIVATE (SUBJECT|MESSAGE)/);
    enqueueSupportEvent(String(event.id));
    expect(deliveries(event.id)).toEqual([delivery]);
    await request(app).get('/api/v1/notifications/' + delivery.notification_id).set(auth('ta')).expect(200);

    db.prepare('DELETE FROM course_tas WHERE course_id = ? AND user_id = ?').run('alpha', 'ta');
    expect(supportEmailCanBeDelivered(delivery.email_outbox_id, 'support_ticket', delivery.recipient)).toBe(false);
    await request(app).get('/api/v1/notifications/' + delivery.notification_id).set(auth('ta')).expect(404);
  });

  it('deduplicates push fan-out and rechecks ticket scope before native and web delivery', async () => {
    const projectId = 'a1111111-1111-4111-8111-111111111111';
    const vapid = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
    const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(vapid.x!, 'base64url'), Buffer.from(vapid.y!, 'base64url')]);
    vi.stubEnv('PUSH_NOTIFICATIONS_ENABLED', 'true');
    vi.stubEnv('EXPO_PUSH_PROJECT_ID', projectId);
    vi.stubEnv('EXPO_PUSH_ACCESS_TOKEN', 'synthetic-expo-access-token');
    vi.stubEnv('WEB_PUSH_ENABLED', 'true');
    vi.stubEnv('WEB_PUSH_VAPID_PUBLIC_KEY', publicKey.toString('base64url'));
    vi.stubEnv('WEB_PUSH_VAPID_PRIVATE_KEY', vapid.d!);
    vi.stubEnv('WEB_PUSH_SUBJECT', 'mailto:ops@test.invalid');
    try {
      const staffAuth = auth('ta');
      const installationId = randomUUID();
      await request(app).put('/api/v1/notifications/push/installation').set(staffAuth).send({
        installationId, credential: 'a'.repeat(64), generation: 1, projectId, platform: 'ios',
        expoToken: 'ExpoPushToken[synthetic-device]',
      }).expect(200);
      const browser = createECDH('prime256v1');
      browser.generateKeys();
      await request(app).put('/api/v1/notifications/push/web/subscription').set(staffAuth).send({
        endpoint: 'https://web.push.apple.com/synthetic-subscription',
        keys: { p256dh: browser.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
      }).expect(200);

      const firstId = (await intake().expect(201)).body.data.id;
      const firstEvent = events(firstId).find(item => item.type === 'created')!;
      const [firstDelivery] = deliveries(firstEvent.id);
      enqueueSupportEvent(String(firstEvent.id));
      for (const table of ['push_outbox', 'web_push_outbox']) {
        expect(db.prepare('SELECT notification_id FROM ' + table).all()).toEqual([{ notification_id: firstDelivery.notification_id }]);
      }
      const provider = {
        send: vi.fn(async (_message: PushMessage) => ({ status: 'ok' as const, id: 'synthetic-provider-receipt' })),
        receipt: vi.fn(async () => null),
      };
      const transport = { send: vi.fn(async () => ({ status: 201 })) };
      await processPushOutbox({ provider });
      await processWebPushOutbox({ transport });
      expect(provider.send).toHaveBeenCalledTimes(1);
      expect(provider.send.mock.calls[0][0].data).toEqual({ notificationId: firstDelivery.notification_id, installationId, generation: 1 });
      expect(transport.send).toHaveBeenCalledTimes(1);

      const secondId = (await intake().expect(201)).body.data.id;
      const [secondDelivery] = deliveries(events(secondId).find(item => item.type === 'created')!.id);
      db.prepare("DELETE FROM course_tas WHERE course_id = 'alpha' AND user_id = 'ta'").run();
      await processPushOutbox({ provider });
      await processWebPushOutbox({ transport });
      expect(provider.send).toHaveBeenCalledTimes(1);
      expect(transport.send).toHaveBeenCalledTimes(1);
      for (const table of ['push_outbox', 'web_push_outbox']) {
        expect(db.prepare('SELECT state FROM ' + table + ' WHERE notification_id = ?').get(secondDelivery.notification_id))
          .toEqual({ state: 'cancelled' });
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('sends a queued email once, reclaims stale support delivery, and abandons revoked recipients', async () => {
    sendMail.mockReset().mockResolvedValue({});
    vi.stubEnv('SMTP_HOST', 'synthetic.example.invalid');
    try {
      const ids = [];
      for (let index = 0; index < 3; index += 1) {
        const id = (await intake().expect(201)).body.data.id;
        ids.push(deliveries(events(id).find(item => item.type === 'created')!.id)[0].email_outbox_id);
      }
      db.prepare("UPDATE email_outbox SET status = 'sending', last_attempt_at = datetime('now', '-21 minutes') WHERE id = ?")
        .run(ids[1]);
      db.prepare("UPDATE email_outbox SET recipient = 'old@example.invalid' WHERE id = ?").run(ids[2]);
      await Promise.all([processEmailRetryQueue(), processEmailRetryQueue()]);
      expect(sendMail).toHaveBeenCalledTimes(2);
      expect(sendMail.mock.calls.map(([message]) => message.to)).toEqual(['ta@test.invalid', 'ta@test.invalid']);
      const status = db.prepare('SELECT status FROM email_outbox WHERE id = ?');
      expect(ids.map(id => status.get(id))).toEqual([{ status: 'sent' }, { status: 'sent' }, { status: 'abandoned' }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('notifies the other side of a public reply and offers a CSAT link only to the requester', async () => {
    const id = (await intake().expect(201)).body.data.id;
    const url = api + '/' + id;
    await request(app).post(url + '/notes').set(auth('ta')).send({ body: 'Internal support note' }).expect(201);
    const note = events(id).find(item => item.type === 'note')!;
    expect(deliveries(note.id)).toEqual([]);
    await request(app).post(url + '/replies').query({ view: 'staff' }).set(auth('ta'))
      .send({ body: 'Requester-facing support reply' }).expect(201);
    const reply = events(id).find(item => item.type === 'reply')!;
    expect(deliveries(reply.id)).toEqual([
      expect.objectContaining({ user_id: 'learner', link: '/support/tickets/' + id }),
    ]);
    await request(app).patch(url + '/status').set(auth('ta')).send({ status: 'resolved' }).expect(204);
    const resolved = events(id).find(item => item.type === 'status_changed' && item.to_value === 'resolved')!;
    expect(deliveries(resolved.id)).toEqual([
      expect.objectContaining({ user_id: 'learner', link: '/support/tickets/' + id + '?rate=1' }),
    ]);
  });
});

describe('SLA risk filter', () => {
  it('leaves resolved and closed tickets out of every risk bucket', async () => {
    const active = (await intake().expect(201)).body.data.id as string;
    const done = (await intake('learner', { subject: 'Another question' }).expect(201)).body.data.id as string;
    await request(app).post(`${api}/${done}/replies`).query({ view: 'staff' }).set(auth('ta')).send({ body: 'Here you go' }).expect(201);
    await request(app).patch(`${api}/${done}/status`).set(auth('ta')).send({ status: 'resolved' }).expect(204);
    const ids = async (slaRisk: string) => (await request(app).get(api).query({ view: 'staff', slaRisk }).set(auth('ta')).expect(200))
      .body.data.tickets.map((ticket: { id: string }) => ticket.id);
    expect(await ids('on_track')).toEqual([active]);
    expect(await ids('due_soon')).not.toContain(done);
    expect(await ids('breached')).not.toContain(done);
  });
});

describe('ticket text validation', () => {
  it('rejects control characters but keeps line breaks and tabs', async () => {
    expect((await intake('learner', { subject: '' }).expect(400)).body.error.message).toBe('Subject is required');
    expect((await intake('learner', { subject: 'a'.repeat(161) }).expect(400)).body.error.message)
      .toBe('Subject must be at most 160 characters (it is 161)');
    expect((await intake('learner', { subject: 'Bad\u0000subject' }).expect(400)).body.error.message)
      .toBe('Subject contains characters that are not allowed');
    await intake('learner', { body: 'Bad\u001b[31m body' }).expect(400);
    const ok = await intake('learner', { body: 'Line one\n\tLine two\r\nLine three' }).expect(201);
    const id = ok.body.data.id as string;
    await request(app).post(`${api}/${id}/replies`).set(auth('learner')).send({ body: 'Reply\u0007' }).expect(400);
    await request(app).post(`${api}/${id}/notes`).set(auth('ta')).send({ body: 'Note\u0000' }).expect(400);
  });
});

describe('staff raising their own ticket', () => {
  it('keeps a lecturer or extended admin on the requester side of their own tickets', async () => {
    const own = await intake('lecturer', { subcategory: 'Lesson unclear' }).expect(201);
    const url = `${api}/${own.body.data.id}`;
    await staffDetail(own.body.data.id, 'lecturer').expect(404);
    await request(app).patch(url + '/status').set(auth('lecturer')).send({ status: 'resolved' }).expect(404);
    await request(app).post(url + '/replies').query({ view: 'staff' }).set(auth('lecturer')).send({ body: 'Self answer' }).expect(404);
    await request(app).get(url).set(auth('lecturer')).expect(200);
    expect(row(own.body.data.id).status).toBe('open');
    // Someone else on the course team can still handle it.
    await staffDetail(own.body.data.id, 'ta').expect(200);

    const billing = await request(app).post(api).set(auth('extended')).send({
      categoryId: billingCategory, subcategory: 'Wrong charge', subject: 'My own charge', body: 'Charged twice.',
    }).expect(201);
    await staffDetail(billing.body.data.id, 'extended').expect(404);
    await request(app).patch(`${api}/${billing.body.data.id}/status`).set(auth('extended')).send({ status: 'resolved' }).expect(404);
    await staffDetail(billing.body.data.id, 'super').expect(200);
  });
});

describe('support email wording', () => {
  const outbox = (recipient: string) => db.prepare(
    "SELECT subject, html_body FROM email_outbox WHERE email_type = 'support_ticket' AND recipient = ? ORDER BY id DESC LIMIT 1",
  ).get(recipient + '@test.invalid') as { subject: string; html_body: string };

  it('names the ticket number, category and event, and labels the staff link with the ticket number', async () => {
    const created = await intake('learner', { subject: 'PRIVATE\r\nBcc: x@example.invalid' }).expect(201);
    const number = created.body.data.number as number;
    const staff = outbox('ta');
    expect(staff.subject).toBe(`[#${number}] Course content \u2013 New request`);
    expect(staff.subject).not.toMatch(/[\r\n]|PRIVATE|Bcc/);
    expect(staff.html_body).toContain(`>Open ticket #${number}</a>`);
    expect(staff.html_body).not.toContain('Open the LMS Help Centre');

    await request(app).post(`${api}/${created.body.data.id}/replies`).query({ view: 'staff' }).set(auth('ta')).send({ body: 'Hello' }).expect(201);
    expect(outbox('learner').subject).toBe(`[#${number}] Course content \u2013 New reply`);
    await request(app).patch(`${api}/${created.body.data.id}/status`).set(auth('ta')).send({ status: 'resolved' }).expect(204);
    expect(outbox('learner').subject).toBe(`[#${number}] Course content \u2013 Resolved`);
    expect(outbox('learner').html_body).toContain('Rate your support experience');
  });

  it('keeps billing tickets unspecific in the subject line', async () => {
    const billing = await request(app).post(api).set(auth('learner')).send({
      categoryId: billingCategory, subcategory: 'Wrong charge', subject: 'Card ending 4242', body: 'Charged twice.',
    }).expect(201);
    expect(outbox('extended').subject).toBe(`[#${billing.body.data.number}] Support request \u2013 New request`);
  });
});

describe('requester solving and closing their own ticket', () => {
  const own = { view: 'own' };

  it('lets the requester mark an open ticket solved, then close it, and nothing else', async () => {
    const id = (await intake().expect(201)).body.data.id as string;
    const url = `${api}/${id}/status`;
    const detail = () => request(app).get(`${api}/${id}`).set(auth('learner'));
    expect((await detail()).body.data.actions.status).toEqual(['resolved']);
    for (const status of ['in_progress', 'waiting_on_user']) {
      await request(app).patch(url).query(own).set(auth('learner')).send({ status }).expect(409);
    }
    await request(app).patch(url).query(own).set(auth('learner')).send({ status: 'closed' }).expect(409);
    await request(app).patch(url).query(own).set(auth('other')).send({ status: 'resolved' }).expect(404);
    await request(app).patch(url).query(own).set(auth('learner')).send({ status: 'resolved' }).expect(204);
    expect(row(id)).toMatchObject({ status: 'resolved' });
    expect(row(id).resolved_at).not.toBeNull();
    expect(events(id)).toContainEqual(expect.objectContaining({
      type: 'status_changed', actor_side: 'requester', actor_id: 'learner', from_value: 'open', to_value: 'resolved' }));
    // Repeating the same change is a no-op, not a second event.
    await request(app).patch(url).query(own).set(auth('learner')).send({ status: 'resolved' }).expect(204);
    expect(events(id).filter(event => event.to_value === 'resolved')).toHaveLength(1);
    expect((await detail()).body.data.actions).toMatchObject({ status: ['closed'], rate: true });
    await request(app).put(`${api}/${id}/rating`).set(auth('learner')).send({ score: 5 }).expect(204);
    await request(app).patch(url).query(own).set(auth('learner')).send({ status: 'closed' }).expect(204);
    expect(row(id).status).toBe('closed');
    expect((await detail()).body.data.actions).toMatchObject({ status: [], rate: true, reply: false });
    await request(app).put(`${api}/${id}/rating`).set(auth('learner')).send({ score: 4 }).expect(204);
    await request(app).patch(url).query(own).set(auth('learner')).send({ status: 'resolved' }).expect(409);
  });

  it('can be solved while waiting on the user, and a later reply still reopens within the window', async () => {
    const id = (await intake().expect(201)).body.data.id as string;
    await request(app).post(`${api}/${id}/replies`).query({ view: 'staff' }).set(auth('ta')).send({ body: 'More detail?' }).expect(201);
    await request(app).patch(`${api}/${id}/status`).set(auth('ta')).send({ status: 'waiting_on_user' }).expect(204);
    await request(app).patch(`${api}/${id}/status`).query(own).set(auth('learner')).send({ status: 'resolved' }).expect(204);
    expect(row(id).status).toBe('resolved');
    await request(app).post(`${api}/${id}/replies`).set(auth('learner')).send({ body: 'Actually it is back' }).expect(201);
    expect(row(id)).toMatchObject({ status: 'in_progress', resolution_cycle: 2 });
  });

  it('tells the assigned staff, never the requester, and records no first response', async () => {
    const id = (await intake().expect(201)).body.data.id as string;
    await request(app).patch(`${api}/${id}/status`).query(own).set(auth('learner')).send({ status: 'resolved' }).expect(204);
    const solved = events(id).find(item => item.type === 'status_changed')!;
    const users = (db.prepare('SELECT user_id FROM support_event_deliveries WHERE event_id = ?').all(solved.id) as { user_id: string }[])
      .map(item => item.user_id);
    expect(users).toContain('ta');
    expect(users).not.toContain('learner');
    expect(row(id).first_responded_at).toBeNull();
  });

  it('does not let the owner use the staff side, and keeps staff requesters on their own side', async () => {
    const mine = (await intake('lecturer').expect(201)).body.data.id as string;
    const url = `${api}/${mine}/status`;
    await request(app).patch(url).set(auth('lecturer')).send({ status: 'resolved' }).expect(404);
    await request(app).patch(url).query({ view: 'staff' }).set(auth('lecturer')).send({ status: 'resolved' }).expect(404);
    expect((await request(app).get(`${api}/${mine}`).set(auth('lecturer')).expect(200)).body.data.actions.status).toEqual(['resolved']);
    await request(app).patch(url).query(own).set(auth('lecturer')).send({ status: 'resolved' }).expect(204);
    expect(row(mine).status).toBe('resolved');
    // A learner cannot reach the staff transitions with the own flag, and staff cannot use it on someone else's ticket.
    const theirs = (await intake().expect(201)).body.data.id as string;
    await request(app).patch(`${api}/${theirs}/status`).query(own).set(auth('ta')).send({ status: 'resolved' }).expect(404);
    await request(app).patch(`${api}/${theirs}/status`).set(auth('learner')).send({ status: 'resolved' }).expect(404);
  });
});

describe('large email bursts', () => {
  const count = (state: string) => db.prepare('SELECT COUNT(*) n FROM email_outbox WHERE email_type = ? AND status = ?').get('support_ticket', state) as { n: number };

  it('delivers every email of a 45-email burst even when the server refuses after each 10 messages', async () => {
    let sentInSession = 0;
    sendMail.mockReset().mockImplementation(async () => {
      sentInSession += 1;
      if (sentInSession > 10) {
        sentInSession = 0;
        throw Object.assign(new Error('452 4.4.5 Maximum number of messages per session exceeded'), { responseCode: 452 });
      }
      return {};
    });
    vi.stubEnv('SMTP_HOST', 'synthetic.example.invalid');
    try {
      for (let index = 0; index < 45; index += 1) await intake('learner', { subject: 'Question ' + index }).expect(201);
      for (let run = 0; run < 20; run += 1) {
        await processEmailRetryQueue();
        db.prepare("UPDATE email_outbox SET last_attempt_at = datetime('now', '-6 minutes') WHERE status = 'failed'").run();
        if (count('sent').n === 45) break;
      }
      expect(count('sent')).toEqual({ n: 45 });
      expect(count('abandoned')).toEqual({ n: 0 });
      // Temporary refusals did not use up retries: no email needed more than its one counted send.
      expect(db.prepare("SELECT MAX(retry_count) m FROM email_outbox WHERE email_type = 'support_ticket'").get()).toEqual({ m: 1 });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('still counts real failures, and gives up on a temporarily refused email after a day', async () => {
    vi.stubEnv('SMTP_HOST', 'synthetic.example.invalid');
    try {
      await intake().expect(201);
      sendMail.mockReset().mockRejectedValue(new Error('550 mailbox unavailable'));
      await processEmailRetryQueue();
      expect(db.prepare("SELECT status, retry_count FROM email_outbox WHERE email_type = 'support_ticket'").get())
        .toEqual({ status: 'failed', retry_count: 1 });

      sendMail.mockReset().mockRejectedValue(Object.assign(new Error('452 try later'), { responseCode: 452 }));
      db.prepare("UPDATE email_outbox SET last_attempt_at = datetime('now', '-6 minutes') WHERE email_type = 'support_ticket'").run();
      await processEmailRetryQueue();
      expect(db.prepare("SELECT status, retry_count FROM email_outbox WHERE email_type = 'support_ticket'").get())
        .toEqual({ status: 'failed', retry_count: 1 });

      db.prepare(`UPDATE email_outbox SET last_attempt_at = datetime('now', '-6 minutes'), created_at = datetime('now', '-25 hours')
        WHERE email_type = 'support_ticket'`).run();
      await processEmailRetryQueue();
      expect(db.prepare("SELECT status FROM email_outbox WHERE email_type = 'support_ticket'").get()).toEqual({ status: 'abandoned' });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
