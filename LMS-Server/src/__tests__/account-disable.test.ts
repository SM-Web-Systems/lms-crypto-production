/**
 * Account disable / re-enable (staff on holiday, internal team on a break, test accounts).
 *
 * Disabled accounts: no sign-in, every session revoked at once, every request refused, no reward
 * claims or payouts, no certificate mints. Admin / Extended Admin / Super Admin only (user.suspend),
 * only for accounts below their own level, audited, nothing deleted, roles kept, optional return date.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { Keypair } from '@stellar/stellar-sdk';
import { v4 as uuidv4 } from 'uuid';
import app from '../app.js';
import { db } from '../config/database.js';
import { generateToken } from '../config/jwt.js';
import { createRewardClaim, verifyRewardClaim } from '../services/rewards/rewardClaimService.js';
import { payRewardClaim, setPayoutHorizonForTests } from '../services/rewards/rewardPayoutService.js';
import { mintCredential, mintCredentialForQuiz } from '../services/mintService.js';
import {
  activeDisable, disableAccounts, disableInEffectSql, enableAccounts, isAccountDisabled, RETURN_DATE_ACTOR, START_DATE_ACTOR, validUntil,
} from '../services/accountStatusService.js';

const PASSWORD = 'password123';
const HASH = bcrypt.hashSync(PASSWORD, 4);

function makeUser(roleId: string, opts: { wallet?: string } = {}) {
  const id = uuidv4();
  const email = `disable-${id}@test.invalid`;
  db.prepare(`INSERT INTO users (id, name, email, password_hash, role, walletAddress, wallet_linking_status)
    VALUES (?, ?, ?, ?, 'student', ?, ?)`).run(id, `User ${id.slice(0, 6)}`, email, HASH, opts.wallet ?? null, opts.wallet ? 'linked' : 'none');
  db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(id);
  db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(id, roleId);
  return { id, email };
}
const tokenFor = (u: { id: string; email: string }) => generateToken({ userId: u.id, email: u.email, role: 'student' });
const roleIds = (id: string) => (db.prepare('SELECT role_id FROM user_roles WHERE user_id = ? ORDER BY role_id').all(id) as { role_id: string }[]).map(r => r.role_id);
const disable = (adminToken: string, body: object) => request(app).post('/api/v1/users/disable').set('Authorization', `Bearer ${adminToken}`).send(body);
const enable = (adminToken: string, body: object) => request(app).post('/api/v1/users/enable').set('Authorization', `Bearer ${adminToken}`).send(body);

let admin: { id: string; email: string };
let adminToken: string;

beforeEach(() => {
  admin = makeUser('role_admin');
  adminToken = tokenFor(admin);
});

describe('disabling an account', () => {
  it('revokes every session at once and refuses the old token on the next request', async () => {
    const staff = makeUser('role_instructor');
    const t1 = tokenFor(staff); const t2 = tokenFor(staff);
    expect((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${t1}`)).status).toBe(200);

    const res = await disable(adminToken, { userIds: [staff.id], reason: 'On leave' });
    expect(res.status).toBe(200);
    expect(res.body.data.results).toEqual([{ userId: staff.id, name: expect.any(String), outcome: 'disabled' }]);

    const open = db.prepare('SELECT COUNT(*) AS n FROM active_sessions WHERE user_id = ? AND revoked_at IS NULL').get(staff.id) as { n: number };
    expect(open.n).toBe(0);
    for (const t of [t1, t2]) {
      expect((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${t}`)).status).toBe(401);
    }
  });

  it('refuses password sign-in with a clear message, and issues no token by any route', async () => {
    const staff = makeUser('role_instructor');
    disableAccounts(admin.id, [staff.id], 'Holiday', undefined);
    const login = await request(app).post('/api/v1/auth/login').send({ email: staff.email, password: PASSWORD });
    expect(login.status).toBe(403);
    expect(login.body.error.code).toBe('ACCOUNT_DISABLED');
    expect(login.body.error.message).toMatch(/switched off by an administrator/);
    expect(login.body.data).toBeUndefined();
    expect(() => tokenFor(staff)).toThrow(/switched off/);
    // A wrong password still says only "Invalid email or password".
    const wrong = await request(app).post('/api/v1/auth/login').send({ email: staff.email, password: 'nope-nope-nope' });
    expect(wrong.status).toBe(401);
  });

  it('refuses any request with a token that somehow outlived the disable (defence in depth)', async () => {
    const staff = makeUser('role_student');
    const t = tokenFor(staff);
    // Flip the flag without the session revocation, as if a session row had been restored.
    db.prepare("UPDATE users SET account_status = 'disabled', disabled_reason = 'x' WHERE id = ?").run(staff.id);
    const me = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${t}`);
    expect(me.status).toBe(403);
    expect(me.body.error.code).toBe('ACCOUNT_DISABLED');
  });

  it('keeps the roles and every record; re-enabling gives the same access back', async () => {
    const staff = makeUser('role_instructor');
    db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(staff.id, 'role_student');
    const before = roleIds(staff.id);
    disableAccounts(admin.id, [staff.id], 'Break', undefined);
    expect(roleIds(staff.id)).toEqual(before);
    expect(db.prepare('SELECT id FROM users WHERE id = ?').get(staff.id)).toBeTruthy();

    const res = await enable(adminToken, { userIds: [staff.id] });
    expect(res.body.data.results[0].outcome).toBe('enabled');
    expect(roleIds(staff.id)).toEqual(before);
    const login = await request(app).post('/api/v1/auth/login').send({ email: staff.email, password: PASSWORD });
    expect(login.status).toBe(200);
    expect([...login.body.data.user.rbacRoles ?? login.body.data.user.roles ?? []].sort()).toEqual(['instructor', 'student']);
    const row = db.prepare('SELECT account_status, disabled_at, disabled_by, disabled_reason, disabled_until FROM users WHERE id = ?').get(staff.id);
    expect(row).toEqual({ account_status: 'active', disabled_at: null, disabled_by: null, disabled_reason: null, disabled_until: null });
  });

  it('records who, when and why, and both changes appear in the admin audit log', async () => {
    const staff = makeUser('role_teacher');
    await disable(adminToken, { userIds: [staff.id], reason: '  Internal team break  ' });
    const row = db.prepare('SELECT account_status, disabled_by, disabled_reason, disabled_at FROM users WHERE id = ?').get(staff.id) as Record<string, string>;
    expect(row.account_status).toBe('disabled');
    expect(row.disabled_by).toBe(admin.id);
    expect(row.disabled_reason).toBe('Internal team break');
    expect(row.disabled_at).toMatch(/^\d{4}-\d{2}-\d{2} /);
    await enable(adminToken, { userIds: [staff.id], reason: 'Back' });

    // The audit log needs system.view_audit_log, which Extended Admin has.
    const viewer = makeUser('role_admin2');
    const log = await request(app).get('/api/v1/admin/audit-log').set('Authorization', `Bearer ${tokenFor(viewer)}`);
    expect(log.status).toBe(200);
    const mine = log.body.data.entries.filter((e: { targetName: string }) => e.targetName === `User ${staff.id.slice(0, 6)}`);
    expect(mine.map((e: { action: string }) => e.action)).toEqual(['rbac.account_enabled', 'rbac.account_disabled']);
    expect(mine[1].details).toContain('reason=Internal team break');
    expect(mine[0].details).toBe('reason=Back');
  });

  it('disables and re-enables many accounts in one request, with an outcome for each', async () => {
    const a = makeUser('role_student'); const b = makeUser('role_student'); const boss = makeUser('role_super_admin');
    const res = await disable(adminToken, { userIds: [a.id, b.id, boss.id, admin.id, 'no-such-user', a.id], reason: 'Mainnet test accounts' });
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.data.results.map((r: { userId: string; outcome: string }) => [r.userId, r.outcome]));
    expect(byId).toEqual({ [a.id]: 'disabled', [b.id]: 'disabled', [boss.id]: 'refused', [admin.id]: 'refused', 'no-such-user': 'not_found' });
    expect(res.body.data.changed).toBe(2);
    expect(res.body.data.refused).toBe(3);
    expect(isAccountDisabled(boss.id)).toBe(false);

    const back = await enable(adminToken, { userIds: [a.id, b.id, boss.id] });
    expect(back.body.data.results.map((r: { outcome: string }) => r.outcome)).toEqual(['enabled', 'enabled', 'already_active']);
  });

  it('disabling an already disabled account updates the reason and return date but keeps the original time', () => {
    const staff = makeUser('role_student');
    disableAccounts(admin.id, [staff.id], 'First', undefined);
    db.prepare("UPDATE users SET disabled_at = '2026-01-01 00:00:00' WHERE id = ?").run(staff.id);
    const until = new Date(Date.now() + 3 * 86400_000).toISOString();
    expect(disableAccounts(admin.id, [staff.id], 'Second', until)[0].outcome).toBe('updated');
    const d = activeDisable(staff.id)!;
    expect(d.reason).toBe('Second');
    expect(d.disabledAt).toBe('2026-01-01T00:00:00.000Z');
    expect(d.until).toBe(until.replace(/\.\d{3}Z$/, '.000Z'));
  });
});

describe('who may disable', () => {
  it('needs user.suspend: an Instructor or a learner is refused', async () => {
    const lecturer = makeUser('role_instructor'); const learner = makeUser('role_student');
    for (const actor of [lecturer, learner]) {
      const res = await disable(tokenFor(actor), { userIds: [learner.id], reason: 'x' });
      expect(res.status).toBe(403);
    }
    expect(isAccountDisabled(learner.id)).toBe(false);
  });

  it('Administrator, Extended Administrator and Super Administrator all hold user.suspend', () => {
    const held = (db.prepare(`SELECT r.name FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
      JOIN permissions p ON p.id = rp.permission_id WHERE p.name = 'user.suspend' ORDER BY r.name`).all() as { name: string }[]).map(r => r.name);
    expect(held).toEqual(['admin', 'admin-2', 'super-admin']);
  });

  it('never your own account, nor one at or above your level', () => {
    const peer = makeUser('role_admin'); const higher = makeUser('role_admin2');
    const results = disableAccounts(admin.id, [admin.id, peer.id, higher.id], 'x', undefined);
    expect(results.map(r => r.outcome)).toEqual(['refused', 'refused', 'refused']);
    expect(results[0].message).toMatch(/your own account/);
    expect(results[1].message).toMatch(/at or above your level/);
    // Extended Admin can switch off an Administrator.
    const ext = makeUser('role_admin2');
    expect(disableAccounts(ext.id, [peer.id], 'Holiday', undefined)[0].outcome).toBe('disabled');
    // and the Administrator can't switch it back on for an Extended Admin's own peer level.
    expect(enableAccounts(admin.id, [peer.id], undefined)[0].outcome).toBe('refused');
  });

  it('requires a reason and validates the request', async () => {
    const s = makeUser('role_student');
    expect((await disable(adminToken, { userIds: [s.id] })).status).toBe(400);
    expect((await disable(adminToken, { userIds: [s.id], reason: '   ' })).status).toBe(400);
    expect((await disable(adminToken, { userIds: [], reason: 'x' })).status).toBe(400);
    expect((await disable(adminToken, { userIds: 'abc', reason: 'x' })).status).toBe(400);
    expect((await disable(adminToken, { userIds: [s.id], reason: 'x'.repeat(501) })).status).toBe(400);
    expect((await disable(adminToken, { userIds: Array.from({ length: 201 }, (_, i) => `id-${i}`), reason: 'x' })).status).toBe(400);
    expect(isAccountDisabled(s.id)).toBe(false);
  });
});

describe('return date', () => {
  it('accepts a future date up to a year ahead and refuses past, malformed or too-far dates', () => {
    const now = Date.parse('2026-12-01T08:00:00Z');
    expect(validUntil('2027-01-05', now)!.toISOString()).toBe('2027-01-05T00:00:00.000Z');
    expect(validUntil('2027-01-05T07:00:00+02:00', now)!.toISOString()).toBe('2027-01-05T05:00:00.000Z');
    expect(validUntil(undefined, now)).toBeNull();
    expect(validUntil('', now)).toBeNull();
    expect(() => validUntil('2026-11-30', now)).toThrow(/future/);
    expect(() => validUntil('next week', now)).toThrow(/ISO date/);
    expect(() => validUntil('2027-02-30', now)).toThrow();
    expect(() => validUntil('2028-06-01', now)).toThrow(/at most a year/);
  });

  it('keeps the account off until the date, then switches it back on by itself and audits it', async () => {
    const staff = makeUser('role_instructor');
    const until = new Date(Date.now() + 2 * 86400_000).toISOString();
    const res = await disable(adminToken, { userIds: [staff.id], reason: 'Leave', until });
    expect(res.status).toBe(200);
    const blocked = await request(app).post('/api/v1/auth/login').send({ email: staff.email, password: PASSWORD });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.message).toMatch(/available again from/);

    // The return date passes.
    db.prepare("UPDATE users SET disabled_until = datetime('now', '-1 minute') WHERE id = ?").run(staff.id);
    const login = await request(app).post('/api/v1/auth/login').send({ email: staff.email, password: PASSWORD });
    expect(login.status).toBe(200);
    expect((db.prepare('SELECT account_status FROM users WHERE id = ?').get(staff.id) as { account_status: string }).account_status).toBe('active');
    const audit = db.prepare("SELECT actor_id FROM audit_log WHERE action = 'rbac.account_enabled' AND target_id = ?").all(staff.id);
    expect(audit).toEqual([{ actor_id: RETURN_DATE_ACTOR }]);
  });
});

describe('admin user directory', () => {
  it('shows account status to admins and says whether they may change it', async () => {
    const staff = makeUser('role_student');
    disableAccounts(admin.id, [staff.id], 'Holiday', undefined);
    const res = await request(app).get('/api/v1/users').set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.canManageAccess).toBe(true);
    const row = res.body.data.users.find((u: { id: string }) => u.id === staff.id);
    expect(row).toMatchObject({ accountStatus: 'disabled', disabledReason: 'Holiday', disabledUntil: null });
    expect(res.body.data.users.find((u: { id: string }) => u.id === admin.id).accountStatus).toBe('active');
  });
});

describe('claims, payouts and mints', () => {
  function walletLearner() {
    const kp = Keypair.random();
    const u = makeUser('role_student', { wallet: kp.publicKey() });
    db.prepare(`INSERT INTO reward_accounts (id, user_id, account_type, available_stroops, reserved_stroops, currency_code) VALUES (?, ?, 'recipient', ?, 0, 'XLM')`)
      .run(uuidv4(), u.id, 5_000_000);
    return { ...u, kp };
  }

  it('refuses to start or verify a reward claim for a disabled account', () => {
    const l = walletLearner();
    const open = createRewardClaim(l.id, '100000');
    disableAccounts(admin.id, [l.id], 'Test account', undefined);
    expect(() => createRewardClaim(l.id, '100000')).toThrow(/switched off/);
    expect(() => verifyRewardClaim(l.id, open.claimId, open.message, l.kp.sign(Buffer.from(open.message, 'utf8')).toString('base64'))).toThrow(/switched off/);
  });

  it('sends no payout for a verified claim once the account is disabled', async () => {
    const pool = Keypair.random();
    const saved = { ...process.env };
    Object.assign(process.env, { REWARD_STELLAR_NETWORK: 'testnet', REWARD_STELLAR_DESTINATION: pool.publicKey(), REWARD_PAYOUT_SECRET: pool.secret(), REWARD_TREASURY_PILOT_TOTAL_STROOPS: '1000000000000' });
    const submitted: string[] = [];
    setPayoutHorizonForTests({
      async sequence() { return '100'; },
      async submit(xdr: string) { submitted.push(xdr); return { hash: 'h', ledger: 1 }; },
      async transaction() { return null; },
    });
    try {
      const l = walletLearner();
      const c = createRewardClaim(l.id, '100000');
      verifyRewardClaim(l.id, c.claimId, c.message, l.kp.sign(Buffer.from(c.message, 'utf8')).toString('base64'));
      disableAccounts(admin.id, [l.id], 'Test account', undefined);
      await expect(payRewardClaim(l.id, c.claimId)).rejects.toMatchObject({ code: 'ACCOUNT_DISABLED', statusCode: 403 });
      expect(submitted).toHaveLength(0);
    } finally {
      setPayoutHorizonForTests(null);
      for (const k of ['REWARD_STELLAR_NETWORK', 'REWARD_STELLAR_DESTINATION', 'REWARD_PAYOUT_SECRET', 'REWARD_TREASURY_PILOT_TOTAL_STROOPS']) {
        if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
      }
    }
  });

  it('mints nothing to a disabled account, before any network call', async () => {
    const l = walletLearner();
    disableAccounts(admin.id, [l.id], 'Test account', undefined);
    await expect(mintCredential({ userId: l.id, courseId: 'c', walletAddress: l.kp.publicKey(), applicationId: 'a' }))
      .rejects.toThrow(/switched off/);
    await mintCredentialForQuiz({ userId: l.id, quizId: 'q', walletAddress: l.kp.publicKey() });
    expect(db.prepare('SELECT COUNT(*) AS n FROM nft_credentials WHERE user_id = ?').get(l.id)).toEqual({ n: 0 });
  });
});

describe('booked start date', () => {
  const day = 86400_000;
  it('keeps the account working until the start, then refuses it and revokes its sessions once', async () => {
    const staff = makeUser('role_instructor');
    const t = tokenFor(staff);
    const from = new Date(Date.now() + 2 * day).toISOString();
    const until = new Date(Date.now() + 9 * day).toISOString();
    const res = await disable(adminToken, { userIds: [staff.id], reason: 'Holiday', from, until });
    expect(res.status).toBe(200);
    expect(res.body.data.results[0].outcome).toBe('scheduled');
    // Before the start: still works, sessions intact, directory says scheduled.
    expect((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${t}`)).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/login').send({ email: staff.email, password: PASSWORD })).status).toBe(200);
    const dir = await request(app).get('/api/v1/users').set('Authorization', `Bearer ${adminToken}`);
    expect(dir.body.data.users.find((u: { id: string }) => u.id === staff.id)).toMatchObject({
      accountStatus: 'scheduled', disabledFrom: from.replace(/\.\d{3}Z$/, '.000Z'), disabledReason: 'Holiday',
    });

    // The start arrives.
    db.prepare("UPDATE users SET disabled_from = datetime('now', '-1 minute') WHERE id = ?").run(staff.id);
    const me = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${t}`);
    expect([401, 403]).toContain(me.status);
    expect((db.prepare('SELECT COUNT(*) AS n FROM active_sessions WHERE user_id = ? AND revoked_at IS NULL').get(staff.id) as { n: number }).n).toBe(0);
    expect((await request(app).post('/api/v1/auth/login').send({ email: staff.email, password: PASSWORD })).status).toBe(403);
    const row = db.prepare('SELECT disabled_from, disabled_at, disabled_until FROM users WHERE id = ?').get(staff.id) as Record<string, string | null>;
    expect(row.disabled_from).toBeNull();
    expect(row.disabled_at).not.toBeNull();
    expect(row.disabled_until).not.toBeNull();
    const started = db.prepare("SELECT actor_id FROM audit_log WHERE action = 'rbac.account_disabled' AND target_id = ? ORDER BY id").all(staff.id);
    expect(started).toEqual([{ actor_id: admin.id }, { actor_id: START_DATE_ACTOR }]);
  });

  it('can be cancelled before it starts, and validates dates', async () => {
    const s1 = makeUser('role_student');
    const from = new Date(Date.now() + day).toISOString();
    expect(disableAccounts(admin.id, [s1.id], 'Break', undefined, from)[0].outcome).toBe('scheduled');
    expect(enableAccounts(admin.id, [s1.id], undefined)[0].outcome).toBe('enabled');
    expect(db.prepare('SELECT account_status, disabled_from FROM users WHERE id = ?').get(s1.id)).toEqual({ account_status: 'active', disabled_from: null });
    expect((await disable(adminToken, { userIds: [s1.id], reason: 'x', from: '2020-01-01' })).status).toBe(400);
    expect((await disable(adminToken, { userIds: [s1.id], reason: 'x', from, until: from })).status).toBe(400);
  });

  it('will not book a later start on an account that is already disabled', () => {
    const s1 = makeUser('role_student');
    disableAccounts(admin.id, [s1.id], 'Now', undefined);
    const r = disableAccounts(admin.id, [s1.id], 'Later', undefined, new Date(Date.now() + day).toISOString());
    expect(r[0].outcome).toBe('refused');
    expect(isAccountDisabled(s1.id)).toBe(true);
  });
});

describe('push and offline checks', () => {
  it('disableInEffectSql matches only accounts whose disable is in effect now', () => {
    const now = makeUser('role_student'); const later = makeUser('role_student');
    const ended = makeUser('role_student'); const active = makeUser('role_student');
    disableAccounts(admin.id, [now.id], 'x', undefined);
    disableAccounts(admin.id, [later.id], 'x', undefined, new Date(Date.now() + 86400_000).toISOString());
    db.prepare("UPDATE users SET account_status = 'disabled', disabled_until = datetime('now', '-1 minute') WHERE id = ?").run(ended.id);
    const ids = [now.id, later.id, ended.id, active.id];
    const hit = (db.prepare(`SELECT u.id FROM users u WHERE u.id IN (?, ?, ?, ?) AND ${disableInEffectSql('u')}`).all(...ids) as { id: string }[]).map(r => r.id);
    expect(hit).toEqual([now.id]);
  });

  it('push delivery, web push and offline leases all filter on it', async () => {
    const fs = await import('node:fs');
    for (const f of ['pushDeliveryService.ts', 'webPushService.ts', 'offlineLearningService.ts']) {
      expect(fs.readFileSync(new URL(`../services/${f}`, import.meta.url), 'utf8')).toContain("AND NOT ${disableInEffectSql('u')}");
    }
  });
});
