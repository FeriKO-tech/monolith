import { describe, expect, it } from 'vitest';
import {
  buildIosHlsInitSegment,
  detectLeadingMp4MoovEnd,
  formatAppleHlsVodPlaylist,
  normalizeLeadingYoutubeMp4Chunk,
  parseMp4HlsIndex,
  probeLeadingMp4HlsHeader,
} from '@/lib/mp4IosFix';

interface ParsedBox {
  type: string;
  start: number;
  end: number;
  headerLen: number;
  size: number;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function writeAscii(buf: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    buf[offset + i] = text.charCodeAt(i);
  }
}

function readAscii(buf: Uint8Array, offset: number, len: number): string {
  return String.fromCharCode(...buf.subarray(offset, offset + len));
}

function writeUint64BE(view: DataView, offset: number, value: number): void {
  const hi = Math.floor(value / 0x1_0000_0000);
  const lo = value >>> 0;
  view.setUint32(offset, hi, false);
  view.setUint32(offset + 4, lo, false);
}

function readUint64BE(view: DataView, offset: number): number {
  const hi = view.getUint32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  return hi * 0x1_0000_0000 + lo;
}

function makeBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length, false);
  writeAscii(out, 4, type);
  out.set(payload, 8);
  return out;
}

function makeFullBox(type: string, version: number, flags: number, payload: Uint8Array): Uint8Array {
  const body = new Uint8Array(4 + payload.length);
  body[0] = version & 0xff;
  body[1] = (flags >>> 16) & 0xff;
  body[2] = (flags >>> 8) & 0xff;
  body[3] = flags & 0xff;
  body.set(payload, 4);
  return makeBox(type, body);
}

function makeFtypBox(majorBrand = 'iso5'): Uint8Array {
  const payload = new Uint8Array(16);
  writeAscii(payload, 0, majorBrand);
  const view = new DataView(payload.buffer);
  view.setUint32(4, 512, false);
  writeAscii(payload, 8, 'iso6');
  writeAscii(payload, 12, 'mp41');
  return makeBox('ftyp', payload);
}

function makeMvhdBox(version: 0 | 1, timescale: number, duration: number): Uint8Array {
  if (version === 0) {
    const payload = new Uint8Array(96);
    const view = new DataView(payload.buffer);
    view.setUint32(8, timescale, false);
    view.setUint32(12, duration, false);
    return makeFullBox('mvhd', 0, 0, payload);
  }
  const payload = new Uint8Array(108);
  const view = new DataView(payload.buffer);
  view.setUint32(16, timescale, false);
  writeUint64BE(view, 20, duration);
  return makeFullBox('mvhd', 1, 0, payload);
}

function makeTkhdBox(version: 0 | 1, duration: number): Uint8Array {
  if (version === 0) {
    const payload = new Uint8Array(80);
    const view = new DataView(payload.buffer);
    view.setUint32(8, 1, false);
    view.setUint32(16, duration, false);
    return makeFullBox('tkhd', 0, 3, payload);
  }
  const payload = new Uint8Array(92);
  const view = new DataView(payload.buffer);
  view.setUint32(16, 1, false);
  writeUint64BE(view, 24, duration);
  return makeFullBox('tkhd', 1, 3, payload);
}

function makeMdhdBox(version: 0 | 1, timescale: number, duration: number): Uint8Array {
  if (version === 0) {
    const payload = new Uint8Array(20);
    const view = new DataView(payload.buffer);
    view.setUint32(8, timescale, false);
    view.setUint32(12, duration, false);
    return makeFullBox('mdhd', 0, 0, payload);
  }
  const payload = new Uint8Array(32);
  const view = new DataView(payload.buffer);
  view.setUint32(16, timescale, false);
  writeUint64BE(view, 20, duration);
  return makeFullBox('mdhd', 1, 0, payload);
}

function makeElstBox(version: 0 | 1, segmentDurations: number[]): Uint8Array {
  const entryBytes = version === 0 ? 12 : 20;
  const payload = new Uint8Array(4 + segmentDurations.length * entryBytes);
  const view = new DataView(payload.buffer);
  view.setUint32(0, segmentDurations.length, false);
  for (let i = 0; i < segmentDurations.length; i++) {
    const base = 4 + i * entryBytes;
    if (version === 0) {
      view.setUint32(base, segmentDurations[i], false);
      view.setInt32(base + 4, 0, false);
      view.setUint32(base + 8, 0x00010000, false);
    } else {
      writeUint64BE(view, base, segmentDurations[i]);
      writeUint64BE(view, base + 8, 0);
      view.setUint32(base + 16, 0x00010000, false);
    }
  }
  return makeFullBox('elst', version, 0, payload);
}

function makeStszBox(sampleCount: number): Uint8Array {
  const payload = new Uint8Array(8);
  const view = new DataView(payload.buffer);
  view.setUint32(0, 0, false);
  view.setUint32(4, sampleCount, false);
  return makeFullBox('stsz', 0, 0, payload);
}

function makeTrexBox(): Uint8Array {
  const payload = new Uint8Array(20);
  const view = new DataView(payload.buffer);
  view.setUint32(0, 1, false);
  return makeFullBox('trex', 0, 0, payload);
}

function makeMehdBox(version: 0 | 1, duration: number): Uint8Array {
  if (version === 0) {
    const payload = new Uint8Array(4);
    new DataView(payload.buffer).setUint32(0, duration, false);
    return makeFullBox('mehd', 0, 0, payload);
  }
  const payload = new Uint8Array(8);
  writeUint64BE(new DataView(payload.buffer), 0, duration);
  return makeFullBox('mehd', 1, 0, payload);
}

interface SidxRefSpec {
  referenceType?: 0 | 1;
  referencedSize: number;
  subsegmentDuration: number;
}

function makeSidxBox(
  version: 0 | 1,
  timescale: number,
  firstOffset: number,
  refs: SidxRefSpec[]
): Uint8Array {
  const headBytes = version === 0 ? 20 : 28;
  const payload = new Uint8Array(headBytes + refs.length * 12);
  const view = new DataView(payload.buffer);
  view.setUint32(0, 1, false);
  view.setUint32(4, timescale, false);
  if (version === 0) {
    view.setUint32(8, 0, false);
    view.setUint32(12, firstOffset, false);
    view.setUint16(16, 0, false);
    view.setUint16(18, refs.length, false);
  } else {
    writeUint64BE(view, 8, 0);
    writeUint64BE(view, 16, firstOffset);
    view.setUint16(24, 0, false);
    view.setUint16(26, refs.length, false);
  }
  let pos = headBytes;
  for (const r of refs) {
    const refTypeBit = ((r.referenceType ?? 0) & 1) << 31;
    view.setUint32(pos, (refTypeBit | (r.referencedSize & 0x7fffffff)) >>> 0, false);
    view.setUint32(pos + 4, r.subsegmentDuration, false);
    view.setUint32(pos + 8, 0x90000000, false);
    pos += 12;
  }
  return makeFullBox('sidx', version, 0, payload);
}

interface SyntheticMp4Options {
  version?: 0 | 1;
  timescale?: number;
  mvhdDuration?: number;
  tkhdDuration?: number;
  mdhdDuration?: number;
  elstDurations?: number[] | null;
  stszSampleCount?: number;
  includeTrak?: boolean;
  includeMvex?: boolean;
  includeMehd?: boolean;
  donorType?: 'udta' | 'free' | null;
  donorPayloadSize?: number;
  donorBeforeMvex?: boolean;
  trailing?: Uint8Array;
}

function buildSyntheticYoutubeMp4(opts: SyntheticMp4Options = {}): Uint8Array {
  const version = opts.version ?? 0;
  const timescale = opts.timescale ?? 44100;
  const mvhdDuration = opts.mvhdDuration ?? 159 * timescale;
  const tkhdDuration = opts.tkhdDuration ?? mvhdDuration;
  const mdhdDuration = opts.mdhdDuration ?? mvhdDuration;
  const elstDurations = opts.elstDurations === undefined ? [mvhdDuration] : opts.elstDurations;
  const stszSampleCount = opts.stszSampleCount ?? 0;

  const moovChildren: Uint8Array[] = [makeMvhdBox(version, timescale, mvhdDuration)];

  if (opts.includeTrak !== false) {
    const stbl = makeBox('stbl', makeStszBox(stszSampleCount));
    const minf = makeBox('minf', stbl);
    const mdia = makeBox('mdia', concatBytes(makeMdhdBox(version, timescale, mdhdDuration), minf));
    const trakParts: Uint8Array[] = [makeTkhdBox(version, tkhdDuration)];
    if (elstDurations) {
      trakParts.push(makeBox('edts', makeElstBox(version, elstDurations)));
    }
    trakParts.push(mdia);
    moovChildren.push(makeBox('trak', concatBytes(...trakParts)));
  }

  const mvexChildren: Uint8Array[] = [];
  if (opts.includeMehd) {
    mvexChildren.push(makeMehdBox(version, mvhdDuration));
  }
  mvexChildren.push(makeTrexBox());
  const mvex = opts.includeMvex === false ? null : makeBox('mvex', concatBytes(...mvexChildren));

  const donor =
    opts.donorType === null
      ? null
      : makeBox(opts.donorType ?? 'udta', new Uint8Array(opts.donorPayloadSize ?? 64).fill(0x55));

  if (opts.donorBeforeMvex) {
    if (donor) moovChildren.push(donor);
    if (mvex) moovChildren.push(mvex);
  } else {
    if (mvex) moovChildren.push(mvex);
    if (donor) moovChildren.push(donor);
  }

  const ftyp = makeFtypBox();
  const moov = makeBox('moov', concatBytes(...moovChildren));
  return opts.trailing ? concatBytes(ftyp, moov, opts.trailing) : concatBytes(ftyp, moov);
}

function parseChildBoxesStrict(buf: Uint8Array, start: number, end: number): ParsedBox[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const boxes: ParsedBox[] = [];
  let offset = start;
  while (offset < end) {
    expect(offset + 8).toBeLessThanOrEqual(end);
    const size = view.getUint32(offset, false);
    const type = readAscii(buf, offset + 4, 4);
    expect(size).toBeGreaterThanOrEqual(8);
    expect(offset + size).toBeLessThanOrEqual(end);
    boxes.push({ type, start: offset, end: offset + size, headerLen: 8, size });
    offset += size;
  }
  expect(offset).toBe(end);
  return boxes;
}

describe('mp4IosFix - normalizeLeadingYoutubeMp4Chunk', () => {
  it('patches v0 YouTube DASH fMP4 durations to 0, injects mehd into mvex, preserves exact moov size, and does not mutate input', () => {
    const trailing = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04]);
    const originalDuration = 159 * 44100;
    const input = buildSyntheticYoutubeMp4({
      version: 0,
      timescale: 44100,
      mvhdDuration: originalDuration,
      donorType: 'udta',
      donorPayloadSize: 64,
      trailing,
    });
    const inputSnapshot = new Uint8Array(input);

    const res = normalizeLeadingYoutubeMp4Chunk(input, true);

    expect(res.modified).toBe(true);
    expect(res.durationSec).toBe(159);
    // Input must remain completely untouched
    expect(input).toEqual(inputSnapshot);
    // Total byte length and trailing bytes must stay identical
    expect(res.chunk.length).toBe(input.length);
    expect(res.chunk.subarray(res.chunk.length - trailing.length)).toEqual(trailing);

    // Parse resulting box tree strictly to verify structural integrity
    const topBoxes = parseChildBoxesStrict(res.chunk, 0, res.chunk.length - trailing.length);
    expect(topBoxes.map((b) => b.type)).toEqual(['ftyp', 'moov']);
    const moov = topBoxes[1];
    const moovChildren = parseChildBoxesStrict(res.chunk, moov.start + 8, moov.end);
    expect(moovChildren.map((b) => b.type)).toEqual(['mvhd', 'trak', 'mvex', 'free']);

    const view = new DataView(res.chunk.buffer, res.chunk.byteOffset, res.chunk.byteLength);

    // mvhd duration zeroed
    const mvhd = moovChildren[0];
    expect(view.getUint32(mvhd.start + 8 + 16, false)).toBe(0);

    // trak -> tkhd, edts/elst, mdia/mdhd all zeroed
    const trak = moovChildren[1];
    const trakChildren = parseChildBoxesStrict(res.chunk, trak.start + 8, trak.end);
    const tkhd = trakChildren.find((b) => b.type === 'tkhd')!;
    expect(view.getUint32(tkhd.start + 8 + 20, false)).toBe(0);

    const edts = trakChildren.find((b) => b.type === 'edts')!;
    const elst = parseChildBoxesStrict(res.chunk, edts.start + 8, edts.end)[0];
    expect(view.getUint32(elst.start + 8 + 8, false)).toBe(0);

    const mdia = trakChildren.find((b) => b.type === 'mdia')!;
    const mdhd = parseChildBoxesStrict(res.chunk, mdia.start + 8, mdia.end).find(
      (b) => b.type === 'mdhd'
    )!;
    expect(view.getUint32(mdhd.start + 8 + 16, false)).toBe(0);

    // mvex now begins with a 16-byte mehd v0 carrying originalDuration, followed by trex
    const mvex = moovChildren[2];
    const mvexChildren = parseChildBoxesStrict(res.chunk, mvex.start + 8, mvex.end);
    expect(mvexChildren.map((b) => b.type)).toEqual(['mehd', 'trex']);
    const mehd = mvexChildren[0];
    expect(mehd.size).toBe(16);
    expect(res.chunk[mehd.start + 8]).toBe(0);
    expect(view.getUint32(mehd.start + 12, false)).toBe(originalDuration);

    // udta (72 bytes) shrunk by 16 bytes into a 56-byte free box
    const freeBox = moovChildren[3];
    expect(freeBox.size).toBe(72 - 16);

    // Re-running on already patched buffer is a safe no-op
    const secondPass = normalizeLeadingYoutubeMp4Chunk(res.chunk, true);
    expect(secondPass.modified).toBe(false);
    expect(secondPass.chunk).toBe(res.chunk);

    // Running with applyIosFix=false extracts duration without modifying bytes
    const inspectOnly = normalizeLeadingYoutubeMp4Chunk(input, false);
    expect(inspectOnly.modified).toBe(false);
    expect(inspectOnly.durationSec).toBe(159);
  });

  it('patches v1 64-bit durations, injects 20-byte mehd v1, and shifts correctly when free donor precedes mvex', () => {
    const bigDuration = 0x1_0000_0000 + 88200;
    const input = buildSyntheticYoutubeMp4({
      version: 1,
      timescale: 48000,
      mvhdDuration: bigDuration,
      donorType: 'free',
      donorPayloadSize: 40,
      donorBeforeMvex: true,
    });

    const res = normalizeLeadingYoutubeMp4Chunk(input, true);

    expect(res.modified).toBe(true);
    expect(res.durationSec).toBe(Math.round(bigDuration / 48000));
    expect(res.chunk.length).toBe(input.length);

    const topBoxes = parseChildBoxesStrict(res.chunk, 0, res.chunk.length);
    const moov = topBoxes[1];
    const moovChildren = parseChildBoxesStrict(res.chunk, moov.start + 8, moov.end);
    expect(moovChildren.map((b) => b.type)).toEqual(['mvhd', 'trak', 'free', 'mvex']);

    const view = new DataView(res.chunk.buffer, res.chunk.byteOffset, res.chunk.byteLength);
    // mvhd v1 duration = 0
    expect(readUint64BE(view, moovChildren[0].start + 8 + 24)).toBe(0);
    // free box shrunk by 20 bytes (48 -> 28)
    expect(moovChildren[2].size).toBe(48 - 20);
    // mvex starts with 20-byte v1 mehd carrying the 64-bit duration
    const mvexChildren = parseChildBoxesStrict(
      res.chunk,
      moovChildren[3].start + 8,
      moovChildren[3].end
    );
    expect(mvexChildren[0].type).toBe('mehd');
    expect(mvexChildren[0].size).toBe(20);
    expect(res.chunk[mvexChildren[0].start + 8]).toBe(1);
    expect(readUint64BE(view, mvexChildren[0].start + 12)).toBe(bigDuration);

    // v1 trak tkhd, elst, mdhd all zeroed
    const trakChildren = parseChildBoxesStrict(
      res.chunk,
      moovChildren[1].start + 8,
      moovChildren[1].end
    );
    const tkhd = trakChildren.find((b) => b.type === 'tkhd')!;
    expect(readUint64BE(view, tkhd.start + 8 + 28)).toBe(0);
    const edts = trakChildren.find((b) => b.type === 'edts')!;
    const elst = parseChildBoxesStrict(res.chunk, edts.start + 8, edts.end)[0];
    expect(readUint64BE(view, elst.start + 8 + 8)).toBe(0);
    const mdia = trakChildren.find((b) => b.type === 'mdia')!;
    const mdhd = parseChildBoxesStrict(res.chunk, mdia.start + 8, mdia.end).find(
      (b) => b.type === 'mdhd'
    )!;
    expect(readUint64BE(view, mdhd.start + 8 + 24)).toBe(0);
  });

  it('leaves multi-entry elst untouched while still zeroing mvhd, tkhd, and mdhd', () => {
    const input = buildSyntheticYoutubeMp4({
      version: 0,
      mvhdDuration: 200_000,
      elstDurations: [100_000, 100_000],
    });
    const res = normalizeLeadingYoutubeMp4Chunk(input, true);
    expect(res.modified).toBe(true);

    const view = new DataView(res.chunk.buffer, res.chunk.byteOffset, res.chunk.byteLength);
    const topBoxes = parseChildBoxesStrict(res.chunk, 0, res.chunk.length);
    const moovChildren = parseChildBoxesStrict(res.chunk, topBoxes[1].start + 8, topBoxes[1].end);
    const trakChildren = parseChildBoxesStrict(
      res.chunk,
      moovChildren[1].start + 8,
      moovChildren[1].end
    );
    const edts = trakChildren.find((b) => b.type === 'edts')!;
    const elst = parseChildBoxesStrict(res.chunk, edts.start + 8, edts.end)[0];
    // Multi-entry edit list preserves its original first segment duration
    expect(view.getUint32(elst.start + 8 + 8, false)).toBe(100_000);
  });

  it('safely declines non-MP4, empty, truncated, progressive, already-patched, and malformed buffers without throwing', () => {
    expect(normalizeLeadingYoutubeMp4Chunk(new Uint8Array(0), true)).toMatchObject({
      modified: false,
      durationSec: null,
    });

    const garbage = new Uint8Array(64).fill(0xab);
    expect(normalizeLeadingYoutubeMp4Chunk(garbage, true)).toMatchObject({
      modified: false,
      durationSec: null,
    });

    // ftyp followed by non-moov box
    const noMoov = concatBytes(makeFtypBox(), makeBox('mdat', new Uint8Array(32)));
    expect(normalizeLeadingYoutubeMp4Chunk(noMoov, true)).toMatchObject({
      modified: false,
      durationSec: null,
    });

    // Truncated moov
    const valid = buildSyntheticYoutubeMp4();
    expect(
      normalizeLeadingYoutubeMp4Chunk(valid.subarray(0, valid.length - 10), true)
    ).toMatchObject({ modified: false });

    // Progressive MP4 without mvex
    const noMvex = buildSyntheticYoutubeMp4({ includeMvex: false });
    expect(normalizeLeadingYoutubeMp4Chunk(noMvex, true)).toMatchObject({
      modified: false,
      durationSec: 159,
    });

    // Already has mehd
    const hasMehd = buildSyntheticYoutubeMp4({ includeMehd: true });
    expect(normalizeLeadingYoutubeMp4Chunk(hasMehd, true).modified).toBe(false);

    // Missing trak
    const noTrak = buildSyntheticYoutubeMp4({ includeTrak: false });
    expect(normalizeLeadingYoutubeMp4Chunk(noTrak, true).modified).toBe(false);

    // Non-fragmented stsz (sampleCount > 0)
    const nonFrag = buildSyntheticYoutubeMp4({ stszSampleCount: 120 });
    expect(normalizeLeadingYoutubeMp4Chunk(nonFrag, true).modified).toBe(false);

    // Missing donor box and undersized donor box
    const noDonor = buildSyntheticYoutubeMp4({ donorType: null });
    expect(normalizeLeadingYoutubeMp4Chunk(noDonor, true).modified).toBe(false);
    const tinyDonor = buildSyntheticYoutubeMp4({ donorType: 'udta', donorPayloadSize: 8 });
    expect(normalizeLeadingYoutubeMp4Chunk(tinyDonor, true).modified).toBe(false);

    // Missing mvhd inside moov
    const missingMvhd = concatBytes(
      makeFtypBox(),
      makeBox('moov', makeBox('free', new Uint8Array(40)))
    );
    expect(normalizeLeadingYoutubeMp4Chunk(missingMvhd, true)).toMatchObject({
      modified: false,
      durationSec: null,
    });

    // Corrupt zero-size box inside moov must not infinite-loop
    const corruptPayload = new Uint8Array(32);
    const corruptMoov = concatBytes(makeFtypBox(), makeBox('moov', corruptPayload));
    expect(normalizeLeadingYoutubeMp4Chunk(corruptMoov, true).modified).toBe(false);
  });
});

describe('mp4IosFix - HLS probing, sidx parsing, init building, and playlist formatting', () => {
  it('detectLeadingMp4MoovEnd returns declared moov boundary or null on invalid/non-MP4 inputs', () => {
    const base = buildSyntheticYoutubeMp4();
    const withTail = concatBytes(base, new Uint8Array(128));
    expect(detectLeadingMp4MoovEnd(withTail)).toBe(base.length);
    // Even if moov payload is truncated, declared moov end is still detectable from header
    expect(detectLeadingMp4MoovEnd(base.subarray(0, base.length - 4))).toBe(base.length);
    // Invalid or non-MP4 inputs return null
    expect(detectLeadingMp4MoovEnd(new Uint8Array(10))).toBeNull();
    expect(detectLeadingMp4MoovEnd(new Uint8Array(64))).toBeNull();
    const noMoov = concatBytes(makeFtypBox(), makeBox('mdat', new Uint8Array(16)));
    expect(detectLeadingMp4MoovEnd(noMoov)).toBeNull();
  });

  it('probeLeadingMp4HlsHeader handles ready, skipped free/skip padding, need_more, and unsupported states', () => {
    const head = buildSyntheticYoutubeMp4();
    const padFree = makeBox('free', new Uint8Array(12));
    const padSkip = makeBox('skip', new Uint8Array(8));
    const sidx = makeSidxBox(0, 44100, 0, [
      { referencedSize: 1000, subsegmentDuration: 44100 * 10 },
    ]);
    const full = concatBytes(head, padFree, padSkip, sidx, new Uint8Array(1000));

    const ready = probeLeadingMp4HlsHeader(full);
    expect(ready).toEqual({
      state: 'ready',
      moovEnd: head.length,
      sidxOffset: head.length + padFree.length + padSkip.length,
      sidxEnd: head.length + padFree.length + padSkip.length + sidx.length,
    });

    // Truncated inside moov -> need_more
    const needMoov = probeLeadingMp4HlsHeader(full.subarray(0, head.length - 8));
    expect(needMoov).toEqual({ state: 'need_more', moovEnd: head.length });

    // Truncated right before sidx finishes -> need_more with sidxEnd
    const needSidx = probeLeadingMp4HlsHeader(
      full.subarray(0, head.length + padFree.length + padSkip.length + 12)
    );
    expect(needSidx).toEqual({
      state: 'need_more',
      moovEnd: head.length,
      sidxEnd: head.length + padFree.length + padSkip.length + sidx.length,
    });

    // Unexpected box between moov and sidx -> unsupported
    const badBetween = concatBytes(head, makeBox('mdat', new Uint8Array(16)));
    expect(probeLeadingMp4HlsHeader(badBetween)).toEqual({
      state: 'unsupported',
      moovEnd: head.length,
    });

    // Non-MP4 -> unsupported
    expect(probeLeadingMp4HlsHeader(new Uint8Array(64).fill(0x22))).toEqual({
      state: 'unsupported',
      moovEnd: null,
    });
  });

  it('parseMp4HlsIndex parses v0 and v1 sidx tables accurately and enforces bounds/type invariants', () => {
    const head = buildSyntheticYoutubeMp4({ version: 0, timescale: 44100 });
    const sidxV0 = makeSidxBox(0, 44100, 16, [
      { referencedSize: 4000, subsegmentDuration: 44100 * 5 },
      { referencedSize: 6000, subsegmentDuration: 44100 * 7 },
    ]);
    const dataOffset = head.length + sidxV0.length + 16;
    const totalSize = dataOffset + 4000 + 6000;
    const chunkV0 = concatBytes(head, sidxV0);

    const parsedV0 = parseMp4HlsIndex(chunkV0, totalSize);
    expect(parsedV0).not.toBeNull();
    expect(parsedV0!.initEnd).toBe(head.length);
    expect(parsedV0!.sidxEnd).toBe(head.length + sidxV0.length);
    expect(parsedV0!.timescale).toBe(44100);
    expect(parsedV0!.totalDurationSec).toBeCloseTo(12, 5);
    expect(parsedV0!.targetDurationSec).toBe(7);
    expect(parsedV0!.segments).toEqual([
      {
        index: 0,
        offset: dataOffset,
        length: 4000,
        endInclusive: dataOffset + 3999,
        durationSec: 5,
      },
      {
        index: 1,
        offset: dataOffset + 4000,
        length: 6000,
        endInclusive: dataOffset + 9999,
        durationSec: 7,
      },
    ]);

    // v1 sidx
    const sidxV1 = makeSidxBox(1, 48000, 0, [
      { referencedSize: 2048, subsegmentDuration: 48000 * 4 },
    ]);
    const chunkV1 = concatBytes(head, sidxV1);
    const parsedV1 = parseMp4HlsIndex(chunkV1, chunkV1.length + 2048);
    expect(parsedV1).not.toBeNull();
    expect(parsedV1!.totalDurationSec).toBeCloseTo(4, 5);
    expect(parsedV1!.segments[0].offset).toBe(chunkV1.length);
    expect(parsedV1!.segments[0].endInclusive).toBe(chunkV1.length + 2047);

    // Rejects sub-sidx (referenceType === 1)
    const subSidx = makeSidxBox(0, 44100, 0, [
      { referenceType: 1, referencedSize: 512, subsegmentDuration: 44100 },
    ]);
    expect(parseMp4HlsIndex(concatBytes(head, subSidx), 100_000)).toBeNull();

    // Rejects segments running past totalSize
    expect(parseMp4HlsIndex(chunkV0, totalSize - 1)).toBeNull();

    // Rejects zero timescale
    const badTimescale = makeSidxBox(0, 0, 0, [{ referencedSize: 100, subsegmentDuration: 100 }]);
    expect(parseMp4HlsIndex(concatBytes(head, badTimescale), 100_000)).toBeNull();

    // Rejects empty reference count
    const emptyRefs = makeSidxBox(0, 44100, 0, []);
    expect(parseMp4HlsIndex(concatBytes(head, emptyRefs), 100_000)).toBeNull();
  });

  it('buildIosHlsInitSegment uses mehd patch when donor exists and falls back to zeroing durations when no donor exists', () => {
    const withDonor = buildSyntheticYoutubeMp4({
      version: 0,
      mvhdDuration: 100_000,
      donorType: 'udta',
    });
    const init1 = buildIosHlsInitSegment(withDonor);
    expect(init1).not.toBeNull();
    expect(init1!.modified).toBe(true);
    expect(init1!.initSegment.length).toBe(withDonor.length);
    const boxes1 = parseChildBoxesStrict(init1!.initSegment, 0, init1!.initSegment.length);
    const moovChildren1 = parseChildBoxesStrict(
      init1!.initSegment,
      boxes1[1].start + 8,
      boxes1[1].end
    );
    const mvex1 = moovChildren1.find((b) => b.type === 'mvex')!;
    expect(parseChildBoxesStrict(init1!.initSegment, mvex1.start + 8, mvex1.end)[0].type).toBe(
      'mehd'
    );

    // No donor box -> fallback path zeroes mvhd/tkhd/mdhd/elst without mutating input
    const noDonor = buildSyntheticYoutubeMp4({
      version: 1,
      mvhdDuration: 300_000,
      donorType: null,
    });
    const snap = new Uint8Array(noDonor);
    const init2 = buildIosHlsInitSegment(noDonor);
    expect(noDonor).toEqual(snap);
    expect(init2).not.toBeNull();
    expect(init2!.modified).toBe(true);
    expect(init2!.initSegment.length).toBe(noDonor.length);

    const view = new DataView(
      init2!.initSegment.buffer,
      init2!.initSegment.byteOffset,
      init2!.initSegment.byteLength
    );
    const boxes2 = parseChildBoxesStrict(init2!.initSegment, 0, init2!.initSegment.length);
    const moovChildren2 = parseChildBoxesStrict(
      init2!.initSegment,
      boxes2[1].start + 8,
      boxes2[1].end
    );
    expect(readUint64BE(view, moovChildren2[0].start + 8 + 24)).toBe(0);
    const trakChildren2 = parseChildBoxesStrict(
      init2!.initSegment,
      moovChildren2[1].start + 8,
      moovChildren2[1].end
    );
    const tkhd2 = trakChildren2.find((b) => b.type === 'tkhd')!;
    expect(readUint64BE(view, tkhd2.start + 8 + 28)).toBe(0);
    const edts2 = trakChildren2.find((b) => b.type === 'edts')!;
    const elst2 = parseChildBoxesStrict(init2!.initSegment, edts2.start + 8, edts2.end)[0];
    expect(readUint64BE(view, elst2.start + 8 + 8)).toBe(0);

    // Truncated / non-MP4 input returns null
    expect(buildIosHlsInitSegment(new Uint8Array(8))).toBeNull();
    expect(buildIosHlsInitSegment(withDonor.subarray(0, withDonor.length - 10))).toBeNull();
  });

  it('formatAppleHlsVodPlaylist produces a compliant Apple HLS v7 VOD m3u8 manifest', () => {
    const head = buildSyntheticYoutubeMp4();
    const sidx = makeSidxBox(0, 44100, 0, [
      { referencedSize: 1024, subsegmentDuration: Math.round(44100 * 9.4) },
      { referencedSize: 2048, subsegmentDuration: Math.round(44100 * 10.2) },
    ]);
    const chunk = concatBytes(head, sidx);
    const index = parseMp4HlsIndex(chunk, chunk.length + 4096)!;

    const playlist = formatAppleHlsVodPlaylist(index, 'provider=youtube&id=abc');
    const lines = playlist.trim().split('\n');

    expect(lines[0]).toBe('#EXTM3U');
    expect(lines).toContain('#EXT-X-VERSION:7');
    expect(lines).toContain('#EXT-X-TARGETDURATION:11');
    expect(lines).toContain('#EXT-X-MEDIA-SEQUENCE:0');
    expect(lines).toContain('#EXT-X-PLAYLIST-TYPE:VOD');
    expect(lines).toContain('#EXT-X-INDEPENDENT-SEGMENTS');
    expect(lines).toContain('#EXT-X-MAP:URI="init.mp4?provider=youtube&id=abc"');
    expect(lines).toContain('#EXTINF:9.400000,');
    expect(lines).toContain(
      `seg-0.m4s?provider=youtube&id=abc&s=${index.segments[0].offset}&e=${index.segments[0].endInclusive}`
    );
    expect(lines).toContain('#EXTINF:10.200000,');
    expect(lines).toContain(
      `seg-1.m4s?provider=youtube&id=abc&s=${index.segments[1].offset}&e=${index.segments[1].endInclusive}`
    );
    expect(lines[lines.length - 1]).toBe('#EXT-X-ENDLIST');
  });
});
