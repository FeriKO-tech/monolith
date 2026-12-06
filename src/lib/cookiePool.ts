// MONOLITH — Multi-Account Cookies Pool with Round-Robin & Auto-Cooldown Rotation
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sendCookiePoolLowAlert } from './telegramAlerts';

export type CookieSlotStatus = 'active' | 'cooldown' | 'dead';

export interface CookieSlotMeta {
  id: string;
  label: string;
  addedAt: number;
  status: CookieSlotStatus;
  failCount: number;
  cooldownUntil: number | null;
  lastUsedAt: number | null;
  lastError: string | null;
  youtubeCookieEntries: number;
}

interface CookiePoolIndex {
  slots: CookieSlotMeta[];
}

export interface SelectedCookieSlot {
  id: string;
  label: string;
  filePath: string;
  cookieHeader: string;
  isLegacy: boolean;
}

export type CookieFailureSeverity = 'auth_or_ratelimit' | 'dead' | 'transient_network';

interface CookiePoolRuntimeState {
  loaded: boolean;
  slots: CookieSlotMeta[];
  cursor: number;
  transientFailuresBySlot: Map<string, number[]>;
}

const COOLDOWN_DURATION_MS = 20 * 60_000; // 20 minutes for real auth/rate-limit errors
const TRANSIENT_COOLDOWN_DURATION_MS = 3 * 60_000; // 3 minutes only after sustained repeated socket failures
const TRANSIENT_FAILURE_WINDOW_MS = 3 * 60_000; // 3-minute rolling window
const TRANSIENT_FAILURES_BEFORE_COOLDOWN = 4;
const FAILURES_BEFORE_COOLDOWN = 2;

const globalCookiePool = globalThis as typeof globalThis & {
  __monolithCookiePool?: CookiePoolRuntimeState;
};

export function getCookiePoolDir(): string {
  const override = process.env.MONOLITH_COOKIE_POOL_DIR?.trim();
  if (override) return override;
  if (process.platform !== 'win32') return '/app/data/cookies';
  return path.join(process.cwd(), 'data', 'cookies');
}

function getPoolIndexPath(): string {
  return path.join(getCookiePoolDir(), 'pool.json');
}

export function getSlotFilePath(slotId: string): string {
  const safeId = slotId.replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(getCookiePoolDir(), `slot_${safeId}.txt`);
}

export function getLegacyCookiesPath(): string {
  return process.env.YTDLP_COOKIES_PATH?.trim() || '/app/cookies.txt';
}

const STRICT_YOUTUBE_COOKIE_DOMAINS = new Set(['.youtube.com', 'www.youtube.com']);

function isStrictYoutubeCookieDomain(rawDomain: string): boolean {
  return STRICT_YOUTUBE_COOKIE_DOMAINS.has(rawDomain.trim().toLowerCase());
}

/**
 * Parse a Netscape cookies.txt payload into deduplicated YouTube cookies
 * restricted strictly to `.youtube.com` and `www.youtube.com` (keeping the last
 * valid non-expired value for each cookie name).
 */
export function parseYoutubeCookiesFromNetscape(raw: string, nowSec = Math.floor(Date.now() / 1000)): Map<string, string> {
  const deduped = new Map<string, string>();

  for (const rawLine of raw.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#HttpOnly_')) {
      line = line.slice('#HttpOnly_'.length);
    } else if (line.startsWith('#')) {
      continue;
    }

    const parts = line.split('\t');
    if (parts.length < 7) continue;

    const domain = (parts[0] || '').trim().toLowerCase();
    const expiry = Number.parseInt(parts[4], 10);
    const name = (parts[5] || '').trim();
    const value = (parts[6] ?? '').replace(/[\r\n]+/g, '');

    if (!name || name.includes(';') || name.includes('=')) continue;
    if (!isStrictYoutubeCookieDomain(domain)) continue;
    if (Number.isFinite(expiry) && expiry > 0 && expiry < nowSec) continue;

    // Keep the last valid non-expired value per cookie name
    deduped.delete(name);
    deduped.set(name, value);
  }

  return deduped;
}

/**
 * Parse an HTTP `Cookie` header into a deduplicated name -> value map
 * (retaining the last non-empty entry for each cookie name).
 */
export function parseCookieHeaderMap(cookieHeader: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!cookieHeader) return map;

  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    const value = part.slice(eqIdx + 1).trim();
    if (!name) continue;
    map.delete(name);
    map.set(name, value);
  }

  return map;
}

/**
 * Build the full YouTube `Authorization` header (`SAPISIDHASH`, `SAPISID1PHASH`, `SAPISID3PHASH`)
 * from a `Cookie` header string for the given origin (`https://www.youtube.com` or `https://music.youtube.com`).
 */
export function buildYoutubeAuthorizationHeader(
  cookieHeader: string,
  origin: 'https://www.youtube.com' | 'https://music.youtube.com' | string = 'https://www.youtube.com'
): string | null {
  if (!cookieHeader) return null;
  const cookies = parseCookieHeaderMap(cookieHeader);
  const sapisid = cookies.get('SAPISID') || cookies.get('__Secure-3PAPISID') || '';
  const sapisid1p = cookies.get('__Secure-1PAPISID') || '';
  const sapisid3p = cookies.get('__Secure-3PAPISID') || '';

  if (!sapisid && !sapisid1p && !sapisid3p) {
    return null;
  }

  const normalizedOrigin = origin.trim().replace(/\/+$/, '') || 'https://www.youtube.com';
  const timestamp = Math.floor(Date.now() / 1000);
  const makeHash = (sid: string): string => {
    const digest = crypto
      .createHash('sha1')
      .update(`${timestamp} ${sid} ${normalizedOrigin}`)
      .digest('hex');
    return `${timestamp}_${digest}`;
  };

  const schemes: string[] = [];
  if (sapisid) {
    schemes.push(`SAPISIDHASH ${makeHash(sapisid)}`);
  }
  if (sapisid1p) {
    schemes.push(`SAPISID1PHASH ${makeHash(sapisid1p)}`);
  }
  if (sapisid3p) {
    schemes.push(`SAPISID3PHASH ${makeHash(sapisid3p)}`);
  }

  return schemes.length > 0 ? schemes.join(' ') : null;
}

export function validateNetscapeCookies(raw: string): { valid: boolean; cookieCount: number } {
  const youtubeCookies = parseYoutubeCookiesFromNetscape(raw);
  return {
    valid: youtubeCookies.size > 0,
    cookieCount: youtubeCookies.size,
  };
}

export function parseYoutubeCookieHeaderFromFile(filePath: string): string {
  try {
    if (
      !filePath ||
      !fs.existsSync(/*turbopackIgnore: true*/ filePath) ||
      !fs.statSync(/*turbopackIgnore: true*/ filePath).isFile()
    ) {
      return '';
    }
    const raw = fs.readFileSync(/*turbopackIgnore: true*/ filePath, 'utf8');
    const deduped = parseYoutubeCookiesFromNetscape(raw);
    if (deduped.size === 0) return '';
    return Array.from(deduped.entries(), ([name, value]) => `${name}=${value}`).join('; ');
  } catch {
    return '';
  }
}

function ensurePoolDirSync(): void {
  const dir = getCookiePoolDir();
  fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
}

function loadPoolState(): CookiePoolRuntimeState {
  if (!globalCookiePool.__monolithCookiePool) {
    globalCookiePool.__monolithCookiePool = {
      loaded: false,
      slots: [],
      cursor: 0,
      transientFailuresBySlot: new Map<string, number[]>(),
    };
  }

  const state = globalCookiePool.__monolithCookiePool;
  if (!state.transientFailuresBySlot) {
    state.transientFailuresBySlot = new Map<string, number[]>();
  }
  if (state.loaded) {
    recoverExpiredCooldowns(state);
    return state;
  }

  state.loaded = true;
  try {
    ensurePoolDirSync();
    const indexPath = getPoolIndexPath();
    if (fs.existsSync(/*turbopackIgnore: true*/ indexPath)) {
      const raw = fs.readFileSync(/*turbopackIgnore: true*/ indexPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<CookiePoolIndex>;
      if (Array.isArray(parsed?.slots)) {
        state.slots = parsed.slots
          .filter((s): s is CookieSlotMeta => Boolean(s && typeof s.id === 'string'))
          .filter((s) => fs.existsSync(/*turbopackIgnore: true*/ getSlotFilePath(s.id)))
          .map((s) => ({
            id: s.id,
            label: s.label || `Slot ${s.id}`,
            addedAt: Number(s.addedAt) || Date.now(),
            status:
              s.status === 'cooldown' || s.status === 'dead' ? s.status : 'active',
            failCount: Math.max(0, Number(s.failCount) || 0),
            cooldownUntil: typeof s.cooldownUntil === 'number' ? s.cooldownUntil : null,
            lastUsedAt: typeof s.lastUsedAt === 'number' ? s.lastUsedAt : null,
            lastError: typeof s.lastError === 'string' ? s.lastError : null,
            youtubeCookieEntries: Math.max(0, Number(s.youtubeCookieEntries) || 0),
          }));
      }
    }
  } catch (err) {
    console.warn('[COOKIE POOL] Failed loading pool.json:', err);
  }

  recoverExpiredCooldowns(state);
  return state;
}

function persistPoolIndex(slots: CookieSlotMeta[]): void {
  try {
    ensurePoolDirSync();
    fs.writeFileSync(
      /*turbopackIgnore: true*/ getPoolIndexPath(),
      `${JSON.stringify({ slots }, null, 2)}\n`,
      'utf8'
    );
  } catch (err) {
    console.warn('[COOKIE POOL] Failed saving pool.json:', err);
  }
}

function recoverExpiredCooldowns(state: CookiePoolRuntimeState): boolean {
  const now = Date.now();
  let changed = false;
  for (const slot of state.slots) {
    if (slot.status === 'cooldown' && slot.cooldownUntil && now >= slot.cooldownUntil) {
      slot.status = 'active';
      slot.cooldownUntil = null;
      slot.failCount = 0;
      changed = true;
    }
  }
  if (changed) {
    persistPoolIndex(state.slots);
  }
  return changed;
}

/**
 * Classify upstream YouTube error message to determine whether a cookie slot should be rotated.
 * Regular unavailable/private video errors do NOT penalize healthy cookie accounts.
 */
export function classifyCookieError(message: string): CookieFailureSeverity | null {
  const msg = (message || '').toLowerCase();
  if (!msg) return null;

  if (
    msg.includes('cookies are no longer valid') ||
    msg.includes('session expired') ||
    msg.includes('logged out') ||
    msg.includes('login_required') ||
    msg.includes('invalid cookies') ||
    msg.includes('authentication required') ||
    msg.includes('unauthenticated')
  ) {
    return 'dead';
  }

  if (
    msg.includes('sign in to confirm') ||
    msg.includes('not a bot') ||
    msg.includes('429') ||
    msg.includes('too many requests') ||
    msg.includes('http error 403') ||
    msg.includes('status 403') ||
    msg.includes('consent') ||
    msg.includes('bot detection')
  ) {
    return 'auth_or_ratelimit';
  }

  return null;
}

/**
 * Detect client-side cancellation / abort errors that must never penalize cookie slots.
 */
export function isAbortLikeError(message: string): boolean {
  const msg = (message || '').toLowerCase();
  if (!msg) return false;
  return (
    msg.includes('aborterror') ||
    msg.includes('aborted') ||
    msg.includes('request aborted') ||
    msg.includes('operation was aborted') ||
    msg.includes('canceled') ||
    msg.includes('cancelled')
  );
}

/**
 * Detect transient transport / socket / DNS errors (e.g. UND_ERR_SOCKET, other side closed,
 * ECONNRESET, ETIMEDOUT, bare fetch failed without any auth/ban/rate-limit signals).
 */
export function isTransientNetworkError(message: string): boolean {
  const msg = (message || '').toLowerCase();
  if (!msg) return false;
  if (isAbortLikeError(msg)) return false;
  if (classifyCookieError(msg) !== null) return false;

  return (
    msg.includes('und_err_socket') ||
    msg.includes('und_err_connect_timeout') ||
    msg.includes('und_err_headers_timeout') ||
    msg.includes('und_err_body_timeout') ||
    msg.includes('other side closed') ||
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('etimedout') ||
    msg.includes('epipe') ||
    msg.includes('eai_again') ||
    msg.includes('enotfound') ||
    msg.includes('ehostunreach') ||
    msg.includes('enetunreach') ||
    msg.includes('socket hang up') ||
    msg.includes('connection reset') ||
    msg.includes('remote end closed connection') ||
    msg.includes('closed prematurely') ||
    msg.includes('unexpected eof') ||
    msg.includes('unexpected_eof_while_reading') ||
    msg.includes('tls handshake') ||
    msg.includes('network timeout') ||
    msg.includes('timed out') ||
    msg.includes('fetch failed')
  );
}

export function getCookiePoolSlots(): CookieSlotMeta[] {
  const state = loadPoolState();
  return state.slots.map((s) => ({ ...s }));
}

export function getCookiePoolSummary(): {
  totalSlots: number;
  activeSlots: number;
  cooldownSlots: number;
  deadSlots: number;
  usingLegacyFallback: boolean;
} {
  const state = loadPoolState();
  const activeSlots = state.slots.filter((s) => s.status === 'active').length;
  const cooldownSlots = state.slots.filter((s) => s.status === 'cooldown').length;
  const deadSlots = state.slots.filter((s) => s.status === 'dead').length;
  return {
    totalSlots: state.slots.length,
    activeSlots,
    cooldownSlots,
    deadSlots,
    usingLegacyFallback: activeSlots === 0,
  };
}

export function getAvailableCookieSlotCount(): number {
  const state = loadPoolState();
  const active = state.slots.filter((s) => s.status === 'active').length;
  if (active > 0) return active;
  const legacyHeader = parseYoutubeCookieHeaderFromFile(getLegacyCookiesPath());
  return legacyHeader ? 1 : 0;
}

/**
 * Pick next healthy cookie slot via Round-Robin.
 * Automatically falls back to legacy cookies.txt when the pool has no slots (or all are unhealthy).
 */
export function selectNextCookieSlot(excludeIds?: Set<string>): SelectedCookieSlot | null {
  const state = loadPoolState();
  const healthy = state.slots.filter(
    (s) => s.status === 'active' && !excludeIds?.has(s.id)
  );

  if (healthy.length > 0) {
    const picked = healthy[state.cursor % healthy.length];
    state.cursor = (state.cursor + 1) % 1_000_000;
    picked.lastUsedAt = Date.now();
    const filePath = getSlotFilePath(picked.id);
    const cookieHeader = parseYoutubeCookieHeaderFromFile(filePath);
    if (cookieHeader) {
      return {
        id: picked.id,
        label: picked.label,
        filePath,
        cookieHeader,
        isLegacy: false,
      };
    }
    // Missing or unreadable slot file: mark dead cleanly and recurse to next slot
    picked.status = 'dead';
    picked.lastError = 'Cookie file missing or contains no valid youtube.com entries';
    persistPoolIndex(state.slots);
    const nextExcluded = new Set(excludeIds);
    nextExcluded.add(picked.id);
    return selectNextCookieSlot(nextExcluded);
  }

  // Fallback to legacy /app/cookies.txt when pool is empty (or no healthy pool slots remain)
  if (!excludeIds?.has('legacy')) {
    const legacyPath = getLegacyCookiesPath();
    const header = parseYoutubeCookieHeaderFromFile(legacyPath);
    if (header) {
      return {
        id: 'legacy',
        label: 'Legacy cookies.txt',
        filePath: legacyPath,
        cookieHeader: header,
        isLegacy: true,
      };
    }
  }

  return null;
}

export function reportCookieSlotSuccess(slotId?: string | null): void {
  if (!slotId || slotId === 'legacy') return;
  const state = loadPoolState();
  state.transientFailuresBySlot.delete(slotId);
  const slot = state.slots.find((s) => s.id === slotId);
  if (!slot) return;

  if (slot.failCount > 0 || slot.lastError !== null || slot.status !== 'active') {
    slot.failCount = 0;
    slot.lastError = null;
    slot.status = 'active';
    slot.cooldownUntil = null;
    persistPoolIndex(state.slots);
  }
}

export function reportCookieSlotFailure(
  slotId: string | null | undefined,
  reason: string,
  severity: CookieFailureSeverity = 'auth_or_ratelimit'
): void {
  if (!slotId || slotId === 'legacy') return;
  if (isAbortLikeError(reason)) return;

  const state = loadPoolState();
  const slot = state.slots.find((s) => s.id === slotId);
  if (!slot) return;

  // Never long-penalize a healthy cookie slot for isolated socket drops or brief network blips
  const effectiveSeverity: CookieFailureSeverity =
    severity === 'transient_network' ||
    (severity === 'auth_or_ratelimit' &&
      classifyCookieError(reason) === null &&
      isTransientNetworkError(reason))
      ? 'transient_network'
      : severity;

  if (effectiveSeverity === 'transient_network') {
    const now = Date.now();
    const cutoff = now - TRANSIENT_FAILURE_WINDOW_MS;
    const recent = (state.transientFailuresBySlot.get(slotId) || []).filter((ts) => ts >= cutoff);
    recent.push(now);
    state.transientFailuresBySlot.set(slotId, recent);

    // Only apply a brief 3-minute cooldown if the same slot hits a sustained burst of repeated failures
    if (recent.length < TRANSIENT_FAILURES_BEFORE_COOLDOWN) {
      return;
    }

    state.transientFailuresBySlot.delete(slotId);
    slot.lastError = (reason || 'Repeated transient network/socket errors').slice(0, 300);
    if (slot.status === 'active') {
      slot.status = 'cooldown';
      slot.cooldownUntil = now + TRANSIENT_COOLDOWN_DURATION_MS;
      persistPoolIndex(state.slots);
    }
    return;
  }

  slot.failCount += 1;
  slot.lastError = (reason || 'YouTube auth or rate-limit rejection').slice(0, 300);

  if (effectiveSeverity === 'dead') {
    slot.status = 'dead';
    slot.cooldownUntil = null;
  } else if (slot.failCount >= FAILURES_BEFORE_COOLDOWN) {
    slot.status = 'cooldown';
    slot.cooldownUntil = Date.now() + COOLDOWN_DURATION_MS;
  }

  persistPoolIndex(state.slots);

  if (state.slots.length > 0) {
    const healthyCount = state.slots.filter((s) => s.status === 'active').length;
    if (healthyCount <= 1) {
      sendCookiePoolLowAlert(healthyCount, state.slots.length, reason);
    }
  }
}

export function addCookiePoolSlot(label: string, cookiesText: string): CookieSlotMeta {
  const { valid, cookieCount } = validateNetscapeCookies(cookiesText);
  if (!valid) {
    throw new Error(
      'Invalid Netscape cookies format: expected tab-delimited entries containing .youtube.com.'
    );
  }

  const state = loadPoolState();
  const id = crypto.randomBytes(4).toString('hex');
  const filePath = getSlotFilePath(id);
  const normalized = cookiesText.endsWith('\n') ? cookiesText : `${cookiesText}\n`;

  ensurePoolDirSync();
  fs.writeFileSync(/*turbopackIgnore: true*/ filePath, normalized, { encoding: 'utf8', mode: 0o600 });

  const slot: CookieSlotMeta = {
    id,
    label: label.trim().slice(0, 48) || `Burner #${state.slots.length + 1}`,
    addedAt: Date.now(),
    status: 'active',
    failCount: 0,
    cooldownUntil: null,
    lastUsedAt: null,
    lastError: null,
    youtubeCookieEntries: cookieCount,
  };

  state.slots.push(slot);
  persistPoolIndex(state.slots);
  return { ...slot };
}

export function resetCookiePoolSlot(slotId: string): CookieSlotMeta | null {
  const state = loadPoolState();
  state.transientFailuresBySlot.delete(slotId);
  const slot = state.slots.find((s) => s.id === slotId);
  if (!slot) return null;

  slot.status = 'active';
  slot.failCount = 0;
  slot.cooldownUntil = null;
  slot.lastError = null;
  persistPoolIndex(state.slots);
  return { ...slot };
}

export function deleteCookiePoolSlot(slotId: string): boolean {
  const state = loadPoolState();
  const idx = state.slots.findIndex((s) => s.id === slotId);
  if (idx === -1) return false;

  state.slots.splice(idx, 1);
  persistPoolIndex(state.slots);

  try {
    fs.unlinkSync(/*turbopackIgnore: true*/ getSlotFilePath(slotId));
  } catch {}
  return true;
}
