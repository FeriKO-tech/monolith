// ECHOLITH - Compact 512 KB Head-Chunk RAM LRU Cache for Instant iOS/Safari Track Starts
// Strictly capped at 6 entries (~3 MB max RAM total) for 1 GB Oracle VPS.
// Shared across Next.js route modules (/api/music/prefetch and /api/music/stream) via globalThis.
// Eliminates the 4-5 sequential upstream googlevideo roundtrips during AppleCoreMedia's
// Range: bytes=0-1 -> 0-EOF -> 147456-EOF -> 163840-EOF -> 311296-EOF startup waterfall.

import {
  buildYtUpstreamRequestHeaders,
  extractYtStreamItagAndClen,
  isByteIdenticalFastStartUrl,
  isIosCompatibleAudio,
  type ResolvedYtStream,
} from './yt-stream-resolver';
import { ytFetch } from './ytProxy';
import { normalizeLeadingYoutubeMp4Chunk } from './mp4IosFix';

export const YT_HEAD_CHUNK_BYTES = 524_288; // 512 KB (safe for WEB_CREATOR + TVHTML5)
const MAX_HEAD_CACHE_ENTRIES = 6; // 6 * 512 KB = 3 MB strict RAM ceiling
const HEAD_CACHE_TTL_MS = 120_000; // 2 minutes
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

interface HeadChunkStore {
  cache: Map<string, CachedYtHeadChunk>;
  inflight: Map<string, Promise<CachedYtHeadChunk | null>>;
}

const globalHeadStore = globalThis as typeof globalThis & {
  __monolithYtHeadStore?: HeadChunkStore;
};

function getHeadStore(): HeadChunkStore {
  if (!globalHeadStore.__monolithYtHeadStore) {
    globalHeadStore.__monolithYtHeadStore = {
      cache: new Map<string, CachedYtHeadChunk>(),
      inflight: new Map<string, Promise<CachedYtHeadChunk | null>>(),
    };
  }
  return globalHeadStore.__monolithYtHeadStore;
}

function buildHeadKey(videoId: string, preferMp4: boolean, itag: string | null, clen: string | null): string {
  return `${videoId}:${preferMp4 ? 'mp4' : 'any'}:${itag || 'x'}:${clen || 'x'}`;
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

export function getCachedYtHeadChunk(
  videoId: string,
  stream: Pick<ResolvedYtStream, 'url'>,
  preferMp4: boolean
): CachedYtHeadChunk | null {
  const meta = extractYtStreamItagAndClen(stream.url);
  const key = buildHeadKey(videoId, preferMp4, meta.itag, meta.clen);
  const { cache } = getHeadStore();
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  // Touch LRU
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

export function invalidateYtHeadChunk(videoId: string): void {
  if (!videoId) return;
  const prefix = `${videoId}:`;
  const { cache } = getHeadStore();
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith(prefix)) {
      cache.delete(key);
    }
  }
}

async function fetchSingleHeadAttempt(
  targetUrl: string,
  stream: ResolvedYtStream,
  preferMp4: boolean,
  expectedClen: number | null,
  signal: AbortSignal
): Promise<CachedYtHeadChunk | null> {
  const res = await ytFetch(
    targetUrl,
    {
      method: 'GET',
      headers: buildYtUpstreamRequestHeaders(stream.headers, `bytes=0-${YT_HEAD_CHUNK_BYTES - 1}`),
      redirect: 'follow',
      signal,
    },
    { useProxy: Boolean(stream.viaProxy) }
  );

  if (res.status !== 206 || !res.body) {
    res.body?.cancel().catch(() => {});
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

  const expectedChunkLen = Math.min(YT_HEAD_CHUNK_BYTES, parsedRange.total);
  const parts: Uint8Array[] = [];
  let filled = 0;
  const reader = res.body.getReader();
  try {
    while (filled < expectedChunkLen) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const take = Math.min(expectedChunkLen - filled, value.byteLength);
        parts.push(take === value.byteLength ? value : value.subarray(0, take));
        filled += take;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }

  if (filled < Math.min(2, parsedRange.total)) {
    return null;
  }

  const merged = new Uint8Array(filled);
  let writeOff = 0;
  for (const p of parts) {
    merged.set(p, writeOff);
    writeOff += p.byteLength;
  }
  if (looksLikeTextPayload(merged)) {
    return null;
  }

  // Only cache a complete head slice (full 512 KB or entire small file) so mid-slice ranges never have gaps
  if (merged.byteLength < expectedChunkLen) {
    return null;
  }

  const normMime = rawMime?.split(';')[0].trim().toLowerCase();
  const finalContentType =
    normMime && normMime !== 'application/octet-stream'
      ? normMime
      : preferMp4
        ? 'audio/mp4'
        : stream.mimeType || 'audio/mp4';

  let finalData: Uint8Array = merged;
  let durationSec: number | null = null;
  if (finalContentType.includes('mp4')) {
    const mp4Norm = normalizeLeadingYoutubeMp4Chunk(merged, preferMp4);
    if (mp4Norm.chunk.byteLength === merged.byteLength) {
      finalData =
        mp4Norm.chunk instanceof Buffer
          ? Uint8Array.from(mp4Norm.chunk)
          : mp4Norm.chunk;
    }
    durationSec = mp4Norm.durationSec;
  }

  const meta = extractYtStreamItagAndClen(stream.url);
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

/**
 * Fetches and caches the normalized first 512 KB (`bytes=0-524287`) of a YouTube audio track.
 * Deduplicated via singleflight so prefetch + concurrent iOS Range requests share ONE upstream fetch.
 * Runs with an internal controller so if a client aborts `bytes=0-1`, the 512 KB head still lands
 * cleanly in RAM ready for iOS's immediate `0-EOF`, `147456-EOF`, `163840-EOF`, `311296-EOF` probes.
 */
export async function warmYtHeadChunk(
  videoId: string,
  stream: ResolvedYtStream,
  preferMp4: boolean,
  callerSignal?: AbortSignal
): Promise<CachedYtHeadChunk | null> {
  const existing = getCachedYtHeadChunk(videoId, stream, preferMp4);
  if (existing) return existing;

  const meta = extractYtStreamItagAndClen(stream.url);
  const key = buildHeadKey(videoId, preferMp4, meta.itag, meta.clen);
  const { inflight } = getHeadStore();

  let job = inflight.get(key);
  if (!job) {
    const expectedClenRaw = meta.clen ? Number.parseInt(meta.clen, 10) : NaN;
    const expectedClen =
      Number.isSafeInteger(expectedClenRaw) && expectedClenRaw > 0 ? expectedClenRaw : null;

    job = (async (): Promise<CachedYtHeadChunk | null> => {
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
              stream.fastStartUrl,
              stream,
              preferMp4,
              expectedClen,
              controller.signal
            );
            if (fastHit) {
              putHeadCacheEntry(key, fastHit);
              return fastHit;
            }
          } catch {
            // Fall through to primary stream URL
          }
        }

        const primaryHit = await fetchSingleHeadAttempt(
          stream.url,
          stream,
          preferMp4,
          expectedClen,
          controller.signal
        );
        if (primaryHit) {
          putHeadCacheEntry(key, primaryHit);
          return primaryHit;
        }
        return null;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    })();

    inflight.set(key, job);
    job
      .finally(() => {
        if (inflight.get(key) === job) {
          inflight.delete(key);
        }
      })
      .catch(() => {});
  }

  if (!callerSignal) {
    return job;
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
    job.then(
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
