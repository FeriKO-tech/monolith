// MONOLITH — Persistent Server-Side Track BPM & Duration Cache + Async ffmpeg Worker
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import ytSearch from 'yt-search';
import { extractCleanVideoId, getAnonymousInnertube } from './yt-recommend';
import { isValidYtVideoId, resolveYtStream } from './yt-stream-resolver';
import { detectBpmFromMonoPcm, normalizeMusicalBpm } from './bpmDetector';

export interface TrackMetaEntry {
  bpm: number;
  duration: number;
  updatedAt: number;
}

interface TrackMetaCacheState {
  loaded: boolean;
  db: Record<string, TrackMetaEntry>;
  durationQueue: string[];
  durationQueuedSet: Set<string>;
  durationActiveSet: Set<string>;
  durationCooldownUntil: Map<string, number>;
  bpmQueue: string[];
  bpmQueuedSet: Set<string>;
  bpmActiveSet: Set<string>;
  bpmCooldownUntil: Map<string, number>;
  flushTimer: ReturnType<typeof setTimeout> | null;
  writePromise: Promise<void>;
  dirty: boolean;
  lastCooldownPruneAt: number;
}

const SERVER_DURATION_LOOKUP_ENABLED = process.env.DISABLE_SERVER_DURATION_LOOKUP !== 'true';
const SERVER_BPM_ANALYSIS_ENABLED = process.env.ENABLE_SERVER_BPM_ANALYSIS === 'true';

export function isServerDurationLookupEnabled(): boolean {
  return SERVER_DURATION_LOOKUP_ENABLED;
}

export function isServerBpmAnalysisEnabled(): boolean {
  return SERVER_BPM_ANALYSIS_ENABLED;
}

const CACHE_FILE_PATH = path.join(process.cwd(), 'data', 'track-meta-cache.json');
const MAX_DB_ENTRIES = 2000;
const COOLDOWN_PRUNE_INTERVAL_MS = 2 * 60 * 1000;
const FLUSH_DEBOUNCE_MS = 1500;
const MAX_CONCURRENT_DURATION = 1;
const YT_SEARCH_DURATION_TIMEOUT_MS = 24_000;
const INNERTUBE_DURATION_TIMEOUT_MS = 2_500;
const DURATION_WORKER_TIMEOUT_MS = 26_000;
const INLINE_DURATION_CONCURRENCY = 2;
const DEFAULT_INLINE_DURATION_MAX_LOOKUPS = 6;
const DEFAULT_INLINE_DURATION_TIMEOUT_MS = 12_500;
const MAX_CONCURRENT_BPM = 1;
const MAX_ENRICH_QUEUE_PER_RESPONSE = 30;
const MAX_QUEUE_SIZE = 250;
const ANALYSIS_FAILURE_COOLDOWN_MS = 5 * 60 * 1000;
const FFMPEG_SAMPLE_RATE = 11025;
const FFMPEG_TIMEOUT_MS = 10000;
const FFMPEG_MAX_BUFFER = 2 * 1024 * 1024;
const MIN_LEGACY_STUB_CHECK = new Set([120, 124]);

const globalMetaStore = globalThis as typeof globalThis & {
  __monolithTrackMetaCache?: TrackMetaCacheState;
};

function getMetaState(): TrackMetaCacheState {
  if (!globalMetaStore.__monolithTrackMetaCache) {
    globalMetaStore.__monolithTrackMetaCache = {
      loaded: false,
      db: {},
      durationQueue: [],
      durationQueuedSet: new Set<string>(),
      durationActiveSet: new Set<string>(),
      durationCooldownUntil: new Map<string, number>(),
      bpmQueue: [],
      bpmQueuedSet: new Set<string>(),
      bpmActiveSet: new Set<string>(),
      bpmCooldownUntil: new Map<string, number>(),
      flushTimer: null,
      writePromise: Promise.resolve(),
      dirty: false,
      lastCooldownPruneAt: Date.now(),
    };
  }
  const state = globalMetaStore.__monolithTrackMetaCache;
  // Backfill fields safely across hot reloads
  if (!state.durationQueue) state.durationQueue = [];
  if (!state.durationQueuedSet) state.durationQueuedSet = new Set<string>();
  if (!state.durationActiveSet) state.durationActiveSet = new Set<string>();
  if (!state.durationCooldownUntil) state.durationCooldownUntil = new Map<string, number>();
  if (!state.bpmQueue) state.bpmQueue = [];
  if (!state.bpmQueuedSet) state.bpmQueuedSet = new Set<string>();
  if (!state.bpmActiveSet) state.bpmActiveSet = new Set<string>();
  if (!state.bpmCooldownUntil) state.bpmCooldownUntil = new Map<string, number>();
  if (typeof state.lastCooldownPruneAt !== 'number') state.lastCooldownPruneAt = Date.now();

  if (!state.loaded) {
    loadCacheFromDiskSync(state);
  }
  return state;
}

function sanitizeBpmValue(rawBpm: unknown): number {
  const num = Number(rawBpm);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return normalizeMusicalBpm(num) ?? 0;
}

function sanitizeDurationValue(rawDuration: unknown): number {
  const num = Math.round(Number(rawDuration));
  if (!Number.isFinite(num) || num <= 0 || num > 36000) return 0;
  return num;
}

function pruneDbLru(state: TrackMetaCacheState): boolean {
  const keys = Object.keys(state.db);
  if (keys.length <= MAX_DB_ENTRIES) return false;

  keys.sort((a, b) => (state.db[a]?.updatedAt || 0) - (state.db[b]?.updatedAt || 0));
  const excess = keys.length - MAX_DB_ENTRIES;
  for (let i = 0; i < excess; i++) {
    delete state.db[keys[i]];
  }
  return true;
}

function pruneExpiredCooldowns(state: TrackMetaCacheState, force = false): void {
  const now = Date.now();
  const oversized =
    state.durationCooldownUntil.size > 500 || state.bpmCooldownUntil.size > 500;
  if (!force && !oversized && now - state.lastCooldownPruneAt < COOLDOWN_PRUNE_INTERVAL_MS) {
    return;
  }
  state.lastCooldownPruneAt = now;
  for (const [vid, until] of state.durationCooldownUntil.entries()) {
    if (until <= now) {
      state.durationCooldownUntil.delete(vid);
    }
  }
  for (const [vid, until] of state.bpmCooldownUntil.entries()) {
    if (until <= now) {
      state.bpmCooldownUntil.delete(vid);
    }
  }
}

function loadCacheFromDiskSync(state: TrackMetaCacheState): void {
  state.loaded = true;
  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ CACHE_FILE_PATH)) {
      return;
    }
    const raw = fs.readFileSync(/*turbopackIgnore: true*/ CACHE_FILE_PATH, 'utf8');
    if (!raw.trim()) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;

    const cleanDb: Record<string, TrackMetaEntry> = {};
    let purgedPoisoned = false;
    for (const [rawKey, rawVal] of Object.entries(parsed as Record<string, unknown>)) {
      if (!rawVal || typeof rawVal !== 'object') {
        purgedPoisoned = true;
        continue;
      }
      const obj = rawVal as Record<string, unknown>;
      const resolved = normalizeMetaTrackKey(rawKey);
      if (!resolved) {
        purgedPoisoned = true;
        continue;
      }

      const bpm = sanitizeBpmValue(obj.bpm);
      const duration = sanitizeDurationValue(obj.duration);
      // Drop poisoned fallback entries (bpm: 120 with duration: 0)
      if (bpm === 120 && duration === 0) {
        purgedPoisoned = true;
        continue;
      }
      const updatedAt =
        typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt > 0
          ? Math.round(obj.updatedAt)
          : Date.now();

      if (bpm > 0 || duration > 0) {
        const existing = cleanDb[resolved.key];
        cleanDb[resolved.key] = {
          bpm: bpm || existing?.bpm || 0,
          duration: duration || existing?.duration || 0,
          updatedAt: Math.max(updatedAt, existing?.updatedAt || 0),
        };
      } else {
        purgedPoisoned = true;
      }
    }
    state.db = cleanDb;
    const trimmedLru = pruneDbLru(state);
    if (purgedPoisoned || trimmedLru) {
      scheduleCacheFlush();
    }
  } catch (err) {
    console.warn(
      '[TRACK META CACHE] Failed to load track-meta-cache.json:',
      err instanceof Error ? err.message : err
    );
  }
}

async function flushCacheNow(): Promise<void> {
  const state = getMetaState();
  if (!state.dirty) return;
  state.dirty = false;

  pruneDbLru(state);
  pruneExpiredCooldowns(state);

  const snapshot = JSON.stringify(state.db, null, 2);
  state.writePromise = state.writePromise
    .then(async () => {
      const dir = path.dirname(CACHE_FILE_PATH);
      await fsp.mkdir(dir, { recursive: true });
      const tmpPath = `${CACHE_FILE_PATH}.tmp`;
      await fsp.writeFile(/*turbopackIgnore: true*/ tmpPath, snapshot, 'utf8');
      await fsp.rename(/*turbopackIgnore: true*/ tmpPath, /*turbopackIgnore: true*/ CACHE_FILE_PATH);
    })
    .catch((err) => {
      state.dirty = true;
      console.warn(
        '[TRACK META CACHE] Disk flush failed:',
        err instanceof Error ? err.message : err
      );
    });

  await state.writePromise;
}

function scheduleCacheFlush(): void {
  const state = getMetaState();
  state.dirty = true;
  if (state.flushTimer) {
    clearTimeout(state.flushTimer);
  }
  state.flushTimer = setTimeout(() => {
    state.flushTimer = null;
    void flushCacheNow();
  }, FLUSH_DEBOUNCE_MS);
  if (typeof state.flushTimer.unref === 'function') {
    state.flushTimer.unref();
  }
}

export function normalizeMetaTrackId(rawId?: string | null): string | null {
  if (!rawId || typeof rawId !== 'string') return null;
  const trimmed = rawId.trim().slice(0, 140);
  if (!trimmed) return null;

  const cleanVid = extractCleanVideoId(trimmed);
  if (cleanVid && (trimmed === cleanVid || trimmed === `yt-${cleanVid}`)) {
    return `yt-${cleanVid}`;
  }
  return trimmed;
}

export function normalizeMetaTrackKey(
  rawId?: string | null
): { key: string; videoId: string | null } | null {
  const key = normalizeMetaTrackId(rawId);
  if (!key) return null;
  if (key.startsWith('yt-')) {
    const candidate = key.slice(3);
    if (isValidYtVideoId(candidate)) {
      return { key, videoId: candidate };
    }
  }
  return { key, videoId: null };
}

function getEntryByRawId(rawId: string): TrackMetaEntry | null {
  const state = getMetaState();
  const norm = normalizeMetaTrackKey(rawId);
  if (!norm) return null;
  return state.db[norm.key] || null;
}

function isSuspiciousDurationInflation(existingDuration: number, incomingDuration: number): boolean {
  if (existingDuration < 20 || incomingDuration <= existingDuration) return false;
  return incomingDuration > existingDuration * 1.35;
}

function saveEntryPatch(
  rawId: string,
  patch: { bpm?: number; duration?: number },
  options?: { allowOverwriteExistingDuration?: boolean }
): TrackMetaEntry | null {
  const state = getMetaState();
  const norm = normalizeMetaTrackKey(rawId);
  if (!norm) return null;

  const nextBpm = patch.bpm !== undefined ? sanitizeBpmValue(patch.bpm) : 0;
  const nextDuration = patch.duration !== undefined ? sanitizeDurationValue(patch.duration) : 0;
  if (nextBpm <= 0 && nextDuration <= 0) {
    return state.db[norm.key] || null;
  }

  const prev = state.db[norm.key] || { bpm: 0, duration: 0, updatedAt: 0 };
  const mergedBpm = nextBpm > 0 ? nextBpm : prev.bpm;

  let mergedDuration = prev.duration;
  if (nextDuration > 0) {
    if (prev.duration <= 0) {
      mergedDuration = nextDuration;
    } else if (isSuspiciousDurationInflation(prev.duration, nextDuration)) {
      // Never overwrite a known valid duration with an anomalous >35% / ~2x Safari duration jump
      mergedDuration = prev.duration;
    } else if (
      nextDuration >= 20 &&
      prev.duration >= nextDuration * 1.85 &&
      prev.duration <= nextDuration * 2.15
    ) {
      // Heal previously poisoned ~2x iOS duration back to the authoritative shorter value
      mergedDuration = nextDuration;
    } else if (options?.allowOverwriteExistingDuration !== false) {
      mergedDuration = nextDuration;
    }
  }

  if (mergedBpm === prev.bpm && mergedDuration === prev.duration && prev.updatedAt > 0) {
    return prev;
  }

  const updated: TrackMetaEntry = {
    bpm: mergedBpm,
    duration: mergedDuration,
    updatedAt: Date.now(),
  };
  state.db[norm.key] = updated;
  pruneDbLru(state);
  scheduleCacheFlush();
  return updated;
}

function isInCooldownMap(map: Map<string, number>, videoId: string): boolean {
  const until = map.get(videoId);
  if (!until) return false;
  if (Date.now() >= until) {
    map.delete(videoId);
    return false;
  }
  return true;
}

function withPromiseTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function fetchExactYtDurationSeconds(videoId: string): Promise<number> {
  try {
    const res = await withPromiseTimeout(ytSearch({ videoId }), YT_SEARCH_DURATION_TIMEOUT_MS);
    const dur = sanitizeDurationValue(
      (res as { seconds?: number; duration?: { seconds?: number } })?.seconds ??
        (res as { duration?: { seconds?: number } })?.duration?.seconds
    );
    if (dur > 0) return dur;
  } catch {
    // Fall through to lightweight anonymous Innertube lookup
  }

  try {
    const yt = await withPromiseTimeout(getAnonymousInnertube(), INNERTUBE_DURATION_TIMEOUT_MS);
    const info = await withPromiseTimeout(yt.getBasicInfo(videoId), INNERTUBE_DURATION_TIMEOUT_MS);
    const dur = sanitizeDurationValue(
      (info as { basic_info?: { duration?: number } })?.basic_info?.duration
    );
    if (dur > 0) return dur;
  } catch {
    // Ignore fallback failure
  }

  return 0;
}

function buildFfmpegHeaderArg(headers?: Record<string, string>): string {
  if (!headers || typeof headers !== 'object') return '';
  const lines: string[] = [];
  for (const [k, v] of Object.entries(headers)) {
    const key = k.trim();
    const val = typeof v === 'string' ? v.replace(/[\r\n]+/g, ' ').trim() : '';
    if (!key || !val) continue;
    const lower = key.toLowerCase();
    if (lower === 'host' || lower === 'content-length' || lower === 'range') continue;
    lines.push(`${key}: ${val}`);
  }
  return lines.length > 0 ? `${lines.join('\r\n')}\r\n` : '';
}

async function runFfmpegBpmSlice(
  streamUrl: string,
  headers: Record<string, string> | undefined,
  seekSec: number
): Promise<number> {
  if (!SERVER_BPM_ANALYSIS_ENABLED) return 0;
  const args: string[] = ['-hide_banner', '-loglevel', 'error'];
  const headerStr = buildFfmpegHeaderArg(headers);
  if (headerStr) {
    args.push('-headers', headerStr);
  }
  if (headers?.['User-Agent']) {
    args.push('-user_agent', headers['User-Agent']);
  }
  args.push(
    '-ss',
    String(Math.max(0, Math.floor(seekSec))),
    '-t',
    '10',
    '-i',
    streamUrl,
    '-ac',
    '1',
    '-ar',
    String(FFMPEG_SAMPLE_RATE),
    '-f',
    's16le',
    'pipe:1'
  );

  try {
    const pcm = await new Promise<Buffer | null>((resolve) => {
      const child = spawn('ffmpeg', args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let settled = false;

      const forceKill = () => {
        try {
          child.kill('SIGKILL');
        } catch {}
      };

      const finish = (buf: Buffer | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve(buf);
      };

      const killTimer = setTimeout(() => {
        forceKill();
        finish(null);
      }, FFMPEG_TIMEOUT_MS);

      child.stdout?.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > FFMPEG_MAX_BUFFER) {
          forceKill();
          finish(null);
          return;
        }
        chunks.push(chunk);
      });

      child.on('error', () => finish(null));
      child.on('close', (code) => {
        if (code !== 0 || chunks.length === 0) {
          finish(null);
          return;
        }
        finish(Buffer.concat(chunks, totalBytes));
      });
    });

    if (!pcm || pcm.length < FFMPEG_SAMPLE_RATE * 2 * 4) {
      return 0;
    }

    const sampleCount = Math.floor(pcm.length / 2);
    const mono = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      mono[i] = pcm.readInt16LE(i * 2) / 32768;
    }

    return detectBpmFromMonoPcm(mono, FFMPEG_SAMPLE_RATE) ?? 0;
  } catch {
    return 0;
  }
}

async function detectBpmFromStreamUrl(
  streamUrl: string,
  headers?: Record<string, string>,
  durationSec = 0
): Promise<number> {
  if (!streamUrl || !streamUrl.startsWith('http')) return 0;

  let seekSec = 5;
  if (durationSec >= 30) {
    seekSec = Math.min(Math.floor(durationSec * 0.42), Math.max(5, durationSec - 12));
  } else if (durationSec > 0 && durationSec < 30) {
    seekSec = durationSec > 10 ? 5 : 0;
  }

  const primary = await runFfmpegBpmSlice(streamUrl, headers, seekSec);
  if (primary > 0) return primary;

  // Quick fallback from start (-ss 0 -t 10) for short or unusual streams
  if (seekSec > 0) {
    return await runFfmpegBpmSlice(streamUrl, headers, 0);
  }
  return 0;
}

// Step A: Lightweight duration lookup (yt-search -> anonymous Innertube; never ffmpeg/yt-dlp)
async function resolveDurationForYtTrack(videoId: string): Promise<void> {
  if (!SERVER_DURATION_LOOKUP_ENABLED) return;
  const key = `yt-${videoId}`;
  const state = getMetaState();
  const existing = state.db[key];
  if (existing && existing.duration > 0) return;

  const fetchedDuration = await fetchExactYtDurationSeconds(videoId);
  if (fetchedDuration > 0) {
    saveEntryPatch(key, { duration: fetchedDuration });
  } else {
    state.durationCooldownUntil.set(videoId, Date.now() + ANALYSIS_FAILURE_COOLDOWN_MS);
  }
}

// Step B: Real BPM analysis via ffmpeg (strictly 2 concurrent)
async function resolveBpmForYtTrack(videoId: string): Promise<void> {
  if (!SERVER_BPM_ANALYSIS_ENABLED) return;
  const key = `yt-${videoId}`;
  const state = getMetaState();
  const existing = state.db[key];
  if (existing && existing.bpm > 0) return;

  let resolvedDuration = existing?.duration || 0;
  let resolvedBpm = 0;

  try {
    const stream = await withPromiseTimeout(
      resolveYtStream(videoId, { allowYtDlp: false }),
      9000
    );
    if (stream && !stream.unavailable && !stream.isLive && stream.url) {
      const streamDuration = sanitizeDurationValue(
        (stream as { duration?: unknown }).duration
      );
      if (streamDuration > 0 && resolvedDuration <= 0) {
        resolvedDuration = streamDuration;
        saveEntryPatch(key, { duration: resolvedDuration });
      }

      const measuredBpm = await detectBpmFromStreamUrl(
        stream.url,
        stream.headers,
        resolvedDuration
      );
      if (measuredBpm > 0) {
        resolvedBpm = measuredBpm;
        saveEntryPatch(key, {
          bpm: resolvedBpm,
          ...(resolvedDuration > 0 ? { duration: resolvedDuration } : {}),
        });
      }
    }
  } catch {
    // Non-fatal: never store fallback 120 BPM; retry after 5m cooldown
  }

  if (resolvedBpm <= 0) {
    state.bpmCooldownUntil.set(videoId, Date.now() + ANALYSIS_FAILURE_COOLDOWN_MS);
  }
}

function pumpDurationQueue(): void {
  if (!SERVER_DURATION_LOOKUP_ENABLED) return;
  const state = getMetaState();
  while (
    state.durationActiveSet.size < MAX_CONCURRENT_DURATION &&
    state.durationQueue.length > 0
  ) {
    const videoId = state.durationQueue.shift()!;
    state.durationQueuedSet.delete(videoId);

    const existing = state.db[`yt-${videoId}`];
    if (existing && existing.duration > 0) continue;
    if (
      isInCooldownMap(state.durationCooldownUntil, videoId) ||
      state.durationActiveSet.has(videoId)
    ) {
      continue;
    }

    state.durationActiveSet.add(videoId);
    void withPromiseTimeout(resolveDurationForYtTrack(videoId), DURATION_WORKER_TIMEOUT_MS)
      .catch(() => {
        state.durationCooldownUntil.set(videoId, Date.now() + ANALYSIS_FAILURE_COOLDOWN_MS);
      })
      .finally(() => {
        state.durationActiveSet.delete(videoId);
        pumpDurationQueue();
      });
  }
}

function pumpBpmQueue(): void {
  if (!SERVER_BPM_ANALYSIS_ENABLED) return;
  const state = getMetaState();
  while (state.bpmActiveSet.size < MAX_CONCURRENT_BPM && state.bpmQueue.length > 0) {
    const videoId = state.bpmQueue.shift()!;
    state.bpmQueuedSet.delete(videoId);

    const existing = state.db[`yt-${videoId}`];
    if (existing && existing.bpm > 0) continue;
    if (
      isInCooldownMap(state.bpmCooldownUntil, videoId) ||
      state.bpmActiveSet.has(videoId)
    ) {
      continue;
    }

    state.bpmActiveSet.add(videoId);
    void resolveBpmForYtTrack(videoId)
      .catch(() => {
        state.bpmCooldownUntil.set(videoId, Date.now() + ANALYSIS_FAILURE_COOLDOWN_MS);
      })
      .finally(() => {
        state.bpmActiveSet.delete(videoId);
        pumpBpmQueue();
      });
  }
}

export function queueServerTrackAnalysis(
  ids: string[],
  options?: { durationOnly?: boolean }
): void {
  const allowDuration = SERVER_DURATION_LOOKUP_ENABLED;
  const allowBpm = SERVER_BPM_ANALYSIS_ENABLED && !options?.durationOnly;
  if (!allowDuration && !allowBpm) return;
  if (!Array.isArray(ids) || ids.length === 0) return;
  const state = getMetaState();
  pruneExpiredCooldowns(state);

  for (const rawId of ids) {
    const norm = normalizeMetaTrackKey(rawId);
    if (!norm?.videoId || !isValidYtVideoId(norm.videoId)) continue;

    const { key, videoId } = norm;
    const existing = state.db[key];
    const needsDuration = !existing || existing.duration <= 0;
    const needsBpm = !existing || existing.bpm <= 0;

    if (
      allowDuration &&
      needsDuration &&
      !state.durationActiveSet.has(videoId) &&
      !state.durationQueuedSet.has(videoId) &&
      !isInCooldownMap(state.durationCooldownUntil, videoId) &&
      state.durationQueue.length < MAX_QUEUE_SIZE
    ) {
      state.durationQueuedSet.add(videoId);
      state.durationQueue.push(videoId);
    }

    if (
      allowBpm &&
      needsBpm &&
      !state.bpmActiveSet.has(videoId) &&
      !state.bpmQueuedSet.has(videoId) &&
      !isInCooldownMap(state.bpmCooldownUntil, videoId) &&
      state.bpmQueue.length < MAX_QUEUE_SIZE
    ) {
      state.bpmQueuedSet.add(videoId);
      state.bpmQueue.push(videoId);
    }
  }

  if (allowDuration) {
    pumpDurationQueue();
  }
  if (allowBpm) {
    pumpBpmQueue();
  }
}

export function upsertTrackMetaUpdates(
  updates: Array<{
    id?: unknown;
    bpm?: unknown;
    duration?: unknown;
    verified?: unknown;
    analyzed?: unknown;
  }>
): Record<string, { bpm: number; duration: number }> {
  const saved: Record<string, { bpm: number; duration: number }> = {};
  if (!Array.isArray(updates)) return saved;

  for (const item of updates.slice(0, 60)) {
    if (!item || typeof item !== 'object') continue;
    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    if (!rawId) continue;

    const isVerified = item.verified === true || item.analyzed === true;
    const rawSanitizedBpm = item.bpm !== undefined ? sanitizeBpmValue(item.bpm) : 0;
    // Reject unverified 120/124 placeholder BPMs from clients
    const bpm =
      rawSanitizedBpm > 0 && (!MIN_LEGACY_STUB_CHECK.has(rawSanitizedBpm) || isVerified)
        ? rawSanitizedBpm
        : 0;
    const duration = item.duration !== undefined ? sanitizeDurationValue(item.duration) : 0;
    if (bpm <= 0 && duration <= 0) continue;

    const entry = saveEntryPatch(
      rawId,
      {
        ...(bpm > 0 ? { bpm } : {}),
        ...(duration > 0 ? { duration } : {}),
      },
      { allowOverwriteExistingDuration: isVerified }
    );
    if (entry) {
      saved[rawId] = { bpm: entry.bpm, duration: entry.duration };
    }
  }

  return saved;
}

export function getTrackMetaBatchSnapshot(
  ids: string[],
  options?: { queueMissing?: boolean }
): {
  items: Record<string, { bpm: number; duration: number }>;
  pending: string[];
} {
  const state = getMetaState();
  const shouldQueueMissing = options?.queueMissing !== false;
  if (SERVER_DURATION_LOOKUP_ENABLED || SERVER_BPM_ANALYSIS_ENABLED) {
    pruneExpiredCooldowns(state);
  }
  const items: Record<string, { bpm: number; duration: number }> = {};
  const pending: string[] = [];
  const toQueue: string[] = [];
  const seenReqIds = new Set<string>();

  for (const rawId of ids.slice(0, 100)) {
    if (typeof rawId !== 'string') continue;
    const trimmed = rawId.trim();
    if (!trimmed || seenReqIds.has(trimmed)) continue;
    seenReqIds.add(trimmed);

    const norm = normalizeMetaTrackKey(trimmed);
    if (!norm) continue;

    const entry = state.db[norm.key];
    if (entry && (entry.bpm > 0 || entry.duration > 0)) {
      items[trimmed] = { bpm: entry.bpm, duration: entry.duration };
    }

    if (shouldQueueMissing && norm.videoId) {
      const needsDuration = !entry || entry.duration <= 0;
      const needsBpm = !entry || entry.bpm <= 0;
      const durPending =
        SERVER_DURATION_LOOKUP_ENABLED &&
        needsDuration &&
        (state.durationQueuedSet.has(norm.videoId) ||
          state.durationActiveSet.has(norm.videoId) ||
          !isInCooldownMap(state.durationCooldownUntil, norm.videoId));
      const bpmPending =
        SERVER_BPM_ANALYSIS_ENABLED &&
        needsBpm &&
        (state.bpmQueuedSet.has(norm.videoId) ||
          state.bpmActiveSet.has(norm.videoId) ||
          !isInCooldownMap(state.bpmCooldownUntil, norm.videoId));

      if (durPending || bpmPending) {
        pending.push(trimmed);
        toQueue.push(norm.videoId);
      }
    }
  }

  if (shouldQueueMissing && toQueue.length > 0) {
    queueServerTrackAnalysis(toQueue);
  }

  return { items, pending };
}

export async function hydrateMissingTrackDurationsInline<
  T extends { id: string; duration?: number }
>(
  tracks: T[],
  options?: { maxLookups?: number; timeoutMs?: number }
): Promise<T[]> {
  if (!Array.isArray(tracks) || tracks.length === 0) return tracks;

  const state = getMetaState();
  if (SERVER_DURATION_LOOKUP_ENABLED) {
    pruneExpiredCooldowns(state);
  }

  const maxLookups = Math.max(
    0,
    Math.min(20, Math.floor(options?.maxLookups ?? DEFAULT_INLINE_DURATION_MAX_LOOKUPS))
  );
  const timeoutMs = Math.max(
    250,
    Math.min(25_000, Math.floor(options?.timeoutMs ?? DEFAULT_INLINE_DURATION_TIMEOUT_MS))
  );

  // Step 1: Substitute cached durations from state.db synchronously and gather remaining missing YT IDs
  const missingUniqueVideoIds: string[] = [];
  const seenMissing = new Set<string>();
  let touchedFromCache = false;

  const fromCache = tracks.map((track) => {
    if (!track || typeof track !== 'object' || typeof track.id !== 'string') {
      return track;
    }
    const currentDuration =
      typeof track.duration === 'number' && Number.isFinite(track.duration) && track.duration > 0
        ? Math.round(track.duration)
        : 0;
    if (currentDuration > 0) return track;

    const norm = normalizeMetaTrackKey(track.id);
    if (!norm) return track;

    const cached = state.db[norm.key];
    if (cached && cached.duration > 0) {
      touchedFromCache = true;
      return { ...track, duration: cached.duration };
    }

    if (
      SERVER_DURATION_LOOKUP_ENABLED &&
      norm.videoId &&
      isValidYtVideoId(norm.videoId) &&
      !seenMissing.has(norm.videoId) &&
      !isInCooldownMap(state.durationCooldownUntil, norm.videoId)
    ) {
      seenMissing.add(norm.videoId);
      missingUniqueVideoIds.push(norm.videoId);
    }

    return track;
  });

  if (!SERVER_DURATION_LOOKUP_ENABLED || missingUniqueVideoIds.length === 0) {
    return touchedFromCache ? fromCache : tracks;
  }

  const inlineTargets = missingUniqueVideoIds.slice(0, maxLookups);
  const overflowTargets = missingUniqueVideoIds.slice(maxLookups);

  const resolvedByVideoId = new Map<string, number>();
  const failedOrEmpty = new Set<string>();
  let cursor = 0;
  let deadlineReached = false;

  if (inlineTargets.length > 0) {
    const workerCount = Math.min(INLINE_DURATION_CONCURRENCY, inlineTargets.length);

    const runWorker = async () => {
      while (!deadlineReached) {
        const idx = cursor++;
        if (idx >= inlineTargets.length) return;
        const videoId = inlineTargets[idx];
        const key = `yt-${videoId}`;

        const cachedNow = state.db[key];
        if (cachedNow && cachedNow.duration > 0) {
          resolvedByVideoId.set(videoId, cachedNow.duration);
          continue;
        }

        if (state.durationActiveSet.has(videoId)) {
          continue;
        }

        state.durationActiveSet.add(videoId);
        try {
          const dur = await withPromiseTimeout(
            fetchExactYtDurationSeconds(videoId),
            DURATION_WORKER_TIMEOUT_MS
          ).catch(() => 0);
          if (dur > 0) {
            saveEntryPatch(key, { duration: dur });
            resolvedByVideoId.set(videoId, dur);
          } else {
            failedOrEmpty.add(videoId);
            state.durationCooldownUntil.set(videoId, Date.now() + ANALYSIS_FAILURE_COOLDOWN_MS);
          }
        } finally {
          state.durationActiveSet.delete(videoId);
          if (deadlineReached && state.durationQueue.length > 0) {
            pumpDurationQueue();
          }
        }
      }
    };

    const workersPromise = Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    let budgetTimer: ReturnType<typeof setTimeout> | null = null;
    const budgetPromise = new Promise<void>((resolve) => {
      budgetTimer = setTimeout(() => {
        deadlineReached = true;
        resolve();
      }, timeoutMs);
      if (typeof budgetTimer.unref === 'function') {
        budgetTimer.unref();
      }
    });

    await Promise.race([workersPromise, budgetPromise]);
    if (budgetTimer) {
      clearTimeout(budgetTimer);
      budgetTimer = null;
    }
  }

  // Queue any timed-out or overflow IDs into the lightweight background durationQueue
  const backgroundToQueue: string[] = [];
  for (const videoId of inlineTargets) {
    if (resolvedByVideoId.has(videoId) || failedOrEmpty.has(videoId)) continue;
    const existing = state.db[`yt-${videoId}`];
    if (existing && existing.duration > 0) {
      resolvedByVideoId.set(videoId, existing.duration);
      continue;
    }
    backgroundToQueue.push(videoId);
  }
  for (const videoId of overflowTargets) {
    if (backgroundToQueue.length >= MAX_ENRICH_QUEUE_PER_RESPONSE) break;
    backgroundToQueue.push(videoId);
  }
  if (backgroundToQueue.length > 0) {
    queueServerTrackAnalysis(backgroundToQueue, { durationOnly: true });
  }

  if (resolvedByVideoId.size === 0) {
    return touchedFromCache ? fromCache : tracks;
  }

  return fromCache.map((track) => {
    if (!track || typeof track !== 'object' || typeof track.id !== 'string') {
      return track;
    }
    const currentDuration =
      typeof track.duration === 'number' && Number.isFinite(track.duration) && track.duration > 0
        ? Math.round(track.duration)
        : 0;
    if (currentDuration > 0) return track;

    const norm = normalizeMetaTrackKey(track.id);
    const hydratedDuration = norm?.videoId ? resolvedByVideoId.get(norm.videoId) : undefined;
    if (!hydratedDuration || hydratedDuration <= 0) return track;
    return { ...track, duration: hydratedDuration };
  });
}

export function enrichTracksFromMetaCache<
  T extends { id: string; bpm?: number; duration?: number }
>(tracks: T[], options?: { skipDurationQueue?: boolean }): T[] {
  if (!Array.isArray(tracks) || tracks.length === 0) return tracks;

  const state = getMetaState();
  const canQueueDuration = SERVER_DURATION_LOOKUP_ENABLED && !options?.skipDurationQueue;
  const canQueueBpm = SERVER_BPM_ANALYSIS_ENABLED;
  const toAnalyze: string[] = [];
  const queuedInCall = new Set<string>();

  const enriched = tracks.map((track) => {
    if (!track || typeof track !== 'object' || typeof track.id !== 'string') {
      return track;
    }

    const entry = getEntryByRawId(track.id);
    const currentRawBpm =
      typeof track.bpm === 'number' && Number.isFinite(track.bpm) ? Math.round(track.bpm) : 0;
    const isLegacyStub = MIN_LEGACY_STUB_CHECK.has(currentRawBpm);
    const currentValidBpm = !isLegacyStub && currentRawBpm > 0 ? currentRawBpm : 0;
    const currentDuration =
      typeof track.duration === 'number' && Number.isFinite(track.duration) && track.duration > 0
        ? Math.round(track.duration)
        : 0;

    const nextBpm =
      entry && entry.bpm > 0 && (currentValidBpm <= 0 || entry.bpm !== currentValidBpm)
        ? entry.bpm
        : isLegacyStub
        ? 0
        : track.bpm ?? 0;

    const nextDuration =
      entry && entry.duration > 0 && currentDuration <= 0
        ? entry.duration
        : track.duration ?? 0;

    if ((canQueueDuration || canQueueBpm) && toAnalyze.length < MAX_ENRICH_QUEUE_PER_RESPONSE) {
      const norm = normalizeMetaTrackKey(track.id);
      const needsDur =
        canQueueDuration && !(typeof nextDuration === 'number' && nextDuration > 0);
      const needsBpm = canQueueBpm && !(typeof nextBpm === 'number' && nextBpm > 0);
      if (
        norm?.videoId &&
        !queuedInCall.has(norm.videoId) &&
        ((needsDur && !isInCooldownMap(state.durationCooldownUntil, norm.videoId)) ||
          (needsBpm && !isInCooldownMap(state.bpmCooldownUntil, norm.videoId)))
      ) {
        queuedInCall.add(norm.videoId);
        toAnalyze.push(norm.videoId);
      }
    }

    if (nextBpm === track.bpm && nextDuration === track.duration) {
      return track;
    }

    return {
      ...track,
      bpm: nextBpm,
      duration: nextDuration,
    };
  });

  if ((canQueueDuration || canQueueBpm) && toAnalyze.length > 0) {
    queueServerTrackAnalysis(toAnalyze);
  }

  return enriched;
}
