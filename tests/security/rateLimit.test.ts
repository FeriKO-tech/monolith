import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  checkRateLimit,
  getClientIp,
  guardApiRequest,
  peekRateLimit,
} from '@/lib/rateLimit';

function makeReq(
  headers: Record<string, string> = {},
  url = 'https://monolith-node.duckdns.org/api/test'
): NextRequest {
  return new NextRequest(url, { headers });
}

function resetGlobalRateLimitStore(): void {
  const g = globalThis as typeof globalThis & { __monolithRateLimit?: unknown };
  delete g.__monolithRateLimit;
}

function getGlobalBucketCount(): number {
  const g = globalThis as typeof globalThis & {
    __monolithRateLimit?: { entries: Map<string, unknown> };
  };
  return g.__monolithRateLimit?.entries.size ?? 0;
}

describe('rateLimit - getClientIp & spoofing defense', () => {
  const prevTrustHeader = process.env.TRUST_CADDY_CLIENT_IP_HEADER;

  afterEach(() => {
    if (prevTrustHeader === undefined) {
      delete process.env.TRUST_CADDY_CLIENT_IP_HEADER;
    } else {
      process.env.TRUST_CADDY_CLIENT_IP_HEADER = prevTrustHeader;
    }
  });

  it('ignores spoofed x-monolith-client-ip and x-real-ip by default and uses rightmost peer IP from x-forwarded-for', () => {
    delete process.env.TRUST_CADDY_CLIENT_IP_HEADER;
    const req = makeReq({
      'x-monolith-client-ip': '198.51.100.42',
      'x-real-ip': '203.0.113.9',
      'x-forwarded-for': '192.0.2.1, 203.0.113.88',
    });
    expect(getClientIp(req)).toBe('203.0.113.88');
  });

  it('prefers trusted x-monolith-client-ip only when TRUST_CADDY_CLIENT_IP_HEADER=1', () => {
    process.env.TRUST_CADDY_CLIENT_IP_HEADER = '1';
    const req = makeReq({
      'x-monolith-client-ip': '198.51.100.42',
      'x-real-ip': '203.0.113.9',
      'x-forwarded-for': '192.0.2.1, 203.0.113.88',
    });
    expect(getClientIp(req)).toBe('198.51.100.42');
  });

  it('rejects invalid x-monolith-client-ip values and falls back safely', () => {
    process.env.TRUST_CADDY_CLIENT_IP_HEADER = '1';
    const req = makeReq({
      'x-monolith-client-ip': '999.999.1.1; rm -rf /',
      'x-real-ip': '203.0.113.10',
    });
    expect(getClientIp(req)).toBe('203.0.113.10');
  });

  it('ignores spoofed leftmost x-forwarded-for entries and picks rightmost peer IP when x-real-ip is loopback', () => {
    const req1 = makeReq({
      'x-real-ip': '127.0.0.1',
      'x-forwarded-for': '1.2.3.4, 5.6.7.8, 203.0.113.55',
    });
    const req2 = makeReq({
      'x-real-ip': '::1',
      'x-forwarded-for': '9.9.9.9, 203.0.113.55',
    });
    expect(getClientIp(req1)).toBe('203.0.113.55');
    expect(getClientIp(req2)).toBe('203.0.113.55');
  });

  it('falls back to rightmost valid loopback IP when x-forwarded-for contains only loopbacks', () => {
    const req = makeReq({
      'x-forwarded-for': 'garbage, ::ffff:127.0.0.1, 127.0.0.1',
    });
    expect(getClientIp(req)).toBe('127.0.0.1');
  });

  it('normalizes IPv4 with port, bracketed IPv6 with port, and accepts IPv4-mapped IPv6 addresses', () => {
    expect(getClientIp(makeReq({ 'x-real-ip': '203.0.113.7:54321' }))).toBe('203.0.113.7');
    expect(getClientIp(makeReq({ 'x-real-ip': '[2001:db8::1]:443' }))).toBe('2001:db8::1');
    expect(getClientIp(makeReq({ 'x-real-ip': '::ffff:198.51.100.7' }))).toBe('::ffff:198.51.100.7');
    expect(getClientIp(makeReq({ 'x-real-ip': '127.0.0.1' }))).toBe('127.0.0.1');
  });

  it('ignores untrusted CF-Connecting-IP header and defaults to 127.0.0.1 when no valid headers exist', () => {
    const req = makeReq({ 'cf-connecting-ip': '198.51.100.99' });
    expect(getClientIp(req)).toBe('127.0.0.1');

    const huge = makeReq({ 'x-real-ip': 'a'.repeat(80), 'x-forwarded-for': 'not-valid' });
    expect(getClientIp(huge)).toBe('127.0.0.1');
  });
});

describe('rateLimit - windowing, isolation, peek, CORS guard, and memory bounds', () => {
  const prevTrustHeader = process.env.TRUST_CADDY_CLIENT_IP_HEADER;

  beforeEach(() => {
    process.env.TRUST_CADDY_CLIENT_IP_HEADER = '1';
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    resetGlobalRateLimitStore();
  });

  afterEach(() => {
    if (prevTrustHeader === undefined) {
      delete process.env.TRUST_CADDY_CLIENT_IP_HEADER;
    } else {
      process.env.TRUST_CADDY_CLIENT_IP_HEADER = prevTrustHeader;
    }
    vi.useRealTimers();
    resetGlobalRateLimitStore();
  });

  it('enforces limit within window, returns 429 with Retry-After and no-store, and resets after window expiry', async () => {
    const req = makeReq({ 'x-monolith-client-ip': '203.0.113.10' });

    expect(checkRateLimit(req, 'search', 3, 10_000)).toBeNull();
    expect(checkRateLimit(req, 'search', 3, 10_000)).toBeNull();
    expect(checkRateLimit(req, 'search', 3, 10_000)).toBeNull();

    const blocked = checkRateLimit(req, 'search', 3, 10_000);
    expect(blocked).not.toBeNull();
    expect(blocked!.status).toBe(429);
    expect(blocked!.headers.get('Cache-Control')).toBe('no-store');
    expect(Number(blocked!.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    const body = (await blocked!.json()) as { error: string; retryAfter: number };
    expect(body.error).toContain('Rate limit exceeded');
    expect(body.retryAfter).toBeGreaterThanOrEqual(1);

    // Advance past window -> quota resets cleanly
    vi.advanceTimersByTime(10_001);
    expect(checkRateLimit(req, 'search', 3, 10_000)).toBeNull();
  });

  it('isolates different routes/scopes and different IPs, while forged XFF leftmost entries share the same bucket', () => {
    // Two requests with different forged leftmost IPs but same rightmost peer IP must share bucket
    const spoof1 = makeReq({ 'x-forwarded-for': '10.0.0.1, 198.51.100.20' });
    const spoof2 = makeReq({ 'x-forwarded-for': '10.0.0.2, 198.51.100.20' });
    const spoof3 = makeReq({ 'x-forwarded-for': '10.0.0.3, 198.51.100.20' });

    expect(checkRateLimit(spoof1, 'stream', 2, 60_000)).toBeNull();
    expect(checkRateLimit(spoof2, 'stream', 2, 60_000)).toBeNull();
    expect(checkRateLimit(spoof3, 'stream', 2, 60_000)?.status).toBe(429);

    // Different scope for the same IP still has fresh quota
    expect(checkRateLimit(spoof3, 'lyrics', 2, 60_000)).toBeNull();

    // Different real IP on the same scope still has fresh quota
    const otherIp = makeReq({ 'x-forwarded-for': '10.0.0.3, 198.51.100.21' });
    expect(checkRateLimit(otherIp, 'stream', 2, 60_000)).toBeNull();
  });

  it('peekRateLimit inspects quota without consuming attempts or extending the block window', async () => {
    const req = makeReq({ 'x-monolith-client-ip': '203.0.113.50' });

    // Peeking repeatedly must never consume quota
    expect(peekRateLimit(req, 'peek-test', 2, 30_000)).toBeNull();
    expect(peekRateLimit(req, 'peek-test', 2, 30_000)).toBeNull();
    expect(peekRateLimit(req, 'peek-test', 2, 30_000)).toBeNull();

    expect(checkRateLimit(req, 'peek-test', 2, 30_000)).toBeNull();
    expect(peekRateLimit(req, 'peek-test', 2, 30_000)).toBeNull();

    expect(checkRateLimit(req, 'peek-test', 2, 30_000)).toBeNull();
    const peekBlocked = peekRateLimit(req, 'peek-test', 2, 30_000);
    expect(peekBlocked?.status).toBe(429);
    expect(peekBlocked?.headers.get('Cache-Control')).toBe('no-store');
    expect(Number(peekBlocked?.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    const body = (await peekBlocked!.json()) as { error: string; retryAfter: number };
    expect(body.retryAfter).toBeGreaterThanOrEqual(1);

    vi.advanceTimersByTime(30_001);
    expect(peekRateLimit(req, 'peek-test', 2, 30_000)).toBeNull();
  });

  it('guardApiRequest rejects disallowed origins with 403 and attaches CORS headers on allowed 429', () => {
    const evilReq = makeReq({
      origin: 'https://evil.example',
      'x-monolith-client-ip': '203.0.113.77',
    });
    const corsBlocked = guardApiRequest(evilReq, 'guarded', 1, 60_000);
    expect(corsBlocked?.status).toBe(403);
    expect(corsBlocked?.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // Because 403 returned before checkRateLimit, the allowed request still has its full quota
    const okReq = makeReq({
      origin: 'https://echolith.web.app',
      'x-monolith-client-ip': '203.0.113.77',
    });
    expect(guardApiRequest(okReq, 'guarded', 1, 60_000)).toBeNull();

    const rateBlocked = guardApiRequest(okReq, 'guarded', 1, 60_000);
    expect(rateBlocked?.status).toBe(429);
    expect(rateBlocked?.headers.get('Access-Control-Allow-Origin')).toBe('https://echolith.web.app');
  });

  it('caps in-memory buckets under IP flood and prunes expired stale buckets', () => {
    // Simulate 4,300 unique IPs flooding the node
    for (let i = 0; i < 4300; i++) {
      const a = (i >> 8) & 0xff;
      const b = i & 0xff;
      const req = makeReq({ 'x-monolith-client-ip': `198.51.${a}.${b}` });
      checkRateLimit(req, 'flood', 5, 60_000);
    }

    // Hard trim before insert bounds store at HARD_MAX_BUCKETS + 1 (4001)
    expect(getGlobalBucketCount()).toBeLessThanOrEqual(4001);

    // Advance past STALE_BUCKET_MS (5 min) and PRUNE_INTERVAL_MS (2 min)
    vi.advanceTimersByTime(6 * 60 * 1000);
    const freshReq = makeReq({ 'x-monolith-client-ip': '203.0.113.250' });
    expect(checkRateLimit(freshReq, 'flood', 5, 60_000)).toBeNull();

    // All stale buckets must be evicted, leaving only the single fresh bucket
    expect(getGlobalBucketCount()).toBe(1);
  });
});
