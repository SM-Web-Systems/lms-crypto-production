export const helpCenterTables = ['support_categories', 'kb_articles', 'support_help_sessions', 'kb_article_votes'];

export const helpCenterSchema = `
CREATE TABLE IF NOT EXISTS support_categories (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  queue TEXT NOT NULL CHECK (queue IN ('course', 'system', 'billing')),
  default_priority TEXT NOT NULL CHECK (default_priority IN ('low', 'normal', 'high', 'urgent')),
  requires_course INTEGER NOT NULL CHECK (requires_course IN (0, 1)),
  subcategories TEXT NOT NULL DEFAULT '[]',
  sla_first_response_min INTEGER NOT NULL CHECK (sla_first_response_min > 0),
  sla_resolve_min INTEGER CHECK (sla_resolve_min > 0),
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS kb_articles (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  body_md TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES support_categories(id),
  keywords TEXT NOT NULL DEFAULT '',
  audience TEXT NOT NULL DEFAULT 'public' CHECK (audience IN ('public', 'staff')),
  published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
  helpful_yes INTEGER NOT NULL DEFAULT 0 CHECK (helpful_yes >= 0),
  helpful_no INTEGER NOT NULL DEFAULT 0 CHECK (helpful_no >= 0),
  views INTEGER NOT NULL DEFAULT 0 CHECK (views >= 0),
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_kb_articles_category ON kb_articles(category_id);

CREATE TABLE IF NOT EXISTS support_help_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  helpful_at TEXT
);

CREATE TABLE IF NOT EXISTS kb_article_votes (
  article_id TEXT NOT NULL REFERENCES kb_articles(id),
  help_session_id TEXT NOT NULL REFERENCES support_help_sessions(id),
  helpful INTEGER NOT NULL CHECK (helpful IN (0, 1)),
  PRIMARY KEY (article_id, help_session_id)
);

CREATE INDEX IF NOT EXISTS idx_kb_article_votes_session ON kb_article_votes(help_session_id);
`;
