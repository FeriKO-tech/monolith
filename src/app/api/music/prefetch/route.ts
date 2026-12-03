import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse, getCorsHeaders } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  hasCachedYtStream,
  isInnertubeReady,
  isValidYtVideoId,
  resolveYtStream,
} from '@/lib/yt-stream-resolver';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'prefetch', RATE_LIMITS.prefetch);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id')?.trim() || '';
  const quality = searchParams.get('quality') === 'low' ? 'low' : 'high';
  const title = searchParams.get('title')?.trim().slice(0, 120) || undefined;
  const artist = searchParams.get('artist')?.trim().slice(0, 120) || undefined;

  if (!isValidYtVideoId(id)) {
    return corsJson(
      { ok: false, source: null, error: 'Invalid YouTube video ID' },
      { status: 400 },
      req
    );
  }

  const corsHeaders = getCorsHeaders(req);

  // Instant hit if stream URL is already cached
  if (hasCachedYtStream(id, quality)) {
    return corsJson({ ok: true, source: 'innertube', cached: true }, { status: 200 }, req);
  }

  // Never trigger cold Innertube.create or yt-dlp from background prefetch on 1/8 OCPU VPS
  if (!isInnertubeReady()) {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  try {
    const resolved = await resolveYtStream(id, {
      title,
      artist,
      quality,
      signal: req.signal,
      allowYtDlp: false,
      onlyIfInnertubeReady: true,
    });
    if (!resolved?.url) {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    return corsJson(
      {
        ok: true,
        source: resolved.source ?? 'innertube',
        ...(resolved.mirrorId ? { mirrorId: resolved.mirrorId } : {}),
      },
      { status: 200 },
      req
    );
  } catch {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
}
