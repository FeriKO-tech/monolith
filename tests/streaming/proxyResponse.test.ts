import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildBufferAudioResponse,
  clearRecentStreamFailure,
  getRecentStreamFailure,
  isAcceptedAudioContentType,
  isIosOrSafariRequest,
  looksLikeTextOrMarkupPayload,
  mergeVaryRange,
  prepareValidatedAudioProxyResponse,
  recordRecentStreamFailure,
  setKnownStreamContentLength,
  sleepAbortable,
  streamFile,
} from '@/lib/streaming/proxyResponse';

function makeMockNextRequest(
  headersMap: Record<string, string> = {},
  url = 'https://monolith-node.duckdns.org/api/music/stream'
): NextRequest {
  const headers = new Headers(headersMap);
  return {
    headers,
    url,
    signal: new AbortController().signal,
  } as unknown as NextRequest;
}

function streamFromChunks(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(c);
      }
      controller.close();
    },
  });
}

describe('streaming/proxyResponse - iOS headers, range slicing, disk streaming, and validation', () => {
  const tempFiles: string[] = [];

  afterEach(() => {
    vi.useRealTimers();
    for (const f of tempFiles.splice(0)) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {}
    }
  });

  it('sets mirrored content lengths, merges Vary headers, detects iOS/Safari UAs, and sniffs text payloads', async () => {
    const headers = new Headers({ Vary: 'Origin' });
    setKnownStreamContentLength(headers, 4096);
    expect(headers.get('Content-Length')).toBe('4096');
    expect(headers.get('X-Stream-Content-Length')).toBe('4096');
    setKnownStreamContentLength(headers, 'not-a-number');
    expect(headers.get('Content-Length')).toBe('4096');

    mergeVaryRange(headers, true);
    expect(headers.get('Vary')).toBe('Origin, Range, User-Agent');
    mergeVaryRange(headers, true);
    expect(headers.get('Vary')).toBe('Origin, Range, User-Agent');

    expect(
      isIosOrSafariRequest(
        makeMockNextRequest({ 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }),
        new URLSearchParams()
      )
    ).toBe(true);
    expect(
      isIosOrSafariRequest(
        makeMockNextRequest({ 'user-agent': 'Mozilla/5.0 (Macintosh) Version/18.0 Safari/605.1.15' }),
        new URLSearchParams()
      )
    ).toBe(true);
    expect(
      isIosOrSafariRequest(
        makeMockNextRequest({
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0 Safari/537.36',
        }),
        new URLSearchParams()
      )
    ).toBe(false);
    expect(
      isIosOrSafariRequest(makeMockNextRequest(), new URLSearchParams('compat=ios'))
    ).toBe(true);

    expect(isAcceptedAudioContentType('audio/mp4; codecs="mp4a.40.2"')).toBe(true);
    expect(isAcceptedAudioContentType('application/octet-stream')).toBe(true);
    expect(isAcceptedAudioContentType('text/html; charset=utf-8')).toBe(false);
    expect(isAcceptedAudioContentType(null)).toBe(false);

    expect(looksLikeTextOrMarkupPayload(new Uint8Array())).toBe(true);
    expect(looksLikeTextOrMarkupPayload(new TextEncoder().encode('<!DOCTYPE html><html>'))).toBe(true);
    expect(looksLikeTextOrMarkupPayload(new TextEncoder().encode('{"error":"blocked"}'))).toBe(true);
    expect(looksLikeTextOrMarkupPayload(new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]))).toBe(
      false
    );

    // sleepAbortable rejects immediately when aborted
    const ac = new AbortController();
    ac.abort(new Error('cancelled'));
    await expect(sleepAbortable(5000, ac.signal)).rejects.toThrow('cancelled');
  });

  it('builds 200, 206, and 416 responses from an audio buffer and streams files from disk', async () => {
    const payload = Buffer.from('0123456789ABCDEF');
    const cors = { 'Access-Control-Allow-Origin': '*' };

    const fullRes = buildBufferAudioResponse(payload, 'audio/mpeg', null, false, cors, 185);
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get('Content-Length')).toBe('16');
    expect(fullRes.headers.get('X-Stream-Content-Length')).toBe('16');
    expect(fullRes.headers.get('X-Track-Duration')).toBe('185');
    expect(Buffer.from(await fullRes.arrayBuffer()).toString()).toBe('0123456789ABCDEF');

    const rangeRes = buildBufferAudioResponse(payload, 'audio/mpeg', 'bytes=2-5', false, cors, 0, {
      'X-Source': 'test',
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('Content-Range')).toBe('bytes 2-5/16');
    expect(rangeRes.headers.get('X-Source')).toBe('test');
    expect(Buffer.from(await rangeRes.arrayBuffer()).toString()).toBe('2345');

    // Download mode bypasses Range
    const dlRes = buildBufferAudioResponse(payload, 'audio/mpeg', 'bytes=0-1', true, cors, 0);
    expect(dlRes.status).toBe(200);

    const oobRes = buildBufferAudioResponse(payload, 'audio/mpeg', 'bytes=999-1000', false, cors, 0);
    expect(oobRes.status).toBe(416);

    // Disk file streaming (200, 206, 416)
    const tmpPath = path.join(os.tmpdir(), `echolith-stream-test-${Date.now()}.mp3`);
    tempFiles.push(tmpPath);
    fs.writeFileSync(tmpPath, payload);

    const diskFull = await streamFile(tmpPath, makeMockNextRequest());
    expect(diskFull.status).toBe(200);
    expect(diskFull.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(Buffer.from(await diskFull.arrayBuffer()).toString()).toBe('0123456789ABCDEF');

    const diskRange = await streamFile(tmpPath, makeMockNextRequest({ range: 'bytes=4-7' }));
    expect(diskRange.status).toBe(206);
    expect(diskRange.headers.get('Content-Range')).toBe('bytes 4-7/16');
    expect(Buffer.from(await diskRange.arrayBuffer()).toString()).toBe('4567');

    const disk416 = await streamFile(tmpPath, makeMockNextRequest({ range: 'bytes=99-120' }));
    expect(disk416.status).toBe(416);
  });

  it('validates upstream proxy responses, rejects bogus payloads, and enforces strict Safari bytes=0-1 probes', async () => {
    const cors = { 'Access-Control-Allow-Origin': '*' };

    // 416 pass-through invalidReason
    const r416 = await prepareValidatedAudioProxyResponse(
      new Response(null, { status: 416, headers: { 'content-range': 'bytes */100' } }),
      'audio/mp4',
      cors
    );
    expect('invalidReason' in r416 && r416.status).toBe(416);

    // Upstream 503 rejected
    const r503 = await prepareValidatedAudioProxyResponse(
      new Response('down', { status: 503 }),
      'audio/mp4',
      cors
    );
    expect('invalidReason' in r503).toBe(true);

    // Non-audio Content-Type rejected
    const rHtmlType = await prepareValidatedAudioProxyResponse(
      new Response('<html>oops</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      'audio/mp4',
      cors
    );
    expect('invalidReason' in rHtmlType).toBe(true);

    // WebM rejected when preferMp4=true (iOS Safari)
    const rWebmIos = await prepareValidatedAudioProxyResponse(
      new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'content-type': 'audio/webm' },
      }),
      'audio/mp4',
      cors,
      { preferMp4: true }
    );
    expect('invalidReason' in rWebmIos).toBe(true);

    // HTML disguised as audio/mp4 rejected
    const rFakeAudio = await prepareValidatedAudioProxyResponse(
      new Response(streamFromChunks([new TextEncoder().encode('<!doctype html>denied')]), {
        status: 200,
        headers: { 'content-type': 'audio/mp4', 'content-length': '21' },
      }),
      'audio/mp4',
      cors
    );
    expect('invalidReason' in rFakeAudio).toBe(true);

    // Strict Safari bytes=0-1 probe returns exact 206 with 2 bytes and Content-Range
    const probeUpstream = new Response(
      streamFromChunks([new Uint8Array([0x00]), new Uint8Array([0x18, 0x66, 0x74])]),
      {
        status: 206,
        headers: {
          'content-type': 'audio/mp4',
          'content-range': 'bytes 0-3/12345',
        },
      }
    );
    const probeOut = await prepareValidatedAudioProxyResponse(probeUpstream, 'audio/mp4', cors, {
      requestedRange: 'bytes=0-1',
      preferMp4: true,
    });
    expect('response' in probeOut).toBe(true);
    if ('response' in probeOut) {
      expect(probeOut.response.status).toBe(206);
      expect(probeOut.response.headers.get('Content-Length')).toBe('2');
      expect(probeOut.response.headers.get('Content-Range')).toBe('bytes 0-1/12345');
      expect(Array.from(new Uint8Array(await probeOut.response.arrayBuffer()))).toEqual([0x00, 0x18]);
    }

    // Valid streaming 206 response preserves binary chunks and headers
    const validUpstream = new Response(
      streamFromChunks([new Uint8Array([0xaa, 0xbb]), new Uint8Array([0xcc, 0xdd])]),
      {
        status: 206,
        headers: {
          'content-type': 'audio/mpeg',
          'content-range': 'bytes 10-13/100',
          'content-length': '4',
        },
      }
    );
    const validOut = await prepareValidatedAudioProxyResponse(validUpstream, 'audio/mpeg', cors, {
      requestedRange: 'bytes=10-13',
    });
    expect('response' in validOut).toBe(true);
    if ('response' in validOut) {
      expect(validOut.response.status).toBe(206);
      expect(validOut.response.headers.get('X-Stream-Content-Length')).toBe('4');
      expect(Array.from(new Uint8Array(await validOut.response.arrayBuffer()))).toEqual([
        0xaa, 0xbb, 0xcc, 0xdd,
      ]);
    }
  });

  it('tracks recent per-client stream failures with TTL expiration and explicit clearing', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T00:00:00Z'));

    const req = makeMockNextRequest({ 'x-forwarded-for': '203.0.113.10' });
    recordRecentStreamFailure(req, 'youtube', 'vid123', 429, '30');
    expect(getRecentStreamFailure(req, 'youtube', 'vid123')).toMatchObject({
      status: 429,
      retryAfter: '30',
    });

    clearRecentStreamFailure(req, 'youtube', 'vid123');
    expect(getRecentStreamFailure(req, 'youtube', 'vid123')).toBeNull();

    recordRecentStreamFailure(req, 'youtube', 'vid456', 503);
    vi.advanceTimersByTime(16_000);
    expect(getRecentStreamFailure(req, 'youtube', 'vid456')).toBeNull();
  });
});
