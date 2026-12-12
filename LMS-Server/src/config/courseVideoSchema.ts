// Asset rows represent verified immutable originals in the private media store.
export const courseVideoTables = [
  'course_video_assets', 'course_import_videos', 'course_video_uploads',
  'course_video_pricing', 'course_video_release_requests', 'course_video_release_targets',
  'course_youtube_connections', 'course_youtube_oauth_attempts',
  'course_youtube_deliveries', 'course_youtube_artifacts',
  'course_private_video_streams', 'course_video_entitlements',
  'course_video_checkout_orders', 'course_video_checkout_refunds',
];

export const courseVideoSchema = `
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
`;
