import { NextRequest } from 'next/server';
import { generateSyntheticWaveform } from '@/lib/waveformUtils';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { isYtDlpBusyError, runYtDlp, getDefaultYtDlpTimeoutMs } from '@/lib/ytdlp';
import { getCachedOrCoalesce } from '@/lib/serverCache';
import { enrichTracksFromMetaCache } from '@/lib/trackMetaCache';
import {
  extractSoundCloudUrl,
  fetchSoundCloudPlaylistByIdOrUrl,
  parseSoundCloudNumericId,
} from '@/lib/soundcloud';

function cleanTitle(raw: string): string {
  return raw
    .replace(/\s*[\(\[](official\s*(music\s*)?(video|audio|visualizer|lyric\s*video|hd|4k)?|clip\s*officiel)[\)\]]/gi, '')
    .replace(/\s*[\(\[](prod\.\s*[^)\]]+)[\)\]]/gi, '')
    .trim();
}

function cleanArtist(raw: string): string {
  return raw
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/\s*Official$/i, '')
    .trim();
}

function hashString(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'playlist', RATE_LIMITS.playlist);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const rawInput = (searchParams.get('url') || searchParams.get('list') || searchParams.get('id') || '').trim();

  if (!rawInput) {
    return corsJson({ error: 'Missing playlist URL or list parameter' }, { status: 400 }, req);
  }

  // Native SoundCloud playlist / set fast path (lightweight HTTP fetch, zero yt-dlp)
  const scNumericPlId = rawInput.startsWith('sc-pl-')
    ? parseSoundCloudNumericId(rawInput, 'sc-pl-')
    : null;
  const scPlaylistUrl = !scNumericPlId ? extractSoundCloudUrl(rawInput) : null;
  if (scNumericPlId || scPlaylistUrl) {
    const scTarget = scNumericPlId ? `sc-pl-${scNumericPlId}` : scPlaylistUrl!;
    const scCacheKey = `playlist:sc:${scTarget.toLowerCase()}`;
    const { data: scResult, cacheStatus } = await getCachedOrCoalesce(
      'entity',
      scCacheKey,
      async () => {
        const detail = await fetchSoundCloudPlaylistByIdOrUrl(scTarget, {
          timeoutMs: 3000,
          signal: req.signal,
        });
        if (!detail) return null;
        return {
          playlistName: detail.title,
          playlistId: detail.id,
          trackCount: detail.tracks.length,
          source: 'soundcloud' as const,
          coverUrl: detail.coverUrl,
          artist: detail.artist,
          artistId: detail.artistId,
          artistUrl: detail.artistUrl,
          tracks: detail.tracks,
        };
      },
      {
        shouldCache: (res) => Boolean(res && Array.isArray(res.tracks) && res.tracks.length > 0),
      }
    );

    if (!scResult) {
      return corsJson({ error: 'SoundCloud playlist not found' }, { status: 404 }, req);
    }

    return corsJson(
      {
        ...scResult,
        tracks: enrichTracksFromMetaCache(scResult.tracks || []),
      },
      {
        headers: {
          'X-Cache': cacheStatus,
        },
      },
      req
    );
  }

  let listId = rawInput;
  if (rawInput.includes('http://') || rawInput.includes('https://') || rawInput.includes('list=')) {
    const match = rawInput.match(/[?&]list=([A-Za-z0-9_-]+)/);
    if (match && match[1]) {
      listId = match[1];
    }
  }
  if (listId.startsWith('VL') && listId.length > 12) {
    listId = listId.slice(2);
  }

  if (!/^[A-Za-z0-9_-]{10,64}$/.test(listId)) {
    return corsJson(
      { error: 'Invalid YouTube playlist ID format. Must be 10-64 alphanumeric characters.' },
      { status: 400 },
      req
    );
  }

  const playlistUrl = `https://www.youtube.com/playlist?list=${listId}`;

  const playlistCacheKey = `playlist:${listId}`;

  try {
    const { data: result, cacheStatus } = await getCachedOrCoalesce(
      'entity',
      playlistCacheKey,
      async () => {
        const { stdout } = await runYtDlp(
          [
            '--force-ipv4',
            '--flat-playlist',
            '--dump-json',
            '--playlist-end',
            '100',
            '--no-warnings',
            playlistUrl,
          ],
          {
            maxBuffer: 20 * 1024 * 1024,
            timeoutMs: getDefaultYtDlpTimeoutMs(),
            signal: req.signal,
            skipYouTubeExtras: true,
          }
        );

        const lines = stdout.trim().split('\n');
        let detectedTitle = 'Imported YouTube Playlist';
        const tracks: any[] = [];
        const seenIds = new Set<string>();

        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const item = JSON.parse(line);
            if (!item.id || !item.title) continue;
            if (seenIds.has(item.id)) continue;

            if (
              item.title === '[Deleted video]' ||
              item.title === '[Private video]' ||
              (item.duration !== undefined && item.duration <= 0)
            ) {
              continue;
            }

            seenIds.add(item.id);

            if (item.playlist_title && detectedTitle === 'Imported YouTube Playlist') {
              detectedTitle = item.playlist_title;
            } else if (item.playlist && detectedTitle === 'Imported YouTube Playlist') {
              detectedTitle = item.playlist;
            }

            const duration =
              typeof item.duration === 'number' && item.duration > 0
                ? Math.round(item.duration)
                : 0;
            const uploader = item.uploader || item.channel || item.artist || 'YouTube Creator';
            const coverUrl =
              item.thumbnails?.[item.thumbnails.length - 1]?.url ||
              `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`;

            const fallbacks = [
              `https://i.ytimg.com/vi/${item.id}/maxresdefault.jpg`,
              `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`,
              `https://i.ytimg.com/vi/${item.id}/mqdefault.jpg`,
            ];

            tracks.push({
              id: `yt-${item.id}`,
              title: cleanTitle(item.title),
              artist: cleanArtist(uploader),
              album: detectedTitle,
              genre: 'YouTube Import',
              bpm: 0,
              duration,
              mood: { x: 0, y: 0.1 },
              tags: ['youtube', 'playlist', 'online'],
              coverSeed: Math.abs(hashString(item.id)) || 42,
              coverUrl,
              coverFallbacks: fallbacks,
              waveform: generateSyntheticWaveform(item.id, 100),
              streamUrl: `/api/music/stream?provider=youtube&id=${item.id}`,
              source: 'youtube',
              bitrate: '320 kbps',
              sampleRate: '48.0 kHz',
              recommendReason: `From playlist: ${detectedTitle}`,
            });
          } catch {}
        }

        return {
          playlistName: detectedTitle,
          playlistId: listId,
          trackCount: tracks.length,
          tracks,
        };
      },
      {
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
  } catch (err: any) {
    if (isYtDlpBusyError(err)) {
      return corsJson(
        { error: 'Server busy: too many yt-dlp requests. Retry shortly.' },
        { status: 503, headers: { 'Retry-After': '5' } },
        req
      );
    }
    console.error('[PLAYLIST IMPORT ERROR]', err);
    return corsJson(
      { error: err?.message || 'Failed to fetch playlist via yt-dlp' },
      { status: 500 },
      req
    );
  }
}
