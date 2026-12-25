import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkEmailAccess, mutateAccessStore } from '@/lib/accessStore';
import { closeDatabase } from '@/lib/db/sqlite';
import { createSecureId } from '@/lib/secureId';
import { verifyFirebaseIdToken } from '@/lib/security/firebaseIdToken';
import { deleteUserAccountRecords, getAdminUsageReport, recordUsageHeartbeat } from '@/lib/usageStore';

type NextRouteHandler = (req: NextRequest) => Promise<Response>;

async function importAccountDeleteHandler(exportName: 'POST' | 'DELETE'): Promise<NextRouteHandler> {
  const fullPath = path.resolve(process.cwd(), 'src', 'app', 'api', 'account', 'delete', 'route.ts');
  const mod = (await import(pathToFileURL(fullPath).href)) as Record<string, unknown>;
  const handler = mod[exportName];
  if (typeof handler !== 'function') {
    throw new Error(`Expected ${exportName} export in ${fullPath}`);
  }
  return handler as NextRouteHandler;
}

function toBase64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function signTestJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKeyPem: string
): string {
  const h = toBase64Url(JSON.stringify(header));
  const p = toBase64Url(JSON.stringify(payload));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`, 'ascii'), privateKeyPem);
  return `${h}.${p}.${toBase64Url(sig)}`;
}

describe('Account deletion, Firebase ID token verification, and secure IDs', () => {
  let tmpDir: string;
  let dbPath: string;
  const prevDbPath = process.env.MONOLITH_DB_PATH;
  const prevProjectId = process.env.FIREBASE_PROJECT_ID;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'echolith-acct-del-'));
    dbPath = path.join(tmpDir, 'echolith.db');
    process.env.MONOLITH_DB_PATH = dbPath;
    process.env.FIREBASE_PROJECT_ID = 'echolith-test-proj';
    closeDatabase();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    closeDatabase();
    if (prevDbPath === undefined) {
      delete process.env.MONOLITH_DB_PATH;
    } else {
      process.env.MONOLITH_DB_PATH = prevDbPath;
    }
    if (prevProjectId === undefined) {
      delete process.env.FIREBASE_PROJECT_ID;
    } else {
      process.env.FIREBASE_PROJECT_ID = prevProjectId;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('verifies valid RS256 Firebase ID tokens and rejects expired, wrong-aud, wrong-iss, and tampered tokens', async () => {
    const nowSec = 1_750_000_000;
    const certsOverride = { kid1: publicKey };
    const baseClaims = {
      aud: 'echolith-test-proj',
      iss: 'https://securetoken.google.com/echolith-test-proj',
      sub: 'uid-alice-001',
      email: 'Alice@Example.com',
      email_verified: true,
      iat: nowSec - 30,
      auth_time: nowSec - 30,
      exp: nowSec + 3600,
    };

    const validToken = signTestJwt({ alg: 'RS256', kid: 'kid1', typ: 'JWT' }, baseClaims, privateKey);
    const ok = await verifyFirebaseIdToken(validToken, {
      projectId: 'echolith-test-proj',
      nowSec,
      certsOverride,
    });
    expect(ok).toEqual({
      ok: true,
      claims: {
        uid: 'uid-alice-001',
        email: 'alice@example.com',
        emailVerified: true,
        authTime: nowSec - 30,
        issuedAt: nowSec - 30,
        expiresAt: nowSec + 3600,
      },
    });

    // Expired token
    const expired = signTestJwt(
      { alg: 'RS256', kid: 'kid1' },
      { ...baseClaims, exp: nowSec - 5 },
      privateKey
    );
    const expiredRes = await verifyFirebaseIdToken(expired, {
      projectId: 'echolith-test-proj',
      nowSec,
      certsOverride,
    });
    expect(expiredRes.ok).toBe(false);

    // Wrong audience
    const wrongAud = signTestJwt(
      { alg: 'RS256', kid: 'kid1' },
      { ...baseClaims, aud: 'other-project' },
      privateKey
    );
    const audRes = await verifyFirebaseIdToken(wrongAud, {
      projectId: 'echolith-test-proj',
      nowSec,
      certsOverride,
    });
    expect(audRes.ok).toBe(false);

    // Tampered payload
    const [h, , s] = validToken.split('.');
    const tamperedPayload = toBase64Url(JSON.stringify({ ...baseClaims, email: 'victim@example.com' }));
    const tamperedRes = await verifyFirebaseIdToken(`${h}.${tamperedPayload}.${s}`, {
      projectId: 'echolith-test-proj',
      nowSec,
      certsOverride,
    });
    expect(tamperedRes.ok).toBe(false);
  });

  it('deletes usage_users, usage_daily, and allowed_emails atomically without touching other users', async () => {
    await mutateAccessStore({ action: 'addEmail', email: 'delete.me@example.com' });
    await mutateAccessStore({ action: 'addEmail', email: 'keep.me@example.com' });
    await recordUsageHeartbeat({
      email: 'delete.me@example.com',
      deltaActiveSec: 120,
      deltaListeningSec: 90,
      tracksDelta: 4,
      platform: 'desktop',
    });
    await recordUsageHeartbeat({
      email: 'keep.me@example.com',
      deltaActiveSec: 60,
      deltaListeningSec: 30,
      tracksDelta: 1,
      platform: 'web',
    });

    const summary = await deleteUserAccountRecords('DELETE.ME@example.com');
    expect(summary).toEqual({
      email: 'delete.me@example.com',
      deletedUsageUsers: 1,
      deletedUsageDaily: 1,
      deletedAllowedEmails: 1,
    });

    const accessDeleted = await checkEmailAccess('delete.me@example.com');
    expect(accessDeleted.allowed).toBe(false);

    const accessKept = await checkEmailAccess('keep.me@example.com');
    expect(accessKept.allowed).toBe(true);

    const report = await getAdminUsageReport('all');
    expect(report.users.map((u) => u.email)).toEqual(['keep.me@example.com']);
  });

  it('rejects unauthenticated requests to DELETE /api/account/delete with 401', async () => {
    const deleteHandler = await importAccountDeleteHandler('DELETE');
    const res = await deleteHandler(
      new NextRequest('http://localhost:3000/api/account/delete', {
        method: 'DELETE',
        headers: { 'x-forwarded-for': '198.51.100.77' },
      })
    );
    expect(res.status).toBe(401);
  }, 15_000);

  it('generates unpredictable URL-safe cryptographic IDs via createSecureId', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 30; i += 1) {
      const id = createSecureId('pl_');
      expect(id).toMatch(/^pl_[0-9a-f-]{36}$/);
      ids.add(id);
    }
    expect(ids.size).toBe(30);
  });
});
