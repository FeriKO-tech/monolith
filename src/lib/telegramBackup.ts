// MONOLITH — Daily Auto-Backup & Manual Export of /app/data/ JSON stores to Telegram
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { getAccessStorePath } from './accessStore';

const BACKUP_FILE_NAMES = ['access.json', 'usage.json', 'support.json'] as const;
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
  return path.dirname(getAccessStorePath());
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
    await fs.writeFile(path.join(/*turbopackIgnore: true*/ dir, LAST_BACKUP_STAMP_FILE), String(ts), 'utf8');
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

function computeBackupSummary(files: Record<string, unknown>): {
  usersCount: number;
  supportersCount: number;
} {
  const uniqueUsers = new Set<string>();
  const access = files['access.json'] as
    | { allowedEmails?: unknown }
    | undefined;
  if (access && Array.isArray(access.allowedEmails)) {
    for (const email of access.allowedEmails) {
      if (typeof email === 'string' && email.trim()) {
        uniqueUsers.add(email.trim().toLowerCase());
      }
    }
  }

  const usage = files['usage.json'] as
    | { users?: Record<string, unknown> }
    | undefined;
  if (usage && usage.users && typeof usage.users === 'object') {
    for (const key of Object.keys(usage.users)) {
      if (key.trim()) uniqueUsers.add(key.trim().toLowerCase());
    }
  }

  let supportersCount = 0;
  const support = files['support.json'] as
    | { supporters?: Record<string, unknown> | unknown[] }
    | undefined;
  if (support?.supporters) {
    if (Array.isArray(support.supporters)) {
      supportersCount = support.supporters.length;
    } else if (typeof support.supporters === 'object') {
      supportersCount = Object.keys(support.supporters).length;
    }
  }

  return {
    usersCount: uniqueUsers.size,
    supportersCount,
  };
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
  try {
    const dataDir = getDataDirPath();
    const files: Record<string, unknown> = {};
    const includedFiles: string[] = [];

    for (const name of BACKUP_FILE_NAMES) {
      const fullPath = path.join(/*turbopackIgnore: true*/ dataDir, name);
      try {
        const raw = await fs.readFile(/*turbopackIgnore: true*/ fullPath, 'utf8');
        try {
          files[name] = JSON.parse(raw);
        } catch {
          files[name] = raw;
        }
        includedFiles.push(name);
      } catch {
        // File does not exist yet — skip silently
      }
    }

    const now = Date.now();
    const isoDate = new Date(now).toISOString().slice(0, 10);
    const filename = `monolith-backup-${isoDate}.json.gz`;

    const bundle = {
      exportedAt: new Date(now).toISOString(),
      version: 1,
      files,
    };

    const jsonBuffer = Buffer.from(JSON.stringify(bundle, null, 2), 'utf8');
    const gzBuffer = zlib.gzipSync(jsonBuffer, { level: 9 });
    const sizeBytes = gzBuffer.byteLength;
    const sizeKb = (sizeBytes / 1024).toFixed(1);

    const { usersCount, supportersCount } = computeBackupSummary(files);
    const modeLabel = options?.manual ? 'Manual Backup' : 'Daily Auto-Backup';
    const caption = [
      `📦 MONOLITH ${modeLabel}`,
      `Files: ${includedFiles.length > 0 ? includedFiles.join(', ') : '(empty)'}`,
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
