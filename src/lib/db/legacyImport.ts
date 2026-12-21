// ECHOLITH — Idempotent One-Time Auto-Importer for Legacy JSON Stores (access.json, usage.json, support.json)
import fs from 'node:fs';
import path from 'node:path';
import type { SqliteDatabase } from './types';

export interface LegacyImportResult {
  imported: Array<'access' | 'usage' | 'support'>;
  skipped: Array<'access' | 'usage' | 'support'>;
  renamed: Array<{ from: string; to: string }>;
}

interface ParsedLegacyAccess {
  openAccess: boolean;
  allowedEmails: string[];
  invites: Array<{
    code: string;
    label: string;
    maxUses: number;
    usedCount: number;
    expiresAt: number | null;
    createdAt: number;
  }>;
}

interface ParsedLegacyUsageUser {
  email: string;
  displayName: string | null;
  photoUrl: string | null;
  totalActiveSec: number;
  totalListeningSec: number;
  tracksPlayed: number;
  sessionsCount: number;
  firstSeenAt: number;
  lastSeenAt: number;
  lastPlatform: string | null;
  daily: Array<{
    dateKey: string;
    activeSec: number;
    listeningSec: number;
    tracks: number;
  }>;
}

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmailRaw(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

function toSafeNonNegInt(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num);
}

function sanitizePlatform(raw: unknown): string | null {
  if (raw === 'mobile' || raw === 'desktop' || raw === 'web') return raw;
  return null;
}

function sanitizePhotoUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  return trimmed.slice(0, 400);
}

function readJsonObjectIfExists(filePath: string): Record<string, unknown> | null {
  if (!fs.existsSync(/*turbopackIgnore: true*/ filePath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(/*turbopackIgnore: true*/ filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.error(`[LEGACY IMPORT] Refusing non-object JSON in ${filePath}`);
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    console.error(`[LEGACY IMPORT] Failed to read/parse ${filePath}, keeping file intact:`, err);
    return null;
  }
}

function parseLegacyAccess(obj: Record<string, unknown>): ParsedLegacyAccess {
  const openAccess = Boolean(obj.openAccess);
  const allowedEmails = Array.isArray(obj.allowedEmails)
    ? Array.from(
        new Set(
          obj.allowedEmails
            .map((e) => normalizeEmailRaw(e))
            .filter(Boolean)
        )
      )
    : [];

  const seenCodes = new Set<string>();
  const invites: ParsedLegacyAccess['invites'] = [];
  if (Array.isArray(obj.invites)) {
    for (const inv of obj.invites) {
      if (!inv || typeof inv !== 'object') continue;
      const r = inv as Record<string, unknown>;
      const code = typeof r.code === 'string' ? r.code.trim().toUpperCase() : '';
      if (!code || seenCodes.has(code)) continue;
      seenCodes.add(code);

      const rawMax = r.maxUses === null || r.maxUses === undefined ? 0 : Number(r.maxUses);
      const maxUses = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : 0;
      const usedCount = Math.max(0, Math.floor(Number(r.usedCount) || 0));
      const expiresAt =
        typeof r.expiresAt === 'number' && Number.isFinite(r.expiresAt) ? r.expiresAt : null;
      const createdAt =
        typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : Date.now();
      const label =
        typeof r.label === 'string' && r.label.trim() ? r.label.trim() : 'Friend Invite';

      invites.push({
        code,
        label,
        maxUses,
        usedCount,
        expiresAt,
        createdAt,
      });
    }
  }

  return { openAccess, allowedEmails, invites };
}

function parseLegacyUsage(obj: Record<string, unknown>): ParsedLegacyUsageUser[] {
  const rawUsers =
    obj.users && typeof obj.users === 'object' && !Array.isArray(obj.users)
      ? (obj.users as Record<string, unknown>)
      : {};
  const result: ParsedLegacyUsageUser[] = [];
  const seenEmails = new Set<string>();

  for (const [rawKey, rawVal] of Object.entries(rawUsers)) {
    if (!rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue;
    const item = rawVal as Record<string, unknown>;
    const email = normalizeEmailRaw(typeof item.email === 'string' ? item.email : rawKey);
    if (!email || !EMAIL_RE.test(email) || seenEmails.has(email)) continue;
    seenEmails.add(email);

    const displayName =
      typeof item.displayName === 'string' && item.displayName.trim()
        ? item.displayName.trim().slice(0, 80)
        : null;
    const photoUrl = sanitizePhotoUrl(item.photoUrl);
    const lastPlatform = sanitizePlatform(item.lastPlatform);

    const daily: ParsedLegacyUsageUser['daily'] = [];
    const rawDaily =
      item.daily && typeof item.daily === 'object' && !Array.isArray(item.daily)
        ? (item.daily as Record<string, unknown>)
        : {};
    for (const [dateKey, dayVal] of Object.entries(rawDaily)) {
      if (!DATE_KEY_RE.test(dateKey) || !dayVal || typeof dayVal !== 'object') continue;
      const b = dayVal as Record<string, unknown>;
      daily.push({
        dateKey,
        activeSec: toSafeNonNegInt(b.activeSec),
        listeningSec: toSafeNonNegInt(b.listeningSec),
        tracks: toSafeNonNegInt(b.tracks),
      });
    }

    result.push({
      email,
      displayName,
      photoUrl,
      totalActiveSec: toSafeNonNegInt(item.totalActiveSec),
      totalListeningSec: toSafeNonNegInt(item.totalListeningSec),
      tracksPlayed: toSafeNonNegInt(item.tracksPlayed),
      sessionsCount: toSafeNonNegInt(item.sessionsCount),
      firstSeenAt: toSafeNonNegInt(item.firstSeenAt),
      lastSeenAt: toSafeNonNegInt(item.lastSeenAt),
      lastPlatform,
      daily,
    });
  }

  return result;
}

function renameToMigratedBackup(srcPath: string): string {
  let destPath = `${srcPath}.migrated.bak`;
  if (fs.existsSync(/*turbopackIgnore: true*/ destPath)) {
    destPath = `${srcPath}.${Date.now()}.migrated.bak`;
  }
  fs.renameSync(/*turbopackIgnore: true*/ srcPath, /*turbopackIgnore: true*/ destPath);
  return destPath;
}

function getRowCount(db: SqliteDatabase, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get<{ cnt?: number | bigint }>();
  return Number(row?.cnt ?? 0);
}

/**
 * Automatically and idempotently imports legacy JSON files (access.json, usage.json, support.json)
 * from `dataDir` into SQLite inside ONE atomic transaction on first startup.
 * After commit, imported source files are renamed to `*.migrated.bak` (never deleted).
 */
export function importLegacyJsonStoresIfNeeded(
  db: SqliteDatabase,
  dataDir: string
): LegacyImportResult {
  const result: LegacyImportResult = {
    imported: [],
    skipped: [],
    renamed: [],
  };

  if (!dataDir || !fs.existsSync(/*turbopackIgnore: true*/ dataDir)) {
    return result;
  }

  const accessPath = path.join(dataDir, 'access.json');
  const usagePath = path.join(dataDir, 'usage.json');
  const supportPath = path.join(dataDir, 'support.json');

  const hasAccessFile = fs.existsSync(/*turbopackIgnore: true*/ accessPath);
  const hasUsageFile = fs.existsSync(/*turbopackIgnore: true*/ usagePath);
  const hasSupportFile = fs.existsSync(/*turbopackIgnore: true*/ supportPath);

  if (!hasAccessFile && !hasUsageFile && !hasSupportFile) {
    return result;
  }

  const parsedAccessObj = hasAccessFile ? readJsonObjectIfExists(accessPath) : null;
  const parsedUsageObj = hasUsageFile ? readJsonObjectIfExists(usagePath) : null;
  const parsedSupportObj = hasSupportFile ? readJsonObjectIfExists(supportPath) : null;

  const accessData = parsedAccessObj ? parseLegacyAccess(parsedAccessObj) : null;
  const usageUsers = parsedUsageObj ? parseLegacyUsage(parsedUsageObj) : null;
  const supportJsonText = parsedSupportObj ? JSON.stringify(parsedSupportObj) : null;

  if (!accessData && !usageUsers && !supportJsonText) {
    return result;
  }

  const filesToRename: string[] = [];

  db.exec('BEGIN IMMEDIATE');
  try {
    const settingsRow = db
      .prepare('SELECT open_access, support_config_json, updated_at FROM app_settings WHERE id = 1')
      .get<{
        open_access?: number;
        support_config_json?: string | null;
        updated_at?: number;
      }>();

    // 1. Access store import (only if access tables + open_access are empty)
    if (accessData) {
      const accessIsEmpty =
        getRowCount(db, 'allowed_emails') === 0 &&
        getRowCount(db, 'access_invites') === 0 &&
        Number(settingsRow?.open_access ?? 0) === 0;

      if (accessIsEmpty) {
        const now = Date.now();
        db.prepare('UPDATE app_settings SET open_access = ?, updated_at = ? WHERE id = 1').run(
          accessData.openAccess ? 1 : 0,
          now
        );

        const insertEmail = db.prepare(
          'INSERT OR IGNORE INTO allowed_emails (email, created_at) VALUES (?, ?)'
        );
        for (const email of accessData.allowedEmails) {
          insertEmail.run(email, now);
        }

        const insertInvite = db.prepare(
          `INSERT OR IGNORE INTO access_invites
             (code, label, max_uses, used_count, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        );
        for (const inv of accessData.invites) {
          insertInvite.run(
            inv.code,
            inv.label,
            inv.maxUses,
            inv.usedCount,
            inv.expiresAt,
            inv.createdAt
          );
        }

        result.imported.push('access');
        filesToRename.push(accessPath);
      } else {
        result.skipped.push('access');
      }
    }

    // 2. Usage store import (only if usage_users & usage_daily are empty)
    if (usageUsers) {
      const usageIsEmpty =
        getRowCount(db, 'usage_users') === 0 && getRowCount(db, 'usage_daily') === 0;

      if (usageIsEmpty) {
        const insertUser = db.prepare(
          `INSERT OR IGNORE INTO usage_users
             (email, display_name, photo_url, total_active_sec, total_listening_sec,
              tracks_played, sessions_count, first_seen_at, last_seen_at, last_platform)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        const insertDaily = db.prepare(
          `INSERT OR IGNORE INTO usage_daily
             (email, date_key, active_sec, listening_sec, tracks)
           VALUES (?, ?, ?, ?, ?)`
        );

        for (const user of usageUsers) {
          insertUser.run(
            user.email,
            user.displayName,
            user.photoUrl,
            user.totalActiveSec,
            user.totalListeningSec,
            user.tracksPlayed,
            user.sessionsCount,
            user.firstSeenAt,
            user.lastSeenAt,
            user.lastPlatform
          );
          for (const bucket of user.daily) {
            insertDaily.run(
              user.email,
              bucket.dateKey,
              bucket.activeSec,
              bucket.listeningSec,
              bucket.tracks
            );
          }
        }

        result.imported.push('usage');
        filesToRename.push(usagePath);
      } else {
        result.skipped.push('usage');
      }
    }

    // 3. Support store import (only if support_config_json is still NULL)
    if (supportJsonText) {
      const supportIsEmpty = settingsRow?.support_config_json == null;

      if (supportIsEmpty) {
        const now = Date.now();
        db.prepare(
          'UPDATE app_settings SET support_config_json = ?, updated_at = ? WHERE id = 1'
        ).run(supportJsonText, now);

        result.imported.push('support');
        filesToRename.push(supportPath);
      } else {
        result.skipped.push('support');
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback failure
    }
    throw err;
  }

  // Only rename source JSON files AFTER the SQLite transaction has durably committed
  for (const srcPath of filesToRename) {
    try {
      const bakPath = renameToMigratedBackup(srcPath);
      result.renamed.push({ from: srcPath, to: bakPath });
    } catch (err) {
      console.warn(`[LEGACY IMPORT] Imported ${srcPath}, but failed to rename to .migrated.bak:`, err);
    }
  }

  if (result.imported.length > 0) {
    console.info(
      `[LEGACY IMPORT] Migrated [${result.imported.join(', ')}] from ${dataDir} into SQLite (renamed ${result.renamed.length} files to *.migrated.bak)`
    );
  }

  return result;
}
