import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { fetchArtistProfile } from '@/lib/yt-music-helpers';
import { normalizeArtistForMatch } from '@/lib/artistUtils';
import { getCachedOrCoalesce } from '@/lib/serverCache';
import {
  enrichTracksFromMetaCache,
  hydrateMissingTrackDurationsInline,
} from '@/lib/trackMetaCache';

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

  const normalizedName = name.slice(0, 120);
  const cacheNameKey = normalizeArtistForMatch(normalizedName) || normalizedName.toLowerCase();
  const cacheKey = id ? `artist:v2:id:${id}` : `artist:v2:name:${cacheNameKey}`;

  const { data: profile, cacheStatus } = await getCachedOrCoalesce(
    'entity',
    cacheKey,
    () =>
      fetchArtistProfile({
        id: id || undefined,
        name: normalizedName || undefined,
      }),
    {
      shouldCache: (val) => val !== null,
    }
  );

  if (!profile) {
    return corsJson({ error: 'Artist profile not found' }, { status: 404 }, req);
  }

  const enrichedTopTracks = enrichTracksFromMetaCache(profile.topTracks || [], {
    skipDurationQueue: true,
  });
  const hydratedTopTracks = await hydrateMissingTrackDurationsInline(enrichedTopTracks, {
    maxLookups: 8,
    timeoutMs: 1800,
  });

  const enrichedProfile = {
    ...profile,
    topTracks: hydratedTopTracks,
  };

  return corsJson(
    enrichedProfile,
    {
      headers: {
        'X-Cache': cacheStatus,
      },
    },
    req
  );
}
