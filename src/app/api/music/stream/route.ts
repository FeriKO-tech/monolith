// ECHOLITH - Unified Audio Stream API Controller (CORS, Rate-Limit, Provider Routing & Error Handling)
import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse, enforceCors, getCorsHeaders } from '@/lib/cors';
import { guardApiRequest, peekRateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { isYtDlpAbortError, isYtDlpBusyError } from '@/lib/ytdlp';
import {
  getMirrorVideoId,
  isValidYtVideoId,
  isYtVideoLive,
  isYtVideoUnavailable,
  recordStreamError,
} from '@/lib/yt-stream-resolver';
import { isValidSoundCloudTrackId } from '@/lib/soundcloud';
import {
  clearRecentStreamFailure,
  getRecentStreamFailure,
  recordRecentStreamFailure,
} from '@/lib/streaming/proxyResponse';
import { handleAudiusStreamRequest } from '@/lib/streaming/catalogStream';
import {
  getCachedYoutubeToScFallback,
  handleSoundCloudStreamRequest,
} from '@/lib/streaming/soundcloudStream';
import { isVideoUnavailableErr } from '@/lib/streaming/youtubeDiskCache';
import { handleYoutubeStreamRequest } from '@/lib/streaming/youtubeStream';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * Lightweight non-blocking HEAD status probe so clients can distinguish HTTP 429 / 503 / 410
 * from audio decoder errors without triggering upstream YouTube resolution or yt-dlp.
 */
export async function HEAD(req: NextRequest) {
  const corsError = enforceCors(req);
  if (corsError) return corsError;

  const corsHeaders = getCorsHeaders(req);
  const rateLimited = peekRateLimit(req, 'stream', RATE_LIMITS.stream);
  if (rateLimited) {
    const headers = new Headers(corsHeaders);
    const retryAfter = rateLimited.headers.get('Retry-After');
    if (retryAfter) headers.set('Retry-After', retryAfter);
    headers.set('Cache-Control', 'no-store');
    return new Response(null, { status: 429, headers });
  }

  const { searchParams } = new URL(req.url);
  const provider = searchParams.get('provider')?.toLowerCase() || '';
  const id = searchParams.get('id') || '';
  if (!provider || !id) {
    return new Response(null, {
      status: 400,
      headers: { ...corsHeaders, 'Cache-Control': 'no-store' },
    });
  }

  const recentFailure = getRecentStreamFailure(req, provider, id);
  if (recentFailure) {
    const headers = new Headers(corsHeaders);
    if (recentFailure.retryAfter) headers.set('Retry-After', recentFailure.retryAfter);
    headers.set('Cache-Control', 'no-store');
    return new Response(null, { status: recentFailure.status, headers });
  }

  if (provider === 'soundcloud') {
    if (!isValidSoundCloudTrackId(id)) {
      return new Response(null, {
        status: 400,
        headers: { ...corsHeaders, 'Cache-Control': 'no-store' },
      });
    }
    return new Response(null, {
      status: 200,
      headers: { ...corsHeaders, 'Cache-Control': 'no-store' },
    });
  }

  if (provider === 'youtube') {
    if (!isValidYtVideoId(id)) {
      return new Response(null, {
        status: 400,
        headers: { ...corsHeaders, 'Cache-Control': 'no-store' },
      });
    }
    if (getCachedYoutubeToScFallback(id)) {
      return new Response(null, {
        status: 200,
        headers: { ...corsHeaders, 'Cache-Control': 'no-store' },
      });
    }
    const effectiveId = getMirrorVideoId(id) || id;
    if (isYtVideoUnavailable(id) || isYtVideoUnavailable(effectiveId)) {
      return new Response(null, {
        status: 410,
        headers: { ...corsHeaders, 'Cache-Control': 'no-store' },
      });
    }
    if (isYtVideoLive(id) || isYtVideoLive(effectiveId)) {
      return new Response(null, {
        status: 422,
        headers: { ...corsHeaders, 'Cache-Control': 'no-store' },
      });
    }
  }

  return new Response(null, {
    status: 200,
    headers: { ...corsHeaders, 'Cache-Control': 'no-store' },
  });
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'stream', RATE_LIMITS.stream);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const provider = searchParams.get('provider')?.toLowerCase();
  const id = searchParams.get('id');
  const isDownload = searchParams.get('download') === '1';
  const quality = searchParams.get('quality') === 'low' ? 'low' : 'high';
  const title = searchParams.get('title')?.trim().slice(0, 120) || undefined;
  const artist = searchParams.get('artist')?.trim().slice(0, 120) || undefined;

  if (!provider || !id) {
    return corsJson({ error: 'Missing provider or id' }, { status: 400 }, req);
  }

  clearRecentStreamFailure(req, provider, id);

  const corsHeaders = getCorsHeaders(req);
  const clientRange = req.headers.get('range');

  try {
    if (provider === 'audius') {
      return await handleAudiusStreamRequest(req, {
        id,
        corsHeaders,
        clientRange,
        isDownload,
      });
    }

    if (provider === 'soundcloud') {
      return await handleSoundCloudStreamRequest(req, {
        id,
        searchParams,
        corsHeaders,
        clientRange,
        isDownload,
      });
    }

    if (provider === 'youtube') {
      return await handleYoutubeStreamRequest(req, {
        id,
        searchParams,
        corsHeaders,
        clientRange,
        isDownload,
        quality,
        title,
        artist,
      });
    }

    return corsJson({ error: `Unsupported provider: ${provider}` }, { status: 400 }, req);
  } catch (err: unknown) {
    if (isVideoUnavailableErr(err)) {
      recordRecentStreamFailure(req, provider, id, 410);
      return corsJson(
        { error: 'Track unavailable on YouTube', code: 'VIDEO_UNAVAILABLE' },
        { status: 410 },
        req
      );
    }
    if (isYtDlpBusyError(err)) {
      recordRecentStreamFailure(req, provider, id, 503, '5');
      return corsJson(
        { error: 'Server busy: yt-dlp worker queue is full. Retry shortly.' },
        { status: 503, headers: { 'Retry-After': '5' } },
        req
      );
    }
    if (req.signal?.aborted || isYtDlpAbortError(err)) {
      return new Response(null, { status: 499, headers: corsHeaders });
    }
    const errMsg = err instanceof Error ? err.message : undefined;
    recordStreamError(errMsg || 'Internal stream proxy error');
    recordRecentStreamFailure(req, provider, id, 503, '3');
    console.error('[STREAM ERROR] Internal proxy error:', errMsg || err);
    return corsJson(
      { error: 'Audio stream unavailable from YouTube upstream' },
      { status: 503, headers: { 'Retry-After': '3' } },
      req
    );
  }
}
