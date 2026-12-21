// ECHOLITH - Audius / Catalog Stream Proxy Handler (Strict ID Validation + SSRF-Safe Redirects)
import { NextRequest } from 'next/server';
import { corsJson } from '@/lib/cors';
import { isSafePublicHttpsUrl } from '@/lib/requestGuard';
import { prepareValidatedAudioProxyResponse } from './proxyResponse';

const AUDIUS_TRACK_ID_RE = /^[a-zA-Z0-9_-]{4,32}$/;
const MAX_AUDIUS_REDIRECTS = 3;

export async function handleAudiusStreamRequest(
  req: NextRequest,
  params: {
    id: string;
    corsHeaders: Record<string, string>;
    clientRange: string | null;
    isDownload: boolean;
  }
): Promise<Response> {
  const { id, corsHeaders, clientRange, isDownload } = params;

  if (!AUDIUS_TRACK_ID_RE.test(id)) {
    return corsJson({ error: 'Invalid Audius track ID' }, { status: 400 }, req);
  }

  let currentUrl = `https://discoveryprovider.audius.co/v1/tracks/${encodeURIComponent(id)}/stream?app_name=MONOLITH`;
  const fetchHeaders: HeadersInit = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    Accept: '*/*',
  };
  if (clientRange && !isDownload) {
    fetchHeaders['Range'] = clientRange;
  }

  let upstreamRes: Response | null = null;
  for (let hop = 0; hop <= MAX_AUDIUS_REDIRECTS; hop++) {
    const res = await fetch(currentUrl, {
      headers: fetchHeaders,
      redirect: 'manual',
      signal: req.signal,
    });

    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      try {
        await res.body?.cancel();
      } catch {}
      if (hop >= MAX_AUDIUS_REDIRECTS) {
        return corsJson(
          { error: 'Too many redirects from Audius stream', code: 'TOO_MANY_REDIRECTS' },
          { status: 502 },
          req
        );
      }

      let nextUrlRaw: string;
      try {
        nextUrlRaw = new URL(location, currentUrl).toString();
      } catch {
        return corsJson(
          { error: 'Invalid redirect URL from Audius', code: 'UNSAFE_REDIRECT' },
          { status: 502 },
          req
        );
      }

      const safeNext = isSafePublicHttpsUrl(nextUrlRaw);
      if (!safeNext) {
        console.warn(`[AUDIUS STREAM] Blocked unsafe redirect target for ${id}`);
        return corsJson(
          { error: 'Blocked unsafe upstream redirect', code: 'UNSAFE_REDIRECT' },
          { status: 502 },
          req
        );
      }

      currentUrl = safeNext.toString();
      continue;
    }

    upstreamRes = res;
    break;
  }

  if (!upstreamRes) {
    return corsJson(
      { error: 'Failed to resolve Audius stream', code: 'INVALID_UPSTREAM_AUDIO' },
      { status: 502 },
      req
    );
  }

  const prepared = await prepareValidatedAudioProxyResponse(
    upstreamRes,
    'audio/mpeg',
    corsHeaders,
    { signal: req.signal }
  );
  if ('response' in prepared) {
    return prepared.response;
  }

  console.warn(`[AUDIUS STREAM] Invalid upstream payload for ${id}: ${prepared.invalidReason}`);
  return corsJson(
    {
      error: 'Upstream returned non-audio or empty stream',
      detail: prepared.invalidReason,
      code: 'INVALID_UPSTREAM_AUDIO',
    },
    { status: 502 },
    req
  );
}
