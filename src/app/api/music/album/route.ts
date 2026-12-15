import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { fetchAlbumDetail } from '@/lib/yt-music-helpers';
import { getCachedOrCoalesce, setCachedEntry } from '@/lib/serverCache';
import {
  enrichTracksFromMetaCache,
  hydrateMissingTrackDurationsInline,
} from '@/lib/trackMetaCache';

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

  const albumCacheKey = `album:${id}`;
  const { data: album, cacheStatus } = await getCachedOrCoalesce(
    'entity',
    albumCacheKey,
    () => fetchAlbumDetail(id),
    {
      shouldCache: (val) => val !== null,
    }
  );

  if (!album) {
    return corsJson({ error: 'Album not found' }, { status: 404 }, req);
  }

  const rawTracks = album.tracks || [];
  const enrichedTracks = enrichTracksFromMetaCache(rawTracks, {
    skipDurationQueue: true,
  });
  const hydratedTracks = await hydrateMissingTrackDurationsInline(enrichedTracks, {
    maxLookups: 6,
    timeoutMs: 12_500,
  });

  const enrichedAlbum = {
    ...album,
    tracks: hydratedTracks,
  };

  const hydratedCount = hydratedTracks.reduce((acc, track, idx) => {
    const prevDur = rawTracks[idx]?.duration ?? 0;
    const nextDur = track?.duration ?? 0;
    return prevDur <= 0 && nextDur > 0 ? acc + 1 : acc;
  }, 0);
  if (hydratedCount > 0) {
    setCachedEntry('entity', albumCacheKey, enrichedAlbum);
  }

  return corsJson(
    enrichedAlbum,
    {
      headers: {
        'X-Cache': cacheStatus,
      },
    },
    req
  );
}
