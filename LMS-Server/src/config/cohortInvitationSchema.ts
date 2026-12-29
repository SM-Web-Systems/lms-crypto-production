// Additive only. cohort_invitations (F7, 26 Nov 2026) held sponsor invitations a learner accepted. Since the
// 29 Dec 2026 decision only administrators add learners to a cohort: a sponsor files a request in
// cohort_learner_requests and an administrator approves (which adds the learner) or rejects it.
export const cohortInvitationTables = ['cohort_invitations', 'cohort_learner_requests'];
export const cohortInvitationSchema = `CREATE TABLE IF NOT EXISTS cohort_invitations (
  id TEXT PRIMARY KEY NOT NULL,
  cohort_id TEXT NOT NULL REFERENCES sponsor_cohorts(id) ON DELETE CASCADE,
  invited_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted','declined','cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  responded_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cohort_invitations_user ON cohort_invitations(invited_user_id, status);
CREATE INDEX IF NOT EXISTS idx_cohort_invitations_cohort ON cohort_invitations(cohort_id, status);
CREATE TABLE IF NOT EXISTS cohort_learner_requests (
  id TEXT PRIMARY KEY NOT NULL,
  cohort_id TEXT NOT NULL REFERENCES sponsor_cohorts(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT,
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_cohort_learner_requests_status ON cohort_learner_requests(status, created_at);
CREATE INDEX IF NOT EXISTS idx_cohort_learner_requests_cohort ON cohort_learner_requests(cohort_id, status);`;

/**
 * Sponsor invitations still waiting for the learner when admin-only adding shipped become administrator requests,
 * so no learner joins a cohort without an administrator. Idempotent (ids are derived from the invitation id).
 */
export const pendingCohortInvitationsToRequests = `
INSERT INTO cohort_learner_requests (id, cohort_id, email, requested_by, status, created_at)
  SELECT 'inv-' || i.id, i.cohort_id, LOWER(u.email), i.invited_by, 'pending', i.created_at
  FROM cohort_invitations i JOIN users u ON u.id = i.invited_user_id
  WHERE i.status = 'pending' AND u.email IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM cohort_learner_requests r WHERE r.id = 'inv-' || i.id);
UPDATE cohort_invitations SET status = 'cancelled', responded_at = datetime('now') WHERE status = 'pending';`;
