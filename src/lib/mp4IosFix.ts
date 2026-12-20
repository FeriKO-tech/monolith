// ECHOLITH — Zero-CPU In-Place ISO-BMFF (MP4) Normalizer for iOS AVFoundation / Safari
//
// YouTube serves itag 140 (AAC-LC 44.1 kHz) as a DASH fragmented MP4 (`ftyp: dash`,
// `moov` + `mvex`, empty `stts`/`stsz`, followed by `sidx` and `moof`/`mdat` fragments),
// but writes the full track duration into `mvhd`, `tkhd`, `mdhd`, and `elst` WITHOUT an `mehd` box.
// Apple CoreMedia / AVFoundation adds `moov` duration + summed `moof` fragment durations,
// reporting 2x track duration and playing pure silence for the second half.
//
// This module rewrites ONLY the initial `moov` box to the EXACT SAME BYTE LENGTH:
//   - zeroes `mvhd.duration`, `tkhd.duration`, `mdhd.duration`, and single-entry `elst.segment_duration`
//   - inserts a standard ISO/IEC 14496-12 `mehd` box inside `mvex` with the original `mvhd` duration
//   - replaces the trailing `udta` (or `free`) padding box with a `free` box smaller by `mehd.length`
// Because `moov.size` stays byte-for-byte identical, every `sidx`, `moof`, `mdat`, and HTTP `Range`
// offset across the entire file remains 100% unchanged.

interface Mp4Box {
  off: number;
  size: number;
  headerLen: number;
  type: string;
  end: number;
}

const MAX_MOOV_INSPECT_BYTES = 64 * 1024;
const MAX_SIDX_INSPECT_BYTES = 128 * 1024;
const MAX_SIDX_REFERENCES = 2000;

export interface Mp4HlsSegment {
  index: number;
  offset: number;
  length: number;
  endInclusive: number;
  durationSec: number;
}

export interface Mp4HlsIndex {
  initEnd: number;
  sidxEnd: number;
  timescale: number;
  segments: Mp4HlsSegment[];
  totalDurationSec: number;
  targetDurationSec: number;
}

export type LeadingMp4HlsHeaderProbe =
  | { state: 'need_more'; moovEnd?: number; sidxEnd?: number }
  | { state: 'ready'; moovEnd: number; sidxEnd: number; sidxOffset: number }
  | { state: 'unsupported'; moovEnd: number | null };

function readBox(buf: Uint8Array, off: number, limit: number): Mp4Box | null {
  if (off + 8 > limit) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let size = view.getUint32(off, false);
  const type = String.fromCharCode(buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7]);
  let headerLen = 8;
  if (size === 1) {
    if (off + 16 > limit) return null;
    const big = view.getBigUint64(off + 8, false);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    size = Number(big);
    headerLen = 16;
  } else if (size === 0) {
    size = limit - off;
  }
  if (size < headerLen || off + size > limit) return null;
  return { off, size, headerLen, type, end: off + size };
}

function listChildBoxes(buf: Uint8Array, start: number, end: number): Mp4Box[] {
  const out: Mp4Box[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    const box = readBox(buf, pos, end);
    if (!box) break;
    out.push(box);
    pos = box.end;
  }
  return out;
}

/**
 * Inspects the beginning of an MP4 buffer starting at byte 0 and returns the byte offset
 * where the `moov` box ends (if `ftyp` + `moov` header are present), so streaming callers
 * know how many prefix bytes are needed before calling `normalizeYoutubeDashMp4ForIos`.
 */
export function detectLeadingMp4MoovEnd(buf: Uint8Array): number | null {
  if (buf.byteLength < 16) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const firstSize = view.getUint32(0, false);
  const firstType = String.fromCharCode(buf[4], buf[5], buf[6], buf[7]);
  if (firstType !== 'ftyp' || firstSize < 16 || firstSize > 256) return null;

  let pos = firstSize;
  for (let i = 0; i < 4 && pos + 8 <= buf.byteLength; i++) {
    const boxSize = view.getUint32(pos, false);
    const boxType = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    if (boxSize < 8) return null;
    if (boxType === 'moov') {
      const moovEnd = pos + boxSize;
      return moovEnd <= MAX_MOOV_INSPECT_BYTES ? moovEnd : null;
    }
    if (pos + boxSize > MAX_MOOV_INSPECT_BYTES) return null;
    pos += boxSize;
  }
  return null;
}

function readMvhdInfo(buf: Uint8Array, mvhd: Mp4Box): {
  version: number;
  timescale: number;
  duration: bigint;
  durationSec: number | null;
} | null {
  const base = mvhd.off + mvhd.headerLen;
  if (base + 20 > mvhd.end) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const version = buf[base];
  if (version === 0) {
    if (base + 20 > mvhd.end) return null;
    const timescale = view.getUint32(base + 12, false);
    const dur = view.getUint32(base + 16, false);
    const durationSec = timescale > 0 && dur > 0 ? dur / timescale : null;
    return { version, timescale, duration: BigInt(dur), durationSec };
  }
  if (version === 1) {
    if (base + 32 > mvhd.end) return null;
    const timescale = view.getUint32(base + 20, false);
    const dur = view.getBigUint64(base + 24, false);
    const durationSec = timescale > 0 && dur > BigInt(0) ? Number(dur) / timescale : null;
    return { version, timescale, duration: dur, durationSec };
  }
  return null;
}

function hasZeroSamplesInTrak(buf: Uint8Array, trak: Mp4Box): boolean {
  let foundStsz = false;
  const walk = (start: number, end: number): boolean => {
    for (const child of listChildBoxes(buf, start, end)) {
      if (child.type === 'stsz') {
        foundStsz = true;
        const base = child.off + child.headerLen;
        if (base + 12 > child.end) return false;
        const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        const sampleCount = view.getUint32(base + 8, false);
        if (sampleCount !== 0) return false;
      } else if (child.type === 'mdia' || child.type === 'minf' || child.type === 'stbl') {
        if (!walk(child.off + child.headerLen, child.end)) return false;
      }
    }
    return true;
  };
  return walk(trak.off + trak.headerLen, trak.end) && foundStsz;
}

function zeroFragmentedTrakDurations(trakBuf: Uint8Array): void {
  const view = new DataView(trakBuf.buffer, trakBuf.byteOffset, trakBuf.byteLength);
  const walk = (start: number, end: number) => {
    for (const child of listChildBoxes(trakBuf, start, end)) {
      const base = child.off + child.headerLen;
      if (child.type === 'tkhd') {
        const ver = trakBuf[base];
        if (ver === 0 && base + 24 <= child.end) {
          view.setUint32(base + 20, 0, false);
        } else if (ver === 1 && base + 36 <= child.end) {
          view.setBigUint64(base + 28, BigInt(0), false);
        }
      } else if (child.type === 'mdhd') {
        const ver = trakBuf[base];
        if (ver === 0 && base + 20 <= child.end) {
          view.setUint32(base + 16, 0, false);
        } else if (ver === 1 && base + 32 <= child.end) {
          view.setBigUint64(base + 24, BigInt(0), false);
        }
      } else if (child.type === 'elst') {
        // ISO/IEC 14496-12 §8.6.6: segment_duration = 0 spans all movie fragments while preserving media_time priming
        const ver = trakBuf[base];
        if (base + 8 <= child.end) {
          const entryCount = view.getUint32(base + 4, false);
          if (entryCount === 1) {
            if (ver === 0 && base + 12 <= child.end) {
              view.setUint32(base + 8, 0, false);
            } else if (ver === 1 && base + 16 <= child.end) {
              view.setBigUint64(base + 8, BigInt(0), false);
            }
          }
        }
      } else if (child.type === 'edts' || child.type === 'mdia') {
        walk(base, child.end);
      }
    }
  };
  walk(8, trakBuf.byteLength);
}

export interface NormalizeMp4Result {
  chunk: Uint8Array;
  durationSec: number | null;
  modified: boolean;
}

/**
 * Extracts authoritative `mvhd` duration from a leading MP4 chunk (starting at byte 0),
 * and when `applyIosFix` is true, normalizes YouTube's fragmented DASH `moov` in-place
 * to the exact same byte length so iOS AVFoundation reads the true duration instead of 2x.
 */
export function normalizeLeadingYoutubeMp4Chunk(
  chunk: Uint8Array,
  applyIosFix = true
): NormalizeMp4Result {
  const moovEnd = detectLeadingMp4MoovEnd(chunk);
  if (!moovEnd || chunk.byteLength < moovEnd) {
    return { chunk, durationSec: null, modified: false };
  }

  const topBoxes = listChildBoxes(chunk, 0, moovEnd);
  const ftyp = topBoxes[0];
  const moov = topBoxes.find((b) => b.type === 'moov');
  if (!ftyp || ftyp.type !== 'ftyp' || !moov || moov.headerLen !== 8) {
    return { chunk, durationSec: null, modified: false };
  }

  const moovChildren = listChildBoxes(chunk, moov.off + moov.headerLen, moov.end);
  const mvhd = moovChildren.find((b) => b.type === 'mvhd');
  if (!mvhd) {
    return { chunk, durationSec: null, modified: false };
  }

  const mvhdInfo = readMvhdInfo(chunk, mvhd);
  const durationSec =
    mvhdInfo?.durationSec && Number.isFinite(mvhdInfo.durationSec) && mvhdInfo.durationSec > 0
      ? Math.round(mvhdInfo.durationSec)
      : null;

  if (!applyIosFix || !mvhdInfo || mvhdInfo.duration <= BigInt(0)) {
    return { chunk, durationSec, modified: false };
  }

  // Only patch DASH fragmented MP4s (`mvex` without `mehd` + all `trak` boxes have 0 samples in `stsz`)
  const mvex = moovChildren.find((b) => b.type === 'mvex');
  if (!mvex || mvex.headerLen !== 8) {
    return { chunk, durationSec, modified: false };
  }
  const mvexChildren = listChildBoxes(chunk, mvex.off + mvex.headerLen, mvex.end);
  if (mvexChildren.some((b) => b.type === 'mehd')) {
    return { chunk, durationSec, modified: false };
  }

  const traks = moovChildren.filter((b) => b.type === 'trak');
  if (traks.length === 0 || !traks.every((t) => hasZeroSamplesInTrak(chunk, t))) {
    return { chunk, durationSec, modified: false };
  }

  const mehdSize = mvhdInfo.version === 0 ? 16 : 20;
  // Find a shrinkable trailing metadata/padding box (`udta` or `free`) to absorb `mehdSize` with 0 byte shift
  const donorBox = moovChildren.find(
    (b) => (b.type === 'udta' || b.type === 'free') && b.size >= mehdSize + 8
  );
  if (!donorBox) {
    return { chunk, durationSec, modified: false };
  }

  // Build standard ISO/IEC 14496-12 `mehd` box (Movie Extends Header)
  const mehd = new Uint8Array(mehdSize);
  const mehdView = new DataView(mehd.buffer);
  mehdView.setUint32(0, mehdSize, false);
  mehd[4] = 0x6d; // m
  mehd[5] = 0x65; // e
  mehd[6] = 0x68; // h
  mehd[7] = 0x64; // d
  mehd[8] = mvhdInfo.version;
  if (mvhdInfo.version === 0) {
    mehdView.setUint32(12, Number(mvhdInfo.duration), false);
  } else {
    mehdView.setBigUint64(12, mvhdInfo.duration, false);
  }

  const rebuiltParts: Uint8Array[] = [];
  for (const child of moovChildren) {
    if (child === mvex) {
      const existingBody = chunk.subarray(child.off + child.headerLen, child.end);
      const nextMvex = new Uint8Array(8 + mehd.byteLength + existingBody.byteLength);
      const mvexView = new DataView(nextMvex.buffer);
      mvexView.setUint32(0, nextMvex.byteLength, false);
      nextMvex[4] = 0x6d; // m
      nextMvex[5] = 0x76; // v
      nextMvex[6] = 0x65; // e
      nextMvex[7] = 0x78; // x
      nextMvex.set(mehd, 8);
      nextMvex.set(existingBody, 8 + mehd.byteLength);
      rebuiltParts.push(nextMvex);
    } else if (child === donorBox) {
      const freeSize = donorBox.size - mehdSize;
      const freeBox = new Uint8Array(freeSize);
      const freeView = new DataView(freeBox.buffer);
      freeView.setUint32(0, freeSize, false);
      freeBox[4] = 0x66; // f
      freeBox[5] = 0x72; // r
      freeBox[6] = 0x65; // e
      freeBox[7] = 0x65; // e
      rebuiltParts.push(freeBox);
    } else {
      // IMPORTANT: Always allocate an independent Uint8Array copy (never `chunk.slice(...)`,
      // because Node.js `Buffer.prototype.slice` returns a shared-memory view that gets
      // corrupted in-place when `mvex` expands by `mehdSize` and overlaps `trak`!).
      const copy = Uint8Array.from(chunk.subarray(child.off, child.end));
      if (child === mvhd) {
        const mvhdView = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
        const base = child.headerLen;
        if (mvhdInfo.version === 0) {
          mvhdView.setUint32(base + 16, 0, false);
        } else {
          mvhdView.setBigUint64(base + 24, BigInt(0), false);
        }
      } else if (child.type === 'trak') {
        zeroFragmentedTrakDurations(copy);
      }
      rebuiltParts.push(copy);
    }
  }

  const bodyLen = rebuiltParts.reduce((sum, p) => sum + p.byteLength, 0);
  if (8 + bodyLen !== moov.size) {
    return { chunk, durationSec, modified: false };
  }

  // Independent copy so caller's Buffer/Uint8Array is never mutated in-place
  const patchedChunk = Uint8Array.from(chunk);
  const outView = new DataView(patchedChunk.buffer, patchedChunk.byteOffset, patchedChunk.byteLength);
  outView.setUint32(moov.off, moov.size, false);
  patchedChunk[moov.off + 4] = 0x6d; // m
  patchedChunk[moov.off + 5] = 0x6f; // o
  patchedChunk[moov.off + 6] = 0x6f; // o
  patchedChunk[moov.off + 7] = 0x76; // v
  let writePos = moov.off + 8;
  for (const part of rebuiltParts) {
    patchedChunk.set(part, writePos);
    writePos += part.byteLength;
  }

  // Post-patch structural sanity check: verify every moov child box parses cleanly and matches original box counts
  const verifiedChildren = listChildBoxes(patchedChunk, moov.off + 8, moov.end);
  const verifiedBytes = verifiedChildren.reduce((sum, b) => sum + b.size, 0);
  const verifiedMvex = verifiedChildren.find((b) => b.type === 'mvex');
  const verifiedMvexHasMehd = Boolean(
    verifiedMvex &&
      listChildBoxes(patchedChunk, verifiedMvex.off + verifiedMvex.headerLen, verifiedMvex.end).some(
        (b) => b.type === 'mehd'
      )
  );
  const verifiedTrakCount = verifiedChildren.filter((b) => b.type === 'trak').length;
  if (
    patchedChunk.byteLength !== chunk.byteLength ||
    verifiedChildren.length !== moovChildren.length ||
    8 + verifiedBytes !== moov.size ||
    !verifiedChildren.some((b) => b.type === 'mvhd') ||
    !verifiedMvexHasMehd ||
    verifiedTrakCount !== traks.length
  ) {
    return { chunk, durationSec, modified: false };
  }

  return { chunk: patchedChunk, durationSec, modified: true };
}

/**
 * Inspects a growing prefix of an MP4 buffer starting at byte 0 and determines whether
 * `ftyp` + `moov` + `sidx` (needed for zero-ffmpeg Apple Native HLS VOD playlists) are
 * already present, need more bytes, or are unsupported (non-fragmented / non-sidx MP4).
 */
export function probeLeadingMp4HlsHeader(buf: Uint8Array): LeadingMp4HlsHeaderProbe {
  if (buf.byteLength < 8) {
    return { state: 'need_more' };
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const firstSize = view.getUint32(0, false);
  const firstType = String.fromCharCode(buf[4], buf[5], buf[6], buf[7]);
  if (firstType !== 'ftyp' || firstSize < 16 || firstSize > 256) {
    return { state: 'unsupported', moovEnd: null };
  }
  if (buf.byteLength < firstSize) {
    return { state: 'need_more' };
  }

  let pos = firstSize;
  let moovEnd: number | null = null;
  for (let i = 0; i < 6; i++) {
    if (pos + 8 > buf.byteLength) {
      return { state: 'need_more' };
    }
    const rawSize = view.getUint32(pos, false);
    const boxType = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    if (rawSize < 8 || rawSize === 1) {
      return { state: 'unsupported', moovEnd: null };
    }
    const boxEnd = pos + rawSize;
    if (boxType === 'moov') {
      if (boxEnd > MAX_MOOV_INSPECT_BYTES) {
        return { state: 'unsupported', moovEnd: null };
      }
      moovEnd = boxEnd;
      break;
    }
    if (boxEnd > MAX_MOOV_INSPECT_BYTES) {
      return { state: 'unsupported', moovEnd: null };
    }
    pos = boxEnd;
  }

  if (moovEnd === null) {
    return { state: 'unsupported', moovEnd: null };
  }
  if (buf.byteLength < moovEnd) {
    return { state: 'need_more', moovEnd };
  }

  // Locate top-level `sidx` immediately following `moov` (skipping optional `free`/`skip` padding)
  let sidxPos = moovEnd;
  for (let i = 0; i < 4; i++) {
    if (sidxPos + 8 > buf.byteLength) {
      return { state: 'need_more', moovEnd };
    }
    const rawSize = view.getUint32(sidxPos, false);
    const boxType = String.fromCharCode(
      buf[sidxPos + 4],
      buf[sidxPos + 5],
      buf[sidxPos + 6],
      buf[sidxPos + 7]
    );
    if (rawSize < 8 || rawSize === 1) {
      return { state: 'unsupported', moovEnd };
    }
    const boxEnd = sidxPos + rawSize;
    if (boxType === 'sidx') {
      if (boxEnd > MAX_SIDX_INSPECT_BYTES) {
        return { state: 'unsupported', moovEnd };
      }
      if (buf.byteLength < boxEnd) {
        return { state: 'need_more', moovEnd, sidxEnd: boxEnd };
      }
      return { state: 'ready', moovEnd, sidxEnd: boxEnd, sidxOffset: sidxPos };
    }
    if (boxType === 'free' || boxType === 'skip') {
      if (boxEnd > MAX_SIDX_INSPECT_BYTES) {
        return { state: 'unsupported', moovEnd };
      }
      sidxPos = boxEnd;
      continue;
    }
    return { state: 'unsupported', moovEnd };
  }

  return { state: 'unsupported', moovEnd };
}

/**
 * Parses YouTube DASH fMP4 `ftyp + moov + sidx` prefix into an exact Apple HLS VOD
 * segment table (zero ffmpeg, zero transcoding, zero CPU).
 */
export function parseMp4HlsIndex(
  buf: Uint8Array,
  totalSize?: number | null
): Mp4HlsIndex | null {
  const probe = probeLeadingMp4HlsHeader(buf);
  if (probe.state !== 'ready') {
    return null;
  }

  const sidx = readBox(buf, probe.sidxOffset, probe.sidxEnd);
  if (!sidx || sidx.type !== 'sidx') {
    return null;
  }

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const base = sidx.off + sidx.headerLen;
  if (base + 12 > sidx.end) {
    return null;
  }

  const version = buf[base];
  const timescale = view.getUint32(base + 8, false);
  if (timescale <= 0) {
    return null;
  }

  let firstOffset = 0;
  let refCountOff = 0;
  let refsStart = 0;

  if (version === 0) {
    if (base + 24 > sidx.end) return null;
    firstOffset = view.getUint32(base + 16, false);
    refCountOff = base + 22;
    refsStart = base + 24;
  } else if (version === 1) {
    if (base + 32 > sidx.end) return null;
    const firstOffsetBig = view.getBigUint64(base + 20, false);
    if (firstOffsetBig > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    firstOffset = Number(firstOffsetBig);
    refCountOff = base + 30;
    refsStart = base + 32;
  } else {
    return null;
  }

  const referenceCount = view.getUint16(refCountOff, false);
  if (referenceCount < 1 || referenceCount > MAX_SIDX_REFERENCES) {
    return null;
  }
  if (refsStart + referenceCount * 12 > sidx.end) {
    return null;
  }

  const hasValidTotal =
    typeof totalSize === 'number' && Number.isSafeInteger(totalSize) && totalSize > 0;
  const segments: Mp4HlsSegment[] = [];
  let cursor = sidx.end + firstOffset;
  let totalDurationSec = 0;
  let maxSegDurationSec = 0;

  for (let i = 0; i < referenceCount; i++) {
    const entryOff = refsStart + i * 12;
    const word0 = view.getUint32(entryOff, false);
    const referenceType = (word0 >>> 31) & 1;
    // referenceType === 1 indicates hierarchical sub-sidx, which requires extra fetches
    if (referenceType !== 0) {
      return null;
    }
    const referencedSize = word0 & 0x7fffffff;
    const subsegDur = view.getUint32(entryOff + 4, false);
    if (referencedSize <= 0 || subsegDur <= 0) {
      return null;
    }
    const endInclusive = cursor + referencedSize - 1;
    if (hasValidTotal && endInclusive >= totalSize!) {
      return null;
    }
    const durationSec = subsegDur / timescale;
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      return null;
    }
    segments.push({
      index: i,
      offset: cursor,
      length: referencedSize,
      endInclusive,
      durationSec,
    });
    cursor += referencedSize;
    totalDurationSec += durationSec;
    if (durationSec > maxSegDurationSec) {
      maxSegDurationSec = durationSec;
    }
  }

  if (segments.length === 0 || !Number.isFinite(totalDurationSec) || totalDurationSec <= 0) {
    return null;
  }

  return {
    initEnd: probe.moovEnd,
    sidxEnd: probe.sidxEnd,
    timescale,
    segments,
    totalDurationSec,
    targetDurationSec: Math.max(1, Math.ceil(maxSegDurationSec)),
  };
}

/**
 * Builds a clean standalone CMAF/HLS `#EXT-X-MAP` initialization segment (`ftyp + moov`)
 * with zeroed `mvhd`/`tkhd`/`mdhd`/`elst` durations so iOS AVPlayer never inflates track duration.
 */
export function buildIosHlsInitSegment(
  leadingBuf: Uint8Array
): { initSegment: Uint8Array; durationSec: number | null; modified: boolean } | null {
  const moovEnd = detectLeadingMp4MoovEnd(leadingBuf);
  if (!moovEnd || leadingBuf.byteLength < moovEnd) {
    return null;
  }

  const prefix = Uint8Array.from(leadingBuf.subarray(0, moovEnd));
  const norm = normalizeLeadingYoutubeMp4Chunk(prefix, true);
  if (norm.modified && norm.chunk.byteLength === moovEnd) {
    return {
      initSegment: Uint8Array.from(norm.chunk),
      durationSec: norm.durationSec,
      modified: true,
    };
  }

  // Fallback for fragmented MP4s without a shrinkable `udta`/`free` box:
  // standalone HLS init segments do not require `mehd` because `#EXTINF` carries exact duration,
  // so zero `mvhd`/`tkhd`/`mdhd`/`elst` directly on the independent copy.
  const topBoxes = listChildBoxes(prefix, 0, moovEnd);
  const moov = topBoxes.find((b) => b.type === 'moov');
  if (!moov) {
    return { initSegment: prefix, durationSec: norm.durationSec, modified: false };
  }
  const moovChildren = listChildBoxes(prefix, moov.off + moov.headerLen, moov.end);
  const mvex = moovChildren.find((b) => b.type === 'mvex');
  const traks = moovChildren.filter((b) => b.type === 'trak');
  if (!mvex || traks.length === 0 || !traks.every((t) => hasZeroSamplesInTrak(prefix, t))) {
    return { initSegment: prefix, durationSec: norm.durationSec, modified: false };
  }

  const mvhd = moovChildren.find((b) => b.type === 'mvhd');
  if (mvhd) {
    const mvhdInfo = readMvhdInfo(prefix, mvhd);
    if (mvhdInfo && mvhdInfo.duration > BigInt(0)) {
      const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
      const base = mvhd.off + mvhd.headerLen;
      if (mvhdInfo.version === 0 && base + 20 <= mvhd.end) {
        view.setUint32(base + 16, 0, false);
      } else if (mvhdInfo.version === 1 && base + 32 <= mvhd.end) {
        view.setBigUint64(base + 24, BigInt(0), false);
      }
      for (const trak of traks) {
        const trakCopy = Uint8Array.from(prefix.subarray(trak.off, trak.end));
        zeroFragmentedTrakDurations(trakCopy);
        prefix.set(trakCopy, trak.off);
      }
      return { initSegment: prefix, durationSec: norm.durationSec, modified: true };
    }
  }

  return { initSegment: prefix, durationSec: norm.durationSec, modified: false };
}

/**
 * Formats a strict RFC 8216 v7 Apple Native HLS VOD media playlist using standalone
 * `.mp4` init and `.m4s` segment URIs (zero `#EXT-X-BYTERANGE`, zero `206` quirks).
 */
export function formatAppleHlsVodPlaylist(
  hlsIndex: Mp4HlsIndex,
  baseQueryString: string
): string {
  const qsSuffix = baseQueryString ? `?${baseQueryString}` : '';
  const sep = baseQueryString ? '&' : '?';
  const lines: string[] = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-TARGETDURATION:${Math.max(1, hlsIndex.targetDurationSec)}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    `#EXT-X-MAP:URI="init.mp4${qsSuffix}"`,
  ];

  for (const seg of hlsIndex.segments) {
    lines.push(`#EXTINF:${seg.durationSec.toFixed(6)},`);
    lines.push(`seg-${seg.index}.m4s${qsSuffix}${sep}s=${seg.offset}&e=${seg.endInclusive}`);
  }

  lines.push('#EXT-X-ENDLIST');
  return `${lines.join('\n')}\n`;
}
