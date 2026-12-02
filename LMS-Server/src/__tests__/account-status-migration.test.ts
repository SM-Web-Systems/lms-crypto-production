/**
 * Account disable migration: account_status, disabled_at/_by/_reason/_until on users.
 * Additive, idempotent, safe on an existing database (no row or value lost, everyone stays active).
 */
import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ensureAccountStatusColumns } from '../config/accountStatusMigration.js';

const block = /\s*-- Account access \(admin disable \/ re-enable; roles are kept while disabled\)\r?\n\s*account_status [^\n]*\n\s*disabled_at [^\n]*\n\s*disabled_by [^\n]*\n\s*disabled_reason [^\n]*\n\s*disabled_until [^\n]*\n\s*disabled_from [^\n]*\n/;
const schema = readFileSync(path.resolve('database/schema.sql'), 'utf8');
const preUpgradeSchema = schema.replace(block, '\n');
const rows = (db: Database.Database) => db.prepare('SELECT id, email, account_status, disabled_at, disabled_by, disabled_reason, disabled_until, disabled_from FROM users').all();

describe('ensureAccountStatusColumns', () => {
  it('the fixture really is the pre-upgrade schema', () => {
    expect(preUpgradeSchema).not.toBe(schema);
    const ddl = preUpgradeSchema.match(/CREATE TABLE IF NOT EXISTS users \([\s\S]*?\n\);/)![0];
    expect(ddl).not.toMatch(/account_status|disabled_/);
  });

  it('adds the columns, keeps every row active, and is idempotent', () => {
    const db = new Database(':memory:');
    db.exec(preUpgradeSchema);
    db.exec("INSERT INTO users (id, name, email, password_hash) VALUES ('u1', 'Sam', 'sam@example.invalid', 'h')");
    ensureAccountStatusColumns(db);
    ensureAccountStatusColumns(db);
    expect(rows(db)).toEqual([{ id: 'u1', email: 'sam@example.invalid', account_status: 'active', disabled_at: null, disabled_by: null, disabled_reason: null, disabled_until: null, disabled_from: null }]);
    expect(() => db.exec("UPDATE users SET account_status = 'gone'")).toThrow(/CHECK/);
    db.close();
  });

  it('is a no-op on the current schema', () => {
    const db = new Database(':memory:');
    db.exec(schema);
    const before = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get();
    ensureAccountStatusColumns(db);
    expect(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get()).toEqual(before);
    db.close();
  });
});
