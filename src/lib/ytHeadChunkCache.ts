// ECHOLITH - Compact 512 KB Head-Chunk RAM LRU Cache & Early-Header HLS Indexer
// Strictly capped at 6 head entries (~3 MB max RAM) + 60 tiny HLS init/sidx entries (~120 KB max RAM)
// for 1 GB Oracle VPS.
// Shared across Next.js route modules (/api/music/prefetch, /api/music/hls, /api/music/stream)
// via globalThis. Eliminates duplicate upstream googlevideo fetches and returns `.m3u8` / `bytes=0-1`
// on the VERY FIRST ~4-16 KB TCP packet while the full 512 KB head finishes draining in background.

import {
  buildYtUpstreamRequestHeaders,
  extractYtStreamItagAndClen,
  isByteIdenticalFastStartUrl,
  isHeAacStreamUrl,
  isIosCompatibleAudio,
  type ResolvedYtStream,
} from './yt-stream-resolver';
import { buildYtHeadCacheKey } from './ytCacheKey';
export { buildYtHeadCacheKey };
import { ytFetch } from './ytProxy';
import { recordHeadChunkCacheHit, recordHeadChunkCacheMiss } from './observability/metrics';
import {
  buildIosHlsInitSegment,
  normalizeLeadingYoutubeMp4Chunk,
  parseMp4HlsIndex,
  probeLeadingMp4HlsHeader,
  type Mp4HlsIndex,
} from './mp4IosFix';

export const YT_HEAD_CHUNK_BYTES = 524_288; // 512 KB (safe for WEB_CREATOR + TVHTML5)
const MAX_HEAD_CACHE_ENTRIES = 6; // 6 * 512 KB = 3 MB strict RAM ceiling
const HEAD_CACHE_TTL_MS = 120_000; // 2 minutes
const MAX_HLS_META_ENTRIES = 60; // 60 * ~2 KB = ~120 KB total RAM
const HLS_META_TTL_MS = 10 * 60 * 1000; // 10 minutes
const HEAD_FETCH_TIMEOUT_MS = 10_000;
const MAX_STREAM_TOTAL_BYTES = 100 * 1024 * 1024;

export interface CachedYtHeadChunk {
  data: Uint8Array;
  totalSize: number;
  contentType: string;
  durationSec: number | null;
  itag: string | null;
  preferMp4: boolean;
  expiresAt: number;
}

export interface CachedYtHlsMeta {
  initSegment: Uint8Array;
  hlsIndex: Mp4HlsIndex;
  totalSize: number;
  contentType: string;
  durationSec: number | null;
  itag: string | null;
  clen: string | null;
  expiresAt: number;
}

export interface YtHeadEarlyHeader {
  initSegment: Uint8Array | null;
  hlsIndex: Mp4HlsIndex | null;
  leadingBytes: Uint8Array;
  totalSize: number;
  contentType: string;
  durationSec: number | null;
  itag: string | null;
  clen: string | null;
}

export interface YtHeadRangeSlice {
  data: Uint8Array;
  totalSize: number;
  contentType: string;
  durationSec: number | null;
}

interface ByteRangeWaiter {
  start: number;
  endInclusive: number;
  resolve: (val: YtHeadRangeSlice | null) => void;
}

interface InflightHeadJob {
  promise: Promise<CachedYtHeadChunk | null>;
  activeBuf: Uint8Array | null;
  filled: number;
  moovEnd: number;
  moovNormalized: boolean;
  totalSize: number;
  contentType: string;
  durationSec: number | null;
  earlyHeaderResolved: boolean;
  earlyHeaderValue: YtHeadEarlyHeader | null;
  earlyHeaderWaiters: Set<(val: YtHeadEarlyHeader | null) => void>;
  byteRangeWaiters: Set<ByteRangeWaiter>;
}

interface HeadChunkStore {
  cache: Map<string, CachedYtHeadChunk>;
  hlsMetaCache: Map<string, CachedYtHlsMeta>;
  inflight: Map<string, InflightHeadJob>;
}

const globalHeadStore = globalThis as typeof globalThis & {
  __monolithYtHeadStore?: HeadChunkStore;
};

function getHeadStore(): HeadChunkStore {
  if (!globalHeadStore.__monolithYtHeadStore) {
    globalHeadStore.__monolithYtHeadStore = {
      cache: new Map<string, CachedYtHeadChunk>(),
      hlsMetaCache: new Map<string, CachedYtHlsMeta>(),
      inflight: new Map<string, InflightHeadJob>(),
    };
  }
  const store = globalHeadStore.__monolithYtHeadStore;
  if (!store.hlsMetaCache) {
    store.hlsMetaCache = new Map<string, CachedYtHlsMeta>();
  }
  if (!store.inflight) {
    store.inflight = new Map<string, InflightHeadJob>();
  }
  return store;
}

function buildHeadKey(videoId: string, preferMp4: boolean, itag: string | null, clen: string | null): string {
  return buildYtHeadCacheKey(videoId, preferMp4, itag, clen);
}

function parseContentRange(header: string | null): { start: number; end: number; total: number } | null {
  if (!header) return null;
  const m = header.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
  if (!m) return null;
  const start = Number.parseInt(m[1], 10);
  const end = Number.parseInt(m[2], 10);
  const total = Number.parseInt(m[3], 10);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    start < 0 ||
    end < start ||
    total <= 0 ||
    end >= total ||
    total > MAX_STREAM_TOTAL_BYTES
  ) {
    return null;
  }
  return { start, end, total };
}

function looksLikeTextPayload(chunk: Uint8Array): boolean {
  if (chunk.byteLength === 0) return true;
  const head = new TextDecoder('utf-8', { fatal: false })
    .decode(chunk.subarray(0, Math.min(chunk.byteLength, 96)))
    .trimStart()
    .toLowerCase();
  return (
    head.startsWith('<!doctype') ||
    head.startsWith('<html') ||
    head.startsWith('<head') ||
    head.startsWith('<body') ||
    head.startsWith('<?xml') ||
    head.startsWith('{"error') ||
    head.startsWith('{"message') ||
    head.startsWith('#extm3u')
  );
}

function isAcceptedAudioMime(rawHeader: string | null, preferMp4: boolean): boolean {
  if (!rawHeader) return false;
  const norm = rawHeader.split(';')[0].trim().toLowerCase();
  if (!norm) return false;
  if (!norm.startsWith('audio/') && norm !== 'application/octet-stream') return false;
  if (preferMp4 && norm !== 'application/octet-stream' && !isIosCompatibleAudio(norm, null)) {
    return false;
  }
  return true;
}

function putHeadCacheEntry(key: string, entry: CachedYtHeadChunk): void {
  const { cache } = getHeadStore();
  if (cache.has(key)) {
    cache.delete(key);
  }
  const now = Date.now();
  for (const [k, v] of cache) {
    if (now >= v.expiresAt) cache.delete(k);
  }
  while (cache.size >= MAX_HEAD_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (!oldest) break;
    cache.delete(oldest);
  }
  cache.set(key, entry);
}

function putHlsMetaEntry(key: string, entry: CachedYtHlsMeta): void {
  const { hlsMetaCache } = getHeadStore();
  if (hlsMetaCache.has(key)) {
    hlsMetaCache.delete(key);
  }
  const now = Date.now();
  for (const [k, v] of hlsMetaCache) {
    if (now >= v.expiresAt) hlsMetaCache.delete(k);
  }
  while (hlsMetaCache.size >= MAX_HLS_META_ENTRIES) {
    const oldest = hlsMetaCache.keys().next().value;
    if (!oldest) break;
    hlsMetaCache.delete(oldest);
  }
  hlsMetaCache.set(key, entry);
}

export function getCachedYtHeadChunk(
  videoId: string,
  stream: Pick<ResolvedYtStream, 'url'> & Partial<Pick<ResolvedYtStream, 'mimeType'>>,
  preferMp4: boolean
): CachedYtHeadChunk | null {
  if (preferMp4 && isHeAacStreamUrl(stream.url, stream.mimeType)) {
    return null;
  }
  const meta = extractYtStreamItagAndClen(stream.url);
  const key = buildHeadKey(videoId, preferMp4, meta.itag, meta.clen);
  const { cache } = getHeadStore();
  const entry = cache.get(key);
  if (!entry) {
    recordHeadChunkCacheMiss();
    return null;
  }
  if (Date.now() >= entry.expiresAt) {
    cache.delete(key);
    recordHeadChunkCacheMiss();
    return null;
  }
  // Touch LRU
  cache.delete(key);
  cache.set(key, entry);
  recordHeadChunkCacheHit();
  return entry;
}

export function getCachedYtHlsMeta(
  videoId: string,
  stream: Pick<ResolvedYtStream, 'url'> & Partial<Pick<ResolvedYtStream, 'mimeType'>>
): CachedYtHlsMeta | null {
  if (isHeAacStreamUrl(stream.url, stream.mimeType)) {
    return null;
  }
  const meta = extractYtStreamItagAndClen(stream.url);
  const key = buildHeadKey(videoId, true, meta.itag, meta.clen);
  const { hlsMetaCache } = getHeadStore();
  const entry = hlsMetaCache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    hlsMetaCache.delete(key);
    return null;
  }
  // Touch LRU
  hlsMetaCache.delete(key);
  hlsMetaCache.set(key, entry);
  return entry;
}

export function invalidateYtHeadChunk(videoId: string): void {
  if (!videoId) return;
  const prefix = `${videoId}:`;
  const { cache, hlsMetaCache } = getHeadStore();
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith(prefix)) {
      cache.delete(key);
    }
  }
  for (const key of Array.from(hlsMetaCache.keys())) {
    if (key.startsWith(prefix)) {
      hlsMetaCache.delete(key);
    }
  }
}

function emitJobEarlyHeader(job: InflightHeadJob, value: YtHeadEarlyHeader | null): void {
  if (job.earlyHeaderResolved) return;
  job.earlyHeaderResolved = true;
  job.earlyHeaderValue = value;
  const waiters = Array.from(job.earlyHeaderWaiters);
  job.earlyHeaderWaiters.clear();
  for (const resolve of waiters) {
    try {
      resolve(value);
    } catch {}
  }
}

function canServeJobRangeNow(job: InflightHeadJob, start: number, endInclusive: number): boolean {
  if (!job.activeBuf || job.totalSize <= 0) return false;
  if (start < 0 || endInclusive < start || endInclusive >= job.totalSize) return false;
  if (job.filled <= endInclusive) return false;
  if (job.contentType.includes('mp4')) {
    const needsMoov = job.moovEnd === 0 || start < job.moovEnd;
    if (needsMoov && !job.moovNormalized && !job.earlyHeaderResolved) {
      return false;
    }
  }
  return true;
}

function flushJobByteRangeWaiters(job: InflightHeadJob): void {
  if (job.byteRangeWaiters.size === 0 || !job.activeBuf) return;
  for (const waiter of Array.from(job.byteRangeWaiters)) {
    if (!canServeJobRangeNow(job, waiter.start, waiter.endInclusive)) {
      continue;
    }
    job.byteRangeWaiters.delete(waiter);
    try {
      waiter.resolve({
        data: Uint8Array.from(job.activeBuf.subarray(waiter.start, waiter.endInclusive + 1)),
        totalSize: job.totalSize,
        contentType: job.contentType,
        durationSec: job.durationSec,
      });
    } catch {}
  }
}

async function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchSingleHeadAttempt(
  key: string,
  targetUrl: string,
  stream: ResolvedYtStream,
  preferMp4: boolean,
  expectedClen: number | null,
  signal: AbortSignal,
  job: InflightHeadJob,
  allowTvActivationRetry = false
): Promise<CachedYtHeadChunk | null> {
  const resolvedAt = stream.resolvedAt ?? 0;
  const maxRetries =
    allowTvActivationRetry &&
    stream.source === 'yt-dlp' &&
    resolvedAt > 0 &&
    Date.now() - resolvedAt < 6_500
      ? 2
      : 0;

  let res: Response | null = null;
  for (let attempt = 0; ; attempt++) {
    const candidate = await ytFetch(
      targetUrl,
      {
        method: 'GET',
        headers: buildYtUpstreamRequestHeaders(stream.headers, `bytes=0-${YT_HEAD_CHUNK_BYTES - 1}`),
        redirect: 'follow',
        signal,
      },
      { useProxy: Boolean(stream.viaProxy) }
    );
    if (candidate.status === 403 && attempt < maxRetries && !signal.aborted) {
      const ageMs = Date.now() - resolvedAt;
      const waitMs = attempt === 0 ? Math.max(450, 3_650 - ageMs) : 700;
      if (ageMs + waitMs <= 7_200) {
        candidate.body?.cancel().catch(() => {});
        await sleepAbortable(waitMs, signal);
        continue;
      }
    }
    res = candidate;
    break;
  }

  if (!res || res.status !== 206 || !res.body) {
    res?.body?.cancel().catch(() => {});
    return null;
  }

  const rawMime = res.headers.get('content-type');
  if (!isAcceptedAudioMime(rawMime, preferMp4)) {
    res.body.cancel().catch(() => {});
    return null;
  }

  const parsedRange = parseContentRange(res.headers.get('content-range'));
  if (
    !parsedRange ||
    parsedRange.start !== 0 ||
    (expectedClen !== null && parsedRange.total !== expectedClen)
  ) {
    res.body.cancel().catch(() => {});
    return null;
  }

  const normMime = rawMime?.split(';')[0].trim().toLowerCase();
  const finalContentType =
    normMime && normMime !== 'application/octet-stream'
      ? normMime
      : preferMp4
        ? 'audio/mp4'
        : stream.mimeType || 'audio/mp4';

  const expectedChunkLen = Math.min(YT_HEAD_CHUNK_BYTES, parsedRange.total);
  const merged = new Uint8Array(expectedChunkLen);
  const meta = extractYtStreamItagAndClen(stream.url);
  const isMp4 = finalContentType.includes('mp4');

  // Attach live progressive buffer to job so concurrent `.m3u8` / `seg-0.m4s` / `bytes=0-1`
  // waiters resolve immediately as bytes stream in from this single upstream connection.
  job.activeBuf = merged;
  job.filled = 0;
  job.moovEnd = 0;
  job.moovNormalized = !isMp4;
  job.totalSize = parsedRange.total;
  job.contentType = finalContentType;
  job.durationSec = null;

  let filled = 0;
  let checkedText = false;
  let earlyHeaderHandled = false;
  let durationSec: number | null = null;

  const reader = res.body.getReader();
  try {
    while (filled < expectedChunkLen) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const take = Math.min(expectedChunkLen - filled, value.byteLength);
      merged.set(take === value.byteLength ? value : value.subarray(0, take), filled);
      filled += take;
      job.filled = filled;

      if (!checkedText && filled >= Math.min(16, expectedChunkLen)) {
        checkedText = true;
        if (looksLikeTextPayload(merged.subarray(0, Math.min(filled, 96)))) {
          job.activeBuf = null;
          job.filled = 0;
          return null;
        }
      }

      if (!earlyHeaderHandled && checkedText) {
        if (isMp4) {
          const probe = probeLeadingMp4HlsHeader(merged.subarray(0, filled));
          if (probe.state === 'ready') {
            const mp4Norm = normalizeLeadingYoutubeMp4Chunk(
              merged.subarray(0, probe.moovEnd),
              preferMp4
            );
            if (mp4Norm.modified && mp4Norm.chunk.byteLength === probe.moovEnd) {
              merged.set(mp4Norm.chunk, 0);
            }
            durationSec = mp4Norm.durationSec;
            job.moovEnd = probe.moovEnd;
            job.moovNormalized = true;
            job.durationSec = durationSec;

            const hlsIndex = parseMp4HlsIndex(merged.subarray(0, probe.sidxEnd), parsedRange.total);
            const initInfo = hlsIndex
              ? buildIosHlsInitSegment(merged.subarray(0, probe.moovEnd))
              : null;
            const initSegment = initInfo?.initSegment ?? null;

            if (preferMp4 && hlsIndex && initSegment && !isHeAacStreamUrl(stream.url, stream.mimeType)) {
              putHlsMetaEntry(key, {
                initSegment,
                hlsIndex,
                totalSize: parsedRange.total,
                contentType: finalContentType,
                durationSec: durationSec ?? Math.round(hlsIndex.totalDurationSec),
                itag: meta.itag,
                clen: meta.clen,
                expiresAt: Date.now() + HLS_META_TTL_MS,
              });
            }

            earlyHeaderHandled = true;
            emitJobEarlyHeader(job, {
              initSegment,
              hlsIndex,
              leadingBytes: Uint8Array.from(merged.subarray(0, Math.min(filled, probe.moovEnd))),
              totalSize: parsedRange.total,
              contentType: finalContentType,
              durationSec: durationSec ?? (hlsIndex ? Math.round(hlsIndex.totalDurationSec) : null),
              itag: meta.itag,
              clen: meta.clen,
            });
          } else if (probe.state === 'unsupported') {
            if (probe.moovEnd && filled >= probe.moovEnd && !job.moovNormalized) {
              const mp4Norm = normalizeLeadingYoutubeMp4Chunk(
                merged.subarray(0, probe.moovEnd),
                preferMp4
              );
              if (mp4Norm.modified && mp4Norm.chunk.byteLength === probe.moovEnd) {
                merged.set(mp4Norm.chunk, 0);
              }
              durationSec = mp4Norm.durationSec;
              job.moovEnd = probe.moovEnd;
              job.moovNormalized = true;
              job.durationSec = durationSec;
            }
            if (!probe.moovEnd || job.moovNormalized) {
              earlyHeaderHandled = true;
              emitJobEarlyHeader(job, {
                initSegment: null,
                hlsIndex: null,
                leadingBytes: Uint8Array.from(merged.subarray(0, Math.min(filled, 64))),
                totalSize: parsedRange.total,
                contentType: finalContentType,
                durationSec,
                itag: meta.itag,
                clen: meta.clen,
              });
            }
          }
        } else {
          earlyHeaderHandled = true;
          emitJobEarlyHeader(job, {
            initSegment: null,
            hlsIndex: null,
            leadingBytes: Uint8Array.from(merged.subarray(0, Math.min(filled, 64))),
            totalSize: parsedRange.total,
            contentType: finalContentType,
            durationSec: null,
            itag: meta.itag,
            clen: meta.clen,
          });
        }
      }

      if (checkedText) {
        flushJobByteRangeWaiters(job);
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }

  if (filled < Math.min(2, parsedRange.total) || looksLikeTextPayload(merged.subarray(0, filled))) {
    job.activeBuf = null;
    job.filled = 0;
    return null;
  }

  // Only cache a complete head slice (full 512 KB or entire small file) so mid-slice ranges never have gaps
  if (filled < expectedChunkLen) {
    job.activeBuf = null;
    job.filled = 0;
    return null;
  }

  let finalData: Uint8Array = merged;
  if (isMp4 && !job.moovNormalized) {
    const mp4Norm = normalizeLeadingYoutubeMp4Chunk(merged, preferMp4);
    if (mp4Norm.chunk.byteLength === merged.byteLength) {
      finalData =
        mp4Norm.chunk instanceof Buffer ? Uint8Array.from(mp4Norm.chunk) : mp4Norm.chunk;
    }
    durationSec = mp4Norm.durationSec;
    job.moovNormalized = true;
    job.durationSec = durationSec;
    job.activeBuf = finalData;
  }

  if (!earlyHeaderHandled) {
    const hlsIndex = isMp4 ? parseMp4HlsIndex(finalData, parsedRange.total) : null;
    const initInfo = hlsIndex ? buildIosHlsInitSegment(finalData) : null;
    const initSegment = initInfo?.initSegment ?? null;
    if (preferMp4 && hlsIndex && initSegment && !isHeAacStreamUrl(stream.url, stream.mimeType)) {
      putHlsMetaEntry(key, {
        initSegment,
        hlsIndex,
        totalSize: parsedRange.total,
        contentType: finalContentType,
        durationSec: durationSec ?? Math.round(hlsIndex.totalDurationSec),
        itag: meta.itag,
        clen: meta.clen,
        expiresAt: Date.now() + HLS_META_TTL_MS,
      });
    }
    emitJobEarlyHeader(job, {
      initSegment,
      hlsIndex,
      leadingBytes: Uint8Array.from(finalData.subarray(0, Math.min(finalData.byteLength, 64))),
      totalSize: parsedRange.total,
      contentType: finalContentType,
      durationSec: durationSec ?? (hlsIndex ? Math.round(hlsIndex.totalDurationSec) : null),
      itag: meta.itag,
      clen: meta.clen,
    });
  }

  flushJobByteRangeWaiters(job);

  return {
    data: finalData,
    totalSize: parsedRange.total,
    contentType: finalContentType,
    durationSec,
    itag: meta.itag,
    preferMp4,
    expiresAt: Date.now() + HEAD_CACHE_TTL_MS,
  };
}

function startOrGetInflightHeadJob(
  videoId: string,
  stream: ResolvedYtStream,
  preferMp4: boolean
): InflightHeadJob {
  const meta = extractYtStreamItagAndClen(stream.url);
  const key = buildHeadKey(videoId, preferMp4, meta.itag, meta.clen);
  const { inflight } = getHeadStore();

  const existing = inflight.get(key);
  if (existing) {
    return existing;
  }

  const expectedClenRaw = meta.clen ? Number.parseInt(meta.clen, 10) : NaN;
  const expectedClen =
    Number.isSafeInteger(expectedClenRaw) && expectedClenRaw > 0 ? expectedClenRaw : null;

  const job: InflightHeadJob = {
    promise: Promise.resolve(null),
    activeBuf: null,
    filled: 0,
    moovEnd: 0,
    moovNormalized: false,
    totalSize: 0,
    contentType: '',
    durationSec: null,
    earlyHeaderResolved: false,
    earlyHeaderValue: null,
    earlyHeaderWaiters: new Set(),
    byteRangeWaiters: new Set(),
  };

  job.promise = (async (): Promise<CachedYtHeadChunk | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HEAD_FETCH_TIMEOUT_MS);
    try {
      const resolvedAt = stream.resolvedAt ?? 0;
      const canTryFastStart =
        isByteIdenticalFastStartUrl(stream.url, stream.fastStartUrl) &&
        stream.source === 'yt-dlp' &&
        (resolvedAt === 0 || Date.now() - resolvedAt < 12_000);

      if (canTryFastStart && stream.fastStartUrl) {
        try {
          const fastHit = await fetchSingleHeadAttempt(
            key,
            stream.fastStartUrl,
            stream,
            preferMp4,
            expectedClen,
            controller.signal,
            job
          );
          if (fastHit) {
            if (!preferMp4 || !isHeAacStreamUrl(stream.url, stream.mimeType)) {
              putHeadCacheEntry(key, fastHit);
            }
            return fastHit;
          }
        } catch {
          // Fall through to primary stream URL
        }
      }

      const primaryHit = await fetchSingleHeadAttempt(
        key,
        stream.url,
        stream,
        preferMp4,
        expectedClen,
        controller.signal,
        job,
        true
      );
      if (primaryHit) {
        if (!preferMp4 || !isHeAacStreamUrl(stream.url, stream.mimeType)) {
          putHeadCacheEntry(key, primaryHit);
        }
        return primaryHit;
      }
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      emitJobEarlyHeader(job, null);
      for (const waiter of Array.from(job.byteRangeWaiters)) {
        job.byteRangeWaiters.delete(waiter);
        try {
          waiter.resolve(null);
        } catch {}
      }
      job.activeBuf = null;
    }
  })();

  inflight.set(key, job);
  job.promise
    .finally(() => {
      if (inflight.get(key) === job) {
        inflight.delete(key);
      }
    })
    .catch(() => {});

  return job;
}

/**
 * Fetches and caches the normalized first 512 KB (`bytes=0-524287`) of a YouTube audio track.
 * Deduplicated via singleflight so prefetch + HLS playlist + concurrent Range requests share ONE upstream fetch.
 */
export async function warmYtHeadChunk(
  videoId: string,
  stream: ResolvedYtStream,
  preferMp4: boolean,
  callerSignal?: AbortSignal
): Promise<CachedYtHeadChunk | null> {
  const existing = getCachedYtHeadChunk(videoId, stream, preferMp4);
  if (existing) return existing;

  const job = startOrGetInflightHeadJob(videoId, stream, preferMp4);
  if (!callerSignal) {
    return job.promise;
  }
  if (callerSignal.aborted) {
    return null;
  }

  return new Promise<CachedYtHeadChunk | null>((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      resolve(null);
    };
    callerSignal.addEventListener('abort', onAbort, { once: true });
    job.promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      () => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener('abort', onAbort);
        resolve(null);
      }
    );
  });
}

/**
 * Returns the parsed `ftyp + moov + sidx` early header as soon as the VERY FIRST ~4-16 KB
 * TCP chunk arrives (~80-120 ms), while the same underlying `bytes=0-524287` connection continues
 * draining in the background into the 512 KB RAM head cache so `seg-0..seg-2` hit RAM in < 1 ms.
 */
export async function warmYtHeadChunkEarlyHeader(
  videoId: string,
  stream: ResolvedYtStream,
  preferMp4: boolean,
  callerSignal?: AbortSignal
): Promise<YtHeadEarlyHeader | null> {
  if (callerSignal?.aborted) return null;

  const meta = extractYtStreamItagAndClen(stream.url);
  if (preferMp4) {
    const cachedHls = getCachedYtHlsMeta(videoId, stream);
    if (cachedHls) {
      // If the 512 KB head cache aged out while HLS meta stayed warm, silently kick off a background warm
      if (!getCachedYtHeadChunk(videoId, stream, true)) {
        void warmYtHeadChunk(videoId, stream, true).catch(() => {});
      }
      return {
        initSegment: cachedHls.initSegment,
        hlsIndex: cachedHls.hlsIndex,
        leadingBytes: cachedHls.initSegment,
        totalSize: cachedHls.totalSize,
        contentType: cachedHls.contentType,
        durationSec: cachedHls.durationSec,
        itag: cachedHls.itag,
        clen: cachedHls.clen,
      };
    }
  }

  const cachedHead = getCachedYtHeadChunk(videoId, stream, preferMp4);
  if (cachedHead) {
    const isMp4 = cachedHead.contentType.includes('mp4');
    const hlsIndex = isMp4 ? parseMp4HlsIndex(cachedHead.data, cachedHead.totalSize) : null;
    const initInfo = hlsIndex ? buildIosHlsInitSegment(cachedHead.data) : null;
    const initSegment = initInfo?.initSegment ?? null;
    if (preferMp4 && hlsIndex && initSegment) {
      const key = buildHeadKey(videoId, true, meta.itag, meta.clen);
      putHlsMetaEntry(key, {
        initSegment,
        hlsIndex,
        totalSize: cachedHead.totalSize,
        contentType: cachedHead.contentType,
        durationSec: cachedHead.durationSec ?? Math.round(hlsIndex.totalDurationSec),
        itag: meta.itag,
        clen: meta.clen,
        expiresAt: Date.now() + HLS_META_TTL_MS,
      });
    }
    return {
      initSegment,
      hlsIndex,
      leadingBytes: Uint8Array.from(
        cachedHead.data.subarray(0, Math.min(cachedHead.data.byteLength, 64))
      ),
      totalSize: cachedHead.totalSize,
      contentType: cachedHead.contentType,
      durationSec: cachedHead.durationSec ?? (hlsIndex ? Math.round(hlsIndex.totalDurationSec) : null),
      itag: meta.itag,
      clen: meta.clen,
    };
  }

  const job = startOrGetInflightHeadJob(videoId, stream, preferMp4);
  if (job.earlyHeaderResolved) {
    return job.earlyHeaderValue;
  }

  return new Promise<YtHeadEarlyHeader | null>((resolve) => {
    let settled = false;
    const onDone = (val: YtHeadEarlyHeader | null) => {
      if (settled) return;
      settled = true;
      job.earlyHeaderWaiters.delete(onDone);
      callerSignal?.removeEventListener('abort', onAbort);
      resolve(val);
    };
    const onAbort = () => {
      onDone(null);
    };
    job.earlyHeaderWaiters.add(onDone);
    callerSignal?.addEventListener('abort', onAbort, { once: true });
    if (job.earlyHeaderResolved) {
      onDone(job.earlyHeaderValue);
    }
  });
}

/**
 * Reads an exact byte slice `[start..endInclusive]` from the 512 KB head cache OR attaches to
 * an already-in-flight head-warm stream and resolves the exact millisecond `filled > endInclusive`
 * (without waiting for the remaining bytes up to 512 KB and without opening a duplicate upstream socket).
 */
export async function readYtHeadRangeIfWarming(
  videoId: string,
  stream: Pick<ResolvedYtStream, 'url'>,
  preferMp4: boolean,
  start: number,
  endInclusive: number,
  callerSignal?: AbortSignal
): Promise<YtHeadRangeSlice | null> {
  if (callerSignal?.aborted) return null;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(endInclusive) ||
    start < 0 ||
    endInclusive < start ||
    endInclusive >= YT_HEAD_CHUNK_BYTES
  ) {
    return null;
  }

  const cached = getCachedYtHeadChunk(videoId, stream, preferMp4);
  if (cached && endInclusive < cached.data.byteLength && endInclusive < cached.totalSize) {
    return {
      data: Uint8Array.from(cached.data.subarray(start, endInclusive + 1)),
      totalSize: cached.totalSize,
      contentType: cached.contentType,
      durationSec: cached.durationSec,
    };
  }

  const meta = extractYtStreamItagAndClen(stream.url);
  const key = buildHeadKey(videoId, preferMp4, meta.itag, meta.clen);
  const job = getHeadStore().inflight.get(key);
  if (!job) {
    return null;
  }

  if (canServeJobRangeNow(job, start, endInclusive) && job.activeBuf) {
    return {
      data: Uint8Array.from(job.activeBuf.subarray(start, endInclusive + 1)),
      totalSize: job.totalSize,
      contentType: job.contentType,
      durationSec: job.durationSec,
    };
  }

  return new Promise<YtHeadRangeSlice | null>((resolve) => {
    let settled = false;
    const waiter: ByteRangeWaiter = {
      start,
      endInclusive,
      resolve: (val) => {
        if (settled) return;
        settled = true;
        job.byteRangeWaiters.delete(waiter);
        callerSignal?.removeEventListener('abort', onAbort);
        resolve(val);
      },
    };
    const onAbort = () => {
      waiter.resolve(null);
    };
    job.byteRangeWaiters.add(waiter);
    callerSignal?.addEventListener('abort', onAbort, { once: true });
    if (canServeJobRangeNow(job, start, endInclusive)) {
      flushJobByteRangeWaiters(job);
    }
  });
}
