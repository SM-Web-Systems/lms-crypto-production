export const supportTicketTables = [
  'support_tickets', 'support_ticket_messages', 'support_ticket_events', 'support_ticket_ratings',
];

export const supportTicketSchema = `
CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY NOT NULL,
  number INTEGER NOT NULL UNIQUE,
  requester_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  category_id TEXT NOT NULL REFERENCES support_categories(id),
  subcategory TEXT NOT NULL,
  course_id TEXT,
  tenant_id TEXT,
  payment_id TEXT REFERENCES payments(id) ON DELETE SET NULL,
  help_session_id TEXT REFERENCES support_help_sessions(id),
  channel TEXT NOT NULL CHECK (channel IN ('web', 'mobile')),
  subject TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'waiting_on_user', 'resolved', 'closed')),
  priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  queue TEXT NOT NULL CHECK (queue IN ('course', 'system', 'billing')),
  assignee_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  escalation_level INTEGER NOT NULL DEFAULT 1 CHECK (escalation_level BETWEEN 1 AND 3),
  first_response_due TEXT NOT NULL,
  resolve_due TEXT,
  resolution_window_minutes REAL,
  resolution_cycle INTEGER NOT NULL DEFAULT 1 CHECK (resolution_cycle > 0),
  resolution_remaining_ms INTEGER CHECK (resolution_remaining_ms >= 0),
  first_responded_at TEXT,
  resolved_at TEXT,
  context_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (payment_id IS NULL OR queue = 'billing'),
  CHECK (queue <> 'course' OR course_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_requester ON support_tickets(requester_id, number DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_queue ON support_tickets(queue, tenant_id, status, number DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_course ON support_tickets(course_id);
CREATE INDEX IF NOT EXISTS idx_support_tickets_help_session ON support_tickets(help_session_id);
CREATE INDEX IF NOT EXISTS idx_support_tickets_response_due ON support_tickets(first_response_due)
  WHERE first_responded_at IS NULL AND status IN ('open', 'in_progress', 'waiting_on_user');

CREATE TABLE IF NOT EXISTS support_ticket_messages (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  is_internal_note INTEGER NOT NULL CHECK (is_internal_note IN (0, 1)),
  source_queue TEXT NOT NULL CHECK (source_queue IN ('course', 'system', 'billing')),
  source_tenant_id TEXT,
  source_course_id TEXT,
  attachment_name TEXT,
  attachment_data BLOB,
  created_at TEXT NOT NULL,
  CHECK ((attachment_name IS NULL) = (attachment_data IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_support_ticket_messages_ticket ON support_ticket_messages(ticket_id, created_at);

CREATE TABLE IF NOT EXISTS support_ticket_events (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor_side TEXT NOT NULL CHECK (actor_side IN ('requester', 'staff', 'system')),
  type TEXT NOT NULL,
  from_value TEXT,
  to_value TEXT,
  reason TEXT,
  queue TEXT NOT NULL CHECK (queue IN ('course', 'system', 'billing')),
  tenant_id TEXT,
  course_id TEXT,
  escalation_level INTEGER NOT NULL,
  resolution_cycle INTEGER NOT NULL,
  first_response_due TEXT NOT NULL,
  resolve_due TEXT,
  dedupe_key TEXT UNIQUE,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_support_ticket_events_ticket ON support_ticket_events(ticket_id, created_at);
CREATE INDEX IF NOT EXISTS idx_support_ticket_events_type ON support_ticket_events(type, created_at);

CREATE TABLE IF NOT EXISTS support_ticket_ratings (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  requester_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;
