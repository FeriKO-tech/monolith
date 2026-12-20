import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { fetchAlbumDetail, searchYoutubeMusicAlbumTracksFallback } from '@/lib/yt-music-helpers';
import { getCachedOrCoalesce } from '@/lib/serverCache';
import { enrichTracksFromMetaCache } from '@/lib/trackMetaCache';
import {
  extractSoundCloudUrl,
  fetchSoundCloudPlaylistByIdOrUrl,
  parseSoundCloudNumericId,
} from '@/lib/soundcloud';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'album', RATE_LIMITS.album);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id')?.trim() || '';
  const rawUrl = searchParams.get('url')?.trim() || '';
  const validScUrl = rawUrl ? extractSoundCloudUrl(rawUrl) : null;
  const isScId = id.startsWith('sc-pl-') && Boolean(parseSoundCloudNumericId(id, 'sc-pl-'));

  if (!isScId && !validScUrl && (!id || !/^[A-Za-z0-9_-]{4,80}$/.test(id))) {
    return corsJson({ error: 'Missing or invalid album browse id' }, { status: 400 }, req);
  }

  // Native SoundCloud album / playlist / set path (lightweight HTTP fetch, zero yt-dlp)
  if (isScId || validScUrl) {
    const scTarget = isScId ? id : validScUrl!;
    const scCacheKey = `album:sc:v2:${scTarget.toLowerCase()}`;
    const { data: scDetail, cacheStatus } = await getCachedOrCoalesce(
      'entity',
      scCacheKey,
      async () => {
        const detail = await fetchSoundCloudPlaylistByIdOrUrl(scTarget, {
          timeoutMs: 3000,
          signal: req.signal,
          fallbackUrl: validScUrl || undefined,
        });
        if (!detail) return null;

        let tracks: Array<Record<string, unknown>> = detail.tracks as unknown as Array<
          Record<string, unknown>
        >;
        let tracksUnavailable = Boolean(detail.tracksUnavailable || tracks.length === 0);

        // Soft exact-title YouTube Music album fallback when SoundCloud returned 0 tracks
        if (tracks.length === 0 && detail.title && detail.artist && !req.signal.aborted) {
          const ytFallbackTracks = await searchYoutubeMusicAlbumTracksFallback(
            detail.artist,
            detail.title
          ).catch(() => []);
          if (ytFallbackTracks.length > 0) {
            tracks = ytFallbackTracks as unknown as Array<Record<string, unknown>>;
            tracksUnavailable = false;
          }
        }

        return {
          id: detail.id,
          title: detail.title,
          artist: detail.artist,
          artistId: detail.artistId,
          artistUrl: detail.artistUrl,
          year: detail.year,
          subtitle: detail.subtitle,
          coverUrl: detail.coverUrl,
          permalinkUrl: detail.permalinkUrl,
          source: 'soundcloud' as const,
          isPlaylist: !detail.isAlbum,
          tracks,
          tracksUnavailable,
        };
      },
      {
        shouldCache: (val) => Boolean(val && Array.isArray(val.tracks) && val.tracks.length > 0),
      }
    );

    if (!scDetail) {
      return corsJson({ error: 'SoundCloud playlist or album not found' }, { status: 404 }, req);
    }

    return corsJson(
      {
        ...scDetail,
        tracks: enrichTracksFromMetaCache((scDetail.tracks || []) as any[]),
      },
      {
        headers: {
          'X-Cache': cacheStatus,
        },
      },
      req
    );
  }

  const albumCacheKey = `album:v2:${id}`;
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

  const enrichedAlbum = {
    ...album,
    source: 'youtube' as const,
    tracks: enrichTracksFromMetaCache(album.tracks || []),
  };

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
