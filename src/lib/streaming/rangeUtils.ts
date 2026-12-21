// ECHOLITH - Pure HTTP Range & Content-Range Utilities (zero Next/Node-fs deps)
export {
  parseContinuousRangeRequest,
  type ContinuousRangeRequest,
} from '@/lib/safeReadableStream';

export const FIRST_CHUNK_READ_TIMEOUT_MS = 15_000;
export const MAX_UPSTREAM_RANGE_CHUNK_BYTES = 524_288; // 512 KB max chunk (1 MB gets HTTP 403 on WEB_CREATOR)
// Byte-identical WEB_CREATOR fastStartUrl serves all offsets in <= 512 KB chunks at t+0s
// while TVHTML5 completes its ~3.5s googlevideo edge activation (8s window gives safe margin).
export const FAST_START_WINDOW_MS = 8_000;
export const FULL_STREAM_CHUNK_BYTES = MAX_UPSTREAM_RANGE_CHUNK_BYTES; // 512 KB sequential chunks for full 200 OK downloads
export const CHUNK_TRANSIENT_RETRY_DELAY_MS = 250;
export const MAX_CHUNKED_FULL_STREAM_BYTES = 100 * 1024 * 1024; // 100 MB safety guard

export interface ParsedByteRange {
  start: number;
  end: number;
}

export interface ParsedContentRange {
  start: number;
  end: number;
  total: number;
}

/**
 * Clamp open-ended (`bytes=<start>-`) or oversized (`> 512 KB`) client Range headers
 * into closed 512 KB chunks (`bytes=${start}-${start + 524287}`) for all offsets so
 * `googlevideo.com` reliably returns `206 Partial Content` instead of `HTTP 403`.
 */
export function clampUpstreamRangeHeader(
  clientRange: string | null,
  maxChunkBytes: number = MAX_UPSTREAM_RANGE_CHUNK_BYTES
): string | null {
  const trimmed = clientRange?.replace(/[\r\n]+/g, ' ').trim();
  if (!trimmed) return null;

  const openMatch = trimmed.match(/^bytes\s*=\s*(\d+)\s*-\s*$/i);
  if (openMatch) {
    const start = Number.parseInt(openMatch[1], 10);
    if (!Number.isSafeInteger(start) || start < 0) return trimmed;
    return `bytes=${start}-${start + maxChunkBytes - 1}`;
  }

  const closedMatch = trimmed.match(/^bytes\s*=\s*(\d+)\s*-\s*(\d+)\s*$/i);
  if (closedMatch) {
    const start = Number.parseInt(closedMatch[1], 10);
    const end = Number.parseInt(closedMatch[2], 10);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
      return trimmed;
    }
    if (end - start + 1 > maxChunkBytes) {
      return `bytes=${start}-${start + maxChunkBytes - 1}`;
    }
    return `bytes=${start}-${end}`;
  }

  return trimmed;
}

export function parseContentRangeHeader(header: string | null): ParsedContentRange | null {
  if (!header) return null;
  const match = header.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
  if (!match) return null;
  const start = Number.parseInt(match[1], 10);
  const end = Number.parseInt(match[2], 10);
  const total = Number.parseInt(match[3], 10);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    start < 0 ||
    end < start ||
    total <= 0 ||
    end >= total
  ) {
    return null;
  }
  return { start, end, total };
}

export function parseSingleByteRange(
  rangeHeader: string,
  fileSize: number
): ParsedByteRange | null {
  if (fileSize <= 0) return null;
  const match = rangeHeader.trim().match(/^bytes\s*=\s*(\d*)\s*-\s*(\d*)$/i);
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;

  let start: number;
  let end: number;

  if (!rawStart && rawEnd) {
    // Suffix byte range: e.g. `bytes=-500`
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null;
    start = Math.max(0, fileSize - suffixLength);
    end = fileSize - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : fileSize - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize) {
      return null;
    }
    if (end < start) return null;
    end = Math.min(end, fileSize - 1);
  }

  return { start, end };
}

export function parseClosedByteRange(
  rangeHeader: string | null | undefined
): ParsedByteRange | null {
  if (!rangeHeader) return null;
  const match = rangeHeader.trim().match(/^bytes=(\d+)-(\d+)$/i);
  if (!match) return null;
  const start = Number.parseInt(match[1], 10);
  const end = Number.parseInt(match[2], 10);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
    return null;
  }
  return { start, end };
}

export function isTwoByteRangeProbe(rangeHeader: string | null | undefined): boolean {
  return Boolean(rangeHeader && /^bytes\s*=\s*0\s*-\s*1$/i.test(rangeHeader.trim()));
}

export function isZeroStartByteRange(rangeHeader: string | null | undefined): boolean {
  return Boolean(rangeHeader && /^bytes\s*=\s*0\s*-/i.test(rangeHeader.trim()));
}
