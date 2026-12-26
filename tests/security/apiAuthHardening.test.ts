import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mutateAccessStore } from '@/lib/accessStore';
import { closeDatabase } from '@/lib/db/sqlite';
import { getAdminUsageReport } from '@/lib/usageStore';

type NextRouteHandler = (req: NextRequest) => Promise<Response>;

async function importRouteHandler(
  segments: string[],
  exportName: 'GET' | 'POST'
): Promise<NextRouteHandler> {
  const fullPath = path.resolve(process.cwd(), 'src', 'app', 'api', ...segments);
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

function signFirebaseJwt(
  email: string,
  uid: string,
  privateKeyPem: string,
  projectId = 'echolith-test-proj'
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = toBase64Url(JSON.stringify({ alg: 'RS256', kid: 'kid-test', typ: 'JWT' }));
  const payload = toBase64Url(
    JSON.stringify({
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      sub: uid,
      email,
      email_verified: true,
      iat: nowSec - 15,
      auth_time: nowSec - 15,
      exp: nowSec + 3600,
    })
  );
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`, 'ascii'), privateKeyPem);
  return `${header}.${payload}.${toBase64Url(sig)}`;
}

describe('Server API Firebase ID token enforcement and infrastructure hardening', () => {
  let tmpDir: string;
  const prevDbPath = process.env.MONOLITH_DB_PATH;
  const prevProjectId = process.env.FIREBASE_PROJECT_ID;
  const prevAllowedEmails = process.env.NEXT_PUBLIC_ALLOWED_EMAILS;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const globalCerts = globalThis as typeof globalThis & {
    __monolithFirebaseCerts?: { certs: Record<string, string>; expiresAt: number } | null;
    __monolithRateLimit?: unknown;
  };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'echolith-api-auth-'));
    process.env.MONOLITH_DB_PATH = path.join(tmpDir, 'echolith.db');
    process.env.FIREBASE_PROJECT_ID = 'echolith-test-proj';
    process.env.NEXT_PUBLIC_ALLOWED_EMAILS = 'admin@example.com';
    globalCerts.__monolithFirebaseCerts = {
      certs: { 'kid-test': publicKey },
      expiresAt: Date.now() + 60_000,
    };
    delete globalCerts.__monolithRateLimit;
    closeDatabase();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    closeDatabase();
    globalCerts.__monolithFirebaseCerts = null;
    delete globalCerts.__monolithRateLimit;
    if (prevDbPath === undefined) delete process.env.MONOLITH_DB_PATH;
    else process.env.MONOLITH_DB_PATH = prevDbPath;
    if (prevProjectId === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = prevProjectId;
    if (prevAllowedEmails === undefined) delete process.env.NEXT_PUBLIC_ALLOWED_EMAILS;
    else process.env.NEXT_PUBLIC_ALLOWED_EMAILS = prevAllowedEmails;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('prevents email and superAdmin enumeration on GET /api/access/check while honoring verified tokens', async () => {
    await mutateAccessStore({ action: 'setOpenAccess', openAccess: false });
    await mutateAccessStore({ action: 'addEmail', email: 'vip@example.com' });
    const getAccessCheck = await importRouteHandler(['access', 'check', 'route.ts'], 'GET');

    // Anonymous probe for a real superAdmin email must NOT leak superAdmin or allowed status
    const anonAdminRes = await getAccessCheck(
      new NextRequest('http://localhost:3000/api/access/check?email=admin@example.com', {
        method: 'GET',
        headers: { 'x-forwarded-for': '198.51.100.11' },
      })
    );
    expect(anonAdminRes.status).toBe(200);
    const anonAdminBody = (await anonAdminRes.json()) as {
      allowed: boolean;
      openAccess: boolean;
      superAdmin: boolean;
      supporterTier: string;
    };
    expect(anonAdminBody).toMatchObject({
      allowed: false,
      openAccess: false,
      superAdmin: false,
      supporterTier: 'none',
    });

    // Invalid Bearer token is rejected with 401
    const badTokRes = await getAccessCheck(
      new NextRequest('http://localhost:3000/api/access/check', {
        method: 'GET',
        headers: {
          authorization: 'Bearer not-a-real-jwt',
          'x-forwarded-for': '198.51.100.12',
        },
      })
    );
    expect(badTokRes.status).toBe(401);

    // Valid RS256 Bearer token for admin receives verified superAdmin: true and allowed: true
    const adminToken = signFirebaseJwt('admin@example.com', 'uid-admin', privateKey);
    const authAdminRes = await getAccessCheck(
      new NextRequest('http://localhost:3000/api/access/check', {
        method: 'GET',
        headers: {
          authorization: `Bearer ${adminToken}`,
          'x-forwarded-for': '198.51.100.13',
        },
      })
    );
    expect(authAdminRes.status).toBe(200);
    expect(await authAdminRes.json()).toMatchObject({
      allowed: true,
      superAdmin: true,
    });
  }, 15_000);

  it('requires verified Firebase ID token on POST /api/usage/heartbeat and blocks email spoofing', async () => {
    await mutateAccessStore({ action: 'addEmail', email: 'alice@example.com' });
    await mutateAccessStore({ action: 'addEmail', email: 'victim@example.com' });
    const postHeartbeat = await importRouteHandler(['usage', 'heartbeat', 'route.ts'], 'POST');

    // Missing token -> 401
    const unauthRes = await postHeartbeat(
      new NextRequest('http://localhost:3000/api/usage/heartbeat', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '198.51.100.21',
        },
        body: JSON.stringify({ email: 'victim@example.com', deltaListeningSec: 120 }),
      })
    );
    expect(unauthRes.status).toBe(401);

    // Alice tries to write stats under victim's email -> 403
    const aliceToken = signFirebaseJwt('alice@example.com', 'uid-alice', privateKey);
    const spoofRes = await postHeartbeat(
      new NextRequest('http://localhost:3000/api/usage/heartbeat', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${aliceToken}`,
          'x-forwarded-for': '198.51.100.22',
        },
        body: JSON.stringify({ email: 'victim@example.com', deltaListeningSec: 120 }),
      })
    );
    expect(spoofRes.status).toBe(403);

    // Alice writes stats for her own verified email -> 200
    const okRes = await postHeartbeat(
      new NextRequest('http://localhost:3000/api/usage/heartbeat', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${aliceToken}`,
          'x-forwarded-for': '198.51.100.23',
        },
        body: JSON.stringify({
          email: 'alice@example.com',
          deltaActiveSec: 45,
          deltaListeningSec: 30,
          tracksDelta: 1,
          platform: 'web',
          newSession: true,
        }),
      })
    );
    expect(okRes.status).toBe(200);

    const report = await getAdminUsageReport('all');
    const aliceRow = report.users.find((u) => u.email === 'alice@example.com');
    const victimRow = report.users.find((u) => u.email === 'victim@example.com');
    expect(aliceRow).toBeDefined();
    expect(aliceRow?.totalListeningSec).toBe(30);
    expect(aliceRow?.totalTracksPlayed).toBe(1);
    expect(victimRow?.totalListeningSec ?? 0).toBe(0);
    expect(victimRow?.sessionsCount ?? 0).toBe(0);
  }, 15_000);

  it('requires verified Firebase ID token on POST /api/access/redeem and blocks redeeming for another email', async () => {
    const created = await mutateAccessStore({
      action: 'createInvite',
      label: 'Test Invite',
      maxUses: 2,
    });
    const code = created.createdInvite!.code;
    const postRedeem = await importRouteHandler(['access', 'redeem', 'route.ts'], 'POST');

    // Unauthenticated redeem -> 401
    const unauthRes = await postRedeem(
      new NextRequest('http://localhost:3000/api/access/redeem', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '198.51.100.31',
        },
        body: JSON.stringify({ code, email: 'bob@example.com' }),
      })
    );
    expect(unauthRes.status).toBe(401);

    // Mismatched email -> 403
    const bobToken = signFirebaseJwt('bob@example.com', 'uid-bob', privateKey);
    const mismatchRes = await postRedeem(
      new NextRequest('http://localhost:3000/api/access/redeem', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${bobToken}`,
          'x-forwarded-for': '198.51.100.32',
        },
        body: JSON.stringify({ code, email: 'someone.else@example.com' }),
      })
    );
    expect(mismatchRes.status).toBe(403);

    // Matching verified email -> 200
    const okRes = await postRedeem(
      new NextRequest('http://localhost:3000/api/access/redeem', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${bobToken}`,
          'x-forwarded-for': '198.51.100.33',
        },
        body: JSON.stringify({ code, email: 'bob@example.com' }),
      })
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({ ok: true, allowed: true, email: 'bob@example.com' });
  }, 15_000);

  it('enforces non-root Docker user, FIREBASE_PROJECT_ID wiring, and anti-spoofing Caddyfile reference', () => {
    const dockerfile = fs.readFileSync(path.resolve(process.cwd(), 'Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/^\s*USER\s+node\s*$/m);
    expect(dockerfile).not.toContain('chmod 777');

    const compose = fs.readFileSync(path.resolve(process.cwd(), 'docker-compose.yml'), 'utf8');
    expect(compose).toContain('FIREBASE_PROJECT_ID=');
    expect(compose).toContain('TRUST_CADDY_CLIENT_IP_HEADER=');

    const caddyExample = fs.readFileSync(
      path.resolve(process.cwd(), 'deploy', 'Caddyfile.example'),
      'utf8'
    );
    expect(caddyExample).toContain('header_up X-Monolith-Client-Ip {remote_host}');
    expect(caddyExample).toContain('header_up -X-Real-Ip');
    expect(caddyExample).toContain('lb_try_duration');
  });
});
