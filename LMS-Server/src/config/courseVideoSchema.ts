// Asset rows represent verified immutable originals in the private media store.
export const courseVideoTables = ['course_video_assets', 'course_import_videos', 'course_video_uploads'];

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
`;
