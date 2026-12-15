// MONOLITH — Real-Time, Offline & Server Audio BPM Detector + Persistent Cache

const BPM_CACHE_KEY = 'monolith_detected_bpm_v1';
const DURATION_CACHE_KEY = 'monolith_detected_duration_v1';
const MAX_CACHED_BPM_ENTRIES = 600;
const MAX_CACHED_DURATION_ENTRIES = 800;
export const MIN_MUSICAL_BPM = 88;
export const MAX_MUSICAL_BPM = 185;
const UNIFORM_ENV_HZ = 50; // 20ms frame resolution

let memoryBpmCache: Map<string, number> | null = null;
let memoryDurationCache: Map<string, number> | null = null;

export function normalizeMusicalBpm(rawBpm: number): number | null {
  if (!Number.isFinite(rawBpm) || rawBpm <= 10) return null;
  let bpm = rawBpm;
  let guard = 0;
  while (bpm < MIN_MUSICAL_BPM && guard < 4) {
    bpm *= 2;
    guard++;
  }
  while (bpm > MAX_MUSICAL_BPM && guard < 8) {
    bpm /= 2;
    guard++;
  }
  const rounded = Math.round(bpm);
  if (rounded < MIN_MUSICAL_BPM || rounded > MAX_MUSICAL_BPM) return null;
  return rounded;
}

function loadBpmCacheMap(): Map<string, number> {
  if (memoryBpmCache) return memoryBpmCache;
  memoryBpmCache = new Map<string, number>();
  if (typeof window === 'undefined') return memoryBpmCache;

  try {
    const raw = localStorage.getItem(BPM_CACHE_KEY);
    if (!raw) return memoryBpmCache;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      for (const [id, val] of Object.entries(parsed as Record<string, unknown>)) {
        const cleanId = id.trim();
        const num = normalizeMusicalBpm(Number(val));
        if (cleanId && num !== null) {
          memoryBpmCache.set(cleanId, num);
        }
      }
    }
  } catch {}
  return memoryBpmCache;
}

function flushBpmCacheMap(map: Map<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    while (map.size > MAX_CACHED_BPM_ENTRIES) {
      const oldestKey = map.keys().next().value;
      if (!oldestKey) break;
      map.delete(oldestKey);
    }
    const obj: Record<string, number> = {};
    for (const [k, v] of map.entries()) {
      obj[k] = v;
    }
    localStorage.setItem(BPM_CACHE_KEY, JSON.stringify(obj));
  } catch {}
}

const YT_BARE_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

export function getTrackMetaKeyCandidates(trackId?: string | null): string[] {
  if (!trackId || typeof trackId !== 'string') return [];
  const cleanId = trackId.trim();
  if (!cleanId) return [];
  if (cleanId.startsWith('yt-') && YT_BARE_ID_RE.test(cleanId.slice(3))) {
    return [cleanId, cleanId.slice(3)];
  }
  if (YT_BARE_ID_RE.test(cleanId)) {
    return [cleanId, `yt-${cleanId}`];
  }
  return [cleanId];
}

export function getTrackMetaFromMap(
  metaById: Record<string, { bpm?: number; duration?: number }>,
  trackId?: string | null
): { bpm?: number; duration?: number } | null {
  if (!metaById || !trackId) return null;
  const keys = getTrackMetaKeyCandidates(trackId);
  let bpm = 0;
  let duration = 0;
  for (const k of keys) {
    const entry = metaById[k];
    if (!entry) continue;
    if (bpm <= 0 && typeof entry.bpm === 'number' && entry.bpm > 0) {
      bpm = entry.bpm;
    }
    if (duration <= 0 && typeof entry.duration === 'number' && entry.duration > 0) {
      duration = entry.duration;
    }
  }
  if (bpm <= 0 && duration <= 0) return null;
  return {
    ...(bpm > 0 ? { bpm } : {}),
    ...(duration > 0 ? { duration } : {}),
  };
}

export function loadInitialTrackMetaMap(): Record<string, { bpm?: number; duration?: number }> {
  if (typeof window === 'undefined') return {};
  const result: Record<string, { bpm?: number; duration?: number }> = {};
  const bpmMap = loadBpmCacheMap();
  const durMap = loadDurationCacheMap();

  for (const [id, bpm] of bpmMap.entries()) {
    if (bpm >= MIN_MUSICAL_BPM) {
      result[id] = { ...(result[id] || {}), bpm };
    }
  }
  for (const [id, duration] of durMap.entries()) {
    if (duration > 0) {
      result[id] = { ...(result[id] || {}), duration };
    }
  }
  return result;
}

export function getCachedBpm(trackId?: string | null): number | null {
  const keys = getTrackMetaKeyCandidates(trackId);
  if (keys.length === 0) return null;
  const map = loadBpmCacheMap();
  for (const k of keys) {
    const val = map.get(k);
    if (val !== undefined && val >= MIN_MUSICAL_BPM) return val;
  }
  return null;
}

export function setCachedBpm(trackId: string, rawBpm: number): number | null {
  const cleanId = trackId?.trim();
  const normalized = normalizeMusicalBpm(rawBpm);
  if (!cleanId || normalized === null) return null;

  const map = loadBpmCacheMap();
  if (map.has(cleanId)) {
    map.delete(cleanId);
  }
  map.set(cleanId, normalized);
  flushBpmCacheMap(map);
  return normalized;
}

function loadDurationCacheMap(): Map<string, number> {
  if (memoryDurationCache) return memoryDurationCache;
  memoryDurationCache = new Map<string, number>();
  if (typeof window === 'undefined') return memoryDurationCache;

  try {
    const raw = localStorage.getItem(DURATION_CACHE_KEY);
    if (!raw) return memoryDurationCache;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      for (const [id, val] of Object.entries(parsed as Record<string, unknown>)) {
        const cleanId = id.trim();
        const num = Math.round(Number(val));
        if (cleanId && Number.isFinite(num) && num > 0 && num <= 36000) {
          memoryDurationCache.set(cleanId, num);
        }
      }
    }
  } catch {}
  return memoryDurationCache;
}

function flushDurationCacheMap(map: Map<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    while (map.size > MAX_CACHED_DURATION_ENTRIES) {
      const oldestKey = map.keys().next().value;
      if (!oldestKey) break;
      map.delete(oldestKey);
    }
    const obj: Record<string, number> = {};
    for (const [k, v] of map.entries()) {
      obj[k] = v;
    }
    localStorage.setItem(DURATION_CACHE_KEY, JSON.stringify(obj));
  } catch {}
}

export function getCachedDuration(trackId?: string | null): number | null {
  const keys = getTrackMetaKeyCandidates(trackId);
  if (keys.length === 0) return null;
  const map = loadDurationCacheMap();
  for (const k of keys) {
    const val = map.get(k);
    if (val !== undefined && val > 0) return val;
  }
  return null;
}

export function setCachedDuration(trackId: string, rawDurationSec: number): number | null {
  const cleanId = trackId?.trim();
  const num = Math.round(Number(rawDurationSec));
  if (!cleanId || !Number.isFinite(num) || num <= 0 || num > 36000) return null;

  const map = loadDurationCacheMap();
  const prev = map.get(cleanId);
  // Protect valid cached duration from >35% / ~2x iOS Safari MP4 duration inflation
  if (prev !== undefined && prev >= 20 && num > prev * 1.35) {
    return prev;
  }
  if (map.has(cleanId)) {
    map.delete(cleanId);
  }
  map.set(cleanId, num);
  flushDurationCacheMap(map);
  return num;
}

export function cacheTrackMetaEntriesBatch(
  entries: Record<string, { bpm?: number; duration?: number }>
): void {
  const bpmMap = loadBpmCacheMap();
  const durMap = loadDurationCacheMap();
  let bpmDirty = false;
  let durDirty = false;

  for (const [rawId, meta] of Object.entries(entries)) {
    const keys = getTrackMetaKeyCandidates(rawId);
    if (keys.length === 0 || !meta) continue;
    const primaryKey = keys[0];
    if (typeof meta.bpm === 'number' && meta.bpm > 0) {
      const norm = normalizeMusicalBpm(meta.bpm);
      if (norm !== null) {
        if (bpmMap.has(primaryKey)) bpmMap.delete(primaryKey);
        bpmMap.set(primaryKey, norm);
        bpmDirty = true;
      }
    }
    if (typeof meta.duration === 'number' && Number.isFinite(meta.duration) && meta.duration > 0) {
      const dur = Math.round(meta.duration);
      if (dur > 0 && dur <= 36000) {
        const prevDur = durMap.get(primaryKey);
        if (prevDur === undefined || prevDur < 20 || dur <= prevDur * 1.35) {
          if (durMap.has(primaryKey)) durMap.delete(primaryKey);
          durMap.set(primaryKey, dur);
          durDirty = true;
        }
      }
    }
  }

  if (bpmDirty) flushBpmCacheMap(bpmMap);
  if (durDirty) flushDurationCacheMap(durMap);
}

/**
 * Resolves effective display/storage BPM for a track, ignoring legacy unverified
 * 120/124 placeholders unless verified by local measured cache (or Audius/local verified).
 */
export function resolveVerifiedTrackBpm(
  track?: { id?: string; bpm?: number; source?: string; isLocal?: boolean } | null
): number {
  if (!track?.id) return 0;
  const cached = getCachedBpm(track.id);
  if (cached !== null) return cached;
  const raw = typeof track.bpm === 'number' && Number.isFinite(track.bpm) ? Math.round(track.bpm) : 0;
  if (raw <= 0) return 0;
  if (!track.isLocal && track.source !== 'local' && (raw === 120 || raw === 124)) {
    return 0;
  }
  return normalizeMusicalBpm(raw) ?? 0;
}

/**
 * Determines whether a track needs real BPM detection on playback.
 * Skips tracks that already have a verified measured BPM in local cache,
 * and targets unmeasured tracks (<= 0) or stale unverified 120/124 placeholders.
 */
export function shouldDetectTrackBpm(
  track?: { id?: string; bpm?: number; source?: string; isLocal?: boolean } | null
): boolean {
  if (!track?.id) return false;
  return resolveVerifiedTrackBpm(track) <= 0;
}

/**
 * Core rhythm solver: computes half-wave rectified onset novelty above moving average
 * and finds normalized autocorrelation period reinforced by sub/double harmonics.
 */
export function estimateBpmFromOnsetEnvelope(
  envelope: Float32Array,
  frameRateHz: number
): { bpm: number; confidence: number } | null {
  const n = envelope.length;
  if (n < Math.round(frameRateHz * 3.5) || frameRateHz <= 0) return null;

  // 1. Check signal energy variation (ignore silent sections)
  let total = 0;
  let maxVal = 0;
  for (let i = 0; i < n; i++) {
    const v = envelope[i];
    total += v;
    if (v > maxVal) maxVal = v;
  }
  const meanEnv = total / n;
  if (maxVal <= 1e-6 || meanEnv <= 1e-6) return null;

  // 2. Adaptive onset novelty (positive difference vs local moving average)
  const hw = Math.max(3, Math.round(frameRateHz * 0.18));
  const onset = new Float32Array(n);
  let onsetEnergy = 0;

  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - hw);
    const hi = Math.min(n - 1, i + hw);
    let localSum = 0;
    for (let j = lo; j <= hi; j++) {
      localSum += envelope[j];
    }
    const localMean = localSum / (hi - lo + 1);
    const diff = envelope[i] - localMean * 1.04;
    if (diff > 0) {
      onset[i] = diff;
      onsetEnergy += diff * diff;
    }
  }

  if (onsetEnergy <= 1e-9) return null;

  // 3. Normalized unbiased autocorrelation across lags covering 45..210 BPM (for octave reinforcement)
  const maxLag = Math.min(Math.floor(n * 0.62), Math.ceil((60 * frameRateHz) / 45));
  const minLag = Math.max(2, Math.floor((60 * frameRateHz) / 210));
  if (maxLag <= minLag + 2) return null;

  const acf = new Float32Array(maxLag + 2);
  const lagValues: number[] = [];

  for (let lag = minLag; lag <= maxLag; lag++) {
    const limit = n - lag;
    if (limit <= 10) break;
    let dot = 0;
    let e1 = 0;
    let e2 = 0;
    for (let i = 0; i < limit; i++) {
      const a = onset[i];
      const b = onset[i + lag];
      dot += a * b;
      e1 += a * a;
      e2 += b * b;
    }
    const denom = Math.sqrt(e1 * e2);
    const corr = denom > 1e-10 ? dot / denom : 0;
    acf[lag] = corr;
    lagValues.push(corr);
  }

  if (lagValues.length === 0) return null;
  const sortedCorrs = [...lagValues].sort((a, b) => a - b);
  const medianCorr = sortedCorrs[Math.floor(sortedCorrs.length * 0.5)] || 0;

  const sampleAcf = (exactLag: number): number => {
    if (exactLag < minLag || exactLag > maxLag) return 0;
    const i0 = Math.floor(exactLag);
    const frac = exactLag - i0;
    if (i0 + 1 > maxLag) return acf[i0] || 0;
    return acf[i0] * (1 - frac) + acf[i0 + 1] * frac;
  };

  // 4. Harmonic-weighted scoring across candidate musical BPMs [88..185]
  let bestBpm = 0;
  let bestScore = -1;
  let bestPrimaryCorr = 0;

  for (let bpm = MIN_MUSICAL_BPM; bpm <= MAX_MUSICAL_BPM; bpm += 0.5) {
    const lag = (60 * frameRateHz) / bpm;
    const r1 = sampleAcf(lag);
    if (r1 <= medianCorr + 0.015) continue;

    const rDoubleTempo = sampleAcf(lag * 0.5);
    const rHalfTempo = sampleAcf(lag * 2);

    // Gentle perceptual center bias (~122 BPM) reduces arbitrary octave ambiguity while respecting clear beats
    const centerBias = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 122) / 0.85, 2));
    const score = (r1 + 0.44 * rHalfTempo + 0.2 * rDoubleTempo) * (0.88 + 0.12 * centerBias);

    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
      bestPrimaryCorr = r1;
    }
  }

  if (bestBpm <= 0) return null;
  const confidence = bestPrimaryCorr - medianCorr;
  if (confidence < 0.03) return null;

  const normalized = normalizeMusicalBpm(bestBpm);
  if (normalized === null) return null;
  return { bpm: normalized, confidence };
}

function createLowPassBiquad(sampleRate: number, cutoffHz: number, q = 0.78) {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cosw0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: ((1 - cosw0) / 2) / a0,
    b1: (1 - cosw0) / a0,
    b2: ((1 - cosw0) / 2) / a0,
    a1: (-2 * cosw0) / a0,
    a2: (1 - alpha) / a0,
  };
}

/**
 * Pure-JS kick-filtered + fullband RMS envelope BPM detector from mono float PCM samples.
 * Runs in ~2ms on Node server (ffmpeg PCM pipe) or browsers without OfflineAudioContext.
 */
export function detectBpmFromMonoPcm(
  monoSamples: Float32Array,
  sampleRate: number
): number | null {
  if (!monoSamples || monoSamples.length < Math.round(sampleRate * 3.5) || sampleRate <= 0) {
    return null;
  }

  const stepSamples = Math.max(1, Math.round(sampleRate / UNIFORM_ENV_HZ));
  const frameCount = Math.floor(monoSamples.length / stepSamples);
  if (frameCount < Math.round(UNIFORM_ENV_HZ * 3.5)) return null;

  // Cascade simple 35Hz DC-blocker highpass + 170Hz 2nd-order lowpass for kick isolation
  const hpCoeff = Math.exp((-2 * Math.PI * 35) / sampleRate);
  const lp = createLowPassBiquad(sampleRate, Math.min(170, sampleRate * 0.42), 0.8);

  let hpPrevIn = 0;
  let hpPrevOut = 0;
  let lpX1 = 0;
  let lpX2 = 0;
  let lpY1 = 0;
  let lpY2 = 0;

  const envKick = new Float32Array(frameCount);
  const envFull = new Float32Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const base = f * stepSamples;
    let sumSqKick = 0;
    let sumSqFull = 0;
    for (let j = 0; j < stepSamples; j++) {
      const x = monoSamples[base + j];
      sumSqFull += x * x;

      const hp = hpCoeff * (hpPrevOut + x - hpPrevIn);
      hpPrevIn = x;
      hpPrevOut = hp;

      const y = lp.b0 * hp + lp.b1 * lpX1 + lp.b2 * lpX2 - lp.a1 * lpY1 - lp.a2 * lpY2;
      lpX2 = lpX1;
      lpX1 = hp;
      lpY2 = lpY1;
      lpY1 = y;

      sumSqKick += y * y;
    }
    const kickRms = Math.sqrt(sumSqKick / stepSamples);
    const fullRms = Math.sqrt(sumSqFull / stepSamples);
    envKick[f] = kickRms * 0.78 + fullRms * 0.22;
    envFull[f] = fullRms;
  }

  const kickResult = estimateBpmFromOnsetEnvelope(envKick, UNIFORM_ENV_HZ);
  if (kickResult && kickResult.confidence >= 0.04) {
    return kickResult.bpm;
  }

  const fullResult = estimateBpmFromOnsetEnvelope(envFull, UNIFORM_ENV_HZ);
  if (!kickResult) return fullResult ? fullResult.bpm : null;
  if (!fullResult) return kickResult.bpm;
  return fullResult.confidence > kickResult.confidence * 1.15 ? fullResult.bpm : kickResult.bpm;
}

/**
 * Computes BPM directly from an AudioBuffer via OfflineAudioContext low-pass kick filtering
 * (with pure-JS fallback if OfflineAudioContext is unavailable).
 */
export async function detectBpmFromAudioBuffer(
  buffer: AudioBuffer | null | undefined
): Promise<number | null> {
  if (!buffer || !Number.isFinite(buffer.duration) || buffer.duration < 6) {
    return null;
  }

  const startSec = buffer.duration > 35 ? 3 : 0;
  const analyzeSec = Math.min(40, buffer.duration - startSec);
  if (analyzeSec < 6) return null;

  const targetRate = 11025;
  let monoSamples: Float32Array | null = null;
  let sampleRateUsed = targetRate;

  if (typeof OfflineAudioContext !== 'undefined') {
    try {
      const frameCount = Math.floor(analyzeSec * targetRate);
      const offlineCtx = new OfflineAudioContext(1, frameCount, targetRate);

      const src = offlineCtx.createBufferSource();
      src.buffer = buffer;

      const hp = offlineCtx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 35;

      const lp = offlineCtx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 165;
      lp.Q.value = 0.8;

      src.connect(hp);
      hp.connect(lp);
      lp.connect(offlineCtx.destination);
      src.start(0, startSec, analyzeSec);

      const rendered = await offlineCtx.startRendering();
      monoSamples = rendered.getChannelData(0);
      sampleRateUsed = rendered.sampleRate;
    } catch {
      monoSamples = null;
    }
  }

  if (!monoSamples) {
    sampleRateUsed = buffer.sampleRate;
    const startIdx = Math.floor(startSec * sampleRateUsed);
    const len = Math.min(buffer.length - startIdx, Math.floor(analyzeSec * sampleRateUsed));
    if (len <= 0) return null;
    const ch0 = buffer.getChannelData(0);
    return detectBpmFromMonoPcm(ch0.subarray(startIdx, startIdx + len), sampleRateUsed);
  }

  const stepSamples = Math.max(1, Math.round(sampleRateUsed / UNIFORM_ENV_HZ));
  const frameCount = Math.floor(monoSamples.length / stepSamples);
  if (frameCount < UNIFORM_ENV_HZ * 4) return null;

  const env = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const base = f * stepSamples;
    let sumSq = 0;
    for (let j = 0; j < stepSamples; j++) {
      const s = monoSamples[base + j];
      sumSq += s * s;
    }
    env[f] = Math.sqrt(sumSq / stepSamples);
  }

  const res = estimateBpmFromOnsetEnvelope(env, UNIFORM_ENV_HZ);
  return res ? res.bpm : null;
}

/**
 * Decodes an offline/local Blob (capped at 28MB to protect mobile RAM) and detects its BPM.
 */
export async function detectBpmFromBlob(blob: Blob | null | undefined): Promise<number | null> {
  if (!blob || blob.size < 4096 || blob.size > 28 * 1024 * 1024) {
    return null;
  }
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!AudioCtx) return null;

  let tempCtx: AudioContext | null = null;
  try {
    const ab = await blob.arrayBuffer();
    tempCtx = new AudioCtx();
    const audioBuffer = await tempCtx.decodeAudioData(ab);
    return await detectBpmFromAudioBuffer(audioBuffer);
  } catch {
    return null;
  } finally {
    if (tempCtx) {
      await tempCtx.close().catch(() => {});
    }
  }
}

interface TimedEnergySample {
  t: number; // track-time seconds (rate-normalized)
  e: number;
}

/**
 * Incremental live BPM analyzer driven by AnalyserNode FFT frames during playback.
 * Uses real timestamps resampled to a uniform 50 Hz grid (~4.2s first lock).
 */
export class LiveBpmTracker {
  private samples: TimedEnergySample[] = [];
  private lastWallMs = 0;
  private virtualTimeSec = 0;
  private accumActiveSec = 0;
  private nextAnalyzeAtSec = 4.2;
  private attempts = 0;
  private resolved = false;

  reset(): void {
    this.samples = [];
    this.lastWallMs = 0;
    this.virtualTimeSec = 0;
    this.accumActiveSec = 0;
    this.nextAnalyzeAtSec = 4.2;
    this.attempts = 0;
    this.resolved = false;
  }

  pushFrame(
    freqData: Uint8Array,
    sampleRate: number,
    playbackRate = 1,
    wallNowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
  ): number | null {
    if (this.resolved || !freqData || freqData.length === 0 || sampleRate <= 0) {
      return null;
    }

    if (this.lastWallMs > 0 && wallNowMs - this.lastWallMs < 18) {
      return null;
    }

    const rawDtSec = this.lastWallMs > 0 ? (wallNowMs - this.lastWallMs) / 1000 : 0.02;
    this.lastWallMs = wallNowMs;

    // Clamp gaps (tab throttle / buffering stall) so tempo intervals stay true
    if (rawDtSec <= 0 || rawDtSec > 0.14) {
      return null;
    }

    const safeRate = Math.max(0.25, Math.min(4, playbackRate || 1));
    const trackDtSec = rawDtSec * safeRate;

    const binCount = freqData.length;
    const nyquist = sampleRate * 0.5;
    const binHz = nyquist / binCount;
    if (!Number.isFinite(binHz) || binHz <= 0) return null;

    const kickStart = Math.max(1, Math.floor(25 / binHz));
    const kickEnd = Math.min(binCount - 1, Math.max(kickStart + 1, Math.ceil(185 / binHz)));
    let kickSum = 0;
    for (let i = kickStart; i <= kickEnd; i++) {
      kickSum += freqData[i];
    }
    const kickEnergy = kickSum / ((kickEnd - kickStart + 1) * 255);

    const snapStart = Math.min(binCount - 1, Math.floor(1500 / binHz));
    const snapEnd = Math.min(binCount - 1, Math.max(snapStart + 1, Math.ceil(4500 / binHz)));
    let snapSum = 0;
    for (let i = snapStart; i <= snapEnd; i++) {
      snapSum += freqData[i];
    }
    const snapEnergy = snapSum / ((snapEnd - snapStart + 1) * 255);

    const energy = kickEnergy * 0.72 + snapEnergy * 0.28;

    // Ignore near-silence gaps (long quiet intros or muted silence before beat drops)
    if (energy < 0.015) {
      return null;
    }

    this.virtualTimeSec += trackDtSec;
    this.accumActiveSec += trackDtSec;
    this.samples.push({ t: this.virtualTimeSec, e: energy });

    // Retain trailing 16 seconds of active frames
    const trimBefore = this.virtualTimeSec - 16;
    while (this.samples.length > 0 && this.samples[0].t < trimBefore) {
      this.samples.shift();
    }

    if (this.accumActiveSec < this.nextAnalyzeAtSec || this.samples.length < 110) {
      return null;
    }

    this.attempts += 1;
    const detected = this.solveCurrentWindow();
    if (detected !== null) {
      this.resolved = true;
      return detected;
    }

    if (this.attempts < 4) {
      this.nextAnalyzeAtSec = this.accumActiveSec + 3.2;
    } else {
      // Stop attempting after ~14s on beatless ambient tracks
      this.resolved = true;
    }
    return null;
  }

  private solveCurrentWindow(): number | null {
    if (this.samples.length < 100) return null;
    const tStart = this.samples[0].t;
    const tEnd = this.samples[this.samples.length - 1].t;
    const spanSec = tEnd - tStart;
    if (spanSec < 3.6) return null;

    const frameCount = Math.floor(spanSec * UNIFORM_ENV_HZ);
    if (frameCount < Math.round(UNIFORM_ENV_HZ * 3.5)) return null;

    const uniform = new Float32Array(frameCount);
    let srcIdx = 0;
    for (let i = 0; i < frameCount; i++) {
      const targetT = tStart + i / UNIFORM_ENV_HZ;
      while (srcIdx + 1 < this.samples.length && this.samples[srcIdx + 1].t < targetT) {
        srcIdx += 1;
      }
      const s0 = this.samples[srcIdx];
      const s1 = this.samples[Math.min(srcIdx + 1, this.samples.length - 1)];
      if (s1 && s1.t > s0.t) {
        const alpha = Math.max(0, Math.min(1, (targetT - s0.t) / (s1.t - s0.t)));
        uniform[i] = s0.e + (s1.e - s0.e) * alpha;
      } else {
        uniform[i] = s0.e;
      }
    }

    const result = estimateBpmFromOnsetEnvelope(uniform, UNIFORM_ENV_HZ);
    return result ? result.bpm : null;
  }
}
