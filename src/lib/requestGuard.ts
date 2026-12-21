// MONOLITH — Request Body Size Guards (Streaming Anti-OOM) & SSRF URL Validation
import { NextRequest, NextResponse } from 'next/server';
import { corsJson } from './cors';
import { getRequestId } from './observability/serverLogger';
import type { ValidationIssue } from './validation/apiSchemas';

export const REQUEST_BODY_LIMITS = {
  standard: 64 * 1024, // 64 KB
  lyricsTranslate: 128 * 1024, // 128 KB
  adminCookies: 512 * 1024, // 512 KB
} as const;

export class PayloadTooLargeError extends Error {
  readonly status = 413;
  readonly code = 'PAYLOAD_TOO_LARGE';
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`Payload too large (limit: ${maxBytes} bytes)`);
    this.name = 'PayloadTooLargeError';
    this.maxBytes = maxBytes;
  }
}

export class InvalidJsonBodyError extends Error {
  readonly status = 400;
  readonly code = 'INVALID_JSON';

  constructor(message = 'Invalid JSON request body') {
    super(message);
    this.name = 'InvalidJsonBodyError';
  }
}

export function isPayloadTooLargeError(err: unknown): err is PayloadTooLargeError {
  return (
    err instanceof PayloadTooLargeError ||
    (Boolean(err) &&
      typeof err === 'object' &&
      (err as { code?: string; status?: number }).code === 'PAYLOAD_TOO_LARGE')
  );
}

export function payloadTooLargeResponse(
  req: NextRequest,
  maxBytes?: number
): NextResponse {
  const limitLabel = maxBytes ? ` (max ${Math.round(maxBytes / 1024)} KB)` : '';
  const requestId = getRequestId(req);
  return corsJson(
    { error: `Payload too large${limitLabel}`, code: 'PAYLOAD_TOO_LARGE', requestId },
    { status: 413, headers: { 'Cache-Control': 'no-store' } },
    req
  );
}

export function validationErrorResponse(
  req: NextRequest,
  error: string,
  issues?: ValidationIssue[],
  options?: { includeOkFalse?: boolean }
): NextResponse {
  const requestId = getRequestId(req);
  return corsJson(
    {
      ...(options?.includeOkFalse ? { ok: false } : {}),
      error,
      code: 'VALIDATION_ERROR',
      requestId,
      ...(issues && issues.length > 0 ? { issues: issues.slice(0, 8) } : {}),
    },
    { status: 400, headers: { 'Cache-Control': 'no-store' } },
    req
  );
}

/**
 * Read a request body as UTF-8 text with a strict streaming byte cap.
 * Rejects immediately on Content-Length overflow and cancels the stream reader
 * on chunked-transfer overflow so large bodies cannot OOM the server.
 */
export async function readTextWithLimit(
  req: Request,
  maxBytes: number
): Promise<string> {
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader.trim(), 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
  }

  if (!req.body) {
    return '';
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore stream cancel errors
        }
        throw new PayloadTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Already released or canceled
    }
  }

  if (chunks.length === 0) return '';

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder('utf-8').decode(merged);
}

/**
 * Read and parse a JSON request body with a strict streaming byte limit.
 */
export async function readJsonWithLimit<T = unknown>(
  req: Request,
  maxBytes: number
): Promise<T> {
  const raw = await readTextWithLimit(req, maxBytes);
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new InvalidJsonBodyError('Empty JSON request body');
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new InvalidJsonBodyError('Invalid JSON request body');
  }
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;

  const [a, b] = nums;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud IMDS
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  return false;
}

function isBlockedIpv6(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host.includes(':')) return false;

  // ::1 loopback, :: unspecified
  if (host === '::1' || host === '::' || host === '0:0:0:0:0:0:0:1') return true;
  // Unique local addresses fc00::/7 (fc.. / fd..)
  if (/^f[cd][0-9a-f]{2}:/i.test(host)) return true;
  // Link-local fe80::/10
  if (/^fe[89ab][0-9a-f]:/i.test(host)) return true;
  // IPv4-mapped IPv6 ::ffff:a.b.c.d or ::ffff:xxxx:xxxx
  const v4Mapped = host.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (v4Mapped) {
    return isBlockedIpv4(v4Mapped[1]);
  }
  if (host.startsWith('::ffff:')) return true;
  return false;
}

/**
 * Validates that a target URL is strictly HTTPS and does not resolve to
 * localhost, loopback, RFC1918/private ranges, cloud metadata IMDS, IPv6 ULA/loopback,
 * or internal single-label Docker/DNS hostnames without a dot.
 */
export function isSafePublicHttpsUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;

    const hostname = parsed.hostname.trim().toLowerCase().replace(/\.$/, '');
    if (!hostname) return null;

    if (
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal')
    ) {
      return null;
    }

    // Block IPv6 private/loopback/ULA addresses
    if (hostname.includes(':') || hostname.startsWith('[')) {
      if (isBlockedIpv6(hostname)) return null;
      return parsed;
    }

    // Block single-label internal hostnames (e.g. bgutil-provider, metadata)
    if (!hostname.includes('.')) return null;

    // Block integer/hex/octal IP obfuscation like http://2130706433 or 0x7f000001
    if (/^(?:0x[0-9a-f]+|\d+)$/i.test(hostname)) return null;

    // Block IPv4 private/loopback/link-local/IMDS ranges
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) {
      if (isBlockedIpv4(hostname)) return null;
    }

    return parsed;
  } catch {
    return null;
  }
}
