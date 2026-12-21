import { describe, expect, it } from 'vitest';
import {
  classifyGatewayClose,
  computeReconnectDelayMs,
  DEFAULT_GATEWAY_URL,
  formatUptimeDuration,
  normalizeResumeGatewayUrl,
  selectGatewayConnectUrl,
} from '../../discord-bot/src/gatewayPolicy.js';

const classifyClose = classifyGatewayClose as (params: {
  code: number;
  reason?: string;
  localTrigger?: string | null;
  rapid4000Streak?: number;
}) => {
  fatal: boolean;
  resetSession: boolean;
  cause: string;
};

describe('discord-bot gatewayPolicy', () => {
  it('normalizes resume_gateway_url with v=10&encoding=json and rejects non-WebSocket schemes', () => {
    expect(normalizeResumeGatewayUrl('wss://gateway-us-east1-d.discord.gg')).toBe(
      'wss://gateway-us-east1-d.discord.gg/?v=10&encoding=json'
    );
    expect(normalizeResumeGatewayUrl('wss://gateway-us-east1-d.discord.gg/?v=9&encoding=etf')).toBe(
      'wss://gateway-us-east1-d.discord.gg/?v=10&encoding=json'
    );
    expect(normalizeResumeGatewayUrl('https://gateway.discord.gg')).toBeNull();
    expect(normalizeResumeGatewayUrl('')).toBeNull();
    expect(normalizeResumeGatewayUrl('not-a-url')).toBeNull();
  });

  it('selects resumeGatewayUrl only when sessionId, lastSeq (including 0), and URL are present', () => {
    const resumeUrl = 'wss://gateway-us-east1-d.discord.gg/?v=10&encoding=json';

    expect(
      selectGatewayConnectUrl({ sessionId: 'sess-1', lastSeq: 42, resumeGatewayUrl: resumeUrl })
    ).toBe(resumeUrl);
    expect(
      selectGatewayConnectUrl({ sessionId: 'sess-1', lastSeq: 0, resumeGatewayUrl: resumeUrl })
    ).toBe(resumeUrl);

    expect(
      selectGatewayConnectUrl({ sessionId: null, lastSeq: 42, resumeGatewayUrl: resumeUrl })
    ).toBe(DEFAULT_GATEWAY_URL);
    expect(
      selectGatewayConnectUrl({ sessionId: 'sess-1', lastSeq: null, resumeGatewayUrl: resumeUrl })
    ).toBe(DEFAULT_GATEWAY_URL);
    expect(
      selectGatewayConnectUrl({ sessionId: 'sess-1', lastSeq: 42, resumeGatewayUrl: null })
    ).toBe(DEFAULT_GATEWAY_URL);
  });

  it('computes exponential reconnect backoff (2s -> 5s -> 15s -> 30s) with +/-20% jitter', () => {
    // Midpoint random (0.5) => exact base values
    expect(computeReconnectDelayMs(0, () => 0.5)).toBe(2000);
    expect(computeReconnectDelayMs(1, () => 0.5)).toBe(5000);
    expect(computeReconnectDelayMs(2, () => 0.5)).toBe(15000);
    expect(computeReconnectDelayMs(3, () => 0.5)).toBe(30000);
    // Clamped at 30s cap for higher attempts
    expect(computeReconnectDelayMs(9, () => 0.5)).toBe(30000);

    // Lower (-20%) and upper (+20%) jitter bounds
    expect(computeReconnectDelayMs(0, () => 0)).toBe(1600);
    expect(computeReconnectDelayMs(0, () => 1)).toBe(2400);
    expect(computeReconnectDelayMs(3, () => 0)).toBe(24000);
    expect(computeReconnectDelayMs(3, () => 1)).toBe(36000);

    // Negative / invalid attempt safely defaults to step 0
    expect(computeReconnectDelayMs(-5, () => 0.5)).toBe(2000);
  });

  it('resets session on 4007/4009, fatal 4004, and rapid 4000 streaks while preserving OP 7 reconnects', () => {
    expect(classifyClose({ code: 4004 })).toEqual({
      fatal: true,
      resetSession: true,
      cause: 'authentication failed (4004)',
    });

    expect(classifyClose({ code: 4007, reason: 'Invalid seq' })).toEqual({
      fatal: false,
      resetSession: true,
      cause: 'server closed 4007 (Invalid seq)',
    });

    expect(classifyClose({ code: 4009, reason: 'Session timed out' })).toEqual({
      fatal: false,
      resetSession: true,
      cause: 'server closed 4009 (Session timed out)',
    });

    // Isolated 4000 stays resumable until streak hits 3
    expect(classifyClose({ code: 4000, rapid4000Streak: 1 }).resetSession).toBe(false);
    expect(classifyClose({ code: 4000, rapid4000Streak: 2 }).resetSession).toBe(false);
    expect(classifyClose({ code: 4000, rapid4000Streak: 3 }).resetSession).toBe(true);

    // Intentional OP 7 reconnect does not wipe session even with a 4000 close
    const op7 = classifyClose({
      code: 4000,
      localTrigger: 'op7_reconnect',
      rapid4000Streak: 5,
    });
    expect(op7.resetSession).toBe(false);
    expect(op7.cause).toBe('Discord OP 7 reconnect requested');

    const zombie = classifyClose({ code: 4000, localTrigger: 'zombie_heartbeat' });
    expect(zombie.cause).toBe('zombie heartbeat ACK timeout');
  });

  it('formats elapsed uptime durations cleanly', () => {
    expect(formatUptimeDuration(45_000)).toBe('45s');
    expect(formatUptimeDuration(125_000)).toBe('2m5s');
    expect(formatUptimeDuration(3_720_000)).toBe('1h2m');
  });
});
