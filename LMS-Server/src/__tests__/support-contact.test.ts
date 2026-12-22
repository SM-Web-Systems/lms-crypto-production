import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { contactLimiter } from '../routes/helpCenter.js';
import { db, hashToken } from '../config/database.js';
import { generateToken } from '../config/jwt.js';
import { processEmailRetryQueue } from '../services/emailRetryWorker.js';
import { supportEmailCanBeDelivered, supportNotificationCanBeDelivered } from '../services/supportNotificationService.js';

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock('nodemailer', () => {
  const createTransport = () => ({ sendMail });
  return { createTransport, default: { createTransport } };
});

const publicUrl = '/api/v1/help/contact-requests';
const staffUrl = '/api/v1/support/contact-requests';

function actor(id: string, ...roles: string[]) {
  db.prepare('INSERT INTO users (id, name, email, password_hash) VALUES (?, ?, ?, ?)').run(id, id, id + '@test.invalid', 'unused');
  db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(id);
  for (const role of roles) db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(id, role);
}

function auth(id: string) {
  const token = generateToken({ userId: id, email: id + '@test.invalid', role: 'student' });
  db.prepare(`UPDATE active_sessions SET expires_at = datetime('now', '+1 day')
    WHERE token_hash = ? AND datetime(expires_at) <= datetime('now')`).run(hashToken(token));
  return { Authorization: 'Bearer ' + token };
}

const valid = {
  name: '  Locked  Out  ', email: 'Learner@Example.org', topic: 'access-login',
  message: 'I cannot sign in with AmmaWallet since yesterday.',
};

function send(body: Record<string, unknown>) {
  return request(app).post(publicUrl).send(body);
}

function rows() {
  return db.prepare('SELECT * FROM support_contact_requests ORDER BY created_at, id').all() as Array<Record<string, unknown>>;
}

beforeEach(async () => {
  // Every test posts from the loopback address; start each one with a fresh hourly allowance.
  for (const key of ['::ffff:127.0.0.1', '127.0.0.1', '::1']) await contactLimiter.resetKey(key);
  actor('learner', 'role_student');
  actor('plain', 'role_admin');
  actor('extended', 'role_admin2');
  actor('super', 'role_super_admin');
  actor('ta', 'role_ta');
});

describe('Signed-out contact form', () => {
  it('stores a valid message and notifies system-queue staff without the message text', async () => {
    const response = await send(valid).expect(201);
    expect(response.body).toEqual({ success: true, data: { received: true } });
    const [row] = rows();
    expect(row).toMatchObject({
      name: 'Locked Out', email: 'learner@example.org', topic: 'access-login', status: 'open',
      message: valid.message, handled_at: null, handled_by: null,
    });
    const notified = db.prepare("SELECT user_id, title, body, link FROM notifications WHERE type = 'support_contact' ORDER BY user_id").all() as
      Array<{ user_id: string; body: string; link: string }>;
    expect(notified.map(entry => entry.user_id)).toEqual(['extended', 'plain', 'super']);
    expect(notified.every(entry => entry.link === '/support/contact-requests')).toBe(true);
    const emails = db.prepare("SELECT recipient, html_body, status FROM email_outbox WHERE email_type = 'support_contact' ORDER BY recipient").all() as
      Array<{ recipient: string; html_body: string; status: string }>;
    expect(emails.map(entry => entry.recipient)).toEqual(['extended@test.invalid', 'plain@test.invalid', 'super@test.invalid']);
    for (const text of [...notified.map(entry => entry.body), ...emails.map(entry => entry.html_body)]) {
      expect(text).not.toContain('AmmaWallet since yesterday');
      expect(text).not.toContain('learner@example.org');
      expect(text).not.toContain('Locked');
    }
  });

  it('rejects invalid input and quietly drops the spam trap', async () => {
    await send({ ...valid, email: 'not-an-address' }).expect(400);
    await send({ ...valid, topic: 'billing' }).expect(400);
    await send({ ...valid, message: 'short' }).expect(400);
    await send({ ...valid, name: '' }).expect(400);
    await send({ ...valid, website: 'https://spam.example' }).expect(201);
    expect(rows()).toEqual([]);
  });

  it('limits each address to five messages an hour', async () => {
    for (let index = 0; index < 5; index += 1) await send(valid).expect(201);
    const limited = await send(valid).expect(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(rows()).toHaveLength(5);
  });
});

describe('Staff contact request list', () => {
  it('lets system-queue staff list and mark requests handled, and refuses everyone else', async () => {
    await send(valid).expect(201);
    const [{ id }] = rows() as Array<{ id: string }>;
    for (const outsider of ['learner', 'ta']) {
      await request(app).get(staffUrl).set(auth(outsider)).expect(403);
      await request(app).patch(staffUrl + '/' + id).set(auth(outsider)).send({ status: 'handled' }).expect(403);
    }
    await request(app).get(staffUrl).expect(401);

    const open = await request(app).get(staffUrl).set(auth('plain')).expect(200);
    expect(open.body.data).toEqual([expect.objectContaining({
      id, name: 'Locked Out', email: 'learner@example.org', topic: 'access-login', status: 'open', handledBy: null,
    })]);
    await request(app).patch(staffUrl + '/' + id).set(auth('plain')).send({ status: 'handled' }).expect(204);
    expect((await request(app).get(staffUrl).set(auth('extended')).expect(200)).body.data).toEqual([]);
    const handled = await request(app).get(staffUrl + '?status=handled').set(auth('super')).expect(200);
    expect(handled.body.data).toEqual([expect.objectContaining({ id, status: 'handled', handledBy: 'plain' })]);
    await request(app).patch(staffUrl + '/' + id).set(auth('plain')).send({ status: 'open' }).expect(204);
    expect(rows()[0]).toMatchObject({ status: 'open', handled_at: null, handled_by: null });
    await request(app).patch(staffUrl + '/missing').set(auth('plain')).send({ status: 'handled' }).expect(404);
    await request(app).patch(staffUrl + '/' + id).set(auth('plain')).send({ status: 'closed' }).expect(400);
  });
});

describe('Contact request delivery', () => {
  it('emails current staff once and abandons a recipient who lost queue access', async () => {
    sendMail.mockReset().mockResolvedValue({});
    vi.stubEnv('SMTP_HOST', 'synthetic.example.invalid');
    try {
      await send(valid).expect(201);
      db.prepare("DELETE FROM user_roles WHERE user_id = 'plain'").run();
      const plainNotification = db.prepare("SELECT id FROM notifications WHERE user_id = 'plain' AND type = 'support_contact'").get() as { id: string };
      const superNotification = db.prepare("SELECT id FROM notifications WHERE user_id = 'super' AND type = 'support_contact'").get() as { id: string };
      expect(supportNotificationCanBeDelivered(plainNotification.id, 'support_contact')).toBe(false);
      expect(supportNotificationCanBeDelivered(superNotification.id, 'support_contact')).toBe(true);
      await processEmailRetryQueue();
      await processEmailRetryQueue();
      expect(sendMail.mock.calls.map(([message]) => message.to).sort()).toEqual(['extended@test.invalid', 'super@test.invalid']);
      const status = db.prepare("SELECT recipient, status FROM email_outbox WHERE email_type = 'support_contact' ORDER BY recipient").all();
      expect(status).toEqual([
        { recipient: 'extended@test.invalid', status: 'sent' },
        { recipient: 'plain@test.invalid', status: 'abandoned' },
        { recipient: 'super@test.invalid', status: 'sent' },
      ]);
      const outboxId = (db.prepare("SELECT id FROM email_outbox WHERE recipient = 'super@test.invalid'").get() as { id: number }).id;
      expect(supportEmailCanBeDelivered(outboxId, 'support_contact', 'super@test.invalid')).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
