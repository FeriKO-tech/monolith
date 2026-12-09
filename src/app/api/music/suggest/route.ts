import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { fetchSearchSuggestions } from '@/lib/yt-music-helpers';
import { getCachedOrCoalesce } from '@/lib/serverCache';

const SUGGEST_CACHE_MAX_ENTRIES = 300;
const SUGGEST_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const startedAt = performance.now();
  const blocked = guardApiRequest(req, 'suggest', RATE_LIMITS.suggest);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const query = searchParams.get('q')?.trim() || '';

  if (query.length < 1 || query.length > 100) {
    return corsJson(
      { suggestions: [] },
      {
        headers: {
          'X-Search-Cache': 'MISS',
          'X-Search-Time-Ms': String(Math.max(0, Math.round(performance.now() - startedAt))),
          'X-Cache': 'MISS',
        },
      },
      req
    );
  }

  const key = `suggest:${query.toLowerCase()}`;
  const { data: suggestions, cacheStatus } = await getCachedOrCoalesce(
    'suggest',
    key,
    () => fetchSearchSuggestions(query),
    {
      ttlMs: SUGGEST_CACHE_TTL_MS,
      maxEntries: SUGGEST_CACHE_MAX_ENTRIES,
      shouldCache: (arr) => Array.isArray(arr) && arr.length > 0,
    }
  );

  const normalizedStatus = cacheStatus === 'MISS' ? 'MISS' : 'HIT';
  const elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));

  return corsJson(
    { suggestions },
    {
      headers: {
        'X-Search-Cache': normalizedStatus,
        'X-Search-Time-Ms': String(elapsedMs),
        'X-Cache': cacheStatus,
      },
    },
    req
  );
}
