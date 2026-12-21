// ECHOLITH — SQLite WAL Persistence Layer (Built-in node:sqlite DatabaseSync)
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { importLegacyJsonStoresIfNeeded, type LegacyImportResult } from './legacyImport';
import { CURRENT_SCHEMA_VERSION, getSchemaVersion, runMigrations } from './migrations';
import type { SqliteDatabase } from './types';

export type {
  SqliteBindValue,
  SqliteDatabase,
  SqliteRow,
  SqliteRunResult,
  SqliteStatement,
} from './types';
export { CURRENT_SCHEMA_VERSION, getSchemaVersion, runMigrations, importLegacyJsonStoresIfNeeded };
export type { LegacyImportResult };

interface NodeSqliteModule {
  DatabaseSync: new (location: string) => SqliteDatabase;
}

interface SqliteSingletonState {
  db: SqliteDatabase;
  path: string;
  schemaVersion: number;
  lastLegacyImport: LegacyImportResult | null;
}

const globalSqlite = globalThis as typeof globalThis & {
  __monolithSqlite?: SqliteSingletonState | null;
  __monolithSqliteExitHooked?: boolean;
};

const transactionDepthMap = new WeakMap<SqliteDatabase, number>();

function loadNodeSqlite(): NodeSqliteModule {
  const proc = process as unknown as {
    getBuiltinModule?: (id: string) => unknown;
  };
  const builtin =
    typeof proc.getBuiltinModule === 'function' ? proc.getBuiltinModule('node:sqlite') : null;
  if (builtin && typeof (builtin as NodeSqliteModule).DatabaseSync === 'function') {
    return builtin as NodeSqliteModule;
  }

  const req = createRequire(import.meta.url);
  const specifier = ['node', 'sqlite'].join(':');
  const loaded = req(specifier) as NodeSqliteModule | undefined;
  if (loaded && typeof loaded.DatabaseSync === 'function') {
    return loaded;
  }

  throw new Error(
    '[SQLITE] Built-in node:sqlite (DatabaseSync) is unavailable. Node.js >= 22.13 is required.'
  );
}

export function isMemoryDatabasePath(dbPath: string): boolean {
  const trimmed = dbPath.trim();
  return trimmed === ':memory:' || trimmed.startsWith('file::memory:');
}

export function getDatabasePath(): string {
  const envOverride = process.env.MONOLITH_DB_PATH?.trim();
  if (envOverride) {
    return envOverride;
  }
  if (process.platform !== 'win32') {
    return '/app/data/echolith.db';
  }
  return path.join(process.cwd(), 'data', 'echolith.db');
}

export function getDatabaseDirPath(): string {
  const dbPath = getDatabasePath();
  if (isMemoryDatabasePath(dbPath)) {
    return process.platform !== 'win32' ? '/app/data' : path.join(process.cwd(), 'data');
  }
  return path.dirname(dbPath);
}

function applyConnectionPragmas(db: SqliteDatabase, isMemory: boolean): void {
  db.exec('PRAGMA busy_timeout = 5000;');
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA temp_store = MEMORY;');
  db.exec('PRAGMA cache_size = -4000;');
}

/**
 * Opens a standalone SQLite connection (used internally and for verifying backup snapshots).
 */
export function openSqliteConnection(
  dbPath: string,
  options?: { applyPragmas?: boolean; runSchemaMigrations?: boolean }
): SqliteDatabase {
  const isMemory = isMemoryDatabasePath(dbPath);
  if (!isMemory) {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
  }

  const { DatabaseSync } = loadNodeSqlite();
  const db = new DatabaseSync(dbPath);

  if (options?.applyPragmas !== false) {
    applyConnectionPragmas(db, isMemory);
  }
  if (options?.runSchemaMigrations) {
    runMigrations(db);
  }

  return db;
}

function ensureExitHookRegistered(): void {
  if (globalSqlite.__monolithSqliteExitHooked) return;
  globalSqlite.__monolithSqliteExitHooked = true;
  process.once('exit', () => {
    closeDatabase();
  });
}

export function getDatabase(): SqliteDatabase {
  const targetPath = getDatabasePath();
  const existing = globalSqlite.__monolithSqlite;

  if (existing && existing.path === targetPath && existing.db.isOpen !== false) {
    return existing.db;
  }

  if (existing) {
    closeDatabase();
  }

  const db = openSqliteConnection(targetPath, {
    applyPragmas: true,
    runSchemaMigrations: false,
  });

  try {
    const schemaVersion = runMigrations(db);
    const lastLegacyImport = isMemoryDatabasePath(targetPath)
      ? null
      : importLegacyJsonStoresIfNeeded(db, path.dirname(targetPath));

    globalSqlite.__monolithSqlite = {
      db,
      path: targetPath,
      schemaVersion,
      lastLegacyImport,
    };
    ensureExitHookRegistered();
    return db;
  } catch (err) {
    try {
      db.close();
    } catch {
      // Ignore close failure during initialization rollback
    }
    throw err;
  }
}

export function runInTransaction<T>(
  db: SqliteDatabase,
  fn: () => T,
  mode: 'IMMEDIATE' | 'DEFERRED' = 'IMMEDIATE'
): T {
  const depth = transactionDepthMap.get(db) ?? 0;
  const savepointName = depth > 0 ? `monolith_sp_${depth}` : null;

  if (savepointName) {
    db.exec(`SAVEPOINT ${savepointName}`);
  } else {
    db.exec(`BEGIN ${mode}`);
  }

  transactionDepthMap.set(db, depth + 1);
  try {
    const value = fn();
    if (savepointName) {
      db.exec(`RELEASE SAVEPOINT ${savepointName}`);
    } else {
      db.exec('COMMIT');
    }
    return value;
  } catch (err) {
    try {
      if (savepointName) {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepointName}; RELEASE SAVEPOINT ${savepointName};`);
      } else {
        db.exec('ROLLBACK');
      }
    } catch {
      // Ignore rollback error if connection was already aborted
    }
    throw err;
  } finally {
    if (depth === 0) {
      transactionDepthMap.delete(db);
    } else {
      transactionDepthMap.set(db, depth);
    }
  }
}

/**
 * Creates a standalone, transactionally consistent SQLite snapshot using VACUUM INTO.
 * Safe to invoke while active WAL writers are running.
 */
export function createConsistentBackup(destPath: string, dbOverride?: SqliteDatabase): string {
  const cleanDest = destPath.trim();
  if (!cleanDest) {
    throw new Error('[SQLITE BACKUP] Destination path is required.');
  }

  const db = dbOverride ?? getDatabase();
  const resolvedDest = path.resolve(cleanDest);
  fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(resolvedDest), { recursive: true });

  // VACUUM INTO requires the destination file to not exist yet
  if (fs.existsSync(/*turbopackIgnore: true*/ resolvedDest)) {
    fs.unlinkSync(/*turbopackIgnore: true*/ resolvedDest);
  }

  const escapedPath = resolvedDest.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escapedPath}'`);
  return resolvedDest;
}

/**
 * Flushes and truncates the WAL journal, then closes the active singleton SQLite connection.
 */
export function closeDatabase(): void {
  const existing = globalSqlite.__monolithSqlite;
  globalSqlite.__monolithSqlite = null;
  if (!existing) return;

  try {
    if (existing.db.isOpen !== false) {
      if (!isMemoryDatabasePath(existing.path)) {
        try {
          existing.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        } catch {
          // Ignore checkpoint failure during shutdown
        }
      }
      existing.db.close();
    }
  } catch {
    // Ignore close errors on already-closed handle
  }
}
