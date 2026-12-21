import { describe, expect, it } from 'vitest';
import { convertMonoPcm16WavToFlac, parseMonoPcm16Wav } from '@/lib/wavToFlac';

function buildPcm16Wav(sampleRate: number, channels: number, sampleCount: number): Buffer {
  const bytesPerSample = 2;
  const dataSize = sampleCount * channels * bytesPerSample;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16); // PCM fmt chunk size
  buf.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * bytesPerSample, 28);
  buf.writeUInt16LE(channels * bytesPerSample, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < sampleCount * channels; i++) {
    const val = Math.round(Math.sin(i * 0.1) * 12000);
    buf.writeInt16LE(val, 44 + i * 2);
  }
  return buf;
}

describe('wavToFlac', () => {
  it('encodes 16 kHz mono PCM16 WAV into a valid RFC 9639 FLAC stream and clamps maxSeconds', () => {
    const wav = buildPcm16Wav(16_000, 1, 32_000); // 2 seconds
    const result = convertMonoPcm16WavToFlac(wav, 1);

    expect(result).not.toBeNull();
    expect(result!.sampleRate).toBe(16_000);
    expect(result!.flac.toString('ascii', 0, 4)).toBe('fLaC');
    // STREAMINFO last-block flag (0x80) and block length (34 = 0x22)
    expect(result!.flac[4]).toBe(0x80);
    expect(result!.flac[7]).toBe(0x22);
    // Clamped to 1 second = 16,000 samples in STREAMINFO bytes 22..25
    expect(result!.flac.readUInt32BE(22)).toBe(16_000);
  });

  it('rejects stereo WAV, out-of-range sample rates, and non-WAV buffers', () => {
    expect(parseMonoPcm16Wav(buildPcm16Wav(16_000, 2, 1000))).toBeNull();
    expect(parseMonoPcm16Wav(buildPcm16Wav(4_000, 1, 1000))).toBeNull();
    expect(convertMonoPcm16WavToFlac(Buffer.from('not a wav file'))).toBeNull();
  });
});
