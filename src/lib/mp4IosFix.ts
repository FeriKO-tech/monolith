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
