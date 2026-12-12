import { fundingSchemaTables } from './rewardFundingSchema.js';
import { pushSchemaTables } from './pushSchema.js';
import { webPushSchemaTables } from './webPushSchema.js';
import { offlineLearningSchemaTables } from './offlineLearningSchema.js';
import { paystackPaymentTables } from './paystackCheckoutSchema.js';
import { rewardClaimTables } from './rewardClaimSchema.js';
import { ammaActivationTables } from './ammaActivationSchema.js';
import { classInvitationTables } from './classInvitationSchema.js';
import { cohortInvitationTables } from './cohortInvitationSchema.js';
import { parentInvitationTables } from './parentInvitationSchema.js';
import { emailInvitationTables } from './emailInvitationSchema.js';
import { roleRequestTables } from './roleRequestSchema.js';
import { ammaWalletLinkTables } from './ammaWalletLinkSchema.js';
import { supportTicketTables } from './supportTicketSchema.js';
import { supportDeliveryTables } from './supportDeliverySchema.js';
import { supportTelemetryTables } from './supportTelemetrySchema.js';
import { supportContactTables } from './supportContactSchema.js';
import { crmIntegrationTables } from './crmIntegrationSchema.js';
import { courseContentTables } from './courseContentSchema.js';
import { courseVideoTables } from './courseVideoSchema.js';
import { pendingCourseCodeTables } from './pendingCourseCodeSchema.js';
import { helpCenterTables } from './helpCenterSchema.js';
const additiveSchemaTables = [...fundingSchemaTables, ...pushSchemaTables, ...webPushSchemaTables, ...offlineLearningSchemaTables, ...paystackPaymentTables, ...rewardClaimTables, ...ammaActivationTables, ...classInvitationTables, ...cohortInvitationTables, ...parentInvitationTables, ...emailInvitationTables, ...roleRequestTables, ...ammaWalletLinkTables, ...courseContentTables, ...pendingCourseCodeTables, ...helpCenterTables];
import Database, { type Database as SqliteDatabase } from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureForeignKeyEvidence, assertNoNewForeignKeyEvidence, type ForeignKeyEvidence } from './foreignKeyIntegrity.js';
import { detectSchemaVersion } from '../scripts/migrateRewardTxnCheck.js';

// Only the explicit CLI can request creation, before importing database.ts.
// Neither server arguments nor an environment flag authorize initialization.
let initializeNew = false;
export function requestNewDatabaseInitialization(): void { initializeNew = true; }

const githubCourseTables = ['github_course_connections', 'github_course_oauth_attempts', 'github_course_imports', 'github_course_import_jobs'];
additiveSchemaTables.push(...supportTicketTables, ...supportDeliveryTables, ...supportTelemetryTables, ...supportContactTables, ...crmIntegrationTables, ...githubCourseTables,
  ...courseVideoTables);

const canonicalSql = fs.readFileSync(fileURLToPath(new URL('../../database/schema.sql', import.meta.url)), 'utf8');
const required = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../database/required-schema.json', import.meta.url)), 'utf8')) as { tables: Record<string, string[]>; indexes: string[]; keys: Record<string, { primary: string[]; unique: string[][]; foreign: string[][] }> };
const expected = new Database(':memory:');
expected.exec(canonicalSql);
function keys(db: SqliteDatabase, table: string) {
  const quote = (name: string) => `'${name.replaceAll("'", "''")}'`;
  return {
    primary: (db.pragma(`table_info(${quote(table)})`) as { name: string; pk: number }[]).filter(c => c.pk).sort((a,b) => a.pk-b.pk).map(c => c.name),
    unique: (db.pragma(`index_list(${quote(table)})`) as { name: string; unique: number; partial: number }[]).filter(i => i.unique).map(i => {
      const columns = (db.pragma(`index_info(${quote(i.name)})`) as { name: string }[]).map(c => c.name);
      if (!i.partial) return columns;
      const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name=?").get(i.name) as { sql: string };
      const predicate = ddl.sql.match(/\bWHERE\b([\s\S]*)$/i)?.[1].replace(/\s+/g, ' ').trim();
      return [`WHERE ${predicate}`, ...columns];
    }),
    foreign: (db.pragma(`foreign_key_list(${quote(table)})`) as { from: string; table: string; to: string; on_update: string; on_delete: string }[]).map(f => [f.from,f.table,f.to,f.on_update,f.on_delete]),
  };
}
// Foreign keys added via ALTER TABLE cannot include constraints in SQLite.
// These are tolerated on pre-existing databases; new databases get the full schema.
const legacyForeignKeyExemptions = new Set([
  JSON.stringify(['submissions', 'graded_by', 'users', 'id', 'NO ACTION', 'NO ACTION']),
]);
// W01-R3C: Partial UNIQUE index added by ensureRewardTables() migration.
// Pre-R3 databases will not have this constraint yet. Tolerate its absence
// during pre-migration validation only; post-migration validation enforces
// the full UNIQUE signature via required-schema.json keys and indexes.
const legacyUniqueExemptions = new Set([
  JSON.stringify(['reward_transactions', "WHERE funding_reference IS NOT NULL AND transaction_type = 'fund'", 'funding_reference']),
]);
function validateKeys(db: SqliteDatabase, table: string, contract: ReturnType<typeof keys>, afterMigrations = false): void {
  const actual = keys(db, table);
  if (JSON.stringify(actual.primary) !== JSON.stringify(contract.primary)) refuse(`missing primary key (${table})`);
  for (const kind of ['unique', 'foreign'] as const) {
    for (const signature of contract[kind]) {
      if (kind === 'foreign' && legacyForeignKeyExemptions.has(JSON.stringify([table, ...signature]))) continue;
      if (kind === 'unique' && !afterMigrations && legacyUniqueExemptions.has(JSON.stringify([table, ...signature]))) continue;
      if (!actual[kind].some(k => JSON.stringify(k) === JSON.stringify(signature))) refuse(`missing ${kind} constraint (${table})`);
    }
  }
}
const baseline = (expected.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[])
  .map(({ name }) => ({ name, ddl: (expected.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name) as {sql:string}).sql, keys: keys(expected, name), columns: (expected.pragma(`table_info("${name}")`) as { name: string }[]).map(c => c.name) }));
const baselineTriggers = expected.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger'").all() as {name:string;sql:string}[];
expected.close();

function refuse(reason: string): never {
  throw new Error(`Database startup refused: ${reason}. Preserve the database and its WAL/SHM/journal files; restore or perform a reviewed upgrade. db:init --initialize-new is only for a separate new database.`);
}

export function validateDatabase(db: SqliteDatabase, afterMigrations = false, foreignKeyBaseline: ForeignKeyEvidence = new Set()): ForeignKeyEvidence {
  if (db.pragma('quick_check', { simple: true }) !== 'ok') refuse('integrity check failed');
  // Existing databases require an operator-reviewed offline cutover, never an
  // implicit startup grant/backfill or trigger repair.
  const ledger = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='authorization_migrations'").get();
  if (!ledger || !db.prepare("SELECT 1 FROM authorization_migrations WHERE id='rbac-only-v1'").get()
    || (db.prepare('SELECT COUNT(*) AS total FROM authorization_migrations').get() as {total:number}).total !== 1) {
    refuse('RBAC-only schema requires the reviewed offline rbac-cutover migration');
  }
  const expectedGuard = baselineTriggers.find(trigger => trigger.name === 'trg_auto_assign_user_role');
  const actualGuard = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_auto_assign_user_role'").get() as {sql:string}|undefined;
  const normalizeGuard = (sql:string) => sql.replace(/\s+/g,' ').trim();
  if (!expectedGuard || !actualGuard || normalizeGuard(actualGuard.sql) !== normalizeGuard(expectedGuard.sql)) refuse('missing or changed RBAC-only rollback fence');

  for (const table of baseline) {
    // Funding, push and offline learning add empty tables without synthesizing historical evidence.
    // Only a wholly absent new table is allowed before the additive migration;
    // an existing partial/altered table must still satisfy its full contract.
    if (!afterMigrations && additiveSchemaTables.includes(table.name)
      && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table.name)) continue;
    if (additiveSchemaTables.includes(table.name)) {
      const actual = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table.name) as {sql:string} | undefined;
      const normalize = (sql: string) => sql.replace(/\s+/g, ' ').trim();
      const feature = crmIntegrationTables.includes(table.name) ? 'CRM integration'
        : supportContactTables.includes(table.name) ? 'support contact requests'
        : supportDeliveryTables.includes(table.name) ? 'support notifications'
        : supportTicketTables.includes(table.name) ? 'support tickets'
        : fundingSchemaTables.includes(table.name) ? 'funding'
        : pushSchemaTables.includes(table.name) ? 'push'
        : webPushSchemaTables.includes(table.name) ? 'web push'
        : paystackPaymentTables.includes(table.name) ? 'card payments'
        : rewardClaimTables.includes(table.name) ? 'reward claims'
        : ammaActivationTables.includes(table.name) ? 'wallet activation'
        : classInvitationTables.includes(table.name) ? 'class invitations'
        : cohortInvitationTables.includes(table.name) ? 'cohort invitations'
        : parentInvitationTables.includes(table.name) ? 'parent invitations'
        : emailInvitationTables.includes(table.name) ? 'email invitations'
        : roleRequestTables.includes(table.name) ? 'role requests'
        : ammaWalletLinkTables.includes(table.name) ? 'Amma-held wallets'
        : courseContentTables.includes(table.name) ? 'course content'
        : githubCourseTables.includes(table.name) ? 'GitHub course import'
        : courseVideoTables.includes(table.name) ? 'course video'
        : pendingCourseCodeTables.includes(table.name) ? 'pending course access'
        : helpCenterTables.includes(table.name) ? 'Help Centre' : 'offline learning';
      if (!actual || normalize(actual.sql) !== normalize(table.ddl)) refuse(`changed ${feature} schema (${table.name})`);
    }
    const columns = db.pragma(`table_info("${table.name}")`) as { name: string }[];
    validateKeys(db, table.name, table.keys, afterMigrations);
    for (const column of table.columns) {
      // This release's additive authorization migration is safe on existing databases.
      if (!afterMigrations && table.name === 'users' && column === 'authorization_version') continue;
      if (!afterMigrations && table.name === 'users' && (column === 'ammawallet_issuer' || column === 'wallet_network')) continue;
      // Account disable columns are added by ensureAccountStatusColumns.
      if (!afterMigrations && table.name === 'users' && ['account_status', 'disabled_at', 'disabled_by', 'disabled_reason', 'disabled_until', 'disabled_from'].includes(column)) continue;
      // Course archive columns are added by ensureCourseArchiveColumns.
      if (!afterMigrations && table.name === 'courses' && ['archived_at', 'archived_by', 'archive_reason', 'replaced_by_course_id', 'archive_mode'].includes(column)) continue;
      // Additive lesson-completion progress columns are added by ensureLessonCompletionsTable migration.
      if (!afterMigrations && table.name === 'lesson_completions' && (column === 'progress_pct' || column === 'last_position_s')) continue;
      // UX-002 TA review columns are added by ensureTaGradeReviewColumns.
      if (!afterMigrations && table.name === 'submissions' && ['proposed_status', 'ta_feedback', 'review_note'].includes(column)) continue;
      // UX-018 reward decline columns are added by ensureRewardDeclineColumns.
      if (!afterMigrations && table.name === 'rewards' && ['decline_reason', 'declined_by_user_id'].includes(column)) continue;
      // Cohort payment decline columns are added by ensurePaymentDeclineColumns.
      if (!afterMigrations && table.name === 'payments' && ['decline_reason', 'declined_by', 'declined_at'].includes(column)) continue;
      if (!columns.some(c => c.name === column)) refuse(`unsupported schema (${table.name}.${column})`);
    }
  }
  // Triggers are validated only after migrations have had the chance to create them.
  // Pre-existing databases may not have triggers that are new in this release.
  if (afterMigrations) {
    for (const trigger of baselineTriggers) {
      const actual = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger.name) as {sql:string} | undefined;
      const normalize = (sql: string) => sql.replace(/\s+/g, ' ').trim();
      if (!actual || normalize(actual.sql) !== normalize(trigger.sql)) refuse(`missing or changed role trigger (${trigger.name})`);
    }
  }
  const foreignKeys = captureForeignKeyEvidence(db);
  if (afterMigrations) assertNoNewForeignKeyEvidence(foreignKeys, foreignKeyBaseline);
  if (foreignKeys.size) console.warn(`Database has ${foreignKeys.size} unchanged legacy foreign key violation(s); reviewed repair remains required.`);
  const ddl = (table: string) => (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table) as { sql: string }).sql;
  if (!ddl('users').includes("'lecturer'")) refuse('legacy users constraint requires a reviewed migration');
  if (!ddl('payments').includes("'refunded'")) refuse('legacy payments constraint requires a reviewed migration');
  // W03-R3 F1 fix: use comment-aware detectSchemaVersion instead of raw substring check.
  // A SQL comment containing 'release_unused' must not bypass this preflight.
  const txnSchemaVersion = detectSchemaVersion(db);
  if (txnSchemaVersion === 'source') {
    refuse(
      "reward_transactions CHECK constraint is pre-W03-R2 (missing release_unused); " +
      "run: npm run db:migrate-reward-txn-check -- --apply DATABASE_PATH " +
      "before starting the application"
    );
  }
  if (txnSchemaVersion === 'unknown') {
    refuse(
      "reward_transactions CHECK constraint has an unrecognised schema (neither source nor target); " +
      "manual investigation required before starting the application"
    );
  }
  if ((db.pragma('table_info(nft_credentials)') as { name: string; notnull: number }[]).find(c => c.name === 'quiz_id')?.notnull) refuse('legacy NFT constraint');
  if (!(db.pragma('foreign_key_list(quizzes)') as { from: string; on_delete: string }[]).some(f => f.from === 'course_id' && f.on_delete === 'SET NULL')) refuse('legacy quiz foreign key');
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND (sql LIKE '%_users_old%' OR sql LIKE '%_nft_creds_b0_old%')").get()) refuse('stale foreign key references');
  if (afterMigrations) {
    if ((db.pragma('table_info(lesson_completions)') as {name:string;notnull:number}[])
      .find(column => column.name === 'completed_at')?.notnull) refuse('legacy lesson completion timestamp requires nullable migration');
    for (const [table, names] of Object.entries(required.tables)) {
      const columns = db.pragma(`table_info("${table}")`) as { name: string }[];
      for (const name of names) if (!columns.some(c => c.name === name)) refuse(`incomplete migration (${table}.${name})`);
    }
    for (const [table, contract] of Object.entries(required.keys)) validateKeys(db, table, contract, true);
    for (const index of required.indexes) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(index)) refuse(`missing required index (${index})`);
    }
  }
  return foreignKeys;
}

export function openApplicationDatabase(filename: string): { database: SqliteDatabase; initializing: boolean; foreignKeyBaseline: ForeignKeyEvidence } {
  if (filename === ':memory:') {
    if (!process.env.VITEST) refuse('in-memory databases are reserved for tests');
    return { database: new Database(':memory:'), initializing: false, foreignKeyBaseline: new Set() };
  }
  const resolved = path.resolve(filename);
  const exists = fs.existsSync(resolved);
  if (initializeNew) {
    if (exists || ['-wal', '-shm', '-journal'].some(s => fs.existsSync(resolved + s))) refuse('initialization target or sidecar already exists');
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.closeSync(fs.openSync(resolved, 'wx', 0o600));
    return { database: new Database(resolved, { fileMustExist: true }), initializing: true, foreignKeyBaseline: new Set() };
  }
  if (!exists) refuse('database file is missing');
  const stat = fs.lstatSync(resolved);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) refuse('database is empty or not a regular file');
  const inspection = new Database(resolved, { readonly: true, fileMustExist: true });
  let foreignKeyBaseline: ForeignKeyEvidence;
  try { inspection.exec('BEGIN'); foreignKeyBaseline = validateDatabase(inspection); } finally { inspection.close(); }
  return { database: new Database(resolved, { fileMustExist: true }), initializing: false, foreignKeyBaseline };
}

export function loadCanonicalSchema(db: SqliteDatabase): void { db.exec(canonicalSql); }
