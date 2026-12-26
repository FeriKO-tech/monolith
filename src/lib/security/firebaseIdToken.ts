// ECHOLITH - Zero-Dependency Firebase ID Token RS256 Verifier (node:crypto)
import crypto from 'node:crypto';

const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const DEFAULT_CERTS_TTL_MS = 60 * 60 * 1000;
const CLOCK_SKEW_SEC = 300;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  authTime?: number;
  issuedAt: number;
  expiresAt: number;
}

export interface VerifyFirebaseTokenOptions {
  projectId?: string;
  nowSec?: number;
  certsOverride?: Record<string, string>;
}

export type FirebaseTokenVerificationResult =
  | { ok: true; claims: VerifiedFirebaseToken }
  | { ok: false; status: number; error: string };

interface CachedCertsState {
  certs: Record<string, string>;
  expiresAt: number;
}

const globalCertsCache = globalThis as typeof globalThis & {
  __monolithFirebaseCerts?: CachedCertsState | null;
};

function decodeBase64UrlToBuffer(segment: string): Buffer | null {
  if (!segment || !/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  try {
    return Buffer.from(padded, 'base64');
  } catch {
    return null;
  }
}

function parseJsonObject(buf: Buffer): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(buf.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parseCacheControlMaxAgeMs(headerVal: string | null): number {
  if (!headerVal) return DEFAULT_CERTS_TTL_MS;
  const match = headerVal.match(/max-age=(\d+)/i);
  if (!match?.[1]) return DEFAULT_CERTS_TTL_MS;
  const secs = Number.parseInt(match[1], 10);
  if (!Number.isFinite(secs) || secs <= 0) return DEFAULT_CERTS_TTL_MS;
  return Math.min(Math.max(secs, 60), 24 * 60 * 60) * 1000;
}

async function fetchFirebasePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const cached = globalCertsCache.__monolithFirebaseCerts;
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.certs;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(FIREBASE_CERTS_URL, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`Google securetoken cert fetch HTTP ${res.status}`);
    }
    const raw: unknown = await res.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Malformed Google securetoken certificate response.');
    }
    const certs: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'string' && v.includes('BEGIN CERTIFICATE')) {
        certs[k] = v;
      }
    }
    if (Object.keys(certs).length === 0) {
      throw new Error('Empty Google securetoken certificate map.');
    }
    const ttlMs = parseCacheControlMaxAgeMs(res.headers.get('cache-control'));
    globalCertsCache.__monolithFirebaseCerts = {
      certs,
      expiresAt: Date.now() + ttlMs,
    };
    return certs;
  } finally {
    clearTimeout(timer);
  }
}

export function extractBearerToken(req: Request): string {
  const header = req.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || '';
}

export function resolveServerFirebaseProjectId(): string {
  return (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    ''
  ).trim();
}

export async function verifyFirebaseIdToken(
  rawToken: string,
  options?: VerifyFirebaseTokenOptions
): Promise<FirebaseTokenVerificationResult> {
  const token = rawToken.trim();
  if (!token || token.length > 8192) {
    return { ok: false, status: 401, error: 'Missing or malformed authorization token.' };
  }

  const projectId = (options?.projectId ?? resolveServerFirebaseProjectId()).trim();
  if (!projectId) {
    return {
      ok: false,
      status: 503,
      error: 'Firebase project ID is not configured on the server.',
    };
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, status: 401, error: 'Malformed JWT structure.' };
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const headerBuf = decodeBase64UrlToBuffer(headerB64);
  const payloadBuf = decodeBase64UrlToBuffer(payloadB64);
  const sigBuf = decodeBase64UrlToBuffer(signatureB64);
  if (!headerBuf || !payloadBuf || !sigBuf) {
    return { ok: false, status: 401, error: 'Invalid base64url JWT encoding.' };
  }

  const header = parseJsonObject(headerBuf);
  const payload = parseJsonObject(payloadBuf);
  if (!header || !payload) {
    return { ok: false, status: 401, error: 'Invalid JWT JSON segments.' };
  }

  if (header.alg !== 'RS256') {
    return { ok: false, status: 401, error: 'Unsupported JWT algorithm.' };
  }
  const kid = typeof header.kid === 'string' ? header.kid.trim() : '';
  if (!kid || kid.length > 128) {
    return { ok: false, status: 401, error: 'Missing JWT key identifier.' };
  }

  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const exp = typeof payload.exp === 'number' ? payload.exp : 0;
  const iat = typeof payload.iat === 'number' ? payload.iat : 0;
  const authTime = typeof payload.auth_time === 'number' ? payload.auth_time : undefined;
  const aud = typeof payload.aud === 'string' ? payload.aud : '';
  const iss = typeof payload.iss === 'string' ? payload.iss : '';
  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const emailVerified = Boolean(payload.email_verified);

  if (aud !== projectId) {
    return { ok: false, status: 401, error: 'Token audience mismatch.' };
  }
  if (iss !== `https://securetoken.google.com/${projectId}`) {
    return { ok: false, status: 401, error: 'Token issuer mismatch.' };
  }
  if (!sub || sub.length > 128) {
    return { ok: false, status: 401, error: 'Token subject is missing.' };
  }
  if (!Number.isFinite(exp) || exp <= nowSec) {
    return { ok: false, status: 401, error: 'Token has expired.' };
  }
  if (!Number.isFinite(iat) || iat > nowSec + CLOCK_SKEW_SEC) {
    return { ok: false, status: 401, error: 'Token issued-at timestamp is invalid.' };
  }
  if (authTime !== undefined && (!Number.isFinite(authTime) || authTime > nowSec + CLOCK_SKEW_SEC)) {
    return { ok: false, status: 401, error: 'Token auth_time timestamp is invalid.' };
  }
  if (!email || !EMAIL_RE.test(email)) {
    return { ok: false, status: 401, error: 'Token does not contain a valid email claim.' };
  }

  let certPem: string | undefined;
  if (options?.certsOverride) {
    certPem = options.certsOverride[kid];
  } else {
    try {
      let certs = await fetchFirebasePublicCerts(false);
      certPem = certs[kid];
      if (!certPem) {
        certs = await fetchFirebasePublicCerts(true);
        certPem = certs[kid];
      }
    } catch {
      return {
        ok: false,
        status: 503,
        error: 'Unable to fetch Firebase token verification certificates.',
      };
    }
  }

  if (!certPem) {
    return { ok: false, status: 401, error: 'Unknown signing key identifier.' };
  }

  try {
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'ascii');
    const verified = crypto.verify('RSA-SHA256', signingInput, certPem, sigBuf);
    if (!verified) {
      return { ok: false, status: 401, error: 'Invalid token signature.' };
    }
  } catch {
    return { ok: false, status: 401, error: 'Token signature verification failed.' };
  }

  return {
    ok: true,
    claims: {
      uid: sub,
      email,
      emailVerified,
      ...(authTime !== undefined ? { authTime } : {}),
      issuedAt: iat,
      expiresAt: exp,
    },
  };
}
