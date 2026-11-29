// MONOLITH — Persistent Server-Side Track BPM & Duration Cache + Async ffmpeg Worker
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ytSearch from 'yt-search';
import { extractCleanVideoId, getAnonymousInnertube } from './yt-recommend';
import { isValidYtVideoId, resolveYtStream } from './yt-stream-resolver';
import { detectBpmFromMonoPcm, normalizeMusicalBpm } from './bpmDetector';

const execFileAsync = promisify(execFile);

export interface TrackMetaEntry {
  bpm: number;
  duration: number;
  updatedAt: number;
}

interface TrackMetaCacheState {
  loaded: boolean;
  db: Record<string, TrackMetaEntry>;
  queue: string[];
  queuedSet: Set<string>;
  activeSet: Set<string>;
  cooldownUntil: Map<string, number>;
  flushTimer: ReturnType<typeof setTimeout> | null;
  writePromise: Promise<void>;
  dirty: boolean;
}

const CACHE_FILE_PATH = path.join(process.cwd(), 'data', 'track-meta-cache.json');
const FLUSH_DEBOUNCE_MS = 1500;
const MAX_CONCURRENT_ANALYSIS = 2;
const MAX_ENRICH_QUEUE_PER_RESPONSE = 10;
const MAX_QUEUE_SIZE = 250;
const ANALYSIS_FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
const FFMPEG_SAMPLE_RATE = 11025;
const FFMPEG_TIMEOUT_MS = 12000;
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
      queue: [],
      queuedSet: new Set<string>(),
      activeSet: new Set<string>(),
      cooldownUntil: new Map<string, number>(),
      flushTimer: null,
      writePromise: Promise.resolve(),
      dirty: false,
    };
  }
  const state = globalMetaStore.__monolithTrackMetaCache;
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
    for (const [rawKey, rawVal] of Object.entries(parsed as Record<string, unknown>)) {
      if (!rawVal || typeof rawVal !== 'object') continue;
      const obj = rawVal as Record<string, unknown>;
      const resolved = normalizeMetaTrackKey(rawKey);
      if (!resolved) continue;

      const bpm = sanitizeBpmValue(obj.bpm);
      const duration = sanitizeDurationValue(obj.duration);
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
      }
    }
    state.db = cleanDb;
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

export function normalizeMetaTrackKey(
  rawId?: string | null
): { key: string; videoId: string | null } | null {
  if (!rawId || typeof rawId !== 'string') return null;
  const trimmed = rawId.trim().slice(0, 140);
  if (!trimmed) return null;

  const cleanVid = extractCleanVideoId(trimmed);
  if (cleanVid && (trimmed === cleanVid || trimmed === `yt-${cleanVid}`)) {
    return { key: `yt-${cleanVid}`, videoId: cleanVid };
  }
  return { key: trimmed, videoId: null };
}

function getEntryByRawId(rawId: string): TrackMetaEntry | null {
  const state = getMetaState();
  const norm = normalizeMetaTrackKey(rawId);
  if (!norm) return null;
  return state.db[norm.key] || null;
}

function saveEntryPatch(
  rawId: string,
  patch: { bpm?: number; duration?: number }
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
  const mergedDuration = nextDuration > 0 ? nextDuration : prev.duration;

  if (mergedBpm === prev.bpm && mergedDuration === prev.duration && prev.updatedAt > 0) {
    return prev;
  }

  const updated: TrackMetaEntry = {
    bpm: mergedBpm,
    duration: mergedDuration,
    updatedAt: Date.now(),
  };
  state.db[norm.key] = updated;
  scheduleCacheFlush();
  return updated;
}

function isInCooldown(state: TrackMetaCacheState, videoId: string): boolean {
  const until = state.cooldownUntil.get(videoId);
  if (!until) return false;
  if (Date.now() >= until) {
    state.cooldownUntil.delete(videoId);
    return false;
  }
  return true;
}

function withPromiseTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms);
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
    const yt = await withPromiseTimeout(getAnonymousInnertube(), 3500);
    const info = await withPromiseTimeout(yt.getBasicInfo(videoId), 4500);
    const dur = sanitizeDurationValue((info as { basic_info?: { duration?: number } })?.basic_info?.duration);
    if (dur > 0) return dur;
  } catch {
    // Fall through to lightweight yt-search lookup
  }

  try {
    const res = await withPromiseTimeout(ytSearch({ videoId }), 4500);
    const dur = sanitizeDurationValue((res as { seconds?: number })?.seconds);
    if (dur > 0) return dur;
  } catch {
    // Ignore fallback failure
  }

  return 0;
}

async function detectBpmFromStreamUrl(streamUrl: string, headers?: Record<string, string>, durationSec = 0): Promise<number> {
  if (!streamUrl || !streamUrl.startsWith('http')) return 0;

  const seekSec = durationSec > 0 && durationSec < 22 ? Math.max(0, Math.floor(durationSec * 0.2)) : 15;
  const args: string[] = [];
  if (headers?.['User-Agent']) {
    args.push('-user_agent', headers['User-Agent']);
  }
  args.push(
    '-ss',
    String(seekSec),
    '-t',
    '15',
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
    const result = (await execFileAsync('ffmpeg', args, {
      timeout: FFMPEG_TIMEOUT_MS,
      maxBuffer: FFMPEG_MAX_BUFFER,
      encoding: 'buffer',
    })) as unknown as { stdout: Buffer; stderr: Buffer };

    const pcm = result?.stdout;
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

async function analyzeSingleYtTrack(videoId: string): Promise<void> {
  const key = `yt-${videoId}`;
  const state = getMetaState();
  const existing = state.db[key];

  let resolvedDuration = existing?.duration || 0;
  let resolvedBpm = existing?.bpm || 0;

  if (resolvedDuration <= 0) {
    const fetchedDuration = await fetchExactYtDurationSeconds(videoId);
    if (fetchedDuration > 0) {
      resolvedDuration = fetchedDuration;
      saveEntryPatch(key, { duration: resolvedDuration });
    }
  }

  if (resolvedBpm <= 0) {
    try {
      const stream = await withPromiseTimeout(resolveYtStream(videoId), 9000);
      if (stream && !stream.unavailable && stream.url) {
        const measuredBpm = await detectBpmFromStreamUrl(
          stream.url,
          stream.headers,
          resolvedDuration
        );
        if (measuredBpm > 0) {
          resolvedBpm = measuredBpm;
          saveEntryPatch(key, { bpm: resolvedBpm });
        }
      }
    } catch {
      // Non-fatal: partial duration is preserved if fetched
    }
  }

  if (resolvedBpm <= 0 || resolvedDuration <= 0) {
    state.cooldownUntil.set(videoId, Date.now() + ANALYSIS_FAILURE_COOLDOWN_MS);
  }
}

function pumpServerAnalysisQueue(): void {
  const state = getMetaState();
  while (state.activeSet.size < MAX_CONCURRENT_ANALYSIS && state.queue.length > 0) {
    const videoId = state.queue.shift()!;
    state.queuedSet.delete(videoId);

    const existing = state.db[`yt-${videoId}`];
    if (existing && existing.bpm > 0 && existing.duration > 0) {
      continue;
    }
    if (isInCooldown(state, videoId) || state.activeSet.has(videoId)) {
      continue;
    }

    state.activeSet.add(videoId);
    void analyzeSingleYtTrack(videoId)
      .catch(() => {
        state.cooldownUntil.set(videoId, Date.now() + ANALYSIS_FAILURE_COOLDOWN_MS);
      })
      .finally(() => {
        state.activeSet.delete(videoId);
        pumpServerAnalysisQueue();
      });
  }
}

export function queueServerTrackAnalysis(ids: string[]): void {
  if (!Array.isArray(ids) || ids.length === 0) return;
  const state = getMetaState();

  for (const rawId of ids) {
    const norm = normalizeMetaTrackKey(rawId);
    if (!norm?.videoId || !isValidYtVideoId(norm.videoId)) continue;

    const { key, videoId } = norm;
    const existing = state.db[key];
    if (existing && existing.bpm > 0 && existing.duration > 0) continue;
    if (state.activeSet.has(videoId) || state.queuedSet.has(videoId)) continue;
    if (isInCooldown(state, videoId)) continue;
    if (state.queue.length >= MAX_QUEUE_SIZE) break;

    state.queuedSet.add(videoId);
    state.queue.push(videoId);
  }

  pumpServerAnalysisQueue();
}

export function upsertTrackMetaUpdates(
  updates: Array<{ id?: unknown; bpm?: unknown; duration?: unknown }>
): Record<string, { bpm: number; duration: number }> {
  const saved: Record<string, { bpm: number; duration: number }> = {};
  if (!Array.isArray(updates)) return saved;

  for (const item of updates.slice(0, 60)) {
    if (!item || typeof item !== 'object') continue;
    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    if (!rawId) continue;

    const bpm = item.bpm !== undefined ? sanitizeBpmValue(item.bpm) : 0;
    const duration = item.duration !== undefined ? sanitizeDurationValue(item.duration) : 0;
    if (bpm <= 0 && duration <= 0) continue;

    const entry = saveEntryPatch(rawId, {
      ...(bpm > 0 ? { bpm } : {}),
      ...(duration > 0 ? { duration } : {}),
    });
    if (entry) {
      saved[rawId] = { bpm: entry.bpm, duration: entry.duration };
    }
  }

  return saved;
}

export function getTrackMetaBatchSnapshot(ids: string[]): {
  items: Record<string, { bpm: number; duration: number }>;
  pending: string[];
} {
  const state = getMetaState();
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

    if (norm.videoId && (!entry || entry.bpm <= 0 || entry.duration <= 0)) {
      const inFlight = state.queuedSet.has(norm.videoId) || state.activeSet.has(norm.videoId);
      if (inFlight || !isInCooldown(state, norm.videoId)) {
        pending.push(trimmed);
        if (!inFlight) {
          toQueue.push(norm.videoId);
        }
      }
    }
  }

  if (toQueue.length > 0) {
    queueServerTrackAnalysis(toQueue);
  }

  return { items, pending };
}

export function enrichTracksFromMetaCache<
  T extends { id: string; bpm?: number; duration?: number }
>(tracks: T[]): T[] {
  if (!Array.isArray(tracks) || tracks.length === 0) return tracks;

  const state = getMetaState();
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

    if (toAnalyze.length < MAX_ENRICH_QUEUE_PER_RESPONSE) {
      const norm = normalizeMetaTrackKey(track.id);
      if (
        norm?.videoId &&
        !queuedInCall.has(norm.videoId) &&
        !isInCooldown(state, norm.videoId) &&
        (!(typeof nextBpm === 'number' && nextBpm > 0) ||
          !(typeof nextDuration === 'number' && nextDuration > 0))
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

  if (toAnalyze.length > 0) {
    queueServerTrackAnalysis(toAnalyze);
  }

  return enriched;
}
