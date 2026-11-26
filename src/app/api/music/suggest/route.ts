import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { fetchSearchSuggestions } from '@/lib/yt-music-helpers';
import { getCachedOrCoalesce } from '@/lib/serverCache';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'suggest', RATE_LIMITS.suggest);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const query = searchParams.get('q')?.trim() || '';

  if (query.length < 1 || query.length > 100) {
    return corsJson({ suggestions: [] }, undefined, req);
  }

  const key = `suggest:${query.toLowerCase()}`;
  const { data: suggestions, cacheStatus } = await getCachedOrCoalesce(
    'suggest',
    key,
    () => fetchSearchSuggestions(query),
    {
      shouldCache: (arr) => Array.isArray(arr) && arr.length > 0,
    }
  );

  return corsJson(
    { suggestions },
    {
      headers: {
        'X-Cache': cacheStatus,
      },
    },
    req
  );
}
