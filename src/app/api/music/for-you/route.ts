import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  buildForYouFeed,
  extractCleanVideoId,
  ForYouSeedInput,
} from '@/lib/yt-recommend';
import { getCachedOrCoalesce, hashCacheKey } from '@/lib/serverCache';
import { enrichTracksFromMetaCache } from '@/lib/trackMetaCache';

function sanitizeIdArray(raw: unknown, maxItems: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = extractCleanVideoId(item);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeStringArray(raw: unknown, maxItems: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, 120);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeSeeds(raw: unknown): ForYouSeedInput[] {
  if (!Array.isArray(raw)) return [];
  const seeds: ForYouSeedInput[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const cleanId = extractCleanVideoId(typeof obj.id === 'string' ? obj.id : null);
    if (!cleanId || seen.has(cleanId)) continue;
    seen.add(cleanId);

    const weightRaw = Number(obj.weight);
    const weight =
      Number.isFinite(weightRaw) && weightRaw > 0
        ? Math.min(10, Math.max(0.1, weightRaw))
        : 1;

    seeds.push({
      id: cleanId,
      weight,
      title: typeof obj.title === 'string' ? obj.title.trim().slice(0, 140) : undefined,
      artist: typeof obj.artist === 'string' ? obj.artist.trim().slice(0, 100) : undefined,
    });

    if (seeds.length >= 5) break;
  }

  return seeds;
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const blocked = guardApiRequest(req, 'for-you', RATE_LIMITS.forYou);
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return corsJson({ error: 'Invalid JSON payload' }, { status: 400 }, req);
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return corsJson({ error: 'Request body must be a JSON object' }, { status: 400 }, req);
  }

  const payload = body as Record<string, unknown>;
  const seeds = sanitizeSeeds(payload.seeds);
  const excludeIds = sanitizeIdArray(payload.excludeIds, 200);
  const dislikedIds = sanitizeIdArray(payload.dislikedIds, 200);
  const dislikedArtists = sanitizeStringArray(payload.dislikedArtists, 100);
  const favoriteArtists = sanitizeStringArray(payload.favoriteArtists, 50);

  const rawLimit = Number(payload.limit);
  const limit = Number.isFinite(rawLimit)
    ? Math.max(10, Math.min(30, Math.round(rawLimit)))
    : 20;
  const refresh = Boolean(payload.refresh);

  try {
    const cacheKey = `fy:${hashCacheKey({
      seeds: seeds.map((s) => `${s.id}:${Math.round(s.weight || 1)}`),
      excludeIds: [...excludeIds].sort(),
      dislikedIds: [...dislikedIds].sort(),
      dislikedArtists: [...dislikedArtists].map((a) => a.toLowerCase()).sort(),
      favoriteArtists: [...favoriteArtists].map((a) => a.toLowerCase()).sort(),
      limit,
    })}`;

    const { data: result, cacheStatus } = await getCachedOrCoalesce(
      'recommend',
      cacheKey,
      () =>
        buildForYouFeed({
          seeds,
          excludeIds,
          dislikedIds,
          dislikedArtists,
          favoriteArtists,
          limit,
          refresh,
        }),
      {
        bypassCache: refresh,
        shouldCache: (res) => Array.isArray(res?.tracks) && res.tracks.length > 0,
      }
    );

    const enrichedResult = result?.tracks
      ? { ...result, tracks: enrichTracksFromMetaCache(result.tracks) }
      : result;

    return corsJson(
      enrichedResult,
      {
        headers: {
          'X-Cache': cacheStatus,
        },
      },
      req
    );
  } catch (err) {
    console.error('[FOR YOU API ERROR]', err);
    return corsJson({ error: 'Failed to generate personalized mix' }, { status: 500 }, req);
  }
}
