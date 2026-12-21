import { describe, expect, it, vi } from 'vitest';
import {
  buildLogEntry,
  formatLogEntry,
  getRequestId,
  maskEmailAddress,
  redactSensitiveData,
  serverLog,
} from '@/lib/observability/serverLogger';

describe('observability/serverLogger', () => {
  it('redacts tokens, cookies, apiKeys, authorizations, secrets, passwords, and masks emails', () => {
    const rawMeta = {
      token: 'super-secret-admin-token-999',
      authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
      cookie: 'SID=abc123; HSID=def456',
      apiKey: 'gsk_live_secret_groq_key_12345',
      password: 'MyPassword!2026',
      clientSecret: 'shh_secret_value',
      email: 'alice.smith@example.com',
      nested: {
        headers: {
          Authorization: 'Bearer another_secret_token',
          'Set-Cookie': 'session=xyz',
        },
        upstreamUrl: 'https://example.com/api?api_key=leak999&sig=deadbeef&id=123',
        note: 'Contact bob.jones@domain.org with Bearer my_inline_jwt_token',
      },
      safeCount: 42,
    };

    const entry = buildLogEntry('info', {
      event: 'test_redaction',
      requestId: 'req-abc123',
      route: '/api/admin/access',
      status: 200,
      durationMs: 12.34,
      meta: rawMeta,
    });

    const ndjson = formatLogEntry(entry, 'ndjson');

    // Must be single-line valid JSON
    expect(ndjson.includes('\n')).toBe(false);
    const parsed = JSON.parse(ndjson);

    expect(parsed.level).toBe('info');
    expect(parsed.event).toBe('test_redaction');
    expect(parsed.requestId).toBe('req-abc123');
    expect(parsed.route).toBe('/api/admin/access');
    expect(parsed.status).toBe(200);
    expect(parsed.durationMs).toBe(12.3);
    expect(typeof parsed.ts).toBe('string');

    // No raw secret or raw email may ever appear anywhere in the serialized log line
    const forbiddenSubstrings = [
      'super-secret-admin-token-999',
      'eyJhbGciOiJIUzI1NiJ9',
      'SID=abc123',
      'gsk_live_secret_groq_key_12345',
      'MyPassword!2026',
      'shh_secret_value',
      'another_secret_token',
      'session=xyz',
      'leak999',
      'deadbeef',
      'my_inline_jwt_token',
      'alice.smith@example.com',
      'bob.jones@domain.org',
    ];
    for (const secret of forbiddenSubstrings) {
      expect(ndjson).not.toContain(secret);
    }

    expect(parsed.meta.token).toBe('[REDACTED]');
    expect(parsed.meta.authorization).toBe('[REDACTED]');
    expect(parsed.meta.cookie).toBe('[REDACTED]');
    expect(parsed.meta.apiKey).toBe('[REDACTED]');
    expect(parsed.meta.password).toBe('[REDACTED]');
    expect(parsed.meta.clientSecret).toBe('[REDACTED]');
    expect(parsed.meta.email).toBe('al***@example.com');
    expect(parsed.meta.nested.note).toContain('bo***@domain.org');
    expect(parsed.meta.nested.note).toContain('Bearer [REDACTED]');
    expect(parsed.meta.safeCount).toBe(42);
  });

  it('handles circular references safely without throwing', () => {
    const obj: Record<string, unknown> = { ok: true };
    obj.self = obj;
    const sanitized = redactSensitiveData(obj) as Record<string, unknown>;
    expect(sanitized.ok).toBe(true);
    expect(sanitized.self).toBe('[Circular]');
  });

  it('masks short and normal emails cleanly', () => {
    expect(maskEmailAddress('a@b.io')).toBe('a***@b.io');
    expect(maskEmailAddress('ab@b.io')).toBe('a***@b.io');
    expect(maskEmailAddress('alice@echolith.app')).toBe('al***@echolith.app');
  });

  it('reuses valid incoming X-Request-Id, rejects invalid ones, and caches per request', () => {
    const validReq = new Request('https://echolith.web.app/api/health', {
      headers: { 'x-request-id': 'cli-req_42.9' },
    });
    expect(getRequestId(validReq)).toBe('cli-req_42.9');
    expect(getRequestId(validReq)).toBe('cli-req_42.9');

    const invalidReq = new Request('https://echolith.web.app/api/health', {
      headers: { 'x-request-id': 'bad id with spaces; DROP TABLE' },
    });
    const generated = getRequestId(invalidReq);
    expect(generated.length).toBe(12);
    expect(getRequestId(invalidReq)).toBe(generated);

    const noHeaderReq = new Request('https://echolith.web.app/api/health');
    expect(getRequestId(noHeaderReq).length).toBe(12);
  });

  it('writes single-line NDJSON via serverLog in ndjson mode', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    serverLog.info(
      {
        event: 'shutdown_complete',
        durationMs: 18,
        meta: { signal: 'SIGTERM', apiKey: 'hidden_key_123' },
      },
      'ndjson'
    );
    expect(spy).toHaveBeenCalledTimes(1);
    const written = String(spy.mock.calls[0][0]);
    expect(written).not.toContain('hidden_key_123');
    const obj = JSON.parse(written);
    expect(obj.event).toBe('shutdown_complete');
    expect(obj.meta.apiKey).toBe('[REDACTED]');
    spy.mockRestore();
  });
});
