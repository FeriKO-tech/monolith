import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mutateAccessStore } from '@/lib/accessStore';
import {
  closeDatabase,
  createConsistentBackup,
  openSqliteConnection,
} from '@/lib/db/sqlite';
import {
  decryptAndRestoreBackupSnapshot,
  decryptBackupBuffer,
  deriveBackupEncryptionKey,
  encryptBackupBuffer,
} from '@/lib/telegramBackup';
import { recordUsageHeartbeat } from '@/lib/usageStore';

describe('telegramBackup AES-256-GCM encryption and restore', () => {
  let tmpDir: string;
  let dbPath: string;
  const prevDbPath = process.env.MONOLITH_DB_PATH;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'echolith-backup-enc-'));
    dbPath = path.join(tmpDir, 'echolith.db');
    process.env.MONOLITH_DB_PATH = dbPath;
    closeDatabase();
  });

  afterEach(() => {
    closeDatabase();
    if (prevDbPath === undefined) {
      delete process.env.MONOLITH_DB_PATH;
    } else {
      process.env.MONOLITH_DB_PATH = prevDbPath;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('derives 32-byte keys from hex, base64, and >=16 char passphrases and rejects weak keys', () => {
    const hexKey = crypto.randomBytes(32).toString('hex');
    expect(deriveBackupEncryptionKey(hexKey).length).toBe(32);

    const b64Key = crypto.randomBytes(32).toString('base64');
    expect(deriveBackupEncryptionKey(b64Key).length).toBe(32);

    const passphrase = 'correct-horse-battery-staple';
    expect(deriveBackupEncryptionKey(passphrase).length).toBe(32);

    expect(() => deriveBackupEncryptionKey('')).toThrow();
    expect(() => deriveBackupEncryptionKey('short-key')).toThrow();
  });

  it('encrypts SQLite snapshots so plaintext is unreadable without key, fails on wrong key/tampered authTag, and restores valid SQLite with correct key', async () => {
    const secretEmail = 'confidential.listener@echolith.test';
    await mutateAccessStore({ action: 'addEmail', email: secretEmail });
    await recordUsageHeartbeat({
      email: secretEmail,
      displayName: 'Encrypted User',
      deltaActiveSec: 60,
      deltaListeningSec: 45,
      tracksDelta: 2,
      platform: 'web',
    });

    const snapshotPath = path.join(tmpDir, 'snapshot.db');
    createConsistentBackup(snapshotPath);
    const originalDbBuf = fs.readFileSync(snapshotPath);
    const gzBuf = zlib.gzipSync(originalDbBuf, { level: 9 });

    const validKey = crypto.randomBytes(32).toString('hex');
    const wrongKey = crypto.randomBytes(32).toString('hex');

    const encrypted = encryptBackupBuffer(gzBuf, validKey);
    const encryptedAgain = encryptBackupBuffer(gzBuf, validKey);

    // Random IV ensures identical snapshots produce distinct ciphertexts
    expect(encrypted.equals(encryptedAgain)).toBe(false);

    // Ciphertext must not contain plaintext email or SQLite magic header
    expect(encrypted.includes(Buffer.from(secretEmail, 'utf8'))).toBe(false);
    expect(encrypted.includes(Buffer.from('SQLite format 3', 'ascii'))).toBe(false);

    // Attempting to gunzip directly without decrypting fails
    expect(() => zlib.gunzipSync(encrypted)).toThrow();

    // Wrong key fails authentication
    expect(() => decryptBackupBuffer(encrypted, wrongKey)).toThrow();
    expect(() => decryptAndRestoreBackupSnapshot(encrypted, wrongKey)).toThrow();

    // Tampered authTag (byte inside bytes 17..32) fails authentication
    const tamperedTag = Buffer.from(encrypted);
    tamperedTag[20] ^= 0xff;
    expect(() => decryptBackupBuffer(tamperedTag, validKey)).toThrow();

    // Tampered ciphertext fails authentication
    const tamperedBody = Buffer.from(encrypted);
    tamperedBody[tamperedBody.length - 1] ^= 0x01;
    expect(() => decryptBackupBuffer(tamperedBody, validKey)).toThrow();

    // Tampered magic header fails validation
    const badMagic = Buffer.from(encrypted);
    badMagic[0] = 0x00;
    expect(() => decryptBackupBuffer(badMagic, validKey)).toThrow();

    // Valid key restores a valid SQLite database with intact rows
    const restoredBuf = decryptAndRestoreBackupSnapshot(encrypted, validKey);
    expect(restoredBuf.equals(originalDbBuf)).toBe(true);

    const restoredPath = path.join(tmpDir, 'restored.db');
    fs.writeFileSync(restoredPath, restoredBuf);
    const restoredDb = openSqliteConnection(restoredPath, {
      applyPragmas: false,
      runSchemaMigrations: false,
    });
    try {
      const integrity = restoredDb
        .prepare('PRAGMA integrity_check')
        .get<{ integrity_check?: string }>();
      expect(integrity?.integrity_check).toBe('ok');

      const allowed = restoredDb
        .prepare('SELECT email FROM allowed_emails WHERE email = ?')
        .get<{ email?: string }>(secretEmail);
      expect(allowed?.email).toBe(secretEmail);

      const usage = restoredDb
        .prepare('SELECT tracks_played FROM usage_users WHERE email = ?')
        .get<{ tracks_played?: number }>(secretEmail);
      expect(usage?.tracks_played).toBe(2);
    } finally {
      restoredDb.close();
    }

    // Verify the standalone disaster-recovery CLI script (scripts/decrypt-backup.mjs) end-to-end
    const encFilePath = path.join(tmpDir, 'echolith-backup.db.gz.enc');
    const cliOutPath = path.join(tmpDir, 'cli-restored.db');
    fs.writeFileSync(encFilePath, encrypted);

    const cliScript = path.resolve(process.cwd(), 'scripts', 'decrypt-backup.mjs');
    const cliStdout = execFileSync(process.execPath, [cliScript, encFilePath, cliOutPath], {
      env: { ...process.env, BACKUP_ENCRYPTION_KEY: validKey },
      encoding: 'utf8',
    });
    expect(cliStdout).toContain('integrity_check=ok');
    expect(cliStdout).toContain('allowed_emails');
    expect(fs.readFileSync(cliOutPath).equals(originalDbBuf)).toBe(true);

    // CLI must reject wrong keys with a non-zero exit code
    expect(() =>
      execFileSync(
        process.execPath,
        [cliScript, encFilePath, path.join(tmpDir, 'wrong-key.db')],
        {
          env: { ...process.env, BACKUP_ENCRYPTION_KEY: wrongKey },
          stdio: 'pipe',
        }
      )
    ).toThrow();
  });
});
