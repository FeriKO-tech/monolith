import { describe, expect, it } from 'vitest';
import {
  clampUpstreamRangeHeader,
  isTwoByteRangeProbe,
  isZeroStartByteRange,
  MAX_UPSTREAM_RANGE_CHUNK_BYTES,
  parseClosedByteRange,
  parseContentRangeHeader,
  parseContinuousRangeRequest,
  parseSingleByteRange,
} from '@/lib/streaming/rangeUtils';

describe('streaming/rangeUtils', () => {
  it('clamps open-ended and oversized Range headers to 512 KB windows while keeping short ranges exact', () => {
    expect(clampUpstreamRangeHeader(null)).toBeNull();
    expect(clampUpstreamRangeHeader('   ')).toBeNull();

    // Open-ended ranges clamp to 512 KB
    expect(clampUpstreamRangeHeader('bytes=0-')).toBe(
      `bytes=0-${MAX_UPSTREAM_RANGE_CHUNK_BYTES - 1}`
    );
    expect(clampUpstreamRangeHeader('bytes=147456-')).toBe(
      `bytes=147456-${147456 + MAX_UPSTREAM_RANGE_CHUNK_BYTES - 1}`
    );

    // Oversized closed range (e.g. iOS AVFoundation) clamps to 512 KB
    expect(clampUpstreamRangeHeader('bytes=147456-3951233')).toBe(
      `bytes=147456-${147456 + MAX_UPSTREAM_RANGE_CHUNK_BYTES - 1}`
    );

    // Short / boundary closed ranges stay untouched
    expect(clampUpstreamRangeHeader('bytes=0-1')).toBe('bytes=0-1');
    expect(clampUpstreamRangeHeader('bytes=0-65535')).toBe('bytes=0-65535');
    expect(clampUpstreamRangeHeader(`bytes=0-${MAX_UPSTREAM_RANGE_CHUNK_BYTES - 1}`)).toBe(
      `bytes=0-${MAX_UPSTREAM_RANGE_CHUNK_BYTES - 1}`
    );

    // Custom chunk size override
    expect(clampUpstreamRangeHeader('bytes=100-500', 128)).toBe('bytes=100-227');

    // Invalid / reversed / suffix / multi-range headers pass through trimmed without crashing
    expect(clampUpstreamRangeHeader('bytes=500-100')).toBe('bytes=500-100');
    expect(clampUpstreamRangeHeader('bytes=-500')).toBe('bytes=-500');
    expect(clampUpstreamRangeHeader('bytes=0-10\r\n')).toBe('bytes=0-10');
    expect(clampUpstreamRangeHeader('items=0-5')).toBe('items=0-5');
  });

  it('parses valid Content-Range headers and rejects malformed or out-of-bounds values', () => {
    expect(parseContentRangeHeader('bytes 0-524287/3951234')).toEqual({
      start: 0,
      end: 524287,
      total: 3951234,
    });
    expect(parseContentRangeHeader('BYTES 99-99/100')).toEqual({
      start: 99,
      end: 99,
      total: 100,
    });

    expect(parseContentRangeHeader(null)).toBeNull();
    expect(parseContentRangeHeader('')).toBeNull();
    expect(parseContentRangeHeader('bytes */1000')).toBeNull();
    expect(parseContentRangeHeader('bytes 0-1000/1000')).toBeNull(); // end >= total
    expect(parseContentRangeHeader('bytes 500-100/1000')).toBeNull(); // end < start
    expect(parseContentRangeHeader('bytes 0-0/0')).toBeNull(); // total <= 0
    expect(parseContentRangeHeader('bytes 0-10/*')).toBeNull();
  });

  it('parses closed, open-ended, and suffix single byte ranges for local/disk files', () => {
    // Normal closed range
    expect(parseSingleByteRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    // End past EOF clamps to fileSize - 1
    expect(parseSingleByteRange('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999 });
    // Open-ended range
    expect(parseSingleByteRange('bytes=250-', 1000)).toEqual({ start: 250, end: 999 });
    // Suffix ranges
    expect(parseSingleByteRange('bytes=-200', 1000)).toEqual({ start: 800, end: 999 });
    expect(parseSingleByteRange('bytes=-5000', 1000)).toEqual({ start: 0, end: 999 });

    // Invalid ranges -> null (triggers 416)
    expect(parseSingleByteRange('bytes=0-10', 0)).toBeNull();
    expect(parseSingleByteRange('bytes=-', 1000)).toBeNull();
    expect(parseSingleByteRange('bytes=-0', 1000)).toBeNull();
    expect(parseSingleByteRange('bytes=1000-1200', 1000)).toBeNull();
    expect(parseSingleByteRange('bytes=500-100', 1000)).toBeNull();
    expect(parseSingleByteRange('bytes=0-10, 20-30', 1000)).toBeNull();
    expect(parseSingleByteRange('invalid', 1000)).toBeNull();
  });

  it('detects closed byte ranges, Safari 2-byte probes, zero-start ranges, and continuous ranges', () => {
    expect(parseClosedByteRange('bytes=0-524287')).toEqual({ start: 0, end: 524287 });
    expect(parseClosedByteRange('bytes=500-100')).toBeNull();
    expect(parseClosedByteRange('bytes=0-')).toBeNull();
    expect(parseClosedByteRange(null)).toBeNull();

    expect(isTwoByteRangeProbe('bytes=0-1')).toBe(true);
    expect(isTwoByteRangeProbe(' BYTES = 0 - 1 ')).toBe(true);
    expect(isTwoByteRangeProbe('bytes=0-2')).toBe(false);
    expect(isTwoByteRangeProbe(null)).toBe(false);

    expect(isZeroStartByteRange('bytes=0-')).toBe(true);
    expect(isZeroStartByteRange('bytes=0-65535')).toBe(true);
    expect(isZeroStartByteRange('bytes=10-20')).toBe(false);

    expect(parseContinuousRangeRequest('bytes=0-', MAX_UPSTREAM_RANGE_CHUNK_BYTES)).toEqual({
      start: 0,
      requestedEnd: null,
    });
    expect(
      parseContinuousRangeRequest('bytes=0-1000000', MAX_UPSTREAM_RANGE_CHUNK_BYTES)
    ).toEqual({
      start: 0,
      requestedEnd: 1000000,
    });
    expect(parseContinuousRangeRequest('bytes=0-1', MAX_UPSTREAM_RANGE_CHUNK_BYTES)).toBeNull();
  });
});
