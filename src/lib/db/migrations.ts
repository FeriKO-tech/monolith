// ECHOLITH — Versioned SQLite Schema Migrations (PRAGMA user_version)
import type { SqliteDatabase } from './types';

export interface SchemaMigration {
  version: number;
  name: string;
  up: (db: SqliteDatabase) => void;
}

export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [
  {
    version: 1,
    name: 'initial_access_usage_support_schema',
    up(db: SqliteDatabase) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS app_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          open_access INTEGER NOT NULL DEFAULT 0,
          support_config_json TEXT,
          updated_at INTEGER NOT NULL DEFAULT 0
        );

        INSERT OR IGNORE INTO app_settings (id, open_access, support_config_json, updated_at)
        VALUES (1, 0, NULL, 0);

        CREATE TABLE IF NOT EXISTS allowed_emails (
          email TEXT PRIMARY KEY,
          created_at INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS access_invites (
          code TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          max_uses INTEGER NOT NULL DEFAULT 0,
          used_count INTEGER NOT NULL DEFAULT 0,
          expires_at INTEGER,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_access_invites_code
          ON access_invites(code);

        CREATE INDEX IF NOT EXISTS idx_access_invites_created_at
          ON access_invites(created_at DESC);

        CREATE TABLE IF NOT EXISTS usage_users (
          email TEXT PRIMARY KEY,
          display_name TEXT,
          photo_url TEXT,
          total_active_sec INTEGER NOT NULL DEFAULT 0,
          total_listening_sec INTEGER NOT NULL DEFAULT 0,
          tracks_played INTEGER NOT NULL DEFAULT 0,
          sessions_count INTEGER NOT NULL DEFAULT 0,
          first_seen_at INTEGER NOT NULL DEFAULT 0,
          last_seen_at INTEGER NOT NULL DEFAULT 0,
          last_platform TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_usage_users_last_seen_at
          ON usage_users(last_seen_at DESC);

        CREATE TABLE IF NOT EXISTS usage_daily (
          email TEXT NOT NULL,
          date_key TEXT NOT NULL,
          active_sec INTEGER NOT NULL DEFAULT 0,
          listening_sec INTEGER NOT NULL DEFAULT 0,
          tracks INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (email, date_key),
          FOREIGN KEY (email) REFERENCES usage_users(email) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_usage_daily_date_key
          ON usage_daily(date_key);
      `);
    },
  },
  {
    version: 2,
    name: 'persistent_csp_reports',
    up(db: SqliteDatabase) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS csp_reports (
          rule_key TEXT PRIMARY KEY,
          violated_directive TEXT NOT NULL,
          blocked_uri TEXT NOT NULL,
          count INTEGER NOT NULL DEFAULT 0,
          last_seen_at INTEGER NOT NULL DEFAULT 0,
          sample_document_uri TEXT NOT NULL DEFAULT '',
          sample_source_file TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_csp_reports_last_seen_at
          ON csp_reports(last_seen_at DESC);

        CREATE INDEX IF NOT EXISTS idx_csp_reports_count
          ON csp_reports(count DESC, last_seen_at DESC);

        CREATE TABLE IF NOT EXISTS csp_meta (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          total_received INTEGER NOT NULL DEFAULT 0
        );

        INSERT OR IGNORE INTO csp_meta (id, total_received)
        VALUES (1, 0);
      `);
    },
  },
];

export const CURRENT_SCHEMA_VERSION =
  SCHEMA_MIGRATIONS[SCHEMA_MIGRATIONS.length - 1]?.version ?? 0;

export function getSchemaVersion(db: SqliteDatabase): number {
  const row = db.prepare('PRAGMA user_version').get<{ user_version?: number }>();
  const ver = Number(row?.user_version ?? 0);
  return Number.isFinite(ver) && ver >= 0 ? Math.floor(ver) : 0;
}

export function runMigrations(db: SqliteDatabase): number {
  let current = getSchemaVersion(db);

  for (const migration of SCHEMA_MIGRATIONS) {
    if (migration.version <= current) continue;

    db.exec('BEGIN IMMEDIATE');
    try {
      migration.up(db);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
      current = migration.version;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure after failed DDL
      }
      throw new Error(
        `[SQLITE MIGRATIONS] Failed migration v${migration.version} (${migration.name}): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  return current;
}
