// ECHOLITH Discord Bot - Pure Gateway URL, Reconnect Backoff & Close Classification Helpers
export const DEFAULT_GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';

const BACKOFF_STEPS_MS = [2000, 5000, 15000, 30000];
const NON_RESUMABLE_CLOSE_CODES = new Set([4003, 4007, 4009, 4010, 4011, 4012, 4013, 4014]);

/**
 * Normalizes Discord's `resume_gateway_url` while guaranteeing `?v=10&encoding=json`.
 */
export function normalizeResumeGatewayUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') {
      return null;
    }
    if (!parsed.pathname) {
      parsed.pathname = '/';
    }
    parsed.searchParams.set('v', '10');
    parsed.searchParams.set('encoding', 'json');
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Selects the exact WebSocket URL to connect to: strictly `resumeGatewayUrl` when
 * resuming an existing session with a valid sequence number, otherwise the default gateway.
 */
export function selectGatewayConnectUrl({ sessionId, lastSeq, resumeGatewayUrl }) {
  if (sessionId && lastSeq !== null && resumeGatewayUrl) {
    return resumeGatewayUrl;
  }
  return DEFAULT_GATEWAY_URL;
}

/**
 * Exponential backoff with +/-20% jitter: 2s -> 5s -> 15s -> 30s.
 */
export function computeReconnectDelayMs(attempt, randomFn = Math.random) {
  const safeAttempt = Math.max(0, Math.floor(Number(attempt) || 0));
  const base = BACKOFF_STEPS_MS[Math.min(safeAttempt, BACKOFF_STEPS_MS.length - 1)];
  const rawRand = Number(randomFn());
  const r = Number.isFinite(rawRand) ? Math.max(0, Math.min(1, rawRand)) : 0.5;
  const jitterFactor = 0.8 + r * 0.4;
  return Math.max(1000, Math.round(base * jitterFactor));
}

/**
 * Classifies a Gateway close event into exact diagnostic cause and session reset action.
 */
export function classifyGatewayClose({
  code,
  reason = '',
  localTrigger = null,
  rapid4000Streak = 0,
}) {
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';

  if (code === 4004) {
    return {
      fatal: true,
      resetSession: true,
      cause: 'authentication failed (4004)',
    };
  }

  let cause;
  if (localTrigger === 'zombie_heartbeat') {
    cause = 'zombie heartbeat ACK timeout';
  } else if (localTrigger === 'op7_reconnect') {
    cause = 'Discord OP 7 reconnect requested';
  } else if (code === 4000) {
    cause = cleanReason ? `server closed 4000 (${cleanReason})` : 'server closed 4000';
  } else {
    cause = cleanReason ? `server closed ${code} (${cleanReason})` : `server closed ${code}`;
  }

  const poisoned4000Loop =
    code === 4000 && localTrigger !== 'op7_reconnect' && rapid4000Streak >= 3;
  const resetSession = NON_RESUMABLE_CLOSE_CODES.has(code) || poisoned4000Loop;

  return {
    fatal: false,
    resetSession,
    cause,
  };
}

export function formatUptimeDuration(elapsedMs) {
  const totalSec = Math.max(0, Math.floor((Number(elapsedMs) || 0) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins}m${secs}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h${remMins}m`;
}
