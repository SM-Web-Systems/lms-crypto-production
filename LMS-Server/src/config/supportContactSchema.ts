export const supportContactTables = ['support_contact_requests'];

/** Messages from people who cannot sign in, sent through the public /contact page. */
export const supportContactSchema = `
CREATE TABLE IF NOT EXISTS support_contact_requests (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  topic TEXT NOT NULL CHECK (topic IN ('access-login', 'technical-error', 'account-profile', 'billing-payments', 'feedback-other')),
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'handled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  handled_at TEXT,
  handled_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_support_contact_requests_status ON support_contact_requests(status, created_at);
`;
