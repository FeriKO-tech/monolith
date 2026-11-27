import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Innertube, Log, Platform, Types } from 'youtubei.js';
import {
  isYtDlpBusyError,
  runYtDlp,
} from './ytdlp';
import {
  classifyCookieError,
  getAvailableCookieSlotCount,
  getLegacyCookiesPath,
  reportCookieSlotFailure,
  reportCookieSlotSuccess,
  SelectedCookieSlot,
  selectNextCookieSlot,
} from './cookiePool';
import { checkMemoryThresholdAndAlert, recordYtDegradationEvent } from './telegramAlerts';

export const YT_VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

export function isValidYtVideoId(id: string | null | undefined): id is string {
  return Boolean(id && YT_VIDEO_ID_REGEX.test(id));
}

export interface ResolvedYtStream {
  url: string;
  ext: string;
  mimeType: string;
  headers: Record<string, string>;
  expiresAt: number;
  source: 'innertube' | 'yt-dlp';
}

interface MonolithYtState {
  cache: Map<string, ResolvedYtStream>;
  inflight: Map<string, Promise<ResolvedYtStream | null>>;
  innertubeBySlot: Map<string, Promise<Innertube>>;
}

export interface MonolithResolverStats {
  startedAt: number;
  innertubeHits: number;
  ytdlpFallbacks: number;
  streamErrors: number;
  lastError: string | null;
  lastErrorAt: number | null;
}

export interface MonolithResolverTelemetry extends MonolithResolverStats {
  streamCacheSize: number;
  recommendCacheSize: number;
  cookiesExists: boolean;
  cookiesUpdatedAt: number | null;
  cookiesSizeBytes: number;
  memoryMb: number;
}

const MAX_CACHE_ENTRIES = 300;
const MAX_INNERTUBE_INSTANCES = 10;
const FALLBACK_TTL_MS = 4 * 60 * 60 * 1000;
const EXPIRE_SAFETY_MARGIN_MS = 5 * 60 * 1000;
const POT_TIMEOUT_MS = 4000;
const YTDLP_MAX_BUFFER = 4 * 1024 * 1024;
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IOS_USER_AGENT =
  'com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X;)';
const INNERTUBE_CLIENT_CANDIDATES: Types.InnerTubeClient[] = ['YTMUSIC', 'IOS', 'WEB', 'TV'];

let isEvaluatorRegistered = false;
function ensureYoutubeJsEvaluator(): void {
  if (isEvaluatorRegistered) return;
  isEvaluatorRegistered = true;

  Platform.shim.eval = (data) => {
    const sandbox = {
      URL,
      URLSearchParams,
      TextDecoder,
      TextEncoder,
      atob,
      btoa,
    };
    return vm.runInNewContext(`(function() {\n${data.output}\n})()`, sandbox, {
      timeout: 2000,
    });
  };
}

const globalStore = globalThis as typeof globalThis & {
  __monolithYt?: MonolithYtState;
  __monolithStats?: MonolithResolverStats;
};

function getYtState(): MonolithYtState {
  if (!globalStore.__monolithYt) {
    globalStore.__monolithYt = {
      cache: new Map<string, ResolvedYtStream>(),
      inflight: new Map<string, Promise<ResolvedYtStream | null>>(),
      innertubeBySlot: new Map<string, Promise<Innertube>>(),
    };
  }
  return globalStore.__monolithYt;
}

function getStatsState(): MonolithResolverStats {
  if (!globalStore.__monolithStats) {
    globalStore.__monolithStats = {
      startedAt: Date.now(),
      innertubeHits: 0,
      ytdlpFallbacks: 0,
      streamErrors: 0,
      lastError: null,
      lastErrorAt: null,
    };
  }
  return globalStore.__monolithStats;
}

export function getCookiesFilePath(): string {
  return getLegacyCookiesPath();
}

function getPotBaseUrl(): string {
  return (process.env.YTDLP_POT_BASE_URL?.trim() || 'http://bgutil-provider:4416').replace(/\/+$/, '');
}

function computeExpiresAt(streamUrl: string): number {
  const now = Date.now();
  try {
    const parsed = new URL(streamUrl);
    const expireRaw = parsed.searchParams.get('expire');
    if (expireRaw) {
      const expireSec = Number.parseInt(expireRaw, 10);
      if (Number.isFinite(expireSec) && expireSec > 0) {
        const candidate = expireSec * 1000 - EXPIRE_SAFETY_MARGIN_MS;
        if (candidate > now) {
          return candidate;
        }
      }
    }
  } catch {
    // Fall back to default TTL on malformed URL
  }
  return now + FALLBACK_TTL_MS;
}

function setCachedStream(videoId: string, entry: ResolvedYtStream): void {
  const { cache } = getYtState();
  if (cache.has(videoId)) {
    cache.delete(videoId);
  }
  while (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (!oldestKey) break;
    cache.delete(oldestKey);
  }
  cache.set(videoId, entry);
}

export function invalidateInnertubeSlot(slotId?: string): void {
  const state = getYtState();
  if (slotId) {
    state.innertubeBySlot.delete(slotId);
    return;
  }
  state.innertubeBySlot.clear();
}

export async function getInnertube(slotOverride?: SelectedCookieSlot | null): Promise<Innertube> {
  const state = getYtState();
  const slot = slotOverride !== undefined ? slotOverride : selectNextCookieSlot();
  const slotKey = slot?.id || 'anonymous';

  const existing = state.innertubeBySlot.get(slotKey);
  if (existing) {
    // Refresh LRU order
    state.innertubeBySlot.delete(slotKey);
    state.innertubeBySlot.set(slotKey, existing);
    return existing;
  }

  Log.setLevel(Log.Level.ERROR);
  ensureYoutubeJsEvaluator();

  const cookieHeader = slot?.cookieHeader || undefined;
  const creationPromise = Innertube.create({
    cookie: cookieHeader,
    retrieve_player: true,
    generate_session_locally: true,
  }).catch((err) => {
    state.innertubeBySlot.delete(slotKey);
    throw err;
  });

  while (state.innertubeBySlot.size >= MAX_INNERTUBE_INSTANCES) {
    const oldestKey = state.innertubeBySlot.keys().next().value;
    if (!oldestKey) break;
    state.innertubeBySlot.delete(oldestKey);
  }

  state.innertubeBySlot.set(slotKey, creationPromise);
  return creationPromise;
}

async function fetchPoToken(videoId: string, potBaseUrl: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), POT_TIMEOUT_MS);

  try {
    const res = await fetch(`${potBaseUrl}/get_pot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content_binding: videoId }),
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const data = (await res.json()) as { poToken?: string; po_token?: string };
    const token = data?.poToken || data?.po_token;
    return typeof token === 'string' && token.length > 0 ? token : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function inferMimeAndExt(rawMime?: string, extHint?: string): { mimeType: string; ext: string } {
  const cleanMime = rawMime?.split(';')[0]?.trim().toLowerCase() || '';
  const hint = extHint?.trim().toLowerCase() || '';

  if (cleanMime.includes('mp4') || cleanMime.includes('m4a') || hint === 'm4a' || hint === 'mp4') {
    return { mimeType: 'audio/mp4', ext: 'm4a' };
  }
  if (cleanMime.includes('opus') || hint === 'opus') {
    return { mimeType: 'audio/opus', ext: 'opus' };
  }
  if (cleanMime.includes('mpeg') || hint === 'mp3') {
    return { mimeType: 'audio/mpeg', ext: 'mp3' };
  }
  return { mimeType: 'audio/webm', ext: 'webm' };
}

function appendPoTokenIfMissing(rawUrl: string, poToken: string | null): string {
  if (!poToken) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has('pot')) {
      parsed.searchParams.set('pot', poToken);
    }
    return parsed.toString();
  } catch {
    return rawUrl.includes('pot=')
      ? rawUrl
      : `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}pot=${encodeURIComponent(poToken)}`;
  }
}

async function resolveViaInnertube(videoId: string): Promise<ResolvedYtStream | null> {
  const potBaseUrl = getPotBaseUrl();
  const maxSlotAttempts = Math.min(5, Math.max(1, getAvailableCookieSlotCount()));
  const triedSlots = new Set<string>();
  const poTokenPromise = fetchPoToken(videoId, potBaseUrl);

  for (let attempt = 0; attempt < maxSlotAttempts; attempt++) {
    const slot = selectNextCookieSlot(triedSlots);
    if (slot) {
      triedSlots.add(slot.id);
    }

    let lastClientErr = '';
    let playabilityReason = '';

    try {
      const [yt, poToken] = await Promise.all([
        getInnertube(slot),
        poTokenPromise,
      ]);

      for (const client of INNERTUBE_CLIENT_CANDIDATES) {
        try {
          const info = await yt.getBasicInfo(videoId, {
            client,
            ...(poToken ? { po_token: poToken } : {}),
          });

          const statusReason =
            (info.playability_status as { status?: string; reason?: string } | undefined)?.reason ||
            '';
          if (statusReason) {
            playabilityReason = statusReason;
          }

          const adaptiveAudio = info.streaming_data?.adaptive_formats?.some((f) => f.has_audio);
          const mixedAudio = info.streaming_data?.formats?.some((f) => f.has_audio);
          if (!adaptiveAudio && !mixedAudio) continue;

          const format = info.chooseFormat({ type: 'audio', quality: 'best' });
          if (!format || (!format.url && !format.signature_cipher && !format.cipher)) {
            continue;
          }

          const deciphered = await format.decipher(yt.session.player);
          if (!deciphered || !deciphered.startsWith('http')) {
            continue;
          }

          const finalUrl = appendPoTokenIfMissing(deciphered, poToken);
          const { mimeType, ext } = inferMimeAndExt(format.mime_type);
          const userAgent =
            client === 'IOS'
              ? IOS_USER_AGENT
              : yt.session.context?.client?.userAgent || DEFAULT_USER_AGENT;

          reportCookieSlotSuccess(slot?.id);
          return {
            url: finalUrl,
            ext,
            mimeType,
            headers: {
              'User-Agent': userAgent,
              Accept: '*/*',
              'Accept-Language': 'en-US,en;q=0.9',
            },
            expiresAt: computeExpiresAt(finalUrl),
            source: 'innertube',
          };
        } catch (clientErr) {
          lastClientErr = clientErr instanceof Error ? clientErr.message : String(clientErr);
        }
      }

      const combinedErr = [playabilityReason, lastClientErr].filter(Boolean).join(' | ');
      const severity = classifyCookieError(combinedErr);
      if (severity && slot && !slot.isLegacy) {
        reportCookieSlotFailure(slot.id, combinedErr, severity);
        invalidateInnertubeSlot(slot.id);
        continue; // Instantly retry next healthy slot in pool
      }

      if (severity && slot?.isLegacy) {
        recordYtDegradationEvent(`Innertube failure on ${videoId}: ${combinedErr}`);
      }
      return null;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const severity = classifyCookieError(errMsg) || 'auth_or_ratelimit';
      console.warn(`[YT RESOLVER] Innertube error on slot ${slot?.label || 'anon'} for ${videoId}:`, errMsg);
      if (slot && !slot.isLegacy) {
        reportCookieSlotFailure(slot.id, errMsg, severity);
        invalidateInnertubeSlot(slot.id);
        continue;
      }
      recordYtDegradationEvent(`Innertube failure on ${videoId}: ${errMsg}`);
      return null;
    }
  }

  return null;
}

async function resolveViaYtDlp(videoId: string): Promise<ResolvedYtStream | null> {
  const maxSlotAttempts = Math.min(3, Math.max(1, getAvailableCookieSlotCount()));
  const triedSlots = new Set<string>();

  for (let attempt = 0; attempt < maxSlotAttempts; attempt++) {
    const slot = selectNextCookieSlot(triedSlots);
    if (slot) {
      triedSlots.add(slot.id);
    }

    const baseArgs: string[] = [
      '--js-runtimes',
      'node',
      '--cache-dir',
      process.platform === 'win32' ? path.join(os.tmpdir(), 'yt-dlp-cache') : '/tmp/yt-dlp-cache',
      '--force-ipv4',
      '--no-playlist',
      '--no-warnings',
      '--extractor-args',
      'youtube:player_client=web_creator,mweb,web',
      '-f',
      'bestaudio[ext=webm][protocol^=http][protocol!*=m3u8]/bestaudio[ext=m4a][protocol^=http][protocol!*=m3u8]/bestaudio[protocol!*=m3u8]/bestaudio',
      '--print',
      '%(url)s\t%(ext)s',
      `https://www.youtube.com/watch?v=${videoId}`,
    ];

    try {
      const { stdout } = await runYtDlp(baseArgs, {
        maxBuffer: YTDLP_MAX_BUFFER,
        slotOverride: slot,
      });

      const firstLine = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.startsWith('http'));
      if (!firstLine) {
        return null;
      }

      const [rawUrl, extRaw] = firstLine.split('\t');
      const finalUrl = rawUrl?.trim();
      if (!finalUrl || !finalUrl.startsWith('http')) {
        return null;
      }

      reportCookieSlotSuccess(slot?.id);
      const { mimeType, ext } = inferMimeAndExt(undefined, extRaw);

      return {
        url: finalUrl,
        ext,
        mimeType,
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: '*/*',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        expiresAt: computeExpiresAt(finalUrl),
        source: 'yt-dlp',
      };
    } catch (err) {
      if (isYtDlpBusyError(err)) {
        throw err;
      }
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(`[YT RESOLVER] yt-dlp failed for ${videoId} (slot ${slot?.label || 'none'}):`, errMsg);

      const severity = classifyCookieError(errMsg);
      if (severity && slot && !slot.isLegacy) {
        reportCookieSlotFailure(slot.id, errMsg, severity);
        invalidateInnertubeSlot(slot.id);
        continue; // Retry immediately on next healthy slot
      }
      return null;
    }
  }

  return null;
}

/**
 * Resolve a direct googlevideo audio URL for a YouTube video ID with caching and inflight deduplication.
 */
export async function resolveYtStream(videoId: string): Promise<ResolvedYtStream | null> {
  if (!isValidYtVideoId(videoId)) return null;

  const { cache, inflight } = getYtState();
  const cached = cache.get(videoId);
  if (cached) {
    if (Date.now() < cached.expiresAt) {
      cache.delete(videoId);
      cache.set(videoId, cached);
      return cached;
    }
    cache.delete(videoId);
  }

  const existingJob = inflight.get(videoId);
  if (existingJob) {
    return existingJob;
  }

  const job = (async (): Promise<ResolvedYtStream | null> => {
    const stats = getStatsState();
    const primary = await resolveViaInnertube(videoId);
    if (primary) {
      stats.innertubeHits += 1;
      setCachedStream(videoId, primary);
      return primary;
    }

    const fallback = await resolveViaYtDlp(videoId);
    if (fallback) {
      stats.ytdlpFallbacks += 1;
      recordYtDegradationEvent(`Innertube miss -> yt-dlp fallback for ${videoId}`);
      setCachedStream(videoId, fallback);
      return fallback;
    }

    stats.streamErrors += 1;
    stats.lastError = `Stream resolution returned empty for ${videoId}`;
    stats.lastErrorAt = Date.now();
    recordYtDegradationEvent(stats.lastError);
    return null;
  })();

  inflight.set(videoId, job);
  try {
    checkMemoryThresholdAndAlert();
    return await job;
  } finally {
    if (inflight.get(videoId) === job) {
      inflight.delete(videoId);
    }
  }
}

/**
 * Evict a cached stream URL (e.g. after upstream 403/410 rejection).
 */
export function invalidateYtStream(videoId: string): void {
  if (!videoId) return;
  getYtState().cache.delete(videoId);
}

export function recordYtdlpFallback(isDegradation = false): void {
  getStatsState().ytdlpFallbacks += 1;
  if (isDegradation) {
    recordYtDegradationEvent('Direct Range stream fell back to yt-dlp');
  }
}

export function recordStreamError(message: string): void {
  const stats = getStatsState();
  stats.streamErrors += 1;
  stats.lastError = message.slice(0, 300);
  stats.lastErrorAt = Date.now();
  recordYtDegradationEvent(`Stream error: ${stats.lastError}`);
}

export function resetInnertubeAndStreamCache(slotId?: string): void {
  const state = getYtState();
  if (slotId) {
    state.innertubeBySlot.delete(slotId);
    return;
  }
  state.innertubeBySlot.clear();
  state.cache.clear();
  state.inflight.clear();
}

export function getResolverTelemetry(recommendCacheSize = 0): MonolithResolverTelemetry {
  const stats = getStatsState();
  const state = getYtState();
  const cookiesPath = getLegacyCookiesPath();

  let cookiesExists = false;
  let cookiesUpdatedAt: number | null = null;
  let cookiesSizeBytes = 0;

  try {
    if (cookiesPath && fs.existsSync(/*turbopackIgnore: true*/ cookiesPath)) {
      const st = fs.statSync(/*turbopackIgnore: true*/ cookiesPath);
      if (st.isFile()) {
        cookiesExists = st.size > 0;
        cookiesSizeBytes = st.size;
        cookiesUpdatedAt = Math.round(st.mtimeMs);
      }
    }
  } catch {
    // Ignore fs inspection error
  }

  return {
    startedAt: stats.startedAt,
    innertubeHits: stats.innertubeHits,
    ytdlpFallbacks: stats.ytdlpFallbacks,
    streamErrors: stats.streamErrors,
    lastError: stats.lastError,
    lastErrorAt: stats.lastErrorAt,
    streamCacheSize: state.cache.size,
    recommendCacheSize,
    cookiesExists,
    cookiesUpdatedAt,
    cookiesSizeBytes,
    memoryMb: checkMemoryThresholdAndAlert(),
  };
}
