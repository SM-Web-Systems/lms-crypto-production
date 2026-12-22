import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { db } from '../config/database.js';
import { seedHelpCenter } from '../scripts/seedHelpCenter.js';
import { processCrmOutbox } from '../services/crmOutboxWorker.js';
import { canonicalString, crmActionsPath, crmIntakePath, sha256Hex, signCanonical } from '../services/crmSigning.js';
import { supportTicketVersion } from '../services/crmTicketSync.js';
import { createSupportContact } from '../services/supportContactService.js';
import { supportActor } from '../services/supportAccessService.js';
import { createSupportTicket, writeSupportNote, writeSupportReply } from '../services/supportTicketService.js';

const intakeSecret = 'synthetic-intake-secret';
const actionsSecret = 'synthetic-actions-secret';
const technical = 'help-category-technical-error';
const billing = 'help-category-billing-payments';

function actor(id: string, sub: string | null, ...roles: string[]) {
  db.prepare('INSERT INTO users (id, name, email, password_hash, ammawallet_user_id) VALUES (?, ?, ?, ?, ?)')
    .run(id, 'Name ' + id, id + '@test.invalid', 'unused', sub);
  db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(id);
  for (const role of roles) db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(id, role);
}

function ticket(category = technical, subject = 'Lesson page is blank') {
  return createSupportTicket(supportActor('learner'), {
    categoryId: category, subcategory: category === billing ? 'Failed payment' : 'Page error',
    channel: 'mobile', subject, body: 'The page stopped loading.', context: {},
  });
}

function outbox() {
  return db.prepare('SELECT kind, ref_id, idempotency_key, body, status, attempts, last_error FROM crm_outbox ORDER BY id').all() as
    Array<{ kind: string; ref_id: string; idempotency_key: string; body: string; status: string; attempts: number; last_error: string | null }>;
}

function enable() {
  vi.stubEnv('CRM_SYNC_ENABLED', 'true');
  vi.stubEnv('CRM_INTAKE_URL', 'http://crm.synthetic.invalid:3003/internal/intake');
  vi.stubEnv('CRM_INTAKE_SECRET', intakeSecret);
  vi.stubEnv('CRM_ACTIONS_ENABLED', 'true');
  vi.stubEnv('CRM_ACTIONS_SECRET', 'old-secret, ' + actionsSecret);
  vi.stubEnv('FRONTEND_URL', 'https://lms.example.invalid');
}

function signedAction(body: Record<string, unknown>, overrides: { secret?: string; timestamp?: string; nonce?: string; source?: string } = {}) {
  const raw = JSON.stringify(body);
  const headers = {
    timestamp: overrides.timestamp ?? new Date().toISOString(),
    nonce: overrides.nonce ?? randomUUID(),
    idempotencyKey: randomUUID(),
    bodySha256: sha256Hex(raw),
    source: overrides.source ?? 'crm',
  };
  return request(app).post(crmActionsPath).set({
    'Content-Type': 'application/json',
    'X-SM-Protocol-Version': '1',
    'X-SM-Source': headers.source,
    'X-SM-Timestamp': headers.timestamp,
    'X-SM-Nonce': headers.nonce,
    'Idempotency-Key': headers.idempotencyKey,
    'X-SM-Body-SHA256': headers.bodySha256,
    'X-SM-Signature': signCanonical(overrides.secret ?? actionsSecret, crmActionsPath, headers),
  }).send(raw);
}

function action(ticketId: string, sub: string, kind: string, data: Record<string, unknown>, expectedVersion = supportTicketVersion(ticketId)) {
  return { requestId: randomUUID(), ticketId, expectedVersion, actor: { ammaSub: sub }, action: kind, data };
}

beforeEach(() => {
  // The in-memory test schema predates the SSO columns that production gained by migration.
  const columns = (db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>).map(column => column.name);
  if (!columns.includes('ammawallet_user_id')) db.exec('ALTER TABLE users ADD COLUMN ammawallet_user_id TEXT');
  seedHelpCenter(db);
  actor('learner', 'amma-learner', 'role_student');
  actor('plain', 'amma-plain', 'role_admin');
  actor('extended', 'amma-extended', 'role_admin2');
  actor('ta', 'amma-ta', 'role_ta');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Ticket mirror (flow 1)', () => {
  it('counts versions but queues nothing while the CRM switch is off', () => {
    const created = ticket();
    expect(supportTicketVersion(created.id)).toBeGreaterThanOrEqual(1);
    expect(outbox()).toEqual([]);
  });

  it('queues the whole ticket state on every mirrored change, never internal notes', () => {
    enable();
    const created = ticket();
    const start = supportTicketVersion(created.id);
    writeSupportNote(supportActor('plain'), created.id, 'Internal only: check the CDN');
    expect(supportTicketVersion(created.id)).toBe(start);
    writeSupportReply(supportActor('plain'), created.id, 'staff', 'Please clear your cache.');
    expect(supportTicketVersion(created.id)).toBe(start + 1);

    const rows = outbox();
    expect(rows.every(row => row.kind === 'lms-ticket' && row.ref_id === created.id && row.status === 'pending')).toBe(true);
    const first = JSON.parse(rows[0].body);
    expect(first).toMatchObject({
      formType: 'lms-ticket', event: 'ticket.created', submitterEmail: 'learner@test.invalid', submitterName: 'Name learner',
    });
    const last = JSON.parse(rows[rows.length - 1].body);
    expect(last.event).toBe('ticket.updated');
    expect(last.externalSubmissionId).toBe(`${created.id}:${start + 1}`);
    expect(last.ticket).toMatchObject({
      id: created.id, number: created.number, version: start + 1, category: 'technical-error', issue: 'Page error',
      queue: 'system', status: 'open', subject: 'Lesson page is blank', channel: 'mobile',
      url: `https://lms.example.invalid/support/queue/${created.id}`, description: 'The page stopped loading.',
      targetMissed: false, closedAt: null,
    });
    expect(last.ticket.firstResponseAt).toEqual(expect.any(String));
    expect(last.ticket.messages).toEqual([expect.objectContaining({ author: 'Name plain', authorRole: 'staff', body: 'Please clear your cache.', attachments: [] })]);
    expect(rows.map(row => row.body).join()).not.toContain('Internal only');
    expect(new Set(rows.map(row => row.idempotency_key)).size).toBe(rows.length);
  });

  it('sends only basic fields and a fixed subject for billing tickets', () => {
    enable();
    const created = ticket(billing, 'Card charged twice for course X');
    const body = JSON.parse(outbox()[0].body);
    expect(body.ticket).toMatchObject({ queue: 'billing', subject: 'Billing and payments', category: 'billing-payments' });
    expect(body.ticket).not.toHaveProperty('description');
    expect(body.ticket).not.toHaveProperty('messages');
    expect(body.ticket).not.toHaveProperty('assignee');
    expect(outbox()[0].body).not.toContain('charged twice');
    expect(created.queue).toBe('billing');
  });
});

describe('Public contact messages (flow 2)', () => {
  it('goes to the CRM instead of emailing admins once sync is on', () => {
    enable();
    createSupportContact({ name: 'Locked Out', email: 'locked@example.org', topic: 'access-login', message: 'I cannot sign in at all.' });
    const [row] = outbox();
    expect(row.kind).toBe('lms-contact');
    expect(JSON.parse(row.body)).toMatchObject({
      formType: 'lms-contact', submitterName: 'Locked Out', submitterEmail: 'locked@example.org',
      externalSubmissionId: row.ref_id, sourceUrl: 'https://lms.example.invalid/contact',
      formData: { topic: 'access-login', message: 'I cannot sign in at all.' },
    });
    expect(db.prepare("SELECT COUNT(*) n FROM notifications WHERE type = 'support_contact'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) n FROM email_outbox WHERE email_type = 'support_contact'").get()).toEqual({ n: 0 });
  });
});

describe('Public contact messages the CRM never takes', () => {
  const staffRows = () => db.prepare("SELECT recipient FROM email_outbox WHERE email_type = 'support_contact' ORDER BY recipient").all();
  const notified = () => (db.prepare("SELECT COUNT(*) n FROM notifications WHERE type = 'support_contact'").get() as { n: number }).n;

  it('emails staff once when the CRM refuses a message, and again never', async () => {
    enable();
    createSupportContact({ name: 'Locked Out', email: 'locked@example.org', topic: 'access-login', message: 'I cannot sign in at all.' });
    expect(staffRows()).toEqual([]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'INVALID_TOPIC' }), { status: 422 })));
    expect(await processCrmOutbox()).toMatchObject({ rejected: 1 });
    const recipients = staffRows();
    expect(recipients.length).toBeGreaterThan(0);
    const count = notified();
    expect(count).toBe(recipients.length);
    expect(db.prepare("SELECT html_body FROM email_outbox WHERE email_type = 'support_contact' LIMIT 1").get())
      .not.toMatchObject({ html_body: expect.stringMatching(/Locked Out|locked@example\.org|cannot sign in/) });
    expect(await processCrmOutbox(Date.now() + 120_000)).toMatchObject({ rejected: 0 });
    expect(staffRows()).toEqual(recipients);
    expect(notified()).toBe(count);
  });

  it('emails staff when delivery finally gives up, but not while it is still retrying', async () => {
    enable();
    createSupportContact({ name: 'Locked Out', email: 'locked@example.org', topic: 'access-login', message: 'I cannot sign in at all.' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
    expect(await processCrmOutbox()).toMatchObject({ retried: 1 });
    expect(staffRows()).toEqual([]);
    expect(await processCrmOutbox(Date.now() + 4 * 24 * 60 * 60_000)).toMatchObject({ failed: 1 });
    expect(staffRows().length).toBeGreaterThan(0);
  });

  it('does not email staff for a refused ticket update', async () => {
    enable();
    ticket();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 422 })));
    await processCrmOutbox();
    expect(staffRows()).toEqual([]);
  });
});

describe('Signed sender', () => {
  it('signs each request as the spec describes and follows the response table', async () => {
    enable();
    for (let index = 0; index < 4; index += 1) {
      createSupportContact({ name: 'Sender ' + index, email: `s${index}@example.org`, topic: 'feedback-other', message: 'A synthetic message.' });
    }
    const replies = [
      { status: 201, body: {} }, { status: 200, body: { duplicate: true } },
      { status: 503, body: {} }, { status: 422, body: { code: 'MISSING_FIELD' } },
    ];
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
      calls.push({ url, headers: init.headers, body: init.body });
      const reply = replies[calls.length - 1];
      return new Response(JSON.stringify(reply.body), { status: reply.status });
    }));
    const result = await processCrmOutbox();
    expect(result).toEqual({ sent: 2, retried: 1, rejected: 1, failed: 0 });
    for (const call of calls) {
      const h = call.headers;
      expect(call.url).toBe('http://crm.synthetic.invalid:3003/internal/intake');
      expect(h['X-SM-Source']).toBe('lms-helpdesk');
      expect(h['X-SM-Protocol-Version']).toBe('1');
      expect(h['X-SM-Body-SHA256']).toBe(sha256Hex(call.body));
      expect(call.body).toBe(JSON.stringify(JSON.parse(call.body)));
      const signed = { timestamp: h['X-SM-Timestamp'], nonce: h['X-SM-Nonce'], idempotencyKey: h['Idempotency-Key'],
        bodySha256: h['X-SM-Body-SHA256'], source: h['X-SM-Source'] };
      expect(canonicalString(crmIntakePath, signed).split('\n')).toHaveLength(7);
      expect(h['X-SM-Signature']).toBe(signCanonical(intakeSecret, crmIntakePath, signed));
    }
    const rows = outbox();
    expect(rows.map(row => row.status)).toEqual(['sent', 'sent', 'pending', 'rejected']);
    expect(rows[2]).toMatchObject({ attempts: 1, last_error: 'HTTP 503' });
    expect(rows[3].last_error).toBe('HTTP 422 MISSING_FIELD');

    // The retry keeps the idempotency key but uses a new nonce, and waits for its backoff.
    expect(await processCrmOutbox()).toMatchObject({ sent: 0, retried: 0 });
    const retryKey = calls[2].headers['Idempotency-Key'];
    expect(await processCrmOutbox(Date.now() + 61_000)).toMatchObject({ sent: 0, rejected: 0 });
    expect(calls[4].headers['Idempotency-Key']).toBe(retryKey);
    expect(calls[4].headers['X-SM-Nonce']).not.toBe(calls[2].headers['X-SM-Nonce']);
  });

  it('does nothing while the switch is off', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await processCrmOutbox()).toMatchObject({ skipped: 'disabled' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('Ticket actions from the CRM (flow 3)', () => {
  it('applies a reply as the LMS would and returns the new state', async () => {
    enable();
    const created = ticket();
    const version = supportTicketVersion(created.id);
    const response = await signedAction(action(created.id, 'amma-plain', 'reply', { body: 'Fixed on our side.' })).expect(200);
    expect(response.body.ticket).toMatchObject({ id: created.id, version: version + 1 });
    expect(response.body.ticket.firstResponseAt).toEqual(expect.any(String));
    expect(db.prepare("SELECT body FROM support_ticket_messages WHERE ticket_id = ? AND author_id = 'plain'").get(created.id))
      .toEqual({ body: 'Fixed on our side.' });
    expect(db.prepare("SELECT COUNT(*) n FROM notifications WHERE user_id = 'learner' AND type = 'support_ticket'").get())
      .toEqual({ n: 1 });
    expect(db.prepare("SELECT details FROM audit_log WHERE action = 'support.crm_action'").get())
      .toEqual({ details: expect.stringContaining('"via":"CRM"') });

    const status = await signedAction(action(created.id, 'amma-plain', 'set_status', { status: 'resolved' })).expect(200);
    expect(status.body.ticket.status).toBe('resolved');
  });

  it('refuses stale versions, replays, bad signatures and people the LMS would refuse', async () => {
    enable();
    const created = ticket();
    const billed = ticket(billing);
    const stale = action(created.id, 'amma-plain', 'set_status', { status: 'in_progress' }, 999);
    const conflict = await signedAction(stale).expect(409);
    expect(conflict.body.code).toBe('VERSION_CONFLICT');
    expect(conflict.body.current.ticket.status).toBe('open');

    const once = action(created.id, 'amma-plain', 'set_status', { status: 'in_progress' });
    await signedAction(once).expect(200);
    const again = await signedAction(once).expect(200);
    expect(again.body.code).toBe('duplicate');

    await signedAction(action(created.id, 'amma-plain', 'reply', { body: 'x' }), { secret: 'wrong' }).expect(401);
    await signedAction(action(created.id, 'amma-plain', 'reply', { body: 'x' }), { source: 'website' }).expect(401);
    await signedAction(action(created.id, 'amma-plain', 'reply', { body: 'x' }),
      { timestamp: new Date(Date.now() - 6 * 60_000).toISOString() }).expect(408);
    const nonce = randomUUID();
    await signedAction(action(created.id, 'amma-plain', 'set_status', { status: 'waiting_on_user' }), { nonce }).expect(200);
    expect((await signedAction(action(created.id, 'amma-plain', 'reply', { body: 'x' }), { nonce }).expect(409)).body.code).toBe('NONCE_REUSED');

    expect((await signedAction(action(billed.id, 'amma-ta', 'reply', { body: 'x' })).expect(403)).body.code).toBe('ACTOR_NOT_ALLOWED');
    expect((await signedAction(action(billed.id, 'amma-plain', 'reply', { body: 'x' })).expect(403)).body.code).toBe('ACTOR_NOT_ALLOWED');
    expect((await signedAction(action(created.id, 'amma-nobody', 'reply', { body: 'x' })).expect(403)).body.code).toBe('ACTOR_NOT_ALLOWED');
    expect((await signedAction(action('missing', 'amma-plain', 'reply', { body: 'x' })).expect(404)).body.code).toBe('TICKET_NOT_FOUND');
    expect((await signedAction(action(created.id, 'amma-plain', 'set_status', { status: 'closed' })).expect(422)).body.code).toBe('INVALID_ACTION');
    expect((await signedAction(action(created.id, 'amma-plain', 'reply', { body: '  ' })).expect(422)).body.code).toBe('INVALID_ACTION');
    expect((await signedAction(action(created.id, 'amma-plain', 'set_priority', { priority: 'urgent' })).expect(422)).body.code).toBe('INVALID_ACTION');
    expect((await signedAction(action(created.id, 'amma-plain', 'assign', { assigneeAmmaSub: 'amma-nobody' })).expect(422)).body.code).toBe('INVALID_ACTION');
    const extended = await signedAction(action(billed.id, 'amma-extended', 'reply', { body: 'We are checking the charge.' })).expect(200);
    expect(extended.body.ticket.subject).toBe('Billing and payments');
  });

  it('answers 503 while the switch is off', async () => {
    const created = ticket();
    await signedAction(action(created.id, 'amma-plain', 'reply', { body: 'x' })).expect(503);
  });
});
