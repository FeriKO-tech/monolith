import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { fetchAlbumDetail } from '@/lib/yt-music-helpers';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'album', RATE_LIMITS.album);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id')?.trim() || '';

  if (!id || !/^[A-Za-z0-9_-]{4,80}$/.test(id)) {
    return corsJson({ error: 'Missing or invalid album browse id' }, { status: 400 }, req);
  }

  const album = await fetchAlbumDetail(id);
  if (!album) {
    return corsJson({ error: 'Album not found' }, { status: 404 }, req);
  }

  return corsJson(album, undefined, req);
}
