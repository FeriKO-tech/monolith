import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { isYtDlpBusyError } from '@/lib/ytdlp';
import { isValidYtVideoId, resolveYtStream } from '@/lib/yt-stream-resolver';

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

  try {
    // Background prefetch strictly uses Innertube only — never spawns yt-dlp on weak VPS
    const resolved = await resolveYtStream(id, {
      title,
      artist,
      quality,
      signal: req.signal,
      allowYtDlp: false,
    });
    return corsJson(
      {
        ok: Boolean(resolved?.url),
        source: resolved?.source ?? null,
        ...(resolved?.mirrorId ? { mirrorId: resolved.mirrorId } : {}),
        ...(resolved?.unavailable ? { unavailable: true } : {}),
      },
      { status: 200 },
      req
    );
  } catch (err) {
    if (isYtDlpBusyError(err)) {
      return corsJson(
        { ok: false, source: null, error: 'Server busy: yt-dlp worker queue is full' },
        { status: 503, headers: { 'Retry-After': '5' } },
        req
      );
    }
    return corsJson({ ok: false, source: null }, { status: 200 }, req);
  }
}
