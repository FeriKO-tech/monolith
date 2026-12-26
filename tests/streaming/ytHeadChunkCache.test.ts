import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedYtStream } from '@/lib/yt-stream-resolver';

const ytFetchMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/ytProxy', () => ({
  ytFetch: ytFetchMock,
}));

import {
  getCachedYtHeadChunk,
  getCachedYtHlsMeta,
  invalidateYtHeadChunk,
  readYtHeadRangeIfWarming,
  warmYtHeadChunk,
  warmYtHeadChunkEarlyHeader,
} from '@/lib/ytHeadChunkCache';

function makeStream(id: string, overrides: Partial<ResolvedYtStream> = {}): ResolvedYtStream {
  const now = Date.now();
  return {
    url: `https://rr1---sn.googlevideo.com/videoplayback?id=${id}&itag=140&clen=1024`,
    ext: 'm4a',
    mimeType: 'audio/mp4',
    headers: {},
    source: 'innertube',
    expiresAt: now + 60_000,
    resolvedAt: now,
    ...overrides,
  };
}

function makeBinaryAudio(len: number, fillByte = 0x55): Uint8Array {
  const buf = new Uint8Array(len);
  buf.fill(fillByte);
  // Avoid looking like text/HTML
  buf[0] = 0x00;
  buf[1] = 0x01;
  buf[2] = 0x02;
  buf[3] = 0x03;
  return buf;
}

function makeRangeResponse(
  bytes: Uint8Array,
  totalSize = bytes.byteLength,
  contentType = 'audio/mpeg'
): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.subarray(0, Math.min(64, bytes.byteLength)));
      if (bytes.byteLength > 64) {
        controller.enqueue(bytes.subarray(64));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 206,
    headers: {
      'content-type': contentType,
      'content-range': `bytes 0-${bytes.byteLength - 1}/${totalSize}`,
    },
  });
}

describe('ytHeadChunkCache - singleflight warm, LRU eviction, HE-AAC guard, and range waiters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const g = globalThis as typeof globalThis & { __monolithYtHeadStore?: unknown };
    delete g.__monolithYtHeadStore;
  });

  afterEach(() => {
    vi.useRealTimers();
    const g = globalThis as typeof globalThis & { __monolithYtHeadStore?: unknown };
    delete g.__monolithYtHeadStore;
  });

  it('coalesces concurrent warmYtHeadChunk callers via singleflight, caches result, and supports invalidation', async () => {
    const audio = makeBinaryAudio(1024, 0x42);
    ytFetchMock.mockImplementationOnce(async () => makeRangeResponse(audio, 1024, 'audio/mpeg'));

    const stream = makeStream('vidA', {
      url: 'https://rr1---sn.googlevideo.com/videoplayback?itag=251&clen=1024',
      mimeType: 'audio/webm',
    });

    const [a, b] = await Promise.all([
      warmYtHeadChunk('vidA', stream, false),
      warmYtHeadChunk('vidA', stream, false),
    ]);

    expect(ytFetchMock).toHaveBeenCalledTimes(1);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a?.data.byteLength).toBe(1024);
    expect(getCachedYtHeadChunk('vidA', stream, false)?.totalSize).toBe(1024);

    // Slice reads straight from RAM cache without another fetch
    const slice = await readYtHeadRangeIfWarming('vidA', stream, false, 10, 19);
    expect(slice?.data.byteLength).toBe(10);
    expect(slice?.data[0]).toBe(0x42);

    invalidateYtHeadChunk('vidA');
    expect(getCachedYtHeadChunk('vidA', stream, false)).toBeNull();
  });

  it('enforces the 6-entry strict RAM LRU cap and 120s TTL expiration', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T00:00:00Z'));

    for (let i = 1; i <= 7; i++) {
      const audio = makeBinaryAudio(1024, i);
      ytFetchMock.mockResolvedValueOnce(makeRangeResponse(audio, 1024, 'audio/mpeg'));
      const stream = makeStream(`v${i}`, {
        url: `https://rr1---sn.googlevideo.com/videoplayback?itag=140&clen=1024&k=${i}`,
      });
      await warmYtHeadChunk(`v${i}`, stream, false);
    }

    // Oldest entry v1 was evicted when v7 was inserted (strict 6-entry cap)
    expect(
      getCachedYtHeadChunk('v1', makeStream('v1', { url: 'https://rr1/vp?itag=140&clen=1024' }), false)
    ).toBeNull();
    expect(
      getCachedYtHeadChunk('v7', makeStream('v7', { url: 'https://rr1/vp?itag=140&clen=1024' }), false)
    ).not.toBeNull();

    // After TTL (120s), v7 expires cleanly
    vi.advanceTimersByTime(121_000);
    expect(
      getCachedYtHeadChunk('v7', makeStream('v7', { url: 'https://rr1/vp?itag=140&clen=1024' }), false)
    ).toBeNull();
  });

  it('blocks HE-AAC on iOS preferMp4 mode and rejects HTML, 403, or mismatched Content-Range upstreams', async () => {
    const heAacStream = makeStream('heaac1', {
      url: 'https://rr1/videoplayback?itag=139&clen=1024',
      mimeType: 'audio/mp4; codecs="mp4a.40.5"',
    });
    expect(getCachedYtHeadChunk('heaac1', heAacStream, true)).toBeNull();
    expect(getCachedYtHlsMeta('heaac1', heAacStream)).toBeNull();

    // Upstream 403 returns null
    ytFetchMock.mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
    expect(await warmYtHeadChunk('bad403', makeStream('bad403'), false)).toBeNull();

    // Upstream text/html returns null
    ytFetchMock.mockResolvedValueOnce(
      new Response('<html>blocked</html>', {
        status: 206,
        headers: {
          'content-type': 'text/html',
          'content-range': 'bytes 0-19/1024',
        },
      })
    );
    expect(await warmYtHeadChunk('badHtml', makeStream('badHtml'), false)).toBeNull();

    // HTML disguised as audio/mpeg returns null
    ytFetchMock.mockResolvedValueOnce(
      makeRangeResponse(new TextEncoder().encode('<!DOCTYPE html><html>error</html>'), 1024, 'audio/mpeg')
    );
    expect(await warmYtHeadChunk('disguisedHtml', makeStream('disguisedHtml'), false)).toBeNull();

    // Mismatched totalSize vs URL clen returns null
    ytFetchMock.mockResolvedValueOnce(
      makeRangeResponse(makeBinaryAudio(512), 2048, 'audio/mpeg')
    );
    expect(await warmYtHeadChunk('mismatchClen', makeStream('mismatchClen'), false)).toBeNull();
  });

  it('wakes up early-header and progressive byte-range waiters before the full head drains', async () => {
    const ctrlBox: { current: ReadableStreamDefaultController<Uint8Array> | null } = {
      current: null,
    };
    const controlledStream = new ReadableStream<Uint8Array>({
      start(controller) {
        ctrlBox.current = controller;
      },
    });
    ytFetchMock.mockResolvedValueOnce(
      new Response(controlledStream, {
        status: 206,
        headers: {
          'content-type': 'audio/mpeg',
          'content-range': 'bytes 0-1023/1024',
        },
      })
    );

    const stream = makeStream('prog1', {
      url: 'https://rr1/videoplayback?itag=251&clen=1024',
      mimeType: 'audio/mpeg',
    });

    const earlyPromise = warmYtHeadChunkEarlyHeader('prog1', stream, false);
    const rangePromise = readYtHeadRangeIfWarming('prog1', stream, false, 0, 15);

    // Push first 64 bytes -> both earlyHeader and bytes 0..15 resolve immediately
    await Promise.resolve();
    ctrlBox.current?.enqueue(makeBinaryAudio(64, 0x77));

    const [early, range] = await Promise.all([earlyPromise, rangePromise]);
    expect(early?.totalSize).toBe(1024);
    expect(range?.data.byteLength).toBe(16);
    expect(range?.data[4]).toBe(0x77);

    // Finish draining remaining bytes
    ctrlBox.current?.enqueue(makeBinaryAudio(960, 0x88));
    ctrlBox.current?.close();

    const full = await warmYtHeadChunk('prog1', stream, false);
    expect(full?.data.byteLength).toBe(1024);

    // Aborted caller signal returns null immediately
    const ac = new AbortController();
    ac.abort();
    expect(await readYtHeadRangeIfWarming('prog1', stream, false, 0, 10, ac.signal)).toBeNull();
  });
});
