// ECHOLITH — Minimal Type-Safe Interfaces for Built-in node:sqlite (DatabaseSync)

export type SqliteBindValue = string | number | bigint | Uint8Array | null;

export type SqliteRow = Record<string, unknown>;

export interface SqliteRunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

export interface SqliteStatement {
  run(...params: SqliteBindValue[]): SqliteRunResult;
  get<T extends SqliteRow = SqliteRow>(...params: SqliteBindValue[]): T | undefined;
  all<T extends SqliteRow = SqliteRow>(...params: SqliteBindValue[]): T[];
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
  readonly isOpen?: boolean;
}
