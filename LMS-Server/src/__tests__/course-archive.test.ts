/**
 * Course archive (user decision 1 Dec 2026): a suspended course, or one replaced by a newer version,
 * is archived instead of deleted.
 *
 * - Administrators (course.delete, within their course scope) archive and restore; both are audited.
 * - Archived: no new enrolments by any route (admin add, course invites, user course codes, cohorts,
 *   cohort invitations) and hidden from the sponsor course picker.
 * - Learners who already have it keep it; certificates and their public pages keep the course name.
 * - A course with certificates, payments or cohorts cannot be deleted (archive it instead).
 */
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import app from '../app.js';
import { db } from '../config/database.js';
import { generateToken } from '../config/jwt.js';
import { ensureCourseArchiveColumns } from '../config/courseArchiveMigration.js';
import { sponsorCourseOptions } from '../services/sponsorPortalService.js';

const HASH = bcrypt.hashSync('password123', 4);
const WALLET = 'GARCHIVETESTWALLETXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX';

function user(roleId: string) {
  const id = uuidv4();
  const email = `archive-${id.slice(0, 8)}@test.invalid`;
  db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, 'student')").run(id, `User ${id.slice(0, 6)}`, email, HASH);
  db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(id);
  db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(id, roleId);
  return { id, email, auth: { Authorization: `Bearer ${generateToken({ userId: id, email, role: 'student' })}` } };
}

function course(title = 'Archive course') {
  const id = uuidv4();
  const code = `ARC-${id.slice(0, 8).toUpperCase()}`;
  db.prepare("INSERT INTO courses (id, title, course_code, sections, approval_status) VALUES (?, ?, ?, '[]', 'published')").run(id, `${title} ${id.slice(0, 4)}`, code);
  return { id, code, title: `${title} ${id.slice(0, 4)}` };
}

const give = (userId: string, code: string) => db.prepare('INSERT INTO user_course_codes (user_id, course_code) VALUES (?, ?)').run(userId, code);
const has = (userId: string, code: string) => !!db.prepare('SELECT 1 FROM user_course_codes WHERE user_id = ? AND course_code = ?').get(userId, code);
const archive = (auth: object, courseId: string, body: object = {}) => request(app).post(`/api/v1/courses/${courseId}/archive`).set(auth).send(body);
const restore = (auth: object, courseId: string) => request(app).post(`/api/v1/courses/${courseId}/restore`).set(auth).send();

describe('archiving and restoring', () => {
  it('an administrator archives with a reason and a newer course, and it is in the audit log', async () => {
    const admin = user('role_admin');
    const old = course('Old'); const next = course('New');
    const res = await archive(admin.auth, old.id, { reason: 'Replaced by the 2027 version', replacedByCourseId: next.id });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      archived: true, archivedBy: admin.id, archiveReason: 'Replaced by the 2027 version',
      replacedBy: { id: next.id, title: next.title, courseCode: next.code },
    });

    const list = await request(app).get('/api/v1/courses?access=manage').set(admin.auth);
    const row = list.body.data.courses.find((c: { id: string }) => c.id === old.id);
    expect(row).toMatchObject({ title: old.title, archived: true, archiveReason: 'Replaced by the 2027 version', replacedBy: { id: next.id, title: next.title } });
    expect(row.archivedByName).toBe(`User ${admin.id.slice(0, 6)}`);
    expect(list.body.data.courses.find((c: { id: string }) => c.id === next.id).archived).toBeUndefined();

    const log = await request(app).get('/api/v1/admin/audit-log').set(admin.auth);
    const entry = log.body.data.entries.find((e: { action: string; targetName: string }) => e.action === 'course.archived' && e.targetName === old.title);
    expect(entry).toBeDefined();
    expect(JSON.parse(entry.details)).toMatchObject({ reason: 'Replaced by the 2027 version', replacedByCourseId: next.id });
    expect((await request(app).get('/api/v1/admin/audit-log?action=course.archived').set(admin.auth)).body.data.entries.length).toBeGreaterThan(0);
  });

  it('the reason and newer course are optional, and archiving again updates them (audited separately)', async () => {
    const admin = user('role_admin');
    const c = course(); const next = course('New');
    expect((await archive(admin.auth, c.id)).body.data).toMatchObject({ archived: true, archiveReason: null, replacedBy: null });
    const firstAt = (db.prepare('SELECT archived_at FROM courses WHERE id = ?').get(c.id) as { archived_at: string }).archived_at;
    const again = await archive(admin.auth, c.id, { reason: 'Suspended', replacedByCourseId: next.id });
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ archivedAt: firstAt, archiveReason: 'Suspended', replacedBy: { id: next.id } });
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'course.archive_updated' AND target_id = ?").get(c.id)).toEqual({ n: 1 });
  });

  it('restoring reopens the course and is audited; restoring an open course is refused', async () => {
    const admin = user('role_admin');
    const c = course(); const learner = user('role_student');
    await archive(admin.auth, c.id, { reason: 'Paused' });
    const res = await restore(admin.auth, c.id);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ archived: false, archivedAt: null, archiveReason: null, replacedBy: null });
    expect(db.prepare("SELECT details FROM audit_log WHERE action = 'course.restored' AND target_id = ?").get(c.id)).toMatchObject({ details: expect.stringContaining('Paused') });
    expect((await request(app).post(`/api/v1/courses/${c.id}/members`).set(admin.auth).send({ userId: learner.id })).status).toBe(201);
    expect(has(learner.id, c.code)).toBe(true);
    expect((await restore(admin.auth, c.id)).status).toBe(409);
  });

  it('checks the newer course: not itself, not archived, must exist, reason at most 500 characters', async () => {
    const admin = user('role_admin');
    const c = course(); const gone = course('Gone');
    await archive(admin.auth, gone.id);
    expect((await archive(admin.auth, c.id, { replacedByCourseId: c.id })).status).toBe(400);
    expect((await archive(admin.auth, c.id, { replacedByCourseId: gone.id })).status).toBe(400);
    expect((await archive(admin.auth, c.id, { replacedByCourseId: 'no-such-course' })).status).toBe(400);
    expect((await archive(admin.auth, c.id, { reason: 'x'.repeat(501) })).status).toBe(400);
    expect((await archive(admin.auth, 'no-such-course')).status).toBe(404);
    expect(db.prepare('SELECT archived_at FROM courses WHERE id = ?').get(c.id)).toEqual({ archived_at: null });
  });

  it('only administrators can archive or restore: lecturers, sponsors and learners are refused', async () => {
    const admin = user('role_admin');
    const c = course();
    const lecturer = user('role_instructor');
    db.prepare('INSERT INTO course_lecturers (course_id, user_id) VALUES (?, ?)').run(c.id, lecturer.id);
    for (const who of [lecturer, user('role_sponsor'), user('role_student')]) {
      expect((await archive(who.auth, c.id)).status).toBe(403);
    }
    await archive(admin.auth, c.id);
    expect((await restore(lecturer.auth, c.id)).status).toBe(403);
  });
});

describe('learners who already have an archived course keep it', () => {
  it('still in their course list and opens, with the archived flag and the newer course', async () => {
    const admin = user('role_admin'); const learner = user('role_student');
    const c = course(); const next = course('New');
    give(learner.id, c.code);
    await archive(admin.auth, c.id, { reason: 'Internal note', replacedByCourseId: next.id });

    const mine = await request(app).get('/api/v1/courses?access=enrolled').set(learner.auth);
    const row = mine.body.data.courses.find((x: { id: string }) => x.id === c.id);
    expect(row).toMatchObject({ title: c.title, archived: true, replacedBy: { id: next.id, title: next.title } });
    // Staff-only details are not sent to learners.
    expect(row.archiveReason).toBeUndefined();
    expect(row.archivedByName).toBeUndefined();

    const one = await request(app).get(`/api/v1/courses/${c.id}`).set(learner.auth);
    expect(one.status).toBe(200);
    expect(one.body.data).toMatchObject({ title: c.title, archived: true });
  });

  it('certificates and their public pages keep the original course and name', async () => {
    const admin = user('role_admin'); const learner = user('role_student');
    const c = course('Certified');
    const credId = uuidv4();
    db.prepare(`INSERT INTO nft_credentials (id, user_id, course_id, wallet_address, tx_hash, soroban_token_id, mint_status, contract_id, network)
      VALUES (?, ?, ?, ?, 'tx-archive', 99, 'minted', 'CCONTRACT', 'public')`).run(credId, learner.id, c.id, WALLET);
    await archive(admin.auth, c.id, { reason: 'Suspended' });

    const verify = await request(app).get(`/api/v1/credentials/verify/${credId}`).expect(200);
    expect(verify.body.data.credential.courseTitle).toBe(c.title);
    const pub = await request(app).get(`/api/v1/credentials/public?wallet=${WALLET}`).expect(200);
    expect(pub.body.data.credentials.find((x: { courseId: string }) => x.courseId === c.id).courseTitle).toBe(c.title);
  });
});

describe('an archived course takes no new learners', () => {
  it('admin add member is refused, but an existing member is still reported as fine', async () => {
    const admin = user('role_admin'); const existing = user('role_student'); const fresh = user('role_student');
    const c = course(); give(existing.id, c.code);
    await archive(admin.auth, c.id);
    const refused = await request(app).post(`/api/v1/courses/${c.id}/members`).set(admin.auth).send({ userId: fresh.id });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('COURSE_ARCHIVED');
    expect(has(fresh.id, c.code)).toBe(false);
    expect((await request(app).post(`/api/v1/courses/${c.id}/members`).set(admin.auth).send({ userId: existing.id })).status).toBe(200);
  });

  it('course invites: new ones are refused, and one sent before archiving no longer enrols', async () => {
    const admin = user('role_admin'); const learner = user('role_student');
    const c = course();
    const token = uuidv4();
    // Created by a startup migration on real databases; the test database starts from schema.sql only.
    db.exec(`CREATE TABLE IF NOT EXISTS course_invites (
      id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE, email TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked')),
      created_at TEXT DEFAULT (datetime('now')), expires_at TEXT)`);
    db.prepare("INSERT INTO course_invites (id, course_id, email, token, expires_at) VALUES (?, ?, ?, ?, datetime('now', '+7 days'))").run(uuidv4(), c.id, learner.email, token);
    await archive(admin.auth, c.id);
    expect((await request(app).post(`/api/v1/courses/${c.id}/invite`).set(admin.auth).send({ emails: ['someone@test.invalid'] })).status).toBe(409);
    expect((await request(app).post('/api/v1/accept').set(learner.auth).send({ token })).status).toBe(409);
    expect(has(learner.id, c.code)).toBe(false);
    // Restoring reopens the pending invite.
    await restore(admin.auth, c.id);
    expect((await request(app).post('/api/v1/accept').set(learner.auth).send({ token })).status).toBe(200);
    expect(has(learner.id, c.code)).toBe(true);
  });

  it('user course codes: adding an archived course is refused, keeping one the learner already has is fine', async () => {
    const admin = user('role_admin'); const learner = user('role_student');
    const kept = course('Kept'); const other = course('Other'); const open = course('Open');
    give(learner.id, kept.code);
    await archive(admin.auth, kept.id); await archive(admin.auth, other.id);

    const add = await request(app).patch(`/api/v1/users/${learner.id}`).set(admin.auth).send({ courseCodes: [kept.code, other.code] });
    expect(add.status).toBe(409);
    expect(add.body.error.code).toBe('COURSE_ARCHIVED');
    expect(has(learner.id, other.code)).toBe(false);

    const keep = await request(app).patch(`/api/v1/users/${learner.id}`).set(admin.auth).send({ courseCodes: [kept.code, open.code] });
    expect(keep.status).toBe(200);
    expect(has(learner.id, kept.code) && has(learner.id, open.code)).toBe(true);
  });

  it('cohorts: no new cohort, no new members or invites, and the sponsor picker hides it', async () => {
    const admin = user('role_admin'); const sponsor = user('role_sponsor'); const learner = user('role_student');
    const c = course();
    const made = await request(app).post('/api/v1/admin/cohorts').set(admin.auth).send({ name: 'Before', courseId: c.id, sponsorUserId: sponsor.id });
    expect(made.status).toBe(201);
    const cohortId = made.body.data.id ?? made.body.data.cohortId;
    // A sponsor's request to add a learner, filed before archiving (only administrators add learners).
    expect((await request(app).post(`/api/v1/admin/cohorts/${cohortId}/invite`).set(sponsor.auth).send({ emails: [learner.email] })).status).toBe(200);
    const pending = db.prepare("SELECT id FROM cohort_learner_requests WHERE cohort_id = ? AND status = 'pending'").get(cohortId) as { id: string };
    expect(sponsorCourseOptions(sponsor.id).some((x) => x.id === c.id)).toBe(true);

    await archive(admin.auth, c.id);
    expect(sponsorCourseOptions(sponsor.id).some((x) => x.id === c.id)).toBe(false);
    expect((await request(app).post('/api/v1/admin/cohorts').set(admin.auth).send({ name: 'After', courseId: c.id, sponsorUserId: sponsor.id })).status).toBe(409);
    expect((await request(app).post('/api/v1/admin/cohorts').set(sponsor.auth).send({ name: 'After', courseId: c.id })).status).toBe(409);
    expect((await request(app).post(`/api/v1/admin/cohorts/${cohortId}/members`).set(admin.auth).send({ userIds: [learner.id] })).status).toBe(409);
    for (const who of [admin, sponsor]) {
      expect((await request(app).post(`/api/v1/admin/cohorts/${cohortId}/invite`).set(who.auth).send({ emails: ['x@test.invalid'] })).status).toBe(409);
    }
    // Approving the old request is refused; declining it is still allowed.
    expect((await request(app).post(`/api/v1/admin/cohort-learner-requests/${pending.id}/approve`).set(admin.auth)).status).toBe(409);
    expect(has(learner.id, c.code)).toBe(false);
    expect((await request(app).post(`/api/v1/admin/cohort-learner-requests/${pending.id}/reject`).set(admin.auth)).status).toBe(200);
  });
});

describe('suspended: hidden from the learners who have it too', () => {
  it('drops out of their list and cannot be opened, offline copies stop, and the dashboard note names the newer course', async () => {
    const admin = user('role_admin'); const learner = user('role_student');
    const c = course('Suspended'); const next = course('New');
    give(learner.id, c.code); give(learner.id, next.code);
    db.prepare(`INSERT INTO offline_learning_leases (id, user_id, course_id, course_code, session_hash, content_version, issued_at, expires_at)
      VALUES (?, ?, ?, ?, 'h', 'v1', 1, 2)`).run(uuidv4(), learner.id, c.id, c.code);

    const res = await archive(admin.auth, c.id, { mode: 'suspended', reason: 'Content under review', replacedByCourseId: next.id });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ archived: true, mode: 'suspended', grantedCount: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM offline_learning_leases WHERE course_id = ?').get(c.id)).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'course.suspended' AND target_id = ?").get(c.id)).toEqual({ n: 1 });

    const mine = await request(app).get('/api/v1/courses?access=enrolled').set(learner.auth);
    expect(mine.body.data.courses.some((x: { id: string }) => x.id === c.id)).toBe(false);
    expect(mine.body.data.suspendedCourses).toEqual([{ id: c.id, title: c.title, replacedBy: { id: next.id, title: next.title } }]);
    expect((await request(app).get(`/api/v1/courses/${c.id}`).set(learner.auth)).status).toBe(403);

    // Staff still see it, flagged as suspended; the learner keeps the course code so a restore gives it back.
    const staff = await request(app).get('/api/v1/courses?access=manage').set(admin.auth);
    expect(staff.body.data.courses.find((x: { id: string }) => x.id === c.id)).toMatchObject({ archived: true, suspended: true });
    expect(has(learner.id, c.code)).toBe(true);
    await restore(admin.auth, c.id);
    expect((await request(app).get(`/api/v1/courses/${c.id}`).set(learner.auth)).status).toBe(200);
    expect((await request(app).get('/api/v1/courses?access=enrolled').set(learner.auth)).body.data.suspendedCourses).toEqual([]);
  });

  it('certificates still verify while the course is suspended', async () => {
    const admin = user('role_admin'); const learner = user('role_student');
    const c = course('Certified');
    const credId = uuidv4();
    db.prepare(`INSERT INTO nft_credentials (id, user_id, course_id, wallet_address, tx_hash, soroban_token_id, mint_status, contract_id, network)
      VALUES (?, ?, ?, ?, 'tx-suspend', 98, 'minted', 'CCONTRACT', 'public')`).run(credId, learner.id, c.id, WALLET);
    await archive(admin.auth, c.id, { mode: 'suspended' });
    expect((await request(app).get(`/api/v1/credentials/verify/${credId}`).expect(200)).body.data.credential.courseTitle).toBe(c.title);
  });

  it('an archived course can be switched to suspended and back to archived', async () => {
    const admin = user('role_admin'); const c = course();
    await archive(admin.auth, c.id);
    expect((await archive(admin.auth, c.id, { mode: 'suspended' })).body.data.mode).toBe('suspended');
    expect((await archive(admin.auth, c.id, { mode: 'archived' })).body.data.mode).toBe('archived');
    expect((await archive(admin.auth, c.id, { mode: 'hidden' })).status).toBe(400);
  });
});

describe('moving enrolled learners to the newer course in one step', () => {
  it('gives everyone who has the old course the new one, once, and tells them', async () => {
    const admin = user('role_admin');
    const a = user('role_student'); const b = user('role_student'); const already = user('role_student'); const outsider = user('role_student');
    const old = course('Old'); const next = course('New');
    for (const u of [a, b, already]) give(u.id, old.code);
    give(already.id, next.code);

    const res = await archive(admin.auth, old.id, { replacedByCourseId: next.id, grantReplacement: true, mode: 'suspended' });
    expect(res.status).toBe(200);
    expect(res.body.data.grantedCount).toBe(2);
    expect([a, b, already].every((u) => has(u.id, next.code))).toBe(true);
    expect(has(outsider.id, next.code)).toBe(false);
    // Old access is kept (hidden while suspended), so restoring the old course gives it back.
    expect(has(a.id, old.code)).toBe(true);
    expect(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title = 'New course version'").get(a.id)).toEqual({ n: 1 });
    expect(JSON.parse((db.prepare("SELECT details FROM audit_log WHERE action = 'course.suspended' AND target_id = ?").get(old.id) as { details: string }).details))
      .toMatchObject({ grantedCount: 2, replacedByCourseId: next.id });

    const mine = await request(app).get('/api/v1/courses?access=enrolled').set(a.auth);
    expect(mine.body.data.courses.some((x: { id: string }) => x.id === next.id)).toBe(true);
  });

  it('needs a newer course, and must be true or false', async () => {
    const admin = user('role_admin'); const c = course();
    expect((await archive(admin.auth, c.id, { grantReplacement: true })).status).toBe(400);
    expect((await archive(admin.auth, c.id, { grantReplacement: 'yes', replacedByCourseId: course('New').id })).status).toBe(400);
  });
});

describe('deleting a course with records is refused', () => {
  it('certificates, payments or cohorts block delete; a course with none still deletes and leaves no dangling newer-course link', async () => {
    const admin = user('role_admin'); const learner = user('role_student');
    const certified = course('Certified'); const paid = course('Paid'); const plain = course('Plain'); const old = course('Old');
    db.prepare(`INSERT INTO nft_credentials (id, user_id, course_id, wallet_address, mint_status, contract_id) VALUES (?, ?, ?, ?, 'minted', 'CCONTRACT')`).run(uuidv4(), learner.id, certified.id, WALLET);
    db.prepare(`INSERT INTO payments (id, user_id, course_id, amount_cents, currency, payment_method, status) VALUES (?, ?, ?, 500, 'USD', 'manual', 'confirmed')`).run(uuidv4(), learner.id, paid.id);
    for (const c of [certified, paid]) {
      const res = await request(app).delete(`/api/v1/courses/${c.id}`).set(admin.auth);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('COURSE_HAS_RECORDS');
      expect(db.prepare('SELECT 1 AS ok FROM courses WHERE id = ?').get(c.id)).toEqual({ ok: 1 });
    }
    await archive(admin.auth, old.id, { replacedByCourseId: plain.id });
    expect((await request(app).delete(`/api/v1/courses/${plain.id}`).set(admin.auth)).status).toBe(200);
    expect(db.prepare('SELECT replaced_by_course_id FROM courses WHERE id = ?').get(old.id)).toEqual({ replaced_by_course_id: null });
  });
});

describe('ensureCourseArchiveColumns', () => {
  const schema = readFileSync(path.resolve('database/schema.sql'), 'utf8');
  const block = /,\r?\n\s*-- Course archive [^\n]*\n\s*archived_at [^\n]*\n\s*archived_by [^\n]*\n\s*archive_reason [^\n]*\n\s*replaced_by_course_id [^\n]*\n\s*archive_mode [^\n]*\n/;
  const preUpgrade = schema.replace(block, '\n');

  it('adds the columns to an existing database, keeps every course open, and is idempotent', () => {
    expect(preUpgrade).not.toBe(schema);
    const old = new Database(':memory:');
    old.exec(preUpgrade);
    expect((old.pragma('table_info(courses)') as { name: string }[]).some((c) => c.name === 'archived_at')).toBe(false);
    old.exec("INSERT INTO courses (id, title, course_code, sections) VALUES ('c1', 'Kept', 'KEPT-1', '[]')");
    ensureCourseArchiveColumns(old);
    ensureCourseArchiveColumns(old);
    expect(old.prepare('SELECT id, title, archived_at, archived_by, archive_reason, replaced_by_course_id, archive_mode FROM courses').all())
      .toEqual([{ id: 'c1', title: 'Kept', archived_at: null, archived_by: null, archive_reason: null, replaced_by_course_id: null, archive_mode: null }]);
    expect(() => old.exec("UPDATE courses SET archive_mode = 'gone'")).toThrow(/CHECK/);
    old.close();
  });

  it('is a no-op on the current schema', () => {
    const fresh = new Database(':memory:');
    fresh.exec(schema);
    const before = fresh.prepare("SELECT sql FROM sqlite_master WHERE name = 'courses'").get();
    ensureCourseArchiveColumns(fresh);
    expect(fresh.prepare("SELECT sql FROM sqlite_master WHERE name = 'courses'").get()).toEqual(before);
    fresh.close();
  });
});
