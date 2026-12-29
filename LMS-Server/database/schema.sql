-- Canonical base schema for SM Web Systems LMS. Runtime additive migrations follow transactionally.
-- New isolated databases only: npm run build; npm run db:init -- --initialize-new
-- Never apply this manually to repair an existing database; preserve DB/WAL/SHM and review first.

-- Users table (auth); description = optional profile bio (Profile API)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'lecturer', 'admin')),
  description TEXT,
  clerk_user_id TEXT,
  walletAddress TEXT UNIQUE,
  ammawallet_issuer TEXT,
  wallet_network TEXT CHECK (wallet_network IN ('mainnet', 'testnet')),
  -- Wallet linking state machine (written only in authController.register):
  --   'none'             — default; wallet not attempted yet, OR transient failure (timeout/5xx/CAPTCHA).
  --                        walletAddress is NULL. No banner shown.
  --   'linked'           — wallet provisioned successfully. walletAddress is set.
  --   'existing_account' — AmmaWallet returned 409 on register; email already on AmmaWallet.
  --                        walletAddress is NULL. Amber banner shown directing user to ammawallet.com.
  -- LMS course access is NEVER conditioned on wallet status.
  wallet_linking_status TEXT DEFAULT 'none' CHECK (wallet_linking_status IN ('none', 'linked', 'existing_account')),
  -- Password reset columns (added via migration for existing DBs)
  password_reset_token TEXT,
  password_reset_expires_at TEXT,
  password_changed_at TEXT,
  authorization_version INTEGER NOT NULL DEFAULT 0,
  reward_balance_legacy_real REAL DEFAULT 0,
  -- Account deletion columns
  deletion_status TEXT DEFAULT NULL CHECK (deletion_status IN ('pending_deletion', 'finalized', 'legal_hold')),
  deletion_requested_at TEXT DEFAULT NULL,
  deletion_finalized_at TEXT DEFAULT NULL,
  deletion_requested_by TEXT DEFAULT NULL,
  legal_hold_reason TEXT DEFAULT NULL,
  legal_hold_placed_at TEXT DEFAULT NULL,
  legal_hold_review_date TEXT DEFAULT NULL,
  -- Account access (admin disable / re-enable; roles are kept while disabled)
  account_status TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active', 'disabled')),
  disabled_at TEXT DEFAULT NULL,
  disabled_by TEXT DEFAULT NULL,
  disabled_reason TEXT DEFAULT NULL,
  disabled_until TEXT DEFAULT NULL,
  disabled_from TEXT DEFAULT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_clerk_user_id ON users(clerk_user_id) WHERE clerk_user_id IS NOT NULL;
-- Partial unique index: only enforces uniqueness when a reset token is set
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_reset_token ON users(password_reset_token) WHERE password_reset_token IS NOT NULL;

-- Students table
CREATE TABLE IF NOT EXISTS students (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  enrollment_number TEXT UNIQUE NOT NULL,
  department TEXT NOT NULL,
  semester INTEGER NOT NULL CHECK (semester >= 1 AND semester <= 8),
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- Submissions table
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  file_path TEXT NOT NULL,
  file_mime_type TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  submitted_at TEXT DEFAULT (datetime('now')),
  reviewed_at TEXT,
  reviewed_by_id TEXT REFERENCES users(id),
  feedback TEXT,
  course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
  week_id TEXT,
  item_id TEXT,
  grade_status TEXT DEFAULT 'direct' CHECK (grade_status IN ('direct', 'pending_approval', 'approved')),
  graded_by TEXT REFERENCES users(id),
  proposed_status TEXT CHECK (proposed_status IN ('approved', 'rejected')),
  ta_feedback TEXT,
  review_note TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- Course documents table (course_ids = JSON array of course IDs for restriction; empty/null = open to all)
CREATE TABLE IF NOT EXISTS course_documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  file_path TEXT NOT NULL,
  file_mime_type TEXT,
  course_ids TEXT,
  week_id TEXT,
  uploaded_by_id TEXT NOT NULL REFERENCES users(id),
  uploaded_at TEXT DEFAULT (datetime('now')),
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_students_department ON students(department);
CREATE INDEX IF NOT EXISTS idx_students_semester ON students(semester);
CREATE INDEX IF NOT EXISTS idx_submissions_student_id ON submissions(student_id);
CREATE INDEX IF NOT EXISTS idx_submissions_status ON submissions(status);
CREATE INDEX IF NOT EXISTS idx_submissions_course ON submissions(course_id);
CREATE INDEX IF NOT EXISTS idx_submissions_course_week ON submissions(course_id, week_id);
CREATE INDEX IF NOT EXISTS idx_documents_category ON course_documents(category);
CREATE INDEX IF NOT EXISTS idx_documents_uploaded_at ON course_documents(uploaded_at);
CREATE INDEX IF NOT EXISTS idx_documents_uploaded_by ON course_documents(uploaded_by_id);

-- Forum tables
CREATE TABLE IF NOT EXISTS forum_topics (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id TEXT NULL REFERENCES courses(id) ON DELETE SET NULL,
  is_deleted INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT DEFAULT NULL,
  deleted_by TEXT DEFAULT NULL,
  deletion_type TEXT DEFAULT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS forum_posts (
  id TEXT PRIMARY KEY,
  topic_id TEXT NOT NULL REFERENCES forum_topics(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_deleted INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT DEFAULT NULL,
  deleted_by TEXT DEFAULT NULL,
  deletion_type TEXT DEFAULT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_forum_topics_author ON forum_topics(author_id);
CREATE INDEX IF NOT EXISTS idx_forum_topics_course_id ON forum_topics(course_id);
CREATE INDEX IF NOT EXISTS idx_forum_topics_deleted ON forum_topics(is_deleted);
CREATE INDEX IF NOT EXISTS idx_forum_posts_topic ON forum_posts(topic_id);
CREATE INDEX IF NOT EXISTS idx_forum_posts_author ON forum_posts(author_id);
CREATE INDEX IF NOT EXISTS idx_forum_posts_deleted ON forum_posts(is_deleted);

-- Phase 20 C1: Multi-Tenant Architecture
CREATE TABLE IF NOT EXISTS tenants (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  slug       TEXT UNIQUE NOT NULL,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tenants_slug ON tenants(slug);
CREATE INDEX IF NOT EXISTS idx_tenants_status ON tenants(status);

CREATE TABLE IF NOT EXISTS tenant_users (
  tenant_id   TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_role TEXT NOT NULL DEFAULT 'member' CHECK (tenant_role IN ('admin', 'lecturer', 'member')),
  joined_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_tenant_users_user ON tenant_users(user_id);
CREATE INDEX IF NOT EXISTS idx_tenant_users_tenant ON tenant_users(tenant_id);

-- Courses table (Course API: title, description, sections, course_code for access)
CREATE TABLE IF NOT EXISTS courses (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  course_code TEXT UNIQUE NOT NULL,
  sections TEXT NOT NULL DEFAULT '[]',
  sponsor_label TEXT,
  tenant_id TEXT REFERENCES tenants(id) ON DELETE SET NULL,
  approval_status TEXT DEFAULT 'published',
  -- Course archive (suspended or replaced by a newer version; nothing is deleted)
  archived_at TEXT DEFAULT NULL,
  archived_by TEXT DEFAULT NULL,
  archive_reason TEXT DEFAULT NULL,
  replaced_by_course_id TEXT DEFAULT NULL,
  archive_mode TEXT DEFAULT NULL CHECK (archive_mode IS NULL OR archive_mode IN ('archived', 'suspended'))
);
CREATE INDEX IF NOT EXISTS idx_courses_course_code ON courses(course_code);
CREATE INDEX IF NOT EXISTS idx_courses_tenant ON courses(tenant_id);

-- User course codes (which courses a user can access; replaces enrollment for access control)
CREATE TABLE IF NOT EXISTS user_course_codes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_code TEXT NOT NULL,
  PRIMARY KEY (user_id, course_code)
);
CREATE INDEX IF NOT EXISTS idx_user_course_codes_user ON user_course_codes(user_id);
CREATE INDEX IF NOT EXISTS idx_user_course_codes_code ON user_course_codes(course_code);

-- Course access an admin gave a student who has no LMS account yet; moved to user_course_codes when the account is made.
CREATE TABLE IF NOT EXISTS pending_course_codes (
  email TEXT NOT NULL COLLATE NOCASE,
  course_code TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (email, course_code)
);

-- Course enrollments (legacy/roster; kept for compatibility; members can be derived from user_course_codes)
CREATE TABLE IF NOT EXISTS course_enrollments (
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (course_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_course_enrollments_user ON course_enrollments(user_id);
CREATE INDEX IF NOT EXISTS idx_course_enrollments_course ON course_enrollments(course_id);

-- Messages API: 1:1 conversations (user1_id < user2_id for stable ordering)
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user1_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user2_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS conversation_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  is_deleted INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT DEFAULT NULL,
  deleted_by TEXT DEFAULT NULL,
  deletion_type TEXT DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_conversations_user1 ON conversations(user1_id);
CREATE INDEX IF NOT EXISTS idx_conversations_user2 ON conversations(user2_id);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON conversation_messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_messages_deleted ON conversation_messages(is_deleted);

-- Quizzes (admin-managed; completions per user)
CREATE TABLE IF NOT EXISTS quizzes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  information TEXT,
  course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
  passing_score INTEGER NOT NULL DEFAULT 70,
  questions TEXT NOT NULL DEFAULT '[]',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS quiz_completions (
  id TEXT PRIMARY KEY,
  quiz_id TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  score INTEGER NOT NULL,
  total INTEGER NOT NULL,
  passed INTEGER NOT NULL,
  answers TEXT NOT NULL DEFAULT '{}',
  payment_status TEXT DEFAULT 'none',
  completed_at TEXT DEFAULT (datetime('now')),
  UNIQUE (quiz_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_quizzes_course ON quizzes(course_id);
CREATE INDEX IF NOT EXISTS idx_quiz_completions_user ON quiz_completions(user_id);
CREATE INDEX IF NOT EXISTS idx_quiz_completions_quiz ON quiz_completions(quiz_id);

-- NFT credential mints (Soroban SEP-50; one credential row per user per quiz OR per course)
-- quiz_id is nullable: quiz-level mints set it; course-level mints leave it NULL
CREATE TABLE IF NOT EXISTS nft_credentials (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quiz_id TEXT REFERENCES quizzes(id) ON DELETE CASCADE,
  wallet_address TEXT NOT NULL,
  mint_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (mint_status IN ('pending', 'minted', 'failed')),
  tx_hash TEXT,
  error TEXT,
  contract_id TEXT NOT NULL,
  network TEXT NOT NULL DEFAULT 'public',
  course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
  application_id TEXT REFERENCES course_nft_applications(id) ON DELETE SET NULL,
  is_superseded INTEGER NOT NULL DEFAULT 0,
  soroban_token_id INTEGER,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE (user_id, quiz_id)
);
CREATE INDEX IF NOT EXISTS idx_nft_credentials_user ON nft_credentials(user_id);
CREATE INDEX IF NOT EXISTS idx_nft_credentials_status ON nft_credentials(mint_status);
CREATE INDEX IF NOT EXISTS idx_nft_credentials_course ON nft_credentials(course_id);

-- Phase A: course_lecturers — maps lecturers to courses
CREATE TABLE IF NOT EXISTS course_lecturers (
  course_id   TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
  assigned_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (course_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_course_lecturers_user   ON course_lecturers(user_id);
CREATE INDEX IF NOT EXISTS idx_course_lecturers_course ON course_lecturers(course_id);

-- Phase A: lesson_completions — per-user per-item completion tracking
CREATE TABLE IF NOT EXISTS lesson_completions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id    TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  item_id      TEXT NOT NULL,
  section_id   TEXT NOT NULL,
  completed_at TEXT DEFAULT (datetime('now')),
  marked_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  progress_pct    INTEGER,
  last_position_s INTEGER,
  UNIQUE (user_id, course_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_lesson_completions_user_course ON lesson_completions(user_id, course_id);

-- Phase A: course_completion_requirements — per-course NFT eligibility rules
CREATE TABLE IF NOT EXISTS course_completion_requirements (
  id                  TEXT PRIMARY KEY,
  course_id           TEXT NOT NULL UNIQUE REFERENCES courses(id) ON DELETE CASCADE,
  require_all_lessons INTEGER NOT NULL DEFAULT 0,
  lesson_threshold    INTEGER NOT NULL DEFAULT 0,
  required_quiz_ids   TEXT NOT NULL DEFAULT '[]',
  min_quiz_score      INTEGER NOT NULL DEFAULT 70,
  require_submissions INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Phase A: course_nft_applications — student applies; lecturer recommends; admin approves/mints
CREATE TABLE IF NOT EXISTS course_nft_applications (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id          TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  wallet_address     TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'approved', 'rejected', 'minted')),
  applied_at         TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_at        TEXT,
  reviewed_by        TEXT REFERENCES users(id) ON DELETE SET NULL,
  review_notes       TEXT,
  lecturer_rec       TEXT CHECK (lecturer_rec IN ('approved', 'not_ready') OR lecturer_rec IS NULL),
  lecturer_rec_notes TEXT,
  lecturer_rec_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  lecturer_rec_at    TEXT,
  tx_hash            TEXT,
  credential_id      TEXT REFERENCES nft_credentials(id) ON DELETE SET NULL,
  payment_id         TEXT,
  selected_tier      TEXT NOT NULL DEFAULT 'paid'
);
CREATE INDEX IF NOT EXISTS idx_nft_apps_user_course ON course_nft_applications(user_id, course_id);
CREATE INDEX IF NOT EXISTS idx_nft_apps_status      ON course_nft_applications(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_nft_apps_active
  ON course_nft_applications(user_id, course_id)
  WHERE status NOT IN ('rejected', 'minted');

-- Audit log for admin mutations (LMS-ADM-001/006)
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  target_id TEXT,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_log_actor ON audit_log(actor_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at);

-- Phase 7 C2: In-app notifications
CREATE TABLE IF NOT EXISTS notifications (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  read       INTEGER NOT NULL DEFAULT 0,
  link       TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_read
  ON notifications(user_id, read);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications(user_id, created_at);

-- Phase 11 C1a: Certificate pricing + payments
CREATE TABLE IF NOT EXISTS course_pricing (
  id          TEXT PRIMARY KEY,
  course_id   TEXT NOT NULL UNIQUE REFERENCES courses(id) ON DELETE CASCADE,
  price_cents INTEGER NOT NULL DEFAULT 0,
  currency    TEXT NOT NULL DEFAULT 'USD',
  is_active   INTEGER NOT NULL DEFAULT 1,
  tiers_enabled TEXT NOT NULL DEFAULT 'both',
  stellar_price_xlm  REAL,
  stellar_price_usdc REAL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_course_pricing_course_id ON course_pricing(course_id);

CREATE TABLE IF NOT EXISTS payments (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id       TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  application_id  TEXT REFERENCES course_nft_applications(id) ON DELETE SET NULL,
  amount_cents    INTEGER NOT NULL,
  currency        TEXT NOT NULL DEFAULT 'USD',
  payment_method  TEXT NOT NULL DEFAULT 'manual',
  status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'confirmed', 'waived', 'failed', 'refunded')),
  confirmed_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  confirmed_at    TEXT,
  notes           TEXT,
  paystack_reference  TEXT,
  paystack_access_code TEXT,
  stellar_tx_hash TEXT,
  stellar_memo    TEXT,
  stellar_expected_amount REAL,
  decline_reason  TEXT,
  declined_by     TEXT,
  declined_at     TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_payments_user_id ON payments(user_id);
CREATE INDEX IF NOT EXISTS idx_payments_course_id ON payments(course_id);
CREATE INDEX IF NOT EXISTS idx_payments_application_id ON payments(application_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);

CREATE TABLE IF NOT EXISTS paystack_checkout_links (
  payment_id TEXT PRIMARY KEY NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  authorization_url TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS paystack_refund_requests (
  payment_id TEXT PRIMARY KEY NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  refund_reference TEXT NOT NULL UNIQUE,
  submitted INTEGER NOT NULL DEFAULT 0 CHECK (submitted IN (0, 1))
);

-- Phase F4: disputes — payment dispute / refund workflow
CREATE TABLE IF NOT EXISTS disputes (
  id              TEXT PRIMARY KEY,
  payment_id      TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'under_review', 'resolved', 'rejected')),
  reason          TEXT NOT NULL,
  resolution_note TEXT,
  created_by      TEXT NOT NULL REFERENCES users(id),
  resolved_by     TEXT REFERENCES users(id),
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_disputes_payment ON disputes(payment_id);
CREATE INDEX IF NOT EXISTS idx_disputes_status ON disputes(status);

-- Phase 11 C2: certificate_badges — free-tier SVG badge storage
CREATE TABLE IF NOT EXISTS certificate_badges (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id      TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  application_id TEXT NOT NULL REFERENCES course_nft_applications(id) ON DELETE CASCADE,
  badge_svg      TEXT NOT NULL,
  badge_hash     TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, course_id)
);
CREATE INDEX IF NOT EXISTS idx_certificate_badges_application_id
  ON certificate_badges(application_id);

-- Phase 11 C3: sponsor_cohorts — named student groups per course
CREATE TABLE IF NOT EXISTS sponsor_cohorts (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  sponsor_user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id        TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  selected_tier    TEXT NOT NULL DEFAULT 'free' CHECK (selected_tier IN ('free', 'paid')),
  payment_id       TEXT REFERENCES payments(id) ON DELETE SET NULL,
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'completed')),
  start_date       TEXT DEFAULT NULL,
  end_date         TEXT DEFAULT NULL,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sponsor_cohorts_course ON sponsor_cohorts(course_id);
CREATE INDEX IF NOT EXISTS idx_sponsor_cohorts_sponsor ON sponsor_cohorts(sponsor_user_id);

-- Phase 11 C3: cohort_members — membership link table
CREATE TABLE IF NOT EXISTS cohort_members (
  cohort_id       TEXT NOT NULL REFERENCES sponsor_cohorts(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id  TEXT REFERENCES course_nft_applications(id) ON DELETE SET NULL,
  added_at        TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (cohort_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_cohort_members_user ON cohort_members(user_id);

-- Phase 22 C2: cohort status transition audit log
CREATE TABLE IF NOT EXISTS cohort_status_log (
  id           TEXT PRIMARY KEY,
  cohort_id    TEXT NOT NULL REFERENCES sponsor_cohorts(id) ON DELETE CASCADE,
  from_status  TEXT NOT NULL,
  to_status    TEXT NOT NULL,
  triggered_by TEXT NOT NULL,
  reason       TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cohort_status_log_cohort ON cohort_status_log(cohort_id);

-- Phase 12B: Capability-based RBAC
CREATE TABLE IF NOT EXISTS roles (
  id         TEXT PRIMARY KEY,
  name       TEXT UNIQUE NOT NULL,
  label      TEXT NOT NULL,
  description TEXT,
  is_system  INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS permissions (
  id         TEXT PRIMARY KEY,
  name       TEXT UNIQUE NOT NULL,
  category   TEXT NOT NULL,
  label      TEXT NOT NULL,
  description TEXT,
  is_system  INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id       TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS user_roles (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id    TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  granted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, role_id)
);

CREATE INDEX IF NOT EXISTS idx_user_roles_user ON user_roles(user_id);
CREATE INDEX IF NOT EXISTS idx_user_roles_role ON user_roles(role_id);
CREATE INDEX IF NOT EXISTS idx_role_permissions_role ON role_permissions(role_id);
CREATE INDEX IF NOT EXISTS idx_permissions_category ON permissions(category);
CREATE INDEX IF NOT EXISTS idx_permissions_name ON permissions(name);

-- RBAC-only schema marker and backwards-startup fence; no legacy mapping.
CREATE TABLE IF NOT EXISTS authorization_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now')),
  source_snapshot_sha256 TEXT,
  source_grants_sha256 TEXT,
  review_reference TEXT NOT NULL
);
INSERT OR IGNORE INTO authorization_migrations(id,review_reference) VALUES('rbac-only-v1','new-database');

-- Non-grant rollback fence: older AUTH-13 backends reject the changed canonical
-- trigger and roll their startup transaction back. Initial grants are explicit.
CREATE TRIGGER IF NOT EXISTS trg_auto_assign_user_role
AFTER INSERT ON users
FOR EACH ROW
BEGIN
  SELECT 1;
END;

-- Phase 12 C1: Paystack webhook audit trail
CREATE TABLE IF NOT EXISTS webhook_events (
  id            TEXT PRIMARY KEY,
  event_id      TEXT NOT NULL UNIQUE,
  event_type    TEXT NOT NULL,
  provider      TEXT NOT NULL DEFAULT 'paystack',
  processed_at  TEXT NOT NULL DEFAULT (datetime('now')),
  payload       TEXT
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_event_id ON webhook_events(event_id);

-- Phase 22 C3: Email templates
CREATE TABLE IF NOT EXISTS email_templates (
  id         TEXT PRIMARY KEY,
  slug       TEXT NOT NULL UNIQUE,
  category   TEXT NOT NULL CHECK (category IN ('enrollment','auth','invitation','payment','cohort','certificate','admin')),
  name       TEXT NOT NULL,
  subject    TEXT NOT NULL,
  body_html  TEXT NOT NULL,
  variables  TEXT NOT NULL DEFAULT '[]',
  version    INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_email_templates_slug ON email_templates(slug);
CREATE INDEX IF NOT EXISTS idx_email_templates_category ON email_templates(category);

-- Phase 23 C3: Notification preferences (per-type opt-out)
CREATE TABLE IF NOT EXISTS notification_preferences (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  enabled    INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, type)
);
CREATE INDEX IF NOT EXISTS idx_notification_preferences_user
  ON notification_preferences(user_id);

-- Phase 23 C1: Readiness probe write-path test table
CREATE TABLE IF NOT EXISTS health_check_pings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL
);

-- Phase A: Tenant settings (super-student threshold)
CREATE TABLE IF NOT EXISTS tenant_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  super_student_threshold INTEGER NOT NULL DEFAULT 3,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Phase A: User links (parent/teacher/employer → student relationships)
CREATE TABLE IF NOT EXISTS user_links (
  id TEXT PRIMARY KEY,
  parent_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  child_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  link_type TEXT NOT NULL CHECK (link_type IN ('parent', 'teacher', 'employer', 'sponsor')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(parent_user_id, child_user_id, link_type)
);
CREATE INDEX IF NOT EXISTS idx_user_links_parent ON user_links(parent_user_id);
CREATE INDEX IF NOT EXISTS idx_user_links_child ON user_links(child_user_id);

-- Phase A: User groups (family/class/team)
CREATE TABLE IF NOT EXISTS user_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  group_type TEXT NOT NULL CHECK (group_type IN ('family', 'class', 'team')),
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_group_members (
  group_id TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS github_course_connections (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  github_id INTEGER NOT NULL UNIQUE,
  github_login TEXT NOT NULL,
  generation TEXT NOT NULL,
  sealed_tokens TEXT NOT NULL,
  access_expires_at INTEGER NOT NULL,
  refresh_expires_at INTEGER NOT NULL,
  refresh_claim TEXT,
  refresh_claim_expires_at INTEGER
);

CREATE TABLE IF NOT EXISTS github_course_oauth_attempts (
  state_hash TEXT PRIMARY KEY,
  browser_hash TEXT NOT NULL,
  verifier TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('link', 'login')),
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT,
  expires_at INTEGER NOT NULL,
  claimed INTEGER NOT NULL DEFAULT 0 CHECK (claimed IN (0, 1)),
  CHECK ((purpose = 'login' AND user_id IS NULL AND session_hash IS NULL)
    OR (purpose = 'link' AND user_id IS NOT NULL AND session_hash IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_github_course_oauth_expiry ON github_course_oauth_attempts(expires_at);

CREATE TABLE IF NOT EXISTS github_course_imports (
  course_id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id TEXT,
  source_repository_id INTEGER NOT NULL,
  backup_org TEXT NOT NULL,
  backup_marker TEXT NOT NULL,
  backup_repository_id INTEGER,
  applied_source_sha TEXT,
  applied_course_hash TEXT,
  UNIQUE (creator_id, source_repository_id)
);

CREATE TABLE IF NOT EXISTS github_course_import_jobs (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES github_course_imports(course_id) ON DELETE CASCADE,
  source_sha TEXT NOT NULL,
  source_owner TEXT NOT NULL,
  source_name TEXT NOT NULL,
  connection_generation TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  attempt INTEGER NOT NULL DEFAULT 0,
  ready_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_expires_at INTEGER,
  message TEXT,
  backup_commit_sha TEXT,
  UNIQUE (course_id, source_sha)
);
CREATE INDEX IF NOT EXISTS idx_github_course_jobs_ready ON github_course_import_jobs(status, ready_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_github_course_jobs_active
  ON github_course_import_jobs(course_id) WHERE status IN ('queued', 'running');

-- Phase A: Login history
CREATE TABLE IF NOT EXISTS login_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  login_at TEXT NOT NULL DEFAULT (datetime('now')),
  ip_address TEXT,
  user_agent TEXT,
  auth_method TEXT CHECK (auth_method IN ('local', 'ammawallet', 'sso'))
);
CREATE INDEX IF NOT EXISTS idx_login_history_user ON login_history(user_id);

-- Phase A: Course approval workflow
CREATE TABLE IF NOT EXISTS course_approval_workflow (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  submitted_by TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected')),
  reviewed_by TEXT REFERENCES users(id),
  review_note TEXT,
  submitted_at TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Phase D: TA assignments
CREATE TABLE IF NOT EXISTS course_tas (
  course_id   TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_by TEXT NOT NULL REFERENCES users(id),
  assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (course_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_course_tas_user ON course_tas(user_id);

-- Phase D: TA material staging
CREATE TABLE IF NOT EXISTS course_material_submissions (
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  submitter_id  TEXT NOT NULL REFERENCES users(id),
  section_id    TEXT NOT NULL,
  item_title    TEXT NOT NULL,
  item_type     TEXT NOT NULL DEFAULT 'text' CHECK (item_type IN ('text', 'video', 'audio', 'document', 'quiz', 'assignment', 'download')),
  content       TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by   TEXT REFERENCES users(id),
  review_note   TEXT,
  reviewed_at   TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Reward System (R2): accounts, rewards, allocations, transactions, eligibility, outbox
CREATE TABLE IF NOT EXISTS reward_accounts (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  account_type      TEXT NOT NULL CHECK (account_type IN ('funder', 'recipient', 'platform')),
  available_stroops INTEGER NOT NULL DEFAULT 0 CHECK (available_stroops >= 0),
  reserved_stroops  INTEGER NOT NULL DEFAULT 0 CHECK (reserved_stroops >= 0),
  currency_code     TEXT NOT NULL DEFAULT 'XLM' CHECK (currency_code IN ('XLM')),
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, account_type, currency_code)
);
CREATE INDEX IF NOT EXISTS idx_reward_accounts_user ON reward_accounts(user_id);

CREATE TABLE IF NOT EXISTS rewards (
  id                    TEXT PRIMARY KEY,
  creator_user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  scope_type            TEXT NOT NULL CHECK (scope_type IN (
    'sponsor_cohort', 'employer_team', 'parent_child', 'parent_family', 'teacher_class'
  )),
  scope_id              TEXT NOT NULL,
  reward_type           TEXT NOT NULL CHECK (reward_type IN (
    'individual', 'milestone', 'course_completion', 'grade', 'custom'
  )),
  amount_mode           TEXT NOT NULL DEFAULT 'per_recipient' CHECK (amount_mode IN ('per_recipient')),
  amount_stroops        INTEGER NOT NULL CHECK (amount_stroops > 0),
  max_recipients        INTEGER CHECK (max_recipients IS NULL OR max_recipients > 0),
  currency_code         TEXT NOT NULL DEFAULT 'XLM' CHECK (currency_code IN ('XLM')),
  description           TEXT,
  auto_release          INTEGER NOT NULL DEFAULT 0 CHECK (auto_release IN (0, 1)),
  eligibility_config    TEXT,
  status                TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft', 'pending_funding', 'funded', 'active',
    'eligible_pending_approval', 'approved', 'eligible_auto_release',
    'partially_released', 'released',
    'cancelled', 'expired',
    'partially_refunded', 'refunded'
  )),
  idempotency_key       TEXT NOT NULL UNIQUE,
  expires_at            TEXT,
  funded_at             TEXT,
  activated_at          TEXT,
  eligible_at           TEXT,
  approved_at           TEXT,
  released_at           TEXT,
  cancelled_at          TEXT,
  refunded_at           TEXT,
  decline_reason        TEXT,
  declined_by_user_id   TEXT,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rewards_creator ON rewards(creator_user_id);
CREATE INDEX IF NOT EXISTS idx_rewards_scope ON rewards(scope_type, scope_id);
CREATE INDEX IF NOT EXISTS idx_rewards_status ON rewards(status);

CREATE TABLE IF NOT EXISTS reward_audience_snapshots (
  id              TEXT PRIMARY KEY,
  reward_id       TEXT NOT NULL REFERENCES rewards(id) ON DELETE RESTRICT,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  snapshot_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(reward_id, student_user_id)
);
CREATE INDEX IF NOT EXISTS idx_reward_audience_reward ON reward_audience_snapshots(reward_id);

CREATE TABLE IF NOT EXISTS reward_allocations (
  id                TEXT PRIMARY KEY,
  reward_id         TEXT NOT NULL REFERENCES rewards(id) ON DELETE RESTRICT,
  student_user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount_stroops    INTEGER NOT NULL CHECK (amount_stroops > 0),
  currency_code     TEXT NOT NULL DEFAULT 'XLM' CHECK (currency_code IN ('XLM')),
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'eligible', 'released', 'cancelled', 'refunded'
  )),
  idempotency_key   TEXT NOT NULL UNIQUE,
  eligible_at       TEXT,
  released_at       TEXT,
  cancelled_at      TEXT,
  refunded_at       TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(reward_id, student_user_id)
);
CREATE INDEX IF NOT EXISTS idx_reward_allocations_reward ON reward_allocations(reward_id);
CREATE INDEX IF NOT EXISTS idx_reward_allocations_student ON reward_allocations(student_user_id);

CREATE TABLE IF NOT EXISTS reward_transactions (
  id                       TEXT PRIMARY KEY,
  reward_id                TEXT REFERENCES rewards(id) ON DELETE RESTRICT,
  allocation_id            TEXT REFERENCES reward_allocations(id) ON DELETE RESTRICT,
  source_account_type      TEXT NOT NULL CHECK (source_account_type IN ('external', 'platform', 'funder', 'recipient')),
  source_bucket            TEXT CHECK (source_bucket IN ('available', 'reserved')),
  source_user_id           TEXT REFERENCES users(id) ON DELETE RESTRICT,
  destination_account_type TEXT NOT NULL CHECK (destination_account_type IN ('funder', 'recipient', 'platform')),
  destination_bucket       TEXT NOT NULL CHECK (destination_bucket IN ('available', 'reserved')),
  destination_user_id      TEXT REFERENCES users(id) ON DELETE RESTRICT,
  actor_type               TEXT NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user', 'system')),
  actor_user_id            TEXT REFERENCES users(id) ON DELETE RESTRICT,
  transaction_type         TEXT NOT NULL CHECK (transaction_type IN ('fund', 'reserve', 'release', 'cancel', 'refund', 'expire', 'release_unused')),
  amount_stroops           INTEGER NOT NULL CHECK (amount_stroops > 0),
  currency_code            TEXT NOT NULL DEFAULT 'XLM' CHECK (currency_code IN ('XLM')),
  previous_state           TEXT NOT NULL,
  new_state                TEXT NOT NULL,
  funding_source_type      TEXT CHECK (funding_source_type IN ('platform_credit', 'admin_grant', 'stellar', 'paystack')),
  funding_reference        TEXT,
  source_event_id          TEXT,
  idempotency_key          TEXT NOT NULL UNIQUE,
  reason                   TEXT,
  metadata                 TEXT,
  created_at               TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((actor_type = 'system' AND actor_user_id IS NULL) OR (actor_type = 'user' AND actor_user_id IS NOT NULL)),
  CHECK ((transaction_type = 'fund' AND funding_source_type IS NOT NULL) OR (transaction_type != 'fund')),
  CHECK ((transaction_type IN ('release', 'refund') AND allocation_id IS NOT NULL AND destination_user_id IS NOT NULL) OR (transaction_type NOT IN ('release', 'refund'))),
  CHECK ((transaction_type IN ('reserve', 'cancel', 'expire', 'release_unused') AND source_user_id IS NOT NULL) OR (transaction_type NOT IN ('reserve', 'cancel', 'expire', 'release_unused'))),
  CHECK ((transaction_type = 'fund' AND destination_user_id IS NOT NULL AND destination_account_type = 'funder') OR (transaction_type != 'fund'))
);
CREATE INDEX IF NOT EXISTS idx_reward_txn_reward ON reward_transactions(reward_id);
CREATE INDEX IF NOT EXISTS idx_reward_txn_allocation ON reward_transactions(allocation_id);
CREATE INDEX IF NOT EXISTS idx_reward_txn_idem ON reward_transactions(idempotency_key);
-- W01-R3: Atomic reference consumption — one non-NULL funding_reference per fund transaction
CREATE UNIQUE INDEX IF NOT EXISTS idx_reward_txn_fund_ref_unique
  ON reward_transactions(funding_reference)
  WHERE funding_reference IS NOT NULL AND transaction_type = 'fund';

CREATE TABLE IF NOT EXISTS reward_eligibility_events (
  id              TEXT PRIMARY KEY,
  reward_id       TEXT NOT NULL REFERENCES rewards(id) ON DELETE RESTRICT,
  allocation_id   TEXT REFERENCES reward_allocations(id) ON DELETE RESTRICT,
  event_type      TEXT NOT NULL CHECK (event_type IN ('course_completion', 'quiz_pass', 'milestone', 'grade_approved', 'custom')),
  event_source_id TEXT NOT NULL,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  evaluated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  result          TEXT NOT NULL CHECK (result IN ('eligible', 'ineligible', 'already_processed')),
  idempotency_key TEXT NOT NULL UNIQUE,
  UNIQUE(reward_id, event_type, event_source_id, student_user_id)
);
CREATE INDEX IF NOT EXISTS idx_reward_elig_reward ON reward_eligibility_events(reward_id);

CREATE TABLE IF NOT EXISTS reward_event_outbox (
  id              TEXT PRIMARY KEY,
  event_type      TEXT NOT NULL CHECK (event_type IN ('course_completion', 'quiz_pass', 'milestone', 'grade_approved', 'custom')),
  event_source_id TEXT NOT NULL,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  event_data      TEXT,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  attempt_count   INTEGER NOT NULL DEFAULT 0,
  last_attempt_at TEXT,
  completed_at    TEXT,
  error_message   TEXT,
  next_attempt_at TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(event_type, event_source_id, student_user_id)
);
CREATE INDEX IF NOT EXISTS idx_reward_outbox_status ON reward_event_outbox(status);

CREATE TABLE IF NOT EXISTS reward_refund_attempts (
  id                       TEXT PRIMARY KEY,
  reward_id                TEXT NOT NULL REFERENCES rewards(id) ON DELETE RESTRICT,
  allocation_id            TEXT NOT NULL REFERENCES reward_allocations(id) ON DELETE RESTRICT,
  attempted_by_user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  attempted_amount_stroops INTEGER NOT NULL CHECK (attempted_amount_stroops > 0),
  currency_code            TEXT NOT NULL DEFAULT 'XLM' CHECK (currency_code IN ('XLM')),
  recipient_available_stroops INTEGER NOT NULL,
  status                   TEXT NOT NULL DEFAULT 'blocked' CHECK (status IN ('blocked', 'resolved')),
  resolution               TEXT CHECK (resolution IN ('retried_success', 'waived', 'escalated')),
  resolved_at              TEXT,
  resolved_by_user_id      TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at               TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_refund_attempts_reward ON reward_refund_attempts(reward_id);
CREATE INDEX IF NOT EXISTS idx_refund_attempts_status ON reward_refund_attempts(status);

CREATE TABLE IF NOT EXISTS scheduler_locks (
  lock_name    TEXT PRIMARY KEY,
  holder_id    TEXT NOT NULL,
  acquired_at  TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scheduler_tick_log (
  id               TEXT PRIMARY KEY,
  started_at       TEXT NOT NULL,
  completed_at     TEXT,
  duration_ms      INTEGER,
  result           TEXT NOT NULL CHECK (result IN ('success', 'partial', 'error', 'skipped')),
  outbox_processed INTEGER DEFAULT 0,
  outbox_failed    INTEGER DEFAULT 0,
  expiry_processed INTEGER DEFAULT 0,
  expiry_failed    INTEGER DEFAULT 0,
  error_message    TEXT
);

CREATE TABLE IF NOT EXISTS reward_refund_audit_log (
  id              TEXT PRIMARY KEY,
  attempt_id      TEXT NOT NULL REFERENCES reward_refund_attempts(id) ON DELETE RESTRICT,
  reward_id       TEXT NOT NULL,
  allocation_id   TEXT NOT NULL,
  actor_user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  action          TEXT NOT NULL CHECK (action IN ('retry', 'waive', 'escalate')),
  resolution_type TEXT CHECK (resolution_type IN ('retried_success', 'waived', 'escalated')),
  amount_stroops  INTEGER NOT NULL,
  reason          TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_refund_audit_attempt ON reward_refund_audit_log(attempt_id);

-- Phase A: Perks marketplace
CREATE TABLE IF NOT EXISTS perks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  image_url TEXT,
  expires_at TEXT,
  max_claims INTEGER,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS perk_claims (
  id TEXT PRIMARY KEY,
  perk_id TEXT NOT NULL REFERENCES perks(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claimed_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(perk_id, user_id)
);

-- Phase E: System config
CREATE TABLE IF NOT EXISTS system_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by TEXT REFERENCES users(id)
);

-- Phase F2: Session management
CREATE TABLE IF NOT EXISTS active_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_active TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_active_sessions_user ON active_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_active_sessions_hash ON active_sessions(token_hash);

-- Phase F3: GDPR data export
CREATE TABLE IF NOT EXISTS data_exports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'ready', 'failed')),
  file_path TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_data_exports_user ON data_exports(user_id);

-- FIND-027-02: Email outbox for durable delivery with retry
CREATE TABLE IF NOT EXISTS email_outbox (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  email_type      TEXT NOT NULL,
  recipient       TEXT NOT NULL,
  subject         TEXT NOT NULL,
  html_body       TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','sending','sent','failed','abandoned')),
  retry_count     INTEGER NOT NULL DEFAULT 0,
  max_retries     INTEGER NOT NULL DEFAULT 3,
  error_message   TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  last_attempt_at TEXT,
  abandoned_at    TEXT,
  idempotency_key TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_email_outbox_status ON email_outbox(status);
CREATE INDEX IF NOT EXISTS idx_email_outbox_retry ON email_outbox(status, last_attempt_at);

-- Account Deletion & Forum Anonymization tables

CREATE TABLE IF NOT EXISTS deleted_user_identities (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  original_name TEXT NOT NULL,
  original_email TEXT NOT NULL,
  original_wallet_address TEXT,
  original_auth_provider TEXT,
  original_ammawallet_user_id TEXT,
  snapshot_at TEXT NOT NULL DEFAULT (datetime('now')),
  retention_expires_at TEXT NOT NULL,
  access_count INTEGER DEFAULT 0,
  last_accessed_at TEXT,
  last_accessed_by TEXT,
  last_access_reason TEXT
);

CREATE TABLE IF NOT EXISTS deletion_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'cancelled', 'finalizing', 'finalized', 'blocked_legal_hold', 'blocked_dispute')),
  requested_at TEXT NOT NULL DEFAULT (datetime('now')),
  cancel_token_hash TEXT,
  grace_period_ends_at TEXT NOT NULL,
  finalized_at TEXT,
  cancelled_at TEXT,
  blocked_reason TEXT,
  dry_run_result TEXT,
  finalization_log TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_deletion_requests_user ON deletion_requests(user_id);
CREATE INDEX IF NOT EXISTS idx_deletion_requests_status ON deletion_requests(status);
CREATE INDEX IF NOT EXISTS idx_deletion_requests_grace ON deletion_requests(grace_period_ends_at);

CREATE TABLE IF NOT EXISTS identity_access_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_user_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  fields_accessed TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'viewed',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_identity_access_log_target ON identity_access_log(target_user_id);
CREATE INDEX IF NOT EXISTS idx_identity_access_log_actor ON identity_access_log(actor_id);

-- LMS-030: durable funding requests and consumed verification evidence.

CREATE TABLE IF NOT EXISTS reward_funding_intents (
  id TEXT PRIMARY KEY,
  reward_id TEXT NOT NULL REFERENCES rewards(id) ON DELETE RESTRICT,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  source_type TEXT NOT NULL CHECK (source_type IN ('admin_grant','platform_credit','stellar','paystack')),
  network TEXT NOT NULL,
  asset TEXT NOT NULL,
  currency_code TEXT NOT NULL CHECK (currency_code = 'XLM'),
  amount_stroops INTEGER NOT NULL CHECK (typeof(amount_stroops) = 'integer' AND amount_stroops > 0 AND amount_stroops <= 9007199254740991),
  reference TEXT,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','consumed')),
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(actor_user_id, idempotency_key),
  CHECK ((status = 'pending' AND consumed_at IS NULL) OR (status = 'consumed' AND consumed_at IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS reward_funding_evidence (
  id TEXT PRIMARY KEY,
  intent_id TEXT NOT NULL UNIQUE REFERENCES reward_funding_intents(id) ON DELETE RESTRICT,
  ledger_transaction_id TEXT NOT NULL UNIQUE REFERENCES reward_transactions(id) ON DELETE RESTRICT,
  source_type TEXT NOT NULL,
  network TEXT NOT NULL,
  reference TEXT NOT NULL,
  verification_method TEXT NOT NULL,
  verified_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(source_type, network, reference)
);
CREATE TRIGGER IF NOT EXISTS reward_funding_intent_immutable
BEFORE UPDATE ON reward_funding_intents
WHEN NEW.id IS NOT OLD.id OR NEW.reward_id IS NOT OLD.reward_id
  OR NEW.owner_user_id IS NOT OLD.owner_user_id OR NEW.actor_user_id IS NOT OLD.actor_user_id
  OR NEW.source_type IS NOT OLD.source_type OR NEW.network IS NOT OLD.network
  OR NEW.asset IS NOT OLD.asset OR NEW.currency_code IS NOT OLD.currency_code
  OR NEW.amount_stroops IS NOT OLD.amount_stroops OR NEW.reference IS NOT OLD.reference
  OR NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.expires_at IS NOT OLD.expires_at
  OR NEW.created_at IS NOT OLD.created_at OR OLD.status = 'consumed'
BEGIN SELECT RAISE(ABORT, 'funding intent is immutable'); END;
CREATE TRIGGER IF NOT EXISTS reward_funding_intent_no_delete
BEFORE DELETE ON reward_funding_intents
BEGIN SELECT RAISE(ABORT, 'funding history is immutable'); END;
CREATE TRIGGER IF NOT EXISTS reward_funding_evidence_no_update
BEFORE UPDATE ON reward_funding_evidence
BEGIN SELECT RAISE(ABORT, 'funding evidence is immutable'); END;
CREATE TRIGGER IF NOT EXISTS reward_funding_evidence_no_delete
BEFORE DELETE ON reward_funding_evidence
BEGIN SELECT RAISE(ABORT, 'funding evidence is immutable'); END;
CREATE TABLE IF NOT EXISTS reward_stellar_funding_bindings (
  intent_id TEXT PRIMARY KEY REFERENCES reward_funding_intents(id) ON DELETE RESTRICT,
  destination TEXT NOT NULL,
  memo_hash TEXT NOT NULL UNIQUE CHECK (length(memo_hash) = 64 AND memo_hash NOT GLOB '*[^a-f0-9]*')
);
CREATE TABLE IF NOT EXISTS reward_stellar_funding_evidence (
  evidence_id TEXT PRIMARY KEY REFERENCES reward_funding_evidence(id) ON DELETE RESTRICT,
  transaction_hash TEXT NOT NULL CHECK (length(transaction_hash) = 64),
  ledger_sequence INTEGER NOT NULL CHECK (typeof(ledger_sequence) = 'integer' AND ledger_sequence > 0),
  ledger_hash TEXT NOT NULL CHECK (length(ledger_hash) = 64)
);
CREATE TRIGGER IF NOT EXISTS reward_stellar_binding_no_update
BEFORE UPDATE ON reward_stellar_funding_bindings
BEGIN SELECT RAISE(ABORT, 'Stellar binding is immutable'); END;
CREATE TRIGGER IF NOT EXISTS reward_stellar_binding_no_delete
BEFORE DELETE ON reward_stellar_funding_bindings
BEGIN SELECT RAISE(ABORT, 'Stellar binding is immutable'); END;
CREATE TRIGGER IF NOT EXISTS reward_stellar_evidence_no_update
BEFORE UPDATE ON reward_stellar_funding_evidence
BEGIN SELECT RAISE(ABORT, 'Stellar evidence is immutable'); END;
CREATE TRIGGER IF NOT EXISTS reward_stellar_evidence_no_delete
BEFORE DELETE ON reward_stellar_funding_evidence
BEGIN SELECT RAISE(ABORT, 'Stellar evidence is immutable'); END;

-- LMS-032: verified platform backing and credit reservations.

CREATE TABLE IF NOT EXISTS platform_backing_intents (
  id TEXT PRIMARY KEY,
  requester_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  network TEXT NOT NULL CHECK (network IN ('testnet','public')),
  destination TEXT NOT NULL,
  memo_hash TEXT NOT NULL UNIQUE CHECK (length(memo_hash) = 64),
  amount_stroops INTEGER NOT NULL CHECK (typeof(amount_stroops) = 'integer' AND amount_stroops > 0 AND amount_stroops <= 9007199254740991),
  reason TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(requester_user_id,idempotency_key)
);
CREATE TABLE IF NOT EXISTS platform_backing_text_memos (
  intent_id TEXT PRIMARY KEY REFERENCES platform_backing_intents(id) ON DELETE RESTRICT,
  text_memo TEXT NOT NULL UNIQUE CHECK (length(text_memo) = 16 AND text_memo GLOB 'LMS-*'),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS platform_backing_deposits (
  id TEXT PRIMARY KEY,
  intent_id TEXT NOT NULL UNIQUE REFERENCES platform_backing_intents(id) ON DELETE RESTRICT,
  verified_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  network TEXT NOT NULL CHECK (network IN ('testnet','public')),
  operation_id TEXT NOT NULL,
  amount_stroops INTEGER NOT NULL CHECK (typeof(amount_stroops) = 'integer' AND amount_stroops > 0 AND amount_stroops <= 9007199254740991),
  transaction_hash TEXT NOT NULL CHECK (length(transaction_hash) = 64),
  ledger_sequence INTEGER NOT NULL CHECK (typeof(ledger_sequence) = 'integer' AND ledger_sequence > 0),
  ledger_hash TEXT NOT NULL CHECK (length(ledger_hash) = 64),
  created_at TEXT NOT NULL,
  UNIQUE(network,operation_id)
);
CREATE TABLE IF NOT EXISTS platform_credit_requests (
  id TEXT PRIMARY KEY,
  requester_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  beneficiary_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  network TEXT NOT NULL CHECK (network IN ('testnet','public')),
  amount_stroops INTEGER NOT NULL CHECK (typeof(amount_stroops) = 'integer' AND amount_stroops > 0 AND amount_stroops <= 9007199254740991),
  reason TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','cancelled')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(requester_user_id,idempotency_key)
);
CREATE TABLE IF NOT EXISTS platform_credit_grants (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE REFERENCES platform_credit_requests(id) ON DELETE RESTRICT,
  approved_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approval_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(approved_by_user_id,approval_key)
);
CREATE TABLE IF NOT EXISTS platform_credit_reservations (
  intent_id TEXT PRIMARY KEY REFERENCES reward_funding_intents(id) ON DELETE RESTRICT,
  grant_id TEXT NOT NULL REFERENCES platform_credit_grants(id) ON DELETE RESTRICT,
  amount_stroops INTEGER NOT NULL CHECK (typeof(amount_stroops) = 'integer' AND amount_stroops > 0 AND amount_stroops <= 9007199254740991),
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held','consumed','released')),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS platform_credit_consumptions (
  intent_id TEXT PRIMARY KEY REFERENCES platform_credit_reservations(intent_id) ON DELETE RESTRICT,
  evidence_id TEXT NOT NULL UNIQUE REFERENCES reward_funding_evidence(id) ON DELETE RESTRICT,
  fund_transaction_id TEXT NOT NULL UNIQUE REFERENCES reward_transactions(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS platform_credit_audit (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL CHECK (event_type IN ('deposit_intent','deposit_verified','credit_requested','credit_approved','request_cancelled','credit_reserved','credit_consumed','reservation_released')),
  object_id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  network TEXT NOT NULL CHECK (network IN ('testnet','public')),
  amount_stroops INTEGER NOT NULL CHECK (typeof(amount_stroops) = 'integer' AND amount_stroops > 0 AND amount_stroops <= 9007199254740991),
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS platform_credit_request_immutable
BEFORE UPDATE ON platform_credit_requests
WHEN OLD.status != 'pending' OR NEW.id IS NOT OLD.id OR NEW.requester_user_id IS NOT OLD.requester_user_id
  OR NEW.beneficiary_user_id IS NOT OLD.beneficiary_user_id OR NEW.network IS NOT OLD.network
  OR NEW.amount_stroops IS NOT OLD.amount_stroops OR NEW.reason IS NOT OLD.reason
  OR NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.expires_at IS NOT OLD.expires_at OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT,'platform credit request is immutable'); END;
CREATE TRIGGER IF NOT EXISTS platform_credit_reservation_immutable
BEFORE UPDATE ON platform_credit_reservations
WHEN OLD.status != 'held' OR NEW.intent_id IS NOT OLD.intent_id OR NEW.grant_id IS NOT OLD.grant_id
  OR NEW.amount_stroops IS NOT OLD.amount_stroops OR NEW.expires_at IS NOT OLD.expires_at OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT,'platform credit reservation is immutable'); END;
CREATE TRIGGER IF NOT EXISTS reward_operation_not_platform_backing
BEFORE INSERT ON reward_funding_evidence
WHEN NEW.source_type = 'stellar' AND EXISTS (SELECT 1 FROM platform_backing_deposits WHERE network=NEW.network AND operation_id=NEW.reference)
BEGIN SELECT RAISE(ABORT,'funding_operation_already_consumed'); END;
CREATE TRIGGER IF NOT EXISTS platform_operation_not_reward_funding
BEFORE INSERT ON platform_backing_deposits
WHEN EXISTS (SELECT 1 FROM reward_funding_evidence WHERE source_type='stellar' AND network=NEW.network AND reference=NEW.operation_id)
BEGIN SELECT RAISE(ABORT,'funding_operation_already_consumed'); END;

CREATE TRIGGER IF NOT EXISTS platform_backing_intents_no_delete BEFORE DELETE ON platform_backing_intents
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS platform_backing_intents_no_update BEFORE UPDATE ON platform_backing_intents
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS platform_backing_text_memos_no_delete BEFORE DELETE ON platform_backing_text_memos
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS platform_backing_text_memos_no_update BEFORE UPDATE ON platform_backing_text_memos
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS platform_backing_deposits_no_delete BEFORE DELETE ON platform_backing_deposits
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS platform_backing_deposits_no_update BEFORE UPDATE ON platform_backing_deposits
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS platform_credit_requests_no_delete BEFORE DELETE ON platform_credit_requests
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS platform_credit_grants_no_delete BEFORE DELETE ON platform_credit_grants
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS platform_credit_grants_no_update BEFORE UPDATE ON platform_credit_grants
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS platform_credit_reservations_no_delete BEFORE DELETE ON platform_credit_reservations
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS platform_credit_consumptions_no_delete BEFORE DELETE ON platform_credit_consumptions
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS platform_credit_consumptions_no_update BEFORE UPDATE ON platform_credit_consumptions
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS platform_credit_audit_no_delete BEFORE DELETE ON platform_credit_audit
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

CREATE TRIGGER IF NOT EXISTS platform_credit_audit_no_update BEFORE UPDATE ON platform_credit_audit
BEGIN SELECT RAISE(ABORT,'platform credit history is immutable'); END;

-- LMS-050: durable installation-bound push delivery.

CREATE TABLE IF NOT EXISTS push_installations (
  id TEXT PRIMARY KEY,
  credential_hash TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0 AND generation <= 9007199254740991),
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT,
  authorization_version INTEGER,
  token_issued_at INTEGER,
  expo_token TEXT UNIQUE,
  project_id TEXT,
  platform TEXT CHECK (platform IN ('android','ios')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  lease_expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (enabled = 0 OR (user_id IS NOT NULL AND session_hash IS NOT NULL
    AND authorization_version IS NOT NULL AND token_issued_at IS NOT NULL
    AND expo_token IS NOT NULL AND project_id IS NOT NULL AND platform IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS push_outbox (
  id TEXT PRIMARY KEY,
  notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  installation_id TEXT NOT NULL REFERENCES push_installations(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','awaiting_receipt','delivered','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  receipt_attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  lease_until INTEGER NOT NULL DEFAULT 0,
  claim_id TEXT,
  ticket_id TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(notification_id, installation_id, generation)
);
CREATE INDEX IF NOT EXISTS idx_push_outbox_due ON push_outbox(state,next_attempt_at,lease_until);
CREATE INDEX IF NOT EXISTS idx_push_installations_user ON push_installations(user_id,enabled);
CREATE TRIGGER IF NOT EXISTS push_notification_outbox
AFTER INSERT ON notifications
BEGIN
  INSERT INTO push_outbox (id,notification_id,installation_id,generation,next_attempt_at,expires_at,created_at)
  SELECT lower(hex(randomblob(16))), NEW.id, i.id, i.generation,
    unixepoch()*1000, unixepoch()*1000+86400000, unixepoch()*1000
  FROM push_installations i WHERE i.user_id=NEW.user_id AND i.enabled=1
    AND i.lease_expires_at>unixepoch()*1000
    AND NOT EXISTS (SELECT 1 FROM notification_preferences p
      WHERE p.user_id=NEW.user_id AND p.type=NEW.type AND p.enabled=0);
END;

-- LMS-WP1: standards Web Push for the home-screen web app.
CREATE TABLE IF NOT EXISTS web_push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT NOT NULL,
  authorization_version INTEGER NOT NULL,
  token_issued_at INTEGER NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  lease_expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS web_push_outbox (
  id TEXT PRIMARY KEY,
  notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES web_push_subscriptions(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','delivered','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  lease_until INTEGER NOT NULL DEFAULT 0,
  claim_id TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(notification_id, subscription_id)
);
CREATE INDEX IF NOT EXISTS idx_web_push_outbox_due ON web_push_outbox(state,next_attempt_at,lease_until);
CREATE INDEX IF NOT EXISTS idx_web_push_subscriptions_user ON web_push_subscriptions(user_id);
CREATE TRIGGER IF NOT EXISTS web_push_notification_outbox
AFTER INSERT ON notifications
BEGIN
  INSERT INTO web_push_outbox (id,notification_id,subscription_id,next_attempt_at,expires_at,created_at)
  SELECT lower(hex(randomblob(16))), NEW.id, s.id,
    unixepoch()*1000, unixepoch()*1000+86400000, unixepoch()*1000
  FROM web_push_subscriptions s WHERE s.user_id=NEW.user_id
    AND s.lease_expires_at>unixepoch()*1000
    AND NOT EXISTS (SELECT 1 FROM notification_preferences p
      WHERE p.user_id=NEW.user_id AND p.type=NEW.type AND p.enabled=0);
END;

-- LMS-051 offline learning leases and mutation receipts
CREATE TABLE IF NOT EXISTS offline_learning_leases (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  course_code TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  content_version TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > issued_at),
  UNIQUE (user_id, course_id, session_hash, content_version)
);

CREATE INDEX IF NOT EXISTS idx_offline_learning_leases_expiry ON offline_learning_leases(expires_at);
CREATE INDEX IF NOT EXISTS idx_offline_learning_leases_course ON offline_learning_leases(course_id);

CREATE TABLE IF NOT EXISTS offline_progress_receipts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  retain_until INTEGER NOT NULL,
  PRIMARY KEY (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_offline_progress_receipts_expiry ON offline_progress_receipts(retain_until);

CREATE TRIGGER IF NOT EXISTS offline_learning_revoke_course_code_delete
AFTER DELETE ON user_course_codes
BEGIN
  DELETE FROM offline_learning_leases WHERE user_id = OLD.user_id AND course_code = OLD.course_code;
END;

CREATE TRIGGER IF NOT EXISTS offline_learning_revoke_course_code_update
AFTER UPDATE OF user_id, course_code ON user_course_codes
WHEN NEW.user_id != OLD.user_id OR NEW.course_code != OLD.course_code
BEGIN
  DELETE FROM offline_learning_leases WHERE user_id = OLD.user_id AND course_code = OLD.course_code;
END;

CREATE TRIGGER IF NOT EXISTS offline_learning_revoke_content_change
AFTER UPDATE OF title, sections ON courses
WHEN NEW.title IS NOT OLD.title OR NEW.sections IS NOT OLD.sections
BEGIN
  DELETE FROM offline_learning_leases WHERE course_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS offline_learning_revoke_course
AFTER UPDATE OF approval_status, course_code ON courses
WHEN NEW.course_code IS NOT OLD.course_code OR COALESCE(NEW.approval_status, '') NOT IN ('approved', 'published')
BEGIN
  DELETE FROM offline_learning_leases WHERE course_id = OLD.id;
END;

CREATE TABLE IF NOT EXISTS reward_claims (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  destination TEXT NOT NULL,
  amount_stroops INTEGER NOT NULL CHECK (amount_stroops > 0),
  nonce_hash TEXT NOT NULL UNIQUE,
  challenge_expires_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('challenged','verified','expired','cancelled')),
  verified_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reward_claims_user ON reward_claims(user_id, status);
CREATE TABLE IF NOT EXISTS reward_claim_payouts (
  claim_id TEXT PRIMARY KEY NOT NULL REFERENCES reward_claims(id) ON DELETE CASCADE,
  network TEXT NOT NULL CHECK (network IN ('testnet','public')),
  source TEXT NOT NULL,
  destination TEXT NOT NULL,
  amount_stroops INTEGER NOT NULL CHECK (amount_stroops > 0),
  activation_stroops INTEGER NOT NULL DEFAULT 0 CHECK (activation_stroops >= 0),
  tx_hash TEXT NOT NULL UNIQUE,
  envelope_xdr TEXT NOT NULL,
  max_time INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('submitted','paid','failed')),
  ledger INTEGER,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reward_claim_payouts_network ON reward_claim_payouts(network, status);
CREATE TABLE IF NOT EXISTS class_invitations (
  id TEXT PRIMARY KEY NOT NULL,
  group_id TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
  invited_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted','declined','cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  responded_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_class_invitations_user ON class_invitations(invited_user_id, status);
CREATE INDEX IF NOT EXISTS idx_class_invitations_group ON class_invitations(group_id, status);
CREATE TABLE IF NOT EXISTS cohort_invitations (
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
CREATE INDEX IF NOT EXISTS idx_cohort_learner_requests_cohort ON cohort_learner_requests(cohort_id, status);
CREATE TABLE IF NOT EXISTS parent_invitations (
  id TEXT PRIMARY KEY NOT NULL,
  parent_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted','declined','cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  responded_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_parent_invitations_user ON parent_invitations(invited_user_id, status);
CREATE INDEX IF NOT EXISTS idx_parent_invitations_parent ON parent_invitations(parent_user_id, status);
CREATE TABLE IF NOT EXISTS email_invitations (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('parent','class','team')),
  target_id TEXT NOT NULL,
  invited_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending','claimed','cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  claimed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  claimed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_email_invitations_email ON email_invitations(email, status);
CREATE INDEX IF NOT EXISTS idx_email_invitations_inviter ON email_invitations(invited_by, created_at);
CREATE TABLE IF NOT EXISTS role_requests (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','declined','cancelled')),
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  review_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_role_requests_user ON role_requests(user_id, status);
CREATE INDEX IF NOT EXISTS idx_role_requests_status ON role_requests(status, created_at);

-- Amma-held wallets imported from AmmaWallet's mapping file (one per learner)
CREATE TABLE IF NOT EXISTS amma_wallet_links (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amma_user_id INTEGER NOT NULL UNIQUE,
  wallet_address TEXT NOT NULL,
  previous_address TEXT,
  imported_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  imported_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Wallet activation queue (additive).
CREATE TABLE IF NOT EXISTS amma_activations (
  id TEXT PRIMARY KEY NOT NULL,
  completion_id TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amma_user_id INTEGER NOT NULL,
  task_key TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','submitted','confirmed','blocked','failed')),
  remote_activation_id TEXT,
  remote_state TEXT,
  tx_hash TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_amma_activations_due ON amma_activations(status, next_attempt_at);

-- Course content sources, rendered GitHub content cache and media play events (additive).
CREATE TABLE IF NOT EXISTS course_video_assets (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  tenant_id TEXT,
  storage_key TEXT NOT NULL CHECK (length(storage_key) BETWEEN 1 AND 1024),
  storage_version TEXT NOT NULL CHECK (length(storage_version) BETWEEN 1 AND 1024),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  byte_length INTEGER NOT NULL CHECK (byte_length > 0),
  verified_at INTEGER NOT NULL CHECK (verified_at > 0),
  UNIQUE (storage_key, storage_version)
);

CREATE TABLE IF NOT EXISTS course_video_uploads (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id TEXT,
  byte_length INTEGER NOT NULL CHECK (byte_length > 0),
  multipart_id TEXT,
  expires_at INTEGER NOT NULL,
  finish_claim TEXT,
  finish_claim_expires_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_course_video_upload_owner ON course_video_uploads(owner_id, expires_at);

CREATE TABLE IF NOT EXISTS course_import_videos (
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  section_id TEXT NOT NULL,
  lesson_key TEXT NOT NULL,
  title TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position > 0),
  source_sha TEXT NOT NULL,
  youtube_video_id TEXT CHECK (length(youtube_video_id) = 11),
  asset_id TEXT REFERENCES course_video_assets(id) ON DELETE RESTRICT,
  CHECK ((youtube_video_id IS NULL) <> (asset_id IS NULL)),
  PRIMARY KEY (course_id, item_id),
  UNIQUE (course_id, lesson_key)
);

CREATE TABLE IF NOT EXISTS course_video_pricing (
  course_id TEXT PRIMARY KEY NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  revision TEXT NOT NULL UNIQUE,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS course_video_release_requests (
  id TEXT PRIMARY KEY NOT NULL,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  price_revision TEXT NOT NULL,
  price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  intent_digest TEXT NOT NULL,
  rights_confirmed INTEGER NOT NULL CHECK (rights_confirmed IN (0, 1)),
  state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'revoked')),
  requested_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_course_video_release_course ON course_video_release_requests(course_id, created_at DESC);

CREATE TABLE IF NOT EXISTS course_video_release_targets (
  request_id TEXT NOT NULL REFERENCES course_video_release_requests(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  source_sha TEXT NOT NULL,
  source_fingerprint TEXT NOT NULL,
  classification TEXT NOT NULL CHECK (classification IN ('core', 'preview')),
  destination TEXT NOT NULL CHECK (destination IN ('lms', 'platform_youtube', 'creator_youtube')),
  channel_id TEXT,
  visibility TEXT CHECK (visibility IN ('private', 'public')),
  public_exposure INTEGER NOT NULL DEFAULT 0 CHECK (public_exposure IN (0, 1)),
  CHECK (public_exposure = 0 OR visibility IS 'public'),
  CHECK ((destination = 'lms' AND channel_id IS NULL AND visibility IS NULL)
    OR (destination <> 'lms' AND channel_id IS NOT NULL AND visibility IS NOT NULL)),
  PRIMARY KEY (request_id, item_id, destination)
);

CREATE INDEX IF NOT EXISTS idx_course_video_release_fingerprint ON course_video_release_targets(source_fingerprint, public_exposure);

CREATE TABLE IF NOT EXISTS course_youtube_connections (
  slot TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('platform', 'creator')),
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id TEXT,
  channel_id TEXT NOT NULL UNIQUE,
  channel_title TEXT NOT NULL,
  generation TEXT NOT NULL UNIQUE,
  sealed_tokens TEXT NOT NULL,
  access_expires_at INTEGER NOT NULL,
  refresh_claim TEXT,
  refresh_claim_expires_at INTEGER,
  revoking INTEGER NOT NULL DEFAULT 0 CHECK (revoking IN (0, 1)),
  CHECK ((kind = 'platform' AND slot = 'platform' AND tenant_id IS NULL)
    OR (kind = 'creator' AND slot = 'creator:' || owner_id))
);

CREATE TABLE IF NOT EXISTS course_youtube_oauth_attempts (
  state_hash TEXT PRIMARY KEY NOT NULL,
  browser_hash TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT NOT NULL,
  slot TEXT NOT NULL,
  tenant_id TEXT,
  verifier TEXT NOT NULL,
  expected_generation TEXT,
  expires_at INTEGER NOT NULL,
  claimed INTEGER NOT NULL DEFAULT 0 CHECK (claimed IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_course_youtube_oauth_expiry ON course_youtube_oauth_attempts(expires_at);

CREATE TABLE IF NOT EXISTS course_youtube_deliveries (
  id TEXT PRIMARY KEY NOT NULL,
  course_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  destination TEXT NOT NULL CHECK (destination IN ('platform_youtube', 'creator_youtube')),
  channel_id TEXT NOT NULL,
  generation TEXT NOT NULL,
  source_fingerprint TEXT NOT NULL,
  classification TEXT NOT NULL CHECK (classification IN ('core', 'preview')),
  visibility TEXT NOT NULL CHECK (visibility IN ('private', 'public')),
  metadata TEXT NOT NULL,
  explicit_video_id TEXT,
  video_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'succeeded', 'failed', 'reconcile')),
  ready_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  lease_expires_at INTEGER,
  message TEXT,
  public_possible INTEGER NOT NULL DEFAULT 0 CHECK (public_possible IN (0, 1)),
  UNIQUE (request_id, item_id, destination)
);

CREATE INDEX IF NOT EXISTS idx_course_youtube_delivery_ready ON course_youtube_deliveries(state, ready_at);
CREATE INDEX IF NOT EXISTS idx_course_youtube_delivery_source ON course_youtube_deliveries(source_fingerprint, public_possible);

CREATE TABLE IF NOT EXISTS course_youtube_artifacts (
  channel_id TEXT NOT NULL,
  source_fingerprint TEXT NOT NULL,
  owner_job_id TEXT NOT NULL,
  video_id TEXT,
  sealed_session TEXT,
  final_chunk_started INTEGER NOT NULL DEFAULT 0 CHECK (final_chunk_started IN (0, 1)),
  PRIMARY KEY (channel_id, source_fingerprint)
);

CREATE TABLE IF NOT EXISTS course_private_video_streams (
  asset_id TEXT PRIMARY KEY NOT NULL REFERENCES course_video_assets(id) ON DELETE CASCADE,
  provider_uid TEXT UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('starting', 'processing', 'ready', 'failed', 'reconcile')),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS course_video_entitlements (
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id TEXT,
  granted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  price_revision TEXT NOT NULL,
  price_minor INTEGER NOT NULL CHECK (price_minor > 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  payment_reference TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER,
  PRIMARY KEY (course_id, payment_reference)
);

CREATE INDEX IF NOT EXISTS idx_course_video_entitlements_learner ON course_video_entitlements(course_id, user_id, revoked_at);

CREATE TABLE IF NOT EXISTS course_video_checkout_orders (
  reference TEXT PRIMARY KEY NOT NULL,
  course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  metadata_digest TEXT NOT NULL,
  tenant_id TEXT,
  price_revision TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  state TEXT NOT NULL CHECK (state IN ('open', 'paid', 'refunded')),
  checkout_url TEXT,
  init_claim TEXT,
  init_claim_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_course_video_checkout_open ON course_video_checkout_orders(course_id, user_id) WHERE state = 'open';
CREATE INDEX IF NOT EXISTS idx_course_video_checkout_buyer ON course_video_checkout_orders(course_id, user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS course_video_checkout_refunds (
  order_reference TEXT NOT NULL REFERENCES course_video_checkout_orders(reference) ON DELETE RESTRICT,
  provider_refund_id TEXT,
  provider_refund_reference TEXT,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  created_at INTEGER NOT NULL,
  CHECK (provider_refund_id IS NOT NULL OR provider_refund_reference IS NOT NULL),
  UNIQUE (order_reference, provider_refund_id),
  UNIQUE (order_reference, provider_refund_reference)
);

CREATE TABLE IF NOT EXISTS course_content_sources (
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  owner TEXT NOT NULL CHECK (owner = lower(owner) AND length(owner) BETWEEN 1 AND 100),
  repo TEXT NOT NULL CHECK (repo = lower(repo) AND length(repo) BETWEEN 1 AND 100),
  ref TEXT NOT NULL CHECK (length(ref) BETWEEN 1 AND 100),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (course_id, owner, repo)
);

CREATE TABLE IF NOT EXISTS course_content_cache (
  source_url TEXT PRIMARY KEY NOT NULL,
  html TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS media_play_events (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('youtube_embed','youtube_app','direct_file','offline_file')),
  event TEXT NOT NULL CHECK (event IN ('start','progress','complete','open_external')),
  percent INTEGER CHECK (percent IS NULL OR (percent BETWEEN 0 AND 100)),
  platform TEXT NOT NULL CHECK (platform IN ('web','android','ios')),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_play_events_course ON media_play_events(course_id, created_at);

-- Help Centre categories, articles, sessions and per-session votes.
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

-- Helpdesk ticket lifecycle, messages, events and ratings.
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

-- Durable, per-recipient support notification and email delivery.
-- Help Centre reporting and privacy-filtered search aggregates.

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

CREATE TABLE IF NOT EXISTS support_event_deliveries (
  event_id TEXT NOT NULL REFERENCES support_ticket_events(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_id TEXT UNIQUE REFERENCES notifications(id) ON DELETE SET NULL,
  email_outbox_id INTEGER UNIQUE REFERENCES email_outbox(id) ON DELETE SET NULL,
  PRIMARY KEY (event_id, user_id)
);

-- Signed-out support contact requests from the public /contact page.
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

-- CRM integration: ticket versions, signed outbox to the CRM, and replay protection for CRM actions.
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
