import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockNotifyTelegramAlert } = vi.hoisted(() => ({
  mockNotifyTelegramAlert: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/telegramAlerts', () => ({
  notifyTelegramAlert: mockNotifyTelegramAlert,
}));

import { verifyAdminRequest } from '@/lib/adminAuth';

function makeAdminReq(
  headers: Record<string, string> = {},
  url = 'https://monolith-node.duckdns.org/api/admin/metrics'
): NextRequest {
  return new NextRequest(url, { headers });
}

function resetAdminGlobals(): void {
  const g = globalThis as typeof globalThis & {
    __monolithRateLimit?: unknown;
    __monolithAdminAuthFailures?: unknown;
  };
  delete g.__monolithRateLimit;
  delete g.__monolithAdminAuthFailures;
}

describe('adminAuth - verifyAdminRequest', () => {
  const originalToken = process.env.MONOLITH_ADMIN_TOKEN;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    resetAdminGlobals();
    mockNotifyTelegramAlert.mockClear();
  });

  afterEach(() => {
    if (originalToken === undefined) {
      delete process.env.MONOLITH_ADMIN_TOKEN;
    } else {
      process.env.MONOLITH_ADMIN_TOKEN = originalToken;
    }
    vi.useRealTimers();
    resetAdminGlobals();
  });

  it('returns 503 when MONOLITH_ADMIN_TOKEN is unset or blank', async () => {
    delete process.env.MONOLITH_ADMIN_TOKEN;
    const res1 = verifyAdminRequest(
      makeAdminReq({ authorization: 'Bearer anything' }),
      'admin-metrics'
    );
    expect(res1?.status).toBe(503);
    expect(res1?.headers.get('Cache-Control')).toBe('no-store');
    expect((await res1!.json()) as { error: string }).toMatchObject({
      error: expect.stringContaining('MONOLITH_ADMIN_TOKEN'),
    });

    process.env.MONOLITH_ADMIN_TOKEN = '   ';
    const res2 = verifyAdminRequest(
      makeAdminReq({ authorization: 'Bearer anything' }),
      'admin-metrics'
    );
    expect(res2?.status).toBe(503);
  });

  it('returns 401 when Authorization header is missing, empty, or malformed', () => {
    process.env.MONOLITH_ADMIN_TOKEN = 'super-secret-admin-token-42';

    expect(verifyAdminRequest(makeAdminReq({}), 'admin-health')?.status).toBe(401);
    expect(verifyAdminRequest(makeAdminReq({ authorization: '' }), 'admin-health')?.status).toBe(
      401
    );
    expect(
      verifyAdminRequest(makeAdminReq({ authorization: 'Basic dXNlcjpwYXNz' }), 'admin-health')
        ?.status
    ).toBe(401);
    expect(
      verifyAdminRequest(
        makeAdminReq({ authorization: 'Token super-secret-admin-token-42' }),
        'admin-health'
      )?.status
    ).toBe(401);
    expect(
      verifyAdminRequest(makeAdminReq({ authorization: 'Bearer' }), 'admin-health')?.status
    ).toBe(401);
    expect(
      verifyAdminRequest(makeAdminReq({ authorization: 'Bearer    ' }), 'admin-health')?.status
    ).toBe(401);
  });

  it('returns 401 for wrong tokens of equal or different lengths without timing/length errors', () => {
    process.env.MONOLITH_ADMIN_TOKEN = 'exact-secret-123456';

    const wrongSameLen = verifyAdminRequest(
      makeAdminReq({
        authorization: 'Bearer exact-secret-123457',
        'x-monolith-client-ip': '203.0.113.11',
      }),
      'admin-metrics'
    );
    expect(wrongSameLen?.status).toBe(401);
    expect(wrongSameLen?.headers.get('Cache-Control')).toBe('no-store');

    const wrongDiffLen = verifyAdminRequest(
      makeAdminReq({
        authorization: 'Bearer short',
        'x-monolith-client-ip': '203.0.113.11',
      }),
      'admin-metrics'
    );
    expect(wrongDiffLen?.status).toBe(401);
  });

  it('authorizes exact matching token including case-insensitive Bearer scheme and surrounding whitespace', () => {
    process.env.MONOLITH_ADMIN_TOKEN = '  my-real-token-999  ';

    const resStandard = verifyAdminRequest(
      makeAdminReq({
        authorization: 'Bearer my-real-token-999',
        'x-monolith-client-ip': '203.0.113.20',
      }),
      'admin-metrics'
    );
    expect(resStandard).toBeNull();

    const resLower = verifyAdminRequest(
      makeAdminReq({
        authorization: 'bearer   my-real-token-999   ',
        'x-monolith-client-ip': '203.0.113.20',
      }),
      'admin-health'
    );
    expect(resLower).toBeNull();
    expect(mockNotifyTelegramAlert).not.toHaveBeenCalled();
  });

  it('rejects disallowed Origin with 403 before token verification', () => {
    process.env.MONOLITH_ADMIN_TOKEN = 'secret-token';
    const res = verifyAdminRequest(
      makeAdminReq({
        origin: 'https://attacker.invalid',
        authorization: 'Bearer secret-token',
      }),
      'admin-metrics'
    );
    expect(res?.status).toBe(403);
  });

  it('triggers Telegram brute-force alert at 5 failed attempts in 60s and respects 10-minute cooldown', () => {
    process.env.MONOLITH_ADMIN_TOKEN = 'secret-token';
    const ip = '198.51.100.77';

    for (let i = 0; i < 4; i++) {
      const res = verifyAdminRequest(
        makeAdminReq({ authorization: 'Bearer wrong', 'x-monolith-client-ip': ip }),
        'admin-metrics'
      );
      expect(res?.status).toBe(401);
    }
    expect(mockNotifyTelegramAlert).not.toHaveBeenCalled();

    // 5th failure within 60s triggers the alert
    const fifth = verifyAdminRequest(
      makeAdminReq({ authorization: 'Bearer wrong', 'x-monolith-client-ip': ip }),
      'admin-metrics'
    );
    expect(fifth?.status).toBe(401);
    expect(mockNotifyTelegramAlert).toHaveBeenCalledTimes(1);
    expect(mockNotifyTelegramAlert).toHaveBeenCalledWith(
      'admin_bruteforce',
      expect.stringContaining(ip),
      10 * 60_000
    );

    // 6th failure inside 10-minute cooldown does NOT re-alert
    const sixth = verifyAdminRequest(
      makeAdminReq({ authorization: 'Bearer wrong', 'x-monolith-client-ip': ip }),
      'admin-metrics'
    );
    expect(sixth?.status).toBe(401);
    expect(mockNotifyTelegramAlert).toHaveBeenCalledTimes(1);

    // After 10+ minutes cooldown and fresh window, another 5 failures alert again
    vi.advanceTimersByTime(11 * 60 * 1000);
    for (let i = 0; i < 5; i++) {
      verifyAdminRequest(
        makeAdminReq({ authorization: 'Bearer wrong-again', 'x-monolith-client-ip': ip }),
        'admin-metrics'
      );
    }
    expect(mockNotifyTelegramAlert).toHaveBeenCalledTimes(2);
  });

  it('shares a unified admin-auth rate-limit bucket across all admin routes', () => {
    process.env.MONOLITH_ADMIN_TOKEN = 'secret-token';
    const ip = '203.0.113.88';

    // RATE_LIMITS.admin is 20 req/min across all admin endpoints combined
    for (let i = 0; i < 10; i++) {
      expect(
        verifyAdminRequest(
          makeAdminReq({ authorization: 'Bearer secret-token', 'x-monolith-client-ip': ip }),
          'admin-route-a'
        )
      ).toBeNull();
    }
    for (let i = 0; i < 10; i++) {
      expect(
        verifyAdminRequest(
          makeAdminReq({ authorization: 'Bearer secret-token', 'x-monolith-client-ip': ip }),
          'admin-route-b'
        )
      ).toBeNull();
    }

    // 21st request on yet another admin route is rate-limited with 429
    const blocked = verifyAdminRequest(
      makeAdminReq({ authorization: 'Bearer secret-token', 'x-monolith-client-ip': ip }),
      'admin-route-c'
    );
    expect(blocked?.status).toBe(429);
  });

  it('caps tracked admin auth failure IP map under distributed brute-force flood', () => {
    process.env.MONOLITH_ADMIN_TOKEN = 'secret-token';

    // Simulate > 500 distinct IPs sending invalid tokens
    for (let i = 0; i < 520; i++) {
      const a = (i >> 8) & 0xff;
      const b = i & 0xff;
      const res = verifyAdminRequest(
        makeAdminReq({
          authorization: 'Bearer wrong',
          'x-monolith-client-ip': `198.51.${a}.${b}`,
        }),
        'admin-metrics'
      );
      expect(res?.status).toBe(401);
    }

    const g = globalThis as typeof globalThis & {
      __monolithAdminAuthFailures?: Map<string, unknown>;
    };
    expect(g.__monolithAdminAuthFailures?.size).toBeLessThanOrEqual(501);

    // Advance past 60s window and verify stale entries are pruned on overflow
    vi.advanceTimersByTime(65_000);
    verifyAdminRequest(
      makeAdminReq({
        authorization: 'Bearer wrong',
        'x-monolith-client-ip': '203.0.113.251',
      }),
      'admin-metrics'
    );
    expect(g.__monolithAdminAuthFailures?.size).toBe(1);
  });
});
