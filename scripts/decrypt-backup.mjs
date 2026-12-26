#!/usr/bin/env node
// ECHOLITH - Decrypt and Restore an AES-256-GCM Encrypted Telegram SQLite Backup (.db.gz.enc)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MAGIC = Buffer.from('ECHE', 'ascii');
const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + 1 + IV_BYTES + TAG_BYTES;
const AAD = Buffer.from('echolith-sqlite-backup-v1', 'ascii');
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'ascii');

function deriveKey(rawKey) {
  const trimmed = String(rawKey || '').trim();
  if (!trimmed) {
    throw new Error('BACKUP_ENCRYPTION_KEY is empty. Pass it via env or --key.');
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) && trimmed.length >= 43 && trimmed.length <= 44) {
    const decoded = Buffer.from(trimmed, 'base64');
    if (decoded.length === 32) return decoded;
  }
  if (trimmed.length < 16) {
    throw new Error('BACKUP_ENCRYPTION_KEY must be 64-char hex, 32-byte base64, or >= 16 chars.');
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

async function verifyRestoredSqlite(dbPath) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const checkRow = db.prepare('PRAGMA integrity_check').get();
    const status = checkRow && typeof checkRow.integrity_check === 'string'
      ? checkRow.integrity_check
      : String(checkRow ? Object.values(checkRow)[0] : '');
    if (status.toLowerCase() !== 'ok') {
      throw new Error(`SQLite integrity_check failed: ${status}`);
    }
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((row) => String(row.name));
    return { status: 'ok', tables };
  } finally {
    db.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  let inputPath = '';
  let outputPath = '';
  let rawKey = process.env.BACKUP_ENCRYPTION_KEY || '';
  let verifyIntegrity = true;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--key' && args[i + 1]) {
      rawKey = args[++i];
    } else if (arg === '--no-verify') {
      verifyIntegrity = false;
    } else if (arg === '--verify') {
      verifyIntegrity = true;
    } else if (!inputPath) {
      inputPath = arg;
    } else if (!outputPath) {
      outputPath = arg;
    }
  }

  if (!inputPath || !outputPath) {
    console.error(
      'Usage: BACKUP_ENCRYPTION_KEY=<key> node scripts/decrypt-backup.mjs <input.db.gz.enc> <output.db> [--no-verify]'
    );
    process.exit(1);
  }

  const key = deriveKey(rawKey);
  const payload = fs.readFileSync(path.resolve(inputPath));
  if (payload.length < HEADER_BYTES + 1) {
    throw new Error('Encrypted backup file is truncated.');
  }
  if (!payload.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Invalid backup magic header (expected ECHE).');
  }
  const version = payload[MAGIC.length];
  if (version !== VERSION) {
    throw new Error(`Unsupported encrypted backup version: ${version}`);
  }

  const ivStart = MAGIC.length + 1;
  const tagStart = ivStart + IV_BYTES;
  const cipherStart = tagStart + TAG_BYTES;
  const iv = payload.subarray(ivStart, tagStart);
  const authTag = payload.subarray(tagStart, cipherStart);
  const ciphertext = payload.subarray(cipherStart);

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(authTag);
  const gzBuffer = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const dbBuffer = zlib.gunzipSync(gzBuffer);

  if (dbBuffer.length < SQLITE_HEADER.length || !dbBuffer.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER)) {
    throw new Error('Decrypted payload is not a valid SQLite 3 database.');
  }

  const resolvedOut = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  fs.writeFileSync(resolvedOut, dbBuffer);

  if (verifyIntegrity) {
    const verification = await verifyRestoredSqlite(resolvedOut);
    console.log(
      `Restored SQLite backup (${dbBuffer.length} bytes, integrity_check=${verification.status}, tables=${verification.tables.join(',') || 'none'}) -> ${resolvedOut}`
    );
  } else {
    console.log(`Restored SQLite backup (${dbBuffer.length} bytes) -> ${resolvedOut}`);
  }
}

main().catch((err) => {
  console.error('[DECRYPT BACKUP ERROR]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
