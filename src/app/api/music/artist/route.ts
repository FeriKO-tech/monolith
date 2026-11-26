import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { fetchArtistProfile } from '@/lib/yt-music-helpers';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'artist', RATE_LIMITS.artist);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id')?.trim() || '';
  const name = searchParams.get('name')?.trim() || '';

  if (!id && !name) {
    return corsJson({ error: 'Missing artist id or name parameter' }, { status: 400 }, req);
  }

  if (id && !/^[A-Za-z0-9_-]{4,80}$/.test(id)) {
    return corsJson({ error: 'Invalid artist browse id format' }, { status: 400 }, req);
  }

  const profile = await fetchArtistProfile({
    id: id || undefined,
    name: name.slice(0, 120) || undefined,
  });

  if (!profile) {
    return corsJson({ error: 'Artist profile not found' }, { status: 404 }, req);
  }

  return corsJson(profile, undefined, req);
}
