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
const BACKUP_ENC_MAGIC = Buffer.from('ECHE', 'ascii');
const BACKUP_ENC_VERSION = 1;
const BACKUP_IV_BYTES = 12;
const BACKUP_AUTH_TAG_BYTES = 16;
const BACKUP_ENC_HEADER_BYTES =
  BACKUP_ENC_MAGIC.length + 1 + BACKUP_IV_BYTES + BACKUP_AUTH_TAG_BYTES;
const BACKUP_ENC_AAD = Buffer.from('echolith-sqlite-backup-v1', 'ascii');
const SQLITE_FILE_HEADER = Buffer.from('SQLite format 3\0', 'ascii');

/**
 * Derives a 32-byte AES-256 key from hex (64 chars), 32-byte base64, or a >=16 char passphrase.
 */
export function deriveBackupEncryptionKey(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (!trimmed) {
    throw new Error('Backup encryption key is required.');
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) && trimmed.length >= 43 && trimmed.length <= 44) {
    const decoded = Buffer.from(trimmed, 'base64');
    if (decoded.length === 32) {
      return decoded;
    }
  }
  if (trimmed.length < 16) {
    throw new Error(
      'BACKUP_ENCRYPTION_KEY must be a 64-char hex key, 32-byte base64 key, or >= 16 char passphrase.'
    );
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

/**
 * Encrypts a gzipped SQLite snapshot with AES-256-GCM.
 * Binary layout: "ECHE" (4B) | version=0x01 (1B) | iv (12B) | authTag (16B) | ciphertext.
 */
export function encryptBackupBuffer(gzippedPayload: Buffer, rawKey: string): Buffer {
  if (!Buffer.isBuffer(gzippedPayload) || gzippedPayload.length === 0) {
    throw new Error('Backup payload must be a non-empty buffer.');
  }
  const key = deriveBackupEncryptionKey(rawKey);
  const iv = crypto.randomBytes(BACKUP_IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(BACKUP_ENC_AAD);
  const encrypted = Buffer.concat([cipher.update(gzippedPayload), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const versionBuf = Buffer.from([BACKUP_ENC_VERSION]);
  return Buffer.concat([BACKUP_ENC_MAGIC, versionBuf, iv, authTag, encrypted]);
}

/**
 * Decrypts and authenticates an AES-256-GCM encrypted backup payload back to the gzip buffer.
 */
export function decryptBackupBuffer(encryptedPayload: Buffer, rawKey: string): Buffer {
  if (!Buffer.isBuffer(encryptedPayload) || encryptedPayload.length < BACKUP_ENC_HEADER_BYTES + 1) {
    throw new Error('Encrypted backup payload is truncated or invalid.');
  }
  if (!encryptedPayload.subarray(0, BACKUP_ENC_MAGIC.length).equals(BACKUP_ENC_MAGIC)) {
    throw new Error('Invalid encrypted backup header magic.');
  }
  const version = encryptedPayload[BACKUP_ENC_MAGIC.length];
  if (version !== BACKUP_ENC_VERSION) {
    throw new Error(`Unsupported encrypted backup format version: ${version}`);
  }
  const key = deriveBackupEncryptionKey(rawKey);
  const ivStart = BACKUP_ENC_MAGIC.length + 1;
  const tagStart = ivStart + BACKUP_IV_BYTES;
  const cipherStart = tagStart + BACKUP_AUTH_TAG_BYTES;

  const iv = encryptedPayload.subarray(ivStart, tagStart);
  const authTag = encryptedPayload.subarray(tagStart, cipherStart);
  const ciphertext = encryptedPayload.subarray(cipherStart);

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(BACKUP_ENC_AAD);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * Decrypts, gunzips, and validates that the restored bytes are a valid SQLite 3 database file.
 */
export function decryptAndRestoreBackupSnapshot(encryptedPayload: Buffer, rawKey: string): Buffer {
  const gzBuffer = decryptBackupBuffer(encryptedPayload, rawKey);
  const dbBuffer = zlib.gunzipSync(gzBuffer);
  if (
    dbBuffer.length < SQLITE_FILE_HEADER.length ||
    !dbBuffer.subarray(0, SQLITE_FILE_HEADER.length).equals(SQLITE_FILE_HEADER)
  ) {
    throw new Error('Decrypted backup payload is not a valid SQLite 3 database.');
  }
  return dbBuffer;
}

function getBackupEncryptionKeyFromEnv(): string {
  return (process.env.BACKUP_ENCRYPTION_KEY || '').trim();
}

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
  encrypted?: boolean;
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
    const includedFiles = ['echolith.db'];
    const rawEncKey = getBackupEncryptionKeyFromEnv();

    // Create atomic standalone snapshot via VACUUM INTO (safe during active WAL writes)
    createConsistentBackup(tmpSnapshotPath);
    const snapshotBuffer = await fs.readFile(/*turbopackIgnore: true*/ tmpSnapshotPath);
    const gzBuffer = zlib.gzipSync(snapshotBuffer, { level: 9 });

    let uploadBuffer: Buffer;
    let filename: string;
    let mimeType: string;
    let encrypted = false;

    if (rawEncKey) {
      uploadBuffer = encryptBackupBuffer(gzBuffer, rawEncKey);
      filename = `echolith-backup-${isoDate}.db.gz.enc`;
      mimeType = 'application/octet-stream';
      encrypted = true;
    } else {
      console.warn(
        '[TELEGRAM BACKUP] BACKUP_ENCRYPTION_KEY is not set; uploading unencrypted gzip snapshot. Set BACKUP_ENCRYPTION_KEY in production.'
      );
      uploadBuffer = gzBuffer;
      filename = `echolith-backup-${isoDate}.db.gz`;
      mimeType = 'application/gzip';
    }

    const sizeBytes = uploadBuffer.byteLength;
    const sizeKb = (sizeBytes / 1024).toFixed(1);

    const { usersCount, supportersCount } = await computeBackupSummary();
    const modeLabel = options?.manual ? 'Manual Backup' : 'Daily Auto-Backup';
    const encryptionLabel = encrypted
      ? 'AES-256-GCM encrypted'
      : 'UNENCRYPTED (set BACKUP_ENCRYPTION_KEY)';
    const caption = [
      `ECHOLITH ${modeLabel}`,
      `Files: ${includedFiles.join(', ')} (SQLite WAL snapshot, ${encryptionLabel})`,
      `Users: ${usersCount} | Supporters: ${supportersCount}`,
      `Size: ${sizeKb} KB (${isoDate})`,
    ].join('\n');

    const form = new FormData();
    form.append('chat_id', creds.chatId);
    form.append('caption', caption);
    form.append(
      'document',
      new Blob([new Uint8Array(uploadBuffer)], { type: mimeType }),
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
      encrypted,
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
