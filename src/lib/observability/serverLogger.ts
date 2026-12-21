// ECHOLITH — Structured Server Logger (NDJSON in Production), Secret Redaction & X-Request-Id Propagation
import crypto from 'node:crypto';

export type ServerLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface ServerLogInput {
  event: string;
  requestId?: string;
  route?: string;
  status?: number;
  durationMs?: number;
  meta?: Record<string, unknown>;
}

export interface ServerLogEntry {
  ts: string;
  level: ServerLogLevel;
  event: string;
  requestId?: string;
  route?: string;
  status?: number;
  durationMs?: number;
  meta?: Record<string, unknown>;
}

const VALID_REQUEST_ID_RE = /^[a-zA-Z0-9._-]{4,48}$/;

const SENSITIVE_KEY_RE =
  /(?:token|authorization|cookie|apikey|api_key|password|passwd|secret|credential|bearer|private_key|session_id|set-cookie)/i;

const EMAIL_KEY_RE = /(?:^|_)email$|useremail/i;

const INLINE_EMAIL_RE = /\b([a-zA-Z0-9._%+-]{1,64})@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g;

const INLINE_BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi;

const INLINE_QUERY_SECRET_RE =
  /([?&](?:token|api_?key|sig|signature|pot|secret|auth|password|access_token)=)[^&\s"'`]+/gi;

const MAX_REDACT_DEPTH = 6;
const MAX_STRING_LEN = 512;

const requestIdCache = new WeakMap<object, string>();

/**
 * Generates or reuses a validated short X-Request-Id for an incoming request.
 * Cached per Request object so guards, handlers, response headers, and logs share one ID.
 */
export function getRequestId(req?: { headers?: { get: (name: string) => string | null } } | null): string {
  if (req && typeof req === 'object') {
    const cached = requestIdCache.get(req);
    if (cached) return cached;

    const incoming = req.headers?.get('x-request-id')?.trim();
    const resolved =
      incoming && VALID_REQUEST_ID_RE.test(incoming)
        ? incoming
        : crypto.randomUUID().slice(0, 12);
    requestIdCache.set(req, resolved);
    return resolved;
  }

  return crypto.randomUUID().slice(0, 12);
}

/**
 * Masks an email address so full PII never lands in server logs.
 * Example: "alice.smith@example.com" -> "al***@example.com"
 */
export function maskEmailAddress(raw: string): string {
  const trimmed = raw.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0 || atIdx === trimmed.length - 1) {
    return '[REDACTED_EMAIL]';
  }
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

function sanitizeStringValue(raw: string): string {
  let cleaned = raw.replace(/[\r\n]+/g, ' ');
  cleaned = cleaned.replace(INLINE_BEARER_RE, 'Bearer [REDACTED]');
  cleaned = cleaned.replace(INLINE_QUERY_SECRET_RE, '$1[REDACTED]');
  cleaned = cleaned.replace(INLINE_EMAIL_RE, (full) => maskEmailAddress(full));
  if (cleaned.length > MAX_STRING_LEN) {
    cleaned = `${cleaned.slice(0, MAX_STRING_LEN)}...`;
  }
  return cleaned;
}

function redactInternal(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    return sanitizeStringValue(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeStringValue(value.message || 'Error'),
    };
  }
  if (typeof value !== 'object') {
    return String(value);
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  if (depth >= MAX_REDACT_DEPTH) {
    return '[Truncated]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.slice(0, 32).map((item) => redactInternal(item, depth + 1, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      out[key] = '[REDACTED]';
      continue;
    }
    if (EMAIL_KEY_RE.test(key) && typeof val === 'string') {
      out[key] = maskEmailAddress(val);
      continue;
    }
    out[key] = redactInternal(val, depth + 1, seen);
  }
  return out;
}

/**
 * Recursively redacts sensitive keys (token, authorization, cookie, apiKey, password, secret)
 * and masks email addresses inside arbitrary metadata objects.
 */
export function redactSensitiveData<T>(value: T): unknown {
  return redactInternal(value, 0, new WeakSet<object>());
}

export function buildLogEntry(level: ServerLogLevel, input: ServerLogInput): ServerLogEntry {
  const entry: ServerLogEntry = {
    ts: new Date().toISOString(),
    level,
    event: input.event,
  };

  if (input.requestId) entry.requestId = input.requestId;
  if (input.route) entry.route = input.route;
  if (typeof input.status === 'number' && Number.isFinite(input.status)) {
    entry.status = Math.trunc(input.status);
  }
  if (typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)) {
    entry.durationMs = Math.max(0, Math.round(input.durationMs * 10) / 10);
  }
  if (input.meta && Object.keys(input.meta).length > 0) {
    const redacted = redactSensitiveData(input.meta);
    if (redacted && typeof redacted === 'object' && !Array.isArray(redacted)) {
      entry.meta = redacted as Record<string, unknown>;
    }
  }

  return entry;
}

export function formatLogEntry(
  entry: ServerLogEntry,
  mode?: 'ndjson' | 'pretty'
): string {
  const effectiveMode =
    mode ?? (process.env.NODE_ENV === 'production' ? 'ndjson' : 'pretty');

  if (effectiveMode === 'ndjson') {
    return JSON.stringify(entry);
  }

  const parts: string[] = [
    `[${entry.ts}]`,
    entry.level.toUpperCase().padEnd(5, ' '),
  ];
  if (entry.requestId) parts.push(`[${entry.requestId}]`);
  if (entry.route) parts.push(entry.route);
  parts.push(entry.event);
  if (entry.status !== undefined) parts.push(`status=${entry.status}`);
  if (entry.durationMs !== undefined) parts.push(`${entry.durationMs}ms`);
  if (entry.meta && Object.keys(entry.meta).length > 0) {
    parts.push(JSON.stringify(entry.meta));
  }
  return parts.join(' ');
}

function writeLog(
  level: ServerLogLevel,
  input: ServerLogInput,
  modeOverride?: 'ndjson' | 'pretty'
): ServerLogEntry {
  const entry = buildLogEntry(level, input);
  const line = formatLogEntry(entry, modeOverride);

  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
  return entry;
}

export const serverLog = {
  debug(input: ServerLogInput, modeOverride?: 'ndjson' | 'pretty'): ServerLogEntry {
    return writeLog('debug', input, modeOverride);
  },
  info(input: ServerLogInput, modeOverride?: 'ndjson' | 'pretty'): ServerLogEntry {
    return writeLog('info', input, modeOverride);
  },
  warn(input: ServerLogInput, modeOverride?: 'ndjson' | 'pretty'): ServerLogEntry {
    return writeLog('warn', input, modeOverride);
  },
  error(input: ServerLogInput, modeOverride?: 'ndjson' | 'pretty'): ServerLogEntry {
    return writeLog('error', input, modeOverride);
  },
};
