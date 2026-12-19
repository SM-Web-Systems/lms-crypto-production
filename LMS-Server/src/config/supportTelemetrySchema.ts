export const supportTelemetryTables = ['support_help_session_context', 'support_help_vote_times', 'support_help_search_misses'];

export const supportTelemetrySchema = `
CREATE TABLE IF NOT EXISTS support_help_session_context (
  session_id TEXT PRIMARY KEY REFERENCES support_help_sessions(id) ON DELETE CASCADE,
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
  category_id TEXT REFERENCES support_categories(id),
  course_id TEXT,
  tenant_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_support_help_context_scope ON support_help_session_context(tenant_id, course_id, category_id);

CREATE TABLE IF NOT EXISTS support_help_vote_times (
  article_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  voted_at TEXT NOT NULL,
  PRIMARY KEY (article_id, session_id),
  FOREIGN KEY (article_id, session_id) REFERENCES kb_article_votes(article_id, help_session_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS support_help_search_misses (
  day TEXT NOT NULL,
  term TEXT NOT NULL,
  category_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  verified INTEGER NOT NULL CHECK (verified IN (0, 1)),
  total INTEGER NOT NULL CHECK (total > 0),
  PRIMARY KEY (day, term, category_id, course_id, tenant_id, verified)
);
`;
