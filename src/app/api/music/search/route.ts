import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import ytSearch from 'yt-search';
import { generateSyntheticWaveform } from '@/lib/waveformUtils';
import { runYtDlp, getDefaultYtDlpTimeoutMs } from '@/lib/ytdlp';
import { getCachedOrCoalesce, hashCacheKey } from '@/lib/serverCache';
import {
  ArtistSummary,
  PlaylistSummary,
  searchMusicEntities,
} from '@/lib/yt-music-helpers';

async function searchYouTubeViaYtDlp(query: string, limit = 12) {
  const { stdout } = await runYtDlp(
    [
      `ytsearch${limit}:${query}`,
      '--dump-json',
      '--flat-playlist',
      '--no-warnings',
    ],
    { timeoutMs: getDefaultYtDlpTimeoutMs() }
  );
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  const results: { videoId: string; title: string; author?: { name?: string }; seconds?: number; thumbnail?: string }[] = [];

  for (const line of lines) {
    try {
      const item = JSON.parse(line);
      if (item.id) {
        results.push({
          videoId: item.id,
          title: item.title || 'YouTube Audio',
          author: { name: item.uploader || item.channel || 'YouTube Creator' },
          seconds: typeof item.duration === 'number' ? item.duration : 210,
          thumbnail: item.thumbnails?.[0]?.url || `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`,
        });
      }
    } catch {}
  }
  return results;
}

interface AudiusTrack {
  id: string;
  title: string;
  duration: number;
  genre?: string;
  bpm?: number;
  tags?: string;
  artwork?: {
    '150x150'?: string;
    '480x480'?: string;
    '1000x1000'?: string;
  };
  user?: {
    name?: string;
    handle?: string;
  };
}

const AUDIUS_HOSTS = [
  'https://discoveryprovider.audius.co',
  'https://discoveryprovider2.audius.co',
  'https://discoveryprovider3.audius.co',
];

async function fetchAudius(endpoint: string) {
  for (const host of AUDIUS_HOSTS) {
    try {
      const res = await fetch(`${host}${endpoint}`, {
        headers: { Accept: 'application/json' },
        next: { revalidate: 60 },
      });
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Try next host
    }
  }
  return null;
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'search', RATE_LIMITS.search);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const query = searchParams.get('q')?.trim() || '';
  const provider = (searchParams.get('provider') || searchParams.get('source') || 'all').toLowerCase();
  const typeFilter = (searchParams.get('type') || 'all').toLowerCase();

  const cacheKey = hashCacheKey({
    q: query.toLowerCase(),
    provider,
    typeFilter,
  });

  const { data: payload, cacheStatus } = await getCachedOrCoalesce(
    'search',
    cacheKey,
    async () => {
      const results: any[] = [];
      let entityPromise: Promise<{ artists: ArtistSummary[]; playlists: PlaylistSummary[] }> | null =
        null;
      if (
        query &&
        (provider === 'all' || provider === 'youtube') &&
        (typeFilter === 'all' || typeFilter === 'artists' || typeFilter === 'playlists')
      ) {
        entityPromise = searchMusicEntities(query);
      }

      // 1. AUDIUS PROVIDER
      if (provider === 'all' || provider === 'audius' || provider === 'trending') {
        try {
          let audiusData: any = null;
          if (query && provider !== 'trending') {
            audiusData = await fetchAudius(
              `/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=MONOLITH`
            );
          } else {
            audiusData = await fetchAudius(`/v1/tracks/trending?app_name=MONOLITH`);
          }

          if (audiusData?.data && Array.isArray(audiusData.data)) {
            const audiusTracks = audiusData.data.slice(0, 20).map((t: AudiusTrack) => {
              const coverUrl =
                t.artwork?.['480x480'] ||
                t.artwork?.['1000x1000'] ||
                t.artwork?.['150x150'] ||
                undefined;
              const fallbacks = [
                t.artwork?.['1000x1000'],
                t.artwork?.['150x150'],
                t.artwork?.['480x480'],
              ].filter((u): u is string => Boolean(u) && u !== coverUrl);
              const artist = t.user?.name || t.user?.handle || 'Audius Creator';
              const duration = t.duration || 180;
              const genre = t.genre || 'Electronic';
              const tags = t.tags
                ? t.tags
                    .split(',')
                    .map((s) => s.trim().toLowerCase())
                    .filter(Boolean)
                    .slice(0, 3)
                : ['stream', 'audius'];

              return {
                id: `audius-${t.id}`,
                title: t.title || 'Untitled Stream',
                artist,
                album: genre + ' Single',
                genre,
                bpm: t.bpm || 124,
                duration,
                mood: { x: 0, y: 0.1 },
                tags,
                coverSeed: Math.abs(parseInt(t.id, 10)) || 42,
                coverUrl,
                coverFallbacks: fallbacks.length > 0 ? fallbacks : undefined,
                waveform: generateSyntheticWaveform(t.id, 100),
                streamUrl: `/api/music/stream?provider=audius&id=${t.id}`,
                source: 'audius',
                bitrate: '320 kbps',
                sampleRate: '48.0 kHz',
              };
            });
            results.push(...audiusTracks);
          }
        } catch (err) {
          console.warn('Audius search error:', err);
        }
      }

      // 2. YOUTUBE PROVIDER (yt-search with semaphore-protected yt-dlp fallback)
      const shouldSearchYouTube = provider === 'all' || provider === 'youtube';
      const DEFAULT_YT_QUERY = 'phonk dark synthwave official audio';
      const targetYtQuery = query || (shouldSearchYouTube ? DEFAULT_YT_QUERY : '');

      if (shouldSearchYouTube && targetYtQuery) {
        let videos: {
          videoId: string;
          title: string;
          author?: { name?: string };
          seconds?: number;
          thumbnail?: string;
          image?: string;
        }[] = [];

        // 1. Primary: yt-search
        try {
          const ytResults = await ytSearch(targetYtQuery);
          if (ytResults?.videos && Array.isArray(ytResults.videos) && ytResults.videos.length > 0) {
            videos = ytResults.videos.slice(0, 24);
          }
        } catch (err) {
          console.warn('yt-search failed, falling back to yt-dlp:', err);
        }

        // 2. Fallback: semaphore-bounded yt-dlp flat search
        if (videos.length === 0) {
          try {
            const dlpResults = await searchYouTubeViaYtDlp(targetYtQuery, 16);
            if (dlpResults.length > 0) {
              videos = dlpResults;
            }
          } catch (dlpErr) {
            console.warn('yt-dlp fallback search error:', dlpErr);
          }
        }

        if (videos.length > 0) {
          const filteredVideos = videos.filter((v) => {
            const sec = v.seconds || 0;
            if (sec < 45 || sec > 600) return false;
            if (/\b(?:[1-9]\d*\s*hours?|full\s*album|playlist\s*mix|live\s*stream|10\s*hours)\b/i.test(v.title)) {
              return false;
            }
            return true;
          });

          const ytTracks = filteredVideos.map((v) => {
            const duration = v.seconds || 210;
            const mainCover = v.thumbnail || v.image;
            const fallbacks = [
              `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
              `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`,
              `https://img.youtube.com/vi/${v.videoId}/0.jpg`,
            ].filter((u) => u !== mainCover);

            return {
              id: `yt-${v.videoId}`,
              title: v.title,
              artist: v.author?.name || 'YouTube Audio',
              album: 'YouTube Stream',
              genre: 'Stream Audio',
              bpm: 120,
              duration,
              mood: { x: 0.1, y: 0 },
              tags: ['youtube', 'stream'],
              coverSeed: Math.abs(v.videoId.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0)),
              coverUrl: mainCover,
              coverFallbacks: fallbacks,
              waveform: generateSyntheticWaveform(v.videoId, 100),
              streamUrl: `/api/music/stream?provider=youtube&id=${v.videoId}`,
              source: 'youtube',
              bitrate: '256 kbps',
              sampleRate: '48.0 kHz',
            };
          });
          results.push(...ytTracks);
        }
      }

      let artists: ArtistSummary[] = [];
      let playlists: PlaylistSummary[] = [];
      if (entityPromise) {
        try {
          const entities = await entityPromise;
          artists = entities.artists;
          playlists = entities.playlists;
        } catch {
          // Entity enrichment is best-effort
        }
      }

      return {
        tracks: results,
        artists,
        playlists,
        count: results.length,
        query,
        provider,
      };
    },
    {
      shouldCache: (res) =>
        res.tracks.length > 0 || res.artists.length > 0 || res.playlists.length > 0,
    }
  );

  return corsJson(
    payload,
    {
      headers: {
        'X-Cache': cacheStatus,
      },
    },
    req
  );
}
