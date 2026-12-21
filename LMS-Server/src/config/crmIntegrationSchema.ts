export const crmIntegrationTables = ['support_ticket_versions', 'crm_outbox', 'crm_action_nonces', 'crm_action_requests'];

/** CRM integration (shared spec "Support tickets: CRM and LMS", draft 0.3). All additive; nothing here alters support_tickets. */
export const crmIntegrationSchema = `
CREATE TABLE IF NOT EXISTS support_ticket_versions (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0)
);
CREATE TABLE IF NOT EXISTS crm_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('lms-ticket', 'lms-contact')),
  ref_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'rejected', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_crm_outbox_due ON crm_outbox(status, next_attempt_at);
CREATE TABLE IF NOT EXISTS crm_action_nonces (
  nonce TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS crm_action_requests (
  request_id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;
