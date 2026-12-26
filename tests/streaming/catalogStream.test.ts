import type { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleAudiusStreamRequest } from '@/lib/streaming/catalogStream';

function makeReq(): NextRequest {
  return {
    headers: new Headers(),
    url: 'https://monolith-node.duckdns.org/api/music/stream?provider=audius',
    signal: new AbortController().signal,
  } as unknown as NextRequest;
}

describe('streaming/catalogStream - Audius ID validation and SSRF-safe redirects', () => {
  const fetchMock = vi.fn();
  const cors = { 'Access-Control-Allow-Origin': '*' };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects malformed Audius track IDs with 400 and blocks SSRF redirects to private hosts', async () => {
    const badIdRes = await handleAudiusStreamRequest(makeReq(), {
      id: '../etc/passwd',
      corsHeaders: cors,
      clientRange: null,
      isDownload: false,
    });
    expect(badIdRes.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();

    // Redirect to internal loopback IP must be blocked with 502 UNSAFE_REDIRECT
    fetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'http://127.0.0.1:8080/secret' },
      })
    );
    const ssrfRes = await handleAudiusStreamRequest(makeReq(), {
      id: 'track_1234',
      corsHeaders: cors,
      clientRange: 'bytes=0-100',
      isDownload: false,
    });
    expect(ssrfRes.status).toBe(502);
    const ssrfBody = (await ssrfRes.json()) as { code?: string };
    expect(ssrfBody.code).toBe('UNSAFE_REDIRECT');
  });

  it('enforces max redirect hops and streams valid public HTTPS redirected audio cleanly', async () => {
    // 4 redirects exceed MAX_AUDIUS_REDIRECTS (3)
    for (let i = 0; i < 4; i++) {
      fetchMock.mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: `https://node${i}.audius.co/stream.mp3` },
        })
      );
    }
    const loopRes = await handleAudiusStreamRequest(makeReq(), {
      id: 'loop_track_1',
      corsHeaders: cors,
      clientRange: null,
      isDownload: false,
    });
    expect(loopRes.status).toBe(502);
    expect(((await loopRes.json()) as { code?: string }).code).toBe('TOO_MANY_REDIRECTS');

    // Valid single redirect -> returns validated 200 audio stream
    fetchMock
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://creatornode.audius.co/audio/track_ok.mp3' },
        })
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x64]), {
          status: 200,
          headers: { 'content-type': 'audio/mpeg', 'content-length': '4' },
        })
      );

    const okRes = await handleAudiusStreamRequest(makeReq(), {
      id: 'valid_track_1',
      corsHeaders: cors,
      clientRange: 'bytes=0-3',
      isDownload: false,
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(Array.from(new Uint8Array(await okRes.arrayBuffer()))).toEqual([0xff, 0xfb, 0x90, 0x64]);
  });
});
