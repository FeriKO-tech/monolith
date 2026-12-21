// ECHOLITH — Daily Auto-Backup & Manual Atomic SQLite Snapshot Export to Telegram
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  createConsistentBackup,
  getDatabase,
  getDatabaseDirPath,
  runInTransaction,
} from './db/sqlite';
import { getSupportConfigSnapshot } from './supportStore';

const LAST_BACKUP_STAMP_FILE = '.last-backup-ts';
const ONE_HOUR_MS = 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

interface BackupGlobalState {
  schedulerStarted: boolean;
  inFlight: boolean;
  lastBackupAt: number | null;
}

const globalBackup = globalThis as typeof globalThis & {
  __monolithTelegramBackup?: BackupGlobalState;
};

function getState(): BackupGlobalState {
  if (!globalBackup.__monolithTelegramBackup) {
    globalBackup.__monolithTelegramBackup = {
      schedulerStarted: false,
      inFlight: false,
      lastBackupAt: null,
    };
  }
  return globalBackup.__monolithTelegramBackup;
}

function getTelegramCredentials(): { token: string; chatId: string } | null {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!token || !chatId) return null;
  return { token, chatId };
}

export function getDataDirPath(): string {
  return getDatabaseDirPath();
}

export async function getLastBackupTimestamp(): Promise<number | null> {
  const state = getState();
  if (typeof state.lastBackupAt === 'number' && state.lastBackupAt > 0) {
    return state.lastBackupAt;
  }
  try {
    const stampPath = path.join(/*turbopackIgnore: true*/ getDataDirPath(), LAST_BACKUP_STAMP_FILE);
    const raw = (await fs.readFile(stampPath, 'utf8')).trim();
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      state.lastBackupAt = parsed;
      return parsed;
    }
  } catch {
    // No backup timestamp yet
  }
  return null;
}

async function persistLastBackupTimestamp(ts: number): Promise<void> {
  const state = getState();
  state.lastBackupAt = ts;
  try {
    const dir = getDataDirPath();
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(/*turbopackIgnore: true*/ dir, LAST_BACKUP_STAMP_FILE),
      String(ts),
      'utf8'
    );
  } catch (err) {
    console.warn('[TELEGRAM BACKUP] Failed to write timestamp file:', err);
  }
}

export interface BackupSendResult {
  ok: boolean;
  filename?: string;
  sizeBytes?: number;
  sentAt?: number;
  includedFiles?: string[];
  error?: string;
}

async function computeBackupSummary(): Promise<{
  usersCount: number;
  supportersCount: number;
}> {
  const db = getDatabase();
  const usersCount = runInTransaction(
    db,
    () => {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM (
             SELECT email FROM allowed_emails
             UNION
             SELECT email FROM usage_users
           )`
        )
        .get<{ cnt?: number | bigint }>();
      return Number(row?.cnt ?? 0);
    },
    'DEFERRED'
  );

  let supportersCount = 0;
  try {
    const support = await getSupportConfigSnapshot();
    supportersCount = Object.keys(support.supporters).length;
  } catch {
    supportersCount = 0;
  }

  return { usersCount, supportersCount };
}

export async function sendDataBackupToTelegram(options?: {
  manual?: boolean;
}): Promise<BackupSendResult> {
  const creds = getTelegramCredentials();
  if (!creds) {
    return {
      ok: false,
      error: 'Telegram is not configured (set TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID)',
    };
  }

  const state = getState();
  if (state.inFlight) {
    return { ok: false, error: 'Backup is already in progress' };
  }

  state.inFlight = true;
  const tmpSnapshotPath = path.join(
    os.tmpdir(),
    `echolith-backup-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`
  );

  try {
    const now = Date.now();
    const isoDate = new Date(now).toISOString().slice(0, 10);
    const filename = `echolith-backup-${isoDate}.db.gz`;
    const includedFiles = ['echolith.db'];

    // Create atomic standalone snapshot via VACUUM INTO (safe during active WAL writes)
    createConsistentBackup(tmpSnapshotPath);
    const snapshotBuffer = await fs.readFile(/*turbopackIgnore: true*/ tmpSnapshotPath);
    const gzBuffer = zlib.gzipSync(snapshotBuffer, { level: 9 });
    const sizeBytes = gzBuffer.byteLength;
    const sizeKb = (sizeBytes / 1024).toFixed(1);

    const { usersCount, supportersCount } = await computeBackupSummary();
    const modeLabel = options?.manual ? 'Manual Backup' : 'Daily Auto-Backup';
    const caption = [
      `ECHOLITH ${modeLabel}`,
      `Files: ${includedFiles.join(', ')} (SQLite WAL snapshot)`,
      `Users: ${usersCount} | Supporters: ${supportersCount}`,
      `Size: ${sizeKb} KB (${isoDate})`,
    ].join('\n');

    const form = new FormData();
    form.append('chat_id', creds.chatId);
    form.append('caption', caption);
    form.append(
      'document',
      new Blob([new Uint8Array(gzBuffer)], { type: 'application/gzip' }),
      filename
    );

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    let response: Response;
    try {
      response = await fetch(`https://api.telegram.org/bot${creds.token}/sendDocument`, {
        method: 'POST',
        body: form,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      return {
        ok: false,
        error: `Telegram API HTTP ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`,
      };
    }

    await persistLastBackupTimestamp(now);
    return {
      ok: true,
      filename,
      sizeBytes,
      sentAt: now,
      includedFiles,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Backup failed',
    };
  } finally {
    await fs.unlink(/*turbopackIgnore: true*/ tmpSnapshotPath).catch(() => {});
    state.inFlight = false;
  }
}

async function runScheduledBackupCheck(): Promise<void> {
  if (!getTelegramCredentials()) return;
  try {
    const lastTs = await getLastBackupTimestamp();
    if (lastTs && Date.now() - lastTs < TWENTY_FOUR_HOURS_MS) {
      return;
    }
    const res = await sendDataBackupToTelegram({ manual: false });
    if (!res.ok) {
      console.warn('[TELEGRAM BACKUP] Scheduled backup failed:', res.error);
    } else {
      console.info(
        `[TELEGRAM BACKUP] Scheduled backup sent: ${res.filename} (${res.sizeBytes} bytes)`
      );
    }
  } catch (err) {
    console.warn('[TELEGRAM BACKUP] Scheduled check error:', err);
  }
}

export function ensureBackupSchedulerStarted(): void {
  const state = getState();
  if (state.schedulerStarted) return;
  state.schedulerStarted = true;

  // Initial check 60s after node warms up so startup stays instant
  const bootTimer = setTimeout(() => {
    void runScheduledBackupCheck();
  }, 60_000);
  bootTimer.unref?.();

  // Hourly check; sends at most once every 24 hours
  const interval = setInterval(() => {
    void runScheduledBackupCheck();
  }, ONE_HOUR_MS);
  interval.unref?.();
}
