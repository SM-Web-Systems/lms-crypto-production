import { v4 as uuidv4 } from 'uuid';
import { db } from '../config/database.js';
import { createNotification } from './notificationService.js';
import logger from '../utils/logger.js';

/**
 * Who adds learners to a sponsor cohort (user decision 29 Dec 2026, replacing F7 of 26 Nov): administrators only.
 * A sponsor files a request with the learner's email; an administrator approves it, which adds the learner exactly
 * like the administrator's own add (bulkInviteToCohort), or rejects it. Learner-side cohort invitations
 * (cohort_invitations) are no longer created; pending ones were turned into requests at startup.
 */

const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function adminTierUserIds(): string[] {
  return (db.prepare(`SELECT DISTINCT ur.user_id AS id FROM user_roles ur JOIN roles r ON r.id = ur.role_id
    WHERE r.is_system = 1 AND ((r.id = 'role_admin' AND r.name = 'admin') OR (r.id = 'role_admin2' AND r.name = 'admin-2')
      OR (r.id = 'role_super_admin' AND r.name = 'super-admin'))`).all() as { id: string }[]).map(r => r.id);
}

/**
 * A sponsor asks administrators to add learners to their own cohort. Every valid address counts as sent, so the
 * reply does not show who has an account. Returns null when the cohort is not this sponsor's.
 */
export function sponsorRequestLearners(cohortId: string, sponsorId: string, emails: string[]): { sent: number; invalid: string[] } | null {
  const cohort = db.prepare('SELECT id, name FROM sponsor_cohorts WHERE id = ? AND sponsor_user_id = ?').get(cohortId, sponsorId) as
    { id: string; name: string } | undefined;
  if (!cohort) return null;
  const invalid: string[] = [];
  let sent = 0;
  let created = 0;
  for (const raw of emails.slice(0, 200)) {
    const email = String(raw ?? '').trim().toLowerCase();
    if (!emailRegex.test(email)) { invalid.push(email); continue; }
    sent++;
    const added = db.transaction(() => {
      if (db.prepare(`SELECT 1 FROM cohort_members m JOIN users u ON u.id = m.user_id
        WHERE m.cohort_id = ? AND LOWER(u.email) = ?`).get(cohortId, email)) return false;
      if (db.prepare("SELECT 1 FROM cohort_learner_requests WHERE cohort_id = ? AND email = ? AND status = 'pending'").get(cohortId, email)) return false;
      db.prepare("INSERT INTO cohort_learner_requests (id, cohort_id, email, requested_by, status) VALUES (?, ?, ?, ?, 'pending')")
        .run(uuidv4(), cohortId, email, sponsorId);
      return true;
    }).immediate();
    if (added) created++;
  }
  if (created > 0) {
    for (const adminId of adminTierUserIds()) {
      try {
        createNotification({
          userId: adminId,
          type: 'cohort_learner_request',
          title: 'Cohort learner request',
          body: `A sponsor asked to add ${created === 1 ? 'a learner' : `${created} learners`} to the cohort "${cohort.name}".`,
          link: '/admin/sponsor/cohorts',
        });
      } catch (err) {
        logger.error({ module: 'cohort-request', err }, 'Cohort request notification failed');
      }
    }
  }
  return { sent, invalid };
}

/** The sponsor's own requests for a cohort: the email they typed and its status (nothing about other accounts). */
export function listCohortInvitations(cohortId: string, sponsorId: string) {
  if (!db.prepare('SELECT 1 FROM sponsor_cohorts WHERE id = ? AND sponsor_user_id = ?').get(cohortId, sponsorId)) return null;
  return db.prepare(`SELECT id, status, email, created_at AS createdAt, decided_at AS respondedAt
    FROM cohort_learner_requests WHERE cohort_id = ? ORDER BY created_at DESC LIMIT 200`).all(cohortId);
}

export function cancelCohortInvitation(cohortId: string, sponsorId: string, requestId: string): boolean {
  if (!db.prepare('SELECT 1 FROM sponsor_cohorts WHERE id = ? AND sponsor_user_id = ?').get(cohortId, sponsorId)) return false;
  return db.prepare("UPDATE cohort_learner_requests SET status = 'cancelled', decided_at = datetime('now') WHERE id = ? AND cohort_id = ? AND status = 'pending'")
    .run(requestId, cohortId).changes > 0;
}

export interface CohortLearnerRequest {
  id: string; cohortId: string; cohortName: string; courseTitle: string | null; email: string; learnerName: string | null;
  hasAccount: boolean; requestedBy: string; status: string; createdAt: string; decidedAt: string | null;
}

/** Administrators: requests across all cohorts, pending by default, oldest first so the queue is worked in order. */
export function listCohortLearnerRequests(status: 'pending' | 'all' = 'pending'): CohortLearnerRequest[] {
  const rows = db.prepare(`SELECT r.id, r.cohort_id AS cohortId, sc.name AS cohortName, c.title AS courseTitle, r.email,
      u.name AS learnerName, s.name AS requestedBy, r.status, r.created_at AS createdAt, r.decided_at AS decidedAt
    FROM cohort_learner_requests r
    JOIN sponsor_cohorts sc ON sc.id = r.cohort_id
    LEFT JOIN courses c ON c.id = sc.course_id
    LEFT JOIN users u ON LOWER(u.email) = r.email
    JOIN users s ON s.id = r.requested_by
    ${status === 'pending' ? "WHERE r.status = 'pending' ORDER BY r.created_at ASC" : 'ORDER BY r.created_at DESC'} LIMIT 500`).all() as
    Array<Omit<CohortLearnerRequest, 'hasAccount'>>;
  return rows.map(r => ({ ...r, hasAccount: r.learnerName !== null }));
}

/** Marks a pending request decided. Returns the request when it was pending, else null (already decided or unknown). */
export function decideCohortLearnerRequest(requestId: string, adminId: string, approve: boolean):
  { cohortId: string; email: string; requestedBy: string; cohortName: string } | null {
  return db.transaction(() => {
    const row = db.prepare(`SELECT r.cohort_id AS cohortId, r.email, r.requested_by AS requestedBy, sc.name AS cohortName
      FROM cohort_learner_requests r JOIN sponsor_cohorts sc ON sc.id = r.cohort_id
      WHERE r.id = ? AND r.status = 'pending'`).get(requestId) as
      { cohortId: string; email: string; requestedBy: string; cohortName: string } | undefined;
    if (!row) return null;
    db.prepare("UPDATE cohort_learner_requests SET status = ?, decided_at = datetime('now'), decided_by = ? WHERE id = ?")
      .run(approve ? 'approved' : 'rejected', adminId, requestId);
    return row;
  }).immediate();
}

export function myPendingCohortInvitations(userId: string) {
  return db.prepare(`SELECT i.id, sc.name AS className, 'cohort' AS groupType, s.name AS invitedBy, i.created_at AS createdAt
    FROM cohort_invitations i
    JOIN sponsor_cohorts sc ON sc.id = i.cohort_id
    JOIN users s ON s.id = i.invited_by
    WHERE i.invited_user_id = ? AND i.status = 'pending' ORDER BY i.created_at DESC LIMIT 50`).all(userId) as
    Array<{ id: string; className: string; groupType: 'cohort'; invitedBy: string; createdAt: string }>;
}

/** True when this is my pending cohort invitation and its course is archived (accepting it is refused; declining is fine). */
export function cohortInvitationCourseArchived(userId: string, invitationId: string): boolean {
  return !!db.prepare(`SELECT 1 FROM cohort_invitations i
    JOIN sponsor_cohorts sc ON sc.id = i.cohort_id JOIN courses c ON c.id = sc.course_id
    WHERE i.id = ? AND i.invited_user_id = ? AND i.status = 'pending' AND c.archived_at IS NOT NULL`).get(invitationId, userId);
}

/** Accept or decline my own pending cohort invitation. Accepting enrols me in the cohort's course. */
export function respondToCohortInvitation(userId: string, invitationId: string, accept: boolean): boolean {
  return db.transaction(() => {
    const inv = db.prepare(`SELECT i.cohort_id, c.course_code FROM cohort_invitations i
      JOIN sponsor_cohorts sc ON sc.id = i.cohort_id JOIN courses c ON c.id = sc.course_id
      WHERE i.id = ? AND i.invited_user_id = ? AND i.status = 'pending'`).get(invitationId, userId) as
      { cohort_id: string; course_code: string | null } | undefined;
    if (!inv) return false;
    if (accept) {
      if (inv.course_code) db.prepare('INSERT OR IGNORE INTO user_course_codes (user_id, course_code) VALUES (?, ?)').run(userId, inv.course_code);
      db.prepare("INSERT OR IGNORE INTO cohort_members (cohort_id, user_id, added_at) VALUES (?, ?, datetime('now'))").run(inv.cohort_id, userId);
    }
    db.prepare("UPDATE cohort_invitations SET status = ?, responded_at = datetime('now') WHERE id = ?").run(accept ? 'accepted' : 'declined', invitationId);
    return true;
  }).immediate();
}
