import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { isValidYtVideoId, resolveYtStream } from '@/lib/yt-stream-resolver';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'prefetch', RATE_LIMITS.prefetch);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id')?.trim() || '';

  if (!isValidYtVideoId(id)) {
    return corsJson(
      { ok: false, source: null, error: 'Invalid YouTube video ID' },
      { status: 400 },
      req
    );
  }

  const resolved = await resolveYtStream(id);
  return corsJson(
    {
      ok: Boolean(resolved?.url),
      source: resolved?.source ?? null,
    },
    { status: 200 },
    req
  );
}
