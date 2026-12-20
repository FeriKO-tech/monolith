// ECHOLITH - Pure Zero-Dependency PCM WAV -> RFC 9639 Verbatim FLAC Encoder
// Converts 16-bit mono PCM WAV (e.g. 16 kHz voice clip from VoiceSearchModal) to a
// spec-compliant FLAC stream in ~1 ms inside Node.js, eliminating 15-20s ffmpeg spawns
// on 1/8 OCPU Oracle VPS.

import crypto from 'node:crypto';

export interface ParsedMonoPcm16Wav {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  pcmData: Buffer;
}

const FLAC_BLOCK_SIZE = 4096;

// Precomputed CRC-8 table (polynomial x^8 + x^2 + x^1 + 1 = 0x07)
const CRC8_TABLE = (() => {
  const table = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
    table[i] = crc;
  }
  return table;
})();

// Precomputed CRC-16 table (polynomial x^16 + x^15 + x^2 + 1 = 0x8005)
const CRC16_TABLE = (() => {
  const table = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x8005) & 0xffff : (crc << 1) & 0xffff;
    }
    table[i] = crc;
  }
  return table;
})();

function computeCrc8(buf: Buffer, start: number, end: number): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc = CRC8_TABLE[crc ^ buf[i]];
  }
  return crc;
}

function computeCrc16(buf: Buffer, start: number, end: number): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc = ((crc << 8) ^ CRC16_TABLE[((crc >>> 8) ^ buf[i]) & 0xff]) & 0xffff;
  }
  return crc;
}

/**
 * Encodes an unsigned integer into FLAC's UTF-8-like variable-length frame number format.
 */
function encodeFlacUtf8Number(value: number): number[] {
  if (value < 0x80) {
    return [value];
  }
  if (value < 0x800) {
    return [0xc0 | (value >>> 6), 0x80 | (value & 0x3f)];
  }
  if (value < 0x10000) {
    return [
      0xe0 | (value >>> 12),
      0x80 | ((value >>> 6) & 0x3f),
      0x80 | (value & 0x3f),
    ];
  }
  return [
    0xf0 | (value >>> 18),
    0x80 | ((value >>> 12) & 0x3f),
    0x80 | ((value >>> 6) & 0x3f),
    0x80 | (value & 0x3f),
  ];
}

/**
 * Parses a standard uncompressed RIFF/WAVE PCM file (16-bit mono, sample rate 8k-48k).
 * Returns null if the buffer is not a compatible uncompressed 16-bit mono PCM WAV.
 */
export function parseMonoPcm16Wav(wavBuf: Buffer): ParsedMonoPcm16Wav | null {
  if (!wavBuf || wavBuf.length < 44) return null;
  if (wavBuf.toString('ascii', 0, 4) !== 'RIFF') return null;
  if (wavBuf.toString('ascii', 8, 12) !== 'WAVE') return null;

  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let pcmData: Buffer | null = null;

  while (offset + 8 <= wavBuf.length) {
    const chunkId = wavBuf.toString('ascii', offset, offset + 4);
    const chunkSize = wavBuf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(wavBuf.length, dataStart + chunkSize);

    if (chunkId === 'fmt ' && chunkSize >= 16 && dataStart + 16 <= wavBuf.length) {
      audioFormat = wavBuf.readUInt16LE(dataStart);
      channels = wavBuf.readUInt16LE(dataStart + 2);
      sampleRate = wavBuf.readUInt32LE(dataStart + 4);
      bitsPerSample = wavBuf.readUInt16LE(dataStart + 14);
    } else if (chunkId === 'data') {
      pcmData = wavBuf.subarray(dataStart, dataEnd);
    }

    // RIFF chunks are word-aligned (padded to even byte boundary)
    offset = dataStart + chunkSize + (chunkSize % 2);
    if (offset <= dataStart) break;
  }

  if (
    audioFormat !== 1 ||
    channels !== 1 ||
    bitsPerSample !== 16 ||
    sampleRate < 8_000 ||
    sampleRate > 48_000 ||
    !pcmData ||
    pcmData.length < 2
  ) {
    return null;
  }

  // Ensure even byte length (whole 16-bit samples)
  const evenLen = pcmData.length - (pcmData.length % 2);
  return {
    sampleRate,
    channels,
    bitsPerSample,
    pcmData: pcmData.subarray(0, evenLen),
  };
}

/**
 * Encodes 16-bit signed little-endian mono PCM into a spec-compliant RFC 9639
 * Verbatim FLAC buffer (zero external binaries, ~1 ms for 7s @ 16 kHz).
 */
export function encodeMonoPcm16ToFlac(
  pcmLe16: Buffer,
  sampleRate: number,
  maxSeconds = 10
): Buffer {
  const maxSamples = Math.max(1, Math.floor(sampleRate * maxSeconds));
  const totalSamples = Math.min(Math.floor(pcmLe16.length / 2), maxSamples);
  const clampedPcm = pcmLe16.subarray(0, totalSamples * 2);

  // STREAMINFO MD5 is computed over unencoded little-endian interleaved PCM samples
  const md5 = crypto.createHash('md5').update(clampedPcm).digest();

  const streamInfo = Buffer.alloc(42);
  // Magic "fLaC"
  streamInfo.write('fLaC', 0, 4, 'ascii');
  // Metadata block header: last-block=1 (0x80), block-type=0 (STREAMINFO), length=34
  streamInfo[4] = 0x80;
  streamInfo[5] = 0x00;
  streamInfo[6] = 0x00;
  streamInfo[7] = 0x22;

  // STREAMINFO payload (34 bytes starting at offset 8)
  const minBlock = Math.min(FLAC_BLOCK_SIZE, totalSamples);
  const maxBlock = Math.min(FLAC_BLOCK_SIZE, totalSamples);
  streamInfo.writeUInt16BE(minBlock, 8);
  streamInfo.writeUInt16BE(maxBlock, 10);
  // min/max frame size = 0 (unknown) -> bytes 12..17 already zeroed

  // Pack: sampleRate (20 bits) | (channels-1) (3 bits = 0) | (bps-1) (5 bits = 15) | totalSamples (36 bits)
  const sr20 = sampleRate & 0xfffff;
  const chMinus1 = 0; // mono
  const bpsMinus1 = 15; // 16-bit
  const totalHi4 = Math.floor(totalSamples / 0x100000000) & 0x0f;
  const totalLo32 = totalSamples >>> 0;

  streamInfo[18] = (sr20 >>> 12) & 0xff;
  streamInfo[19] = (sr20 >>> 4) & 0xff;
  streamInfo[20] = ((sr20 & 0x0f) << 4) | ((chMinus1 & 0x07) << 1) | ((bpsMinus1 >>> 4) & 0x01);
  streamInfo[21] = ((bpsMinus1 & 0x0f) << 4) | totalHi4;
  streamInfo.writeUInt32BE(totalLo32, 22);
  md5.copy(streamInfo, 26);

  const chunks: Buffer[] = [streamInfo];
  let sampleOffset = 0;
  let frameIndex = 0;

  while (sampleOffset < totalSamples) {
    const blockSamples = Math.min(FLAC_BLOCK_SIZE, totalSamples - sampleOffset);
    const utf8FrameNum = encodeFlacUtf8Number(frameIndex);
    const useExact4096Code = blockSamples === 4096;
    const blockSizeCode = useExact4096Code ? 0x0c : 0x07; // 0x0c = 4096, 0x07 = 16-bit (blocksize-1)

    const headerLen = 4 + utf8FrameNum.length + (useExact4096Code ? 0 : 2) + 1; // +1 for CRC-8
    const frameLen = headerLen + 1 + blockSamples * 2 + 2; // +1 subframe hdr, +2 CRC-16
    const frame = Buffer.allocUnsafe(frameLen);

    let pos = 0;
    // Sync code 0xFFF8 (fixed-blocksize strategy = 0)
    frame[pos++] = 0xff;
    frame[pos++] = 0xf8;
    // Block size code (4 bits) | Sample rate code 0x0 = get from STREAMINFO (4 bits)
    frame[pos++] = (blockSizeCode << 4) | 0x00;
    // Channel assignment 0x0 = mono (4 bits) | Sample size 0x4 = 16-bit (3 bits) | Reserved 0 (1 bit)
    frame[pos++] = (0x00 << 4) | (0x04 << 1) | 0x00;

    for (const b of utf8FrameNum) {
      frame[pos++] = b;
    }

    if (!useExact4096Code) {
      frame.writeUInt16BE(blockSamples - 1, pos);
      pos += 2;
    }

    frame[pos] = computeCrc8(frame, 0, pos);
    pos += 1;

    // Subframe header: 0 (pad) + 000001 (SUBFRAME_VERBATIM) + 0 (no wasted bits) = 0x02
    frame[pos++] = 0x02;

    // Verbatim 16-bit signed big-endian samples (byte-swap from WAV little-endian)
    let srcByte = sampleOffset * 2;
    for (let i = 0; i < blockSamples; i++) {
      frame[pos++] = clampedPcm[srcByte + 1];
      frame[pos++] = clampedPcm[srcByte];
      srcByte += 2;
    }

    const crc16 = computeCrc16(frame, 0, pos);
    frame.writeUInt16BE(crc16, pos);

    chunks.push(frame);
    sampleOffset += blockSamples;
    frameIndex += 1;
  }

  return Buffer.concat(chunks);
}

/**
 * Fast-path converter: if input buffer is a 16-bit mono PCM WAV, encodes directly to FLAC
 * in ~1 ms without invoking ffmpeg. Otherwise returns null.
 */
export function convertMonoPcm16WavToFlac(
  wavBuf: Buffer,
  maxSeconds = 10
): { flac: Buffer; sampleRate: number } | null {
  const parsed = parseMonoPcm16Wav(wavBuf);
  if (!parsed) return null;
  return {
    flac: encodeMonoPcm16ToFlac(parsed.pcmData, parsed.sampleRate, maxSeconds),
    sampleRate: parsed.sampleRate,
  };
}
