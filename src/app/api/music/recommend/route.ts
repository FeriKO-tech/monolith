import { NextRequest } from 'next/server';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { generateSyntheticWaveform } from '@/lib/waveformUtils';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { buildYtDlpArgs, getYtDlpPath } from '@/lib/ytdlp';
import { isValidYtVideoId } from '@/lib/yt-stream-resolver';
import { extractCleanVideoId, getRelatedTracks } from '@/lib/yt-recommend';

function parseIdFilterParam(raw: string | null): Set<string> {
  const out = new Set<string>();
  if (!raw) return out;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item !== 'string') continue;
        const clean = extractCleanVideoId(item);
        if (clean) {
          out.add(clean);
          out.add(`yt-${clean}`);
        } else if (item.trim()) {
          out.add(item.trim());
        }
      }
      return out;
    }
  } catch {
    // Support comma-separated IDs in query string
  }
  for (const part of raw.split(',')) {
    const clean = extractCleanVideoId(part);
    if (clean) {
      out.add(clean);
      out.add(`yt-${clean}`);
    } else if (part.trim()) {
      out.add(part.trim());
    }
  }
  return out;
}

const execFileAsync = promisify(execFile);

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
    } catch {}
  }
  return null;
}

// 1. Fetch YouTube Mix using native list=RD algorithm via yt-dlp
async function fetchYouTubeMix(rawVideoId: string, limit = 16) {
  if (!isValidYtVideoId(rawVideoId)) {
    return [];
  }
  const ytDlp = getYtDlpPath();
  const watchUrl = `https://www.youtube.com/watch?v=${rawVideoId}&list=RD${rawVideoId}`;
  const args = buildYtDlpArgs([
    '--force-ipv4',
    '--flat-playlist',
    '--dump-json',
    '--playlist-end',
    limit.toString(),
    '--no-warnings',
    watchUrl,
  ]);

  try {
    const { stdout } = await execFileAsync(ytDlp, args, { timeout: 15000 });
    const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
    const results: any[] = [];

    for (const line of lines) {
      try {
        const item = JSON.parse(line);
        if (!item.id || item.id === rawVideoId) continue;

        const duration = typeof item.duration === 'number' ? item.duration : 210;
        // Filter out extreme shorts and compilation videos
        if (duration < 45 || duration > 600) continue;
        if (/\b(?:[1-9]\d*\s*hours?|full\s*album|playlist\s*mix|live\s*stream)\b/i.test(item.title || '')) {
          continue;
        }

        const mainCover = item.thumbnails?.[0]?.url || `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`;
        const fallbacks = [
          `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`,
          `https://i.ytimg.com/vi/${item.id}/mqdefault.jpg`,
          `https://img.youtube.com/vi/${item.id}/0.jpg`,
        ].filter((u) => u !== mainCover);

        results.push({
          id: `yt-${item.id}`,
          title: item.title || 'YouTube Audio',
          artist: item.uploader || item.channel || 'YouTube Artist',
          album: 'YouTube Radio Mix',
          genre: 'Radio Stream',
          bpm: 124,
          duration,
          mood: { x: 0.1, y: 0.1 },
          tags: ['youtube', 'mix', 'radio'],
          coverSeed: Math.abs(item.id.split('').reduce((acc: number, c: string) => acc + c.charCodeAt(0), 0)),
          coverUrl: mainCover,
          coverFallbacks: fallbacks,
          waveform: generateSyntheticWaveform(item.id, 100),
          streamUrl: `/api/music/stream?provider=youtube&id=${item.id}`,
          source: 'youtube',
          bitrate: '256 kbps',
          sampleRate: '48.0 kHz',
        });
      } catch {}
    }

    return results;
  } catch (err) {
    console.warn('[RECOMMEND] yt-dlp list=RD failed:', err);
    return [];
  }
}

// 2. Fetch YouTube search fallback
async function fetchYouTubeSearch(query: string, limit = 12) {
  const ytDlp = getYtDlpPath();
  const args = buildYtDlpArgs([
    '--force-ipv4',
    `ytsearch${limit}:${query}`,
    '--dump-json',
    '--flat-playlist',
    '--no-warnings',
  ]);

  try {
    const { stdout } = await execFileAsync(ytDlp, args, { timeout: 14000 });
    const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
    const results: any[] = [];

    for (const line of lines) {
      try {
        const item = JSON.parse(line);
        if (!item.id) continue;

        const duration = typeof item.duration === 'number' ? item.duration : 210;
        if (duration < 45 || duration > 600) continue;
        if (/\b(?:[1-9]\d*\s*hours?|full\s*album|playlist\s*mix|live\s*stream)\b/i.test(item.title || '')) {
          continue;
        }

        const mainCover = item.thumbnails?.[0]?.url || `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`;
        const fallbacks = [
          `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`,
          `https://i.ytimg.com/vi/${item.id}/mqdefault.jpg`,
          `https://img.youtube.com/vi/${item.id}/0.jpg`,
        ].filter((u) => u !== mainCover);

        results.push({
          id: `yt-${item.id}`,
          title: item.title || 'YouTube Audio',
          artist: item.uploader || item.channel || 'YouTube Artist',
          album: 'Recommended Single',
          genre: 'Stream Audio',
          bpm: 120,
          duration,
          mood: { x: 0.1, y: 0 },
          tags: ['youtube', 'recommendation'],
          coverSeed: Math.abs(item.id.split('').reduce((acc: number, c: string) => acc + c.charCodeAt(0), 0)),
          coverUrl: mainCover,
          coverFallbacks: fallbacks,
          waveform: generateSyntheticWaveform(item.id, 100),
          streamUrl: `/api/music/stream?provider=youtube&id=${item.id}`,
          source: 'youtube',
          bitrate: '256 kbps',
          sampleRate: '48.0 kHz',
        });
      } catch {}
    }

    return results;
  } catch (err) {
    console.warn('[RECOMMEND] yt-dlp fallback search failed:', err);
    return [];
  }
}

// 3. Normalize Audius track
function normalizeAudiusTrack(t: any, reason?: string) {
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
    ? t.tags.split(',').map((s: string) => s.trim().toLowerCase()).filter(Boolean).slice(0, 3)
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
    recommendReason: reason || 'Audius Resonance',
  };
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'recommend', RATE_LIMITS.recommend);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const mode = searchParams.get('mode') || 'foryou';

  try {
    /* ===================================================================== */
    /* 1. MODE: RELATED (Infinite Track Radio)                               */
    /* ===================================================================== */
    if (mode === 'related') {
      const provider = (searchParams.get('provider') || 'youtube').toLowerCase();
      const rawId = (searchParams.get('id') || '').replace(/^(yt-|audius-)/, '');
      const artist = searchParams.get('artist') || '';
      const title = searchParams.get('title') || '';
      const genre = searchParams.get('genre') || '';
      const filterSet = new Set<string>([
        ...parseIdFilterParam(searchParams.get('excludeIds')),
        ...parseIdFilterParam(searchParams.get('dislikedIds')),
      ]);
      if (rawId) {
        filterSet.add(rawId);
        filterSet.add(`yt-${rawId}`);
        filterSet.add(`audius-${rawId}`);
      }

      if (!rawId && !artist && !title) {
        return corsJson({ error: 'Missing track parameters' }, { status: 400 }, req);
      }

      let tracks: any[] = [];
      const seenTrackIds = new Set<string>();
      const pushUniqueFiltered = (candidates: any[]) => {
        for (const item of candidates) {
          if (!item?.id) continue;
          const clean = item.id.replace(/^(yt-|audius-)/, '');
          if (filterSet.has(item.id) || filterSet.has(clean) || seenTrackIds.has(item.id)) {
            continue;
          }
          seenTrackIds.add(item.id);
          tracks.push(item);
        }
      };

      // A. YouTube Track Radio: fast Innertube getRelatedTracks primary, yt-dlp last-resort fallback
      if (provider === 'youtube' && (isValidYtVideoId(rawId) || artist || title)) {
        if (isValidYtVideoId(rawId)) {
          const fastRelated = await getRelatedTracks(rawId);
          pushUniqueFiltered(fastRelated);

          if (tracks.length < 4) {
            const dlpMix = await fetchYouTubeMix(rawId, 18);
            pushUniqueFiltered(dlpMix);
          }
        }

        // Last-resort search fallback if both Innertube and list=RD returned < 4 tracks
        if (tracks.length < 4) {
          const fallbackQuery = artist
            ? `${artist} official audio`
            : `${title} ${genre} official audio`;
          if (fallbackQuery.trim()) {
            const fallbackTracks = await fetchYouTubeSearch(fallbackQuery, 12);
            pushUniqueFiltered(fallbackTracks);
          }
        }

        // Tag recommendation reasons
        tracks = tracks.map((t) => ({
          ...t,
          recommendReason: title ? `Mix based on ${title}` : `Similar to ${artist || 'your music'}`,
        }));
      }

      // B. Audius Track Radio
      else if (provider === 'audius') {
        const audiusData = await fetchAudius(
          `/v1/tracks/search?query=${encodeURIComponent(genre || artist || 'electronic')}&app_name=MONOLITH`
        );
        if (audiusData?.data && Array.isArray(audiusData.data)) {
          tracks = audiusData.data
            .filter((t: any) => !filterSet.has(t.id.toString()) && !filterSet.has(`audius-${t.id}`))
            .slice(0, 15)
            .map((t: any) => normalizeAudiusTrack(t, `Similar to ${artist || title || 'Audius stream'}`));
        }
      }

      return corsJson(
        {
          mode: 'related',
          tracks,
          count: tracks.length,
          baseTrack: { id: rawId, artist, title },
        },
        undefined,
        req
      );
    }

    /* ===================================================================== */
    /* 2. MODE: FOR YOU (Personalized Smart Wave)                            */
    /* ===================================================================== */
    if (mode === 'foryou') {
      let seeds: { id?: string; artist?: string; genre?: string; title?: string }[] = [];
      let excludeIds: string[] = [];

      try {
        const rawSeeds = searchParams.get('seeds');
        if (rawSeeds) seeds = JSON.parse(rawSeeds);
      } catch {}

      try {
        const rawExclude = searchParams.get('excludeIds');
        if (rawExclude) excludeIds = JSON.parse(rawExclude);
      } catch {}

      // Default fallback seeds if user profile is cold start
      if (!Array.isArray(seeds) || seeds.length === 0) {
        seeds = [
          { artist: 'Kordhell', genre: 'Phonk', title: 'Murder In My Mind' },
          { artist: 'Kavinsky', genre: 'Dark Synthwave', title: 'Nightcall' },
          { artist: 'Crystal Castles', genre: 'Cyberpunk', title: 'Transgender' },
        ];
      }

      const selectedSeeds = seeds.slice(0, 3);
      const seedResults: any[][] = [];

      // Fetch related recommendations for each seed in parallel
      await Promise.all(
        selectedSeeds.map(async (seed) => {
          let list: any[] = [];
          const cleanId = (seed.id || '').replace(/^(yt-|audius-)/, '');

          if (isValidYtVideoId(cleanId) && !seed.id?.startsWith('audius-')) {
            list = await getRelatedTracks(cleanId);
            if (list.length < 3) {
              list = await fetchYouTubeMix(cleanId, 8);
            }
          }

          if (list.length < 3) {
            const query = `${seed.artist || ''} ${seed.genre || 'electronic'} official audio`.trim();
            list = await fetchYouTubeSearch(query, 6);
          }

          const reason = seed.title
            ? `Based on ${seed.title}`
            : seed.artist
            ? `Because you like ${seed.artist}`
            : `Matched to ${seed.genre || 'your taste'}`;

          seedResults.push(
            list.map((t) => ({
              ...t,
              recommendReason: reason,
            }))
          );
        })
      );

      // Also mix in 3-4 trending Audius tracks for variety
      try {
        const audiusData = await fetchAudius('/v1/tracks/trending?app_name=MONOLITH');
        if (audiusData?.data && Array.isArray(audiusData.data)) {
          const audiusPicks = audiusData.data
            .slice(0, 4)
            .map((t: any) => normalizeAudiusTrack(t, 'Decentralized Trending Wave'));
          seedResults.push(audiusPicks);
        }
      } catch {}

      // Interleave results from each seed source to ensure diversity
      const interleaved: any[] = [];
      const seenIds = new Set<string>(excludeIds);
      const seenArtists = new Set<string>();

      const maxLen = Math.max(...seedResults.map((r) => r.length), 0);
      for (let i = 0; i < maxLen; i++) {
        for (const bucket of seedResults) {
          if (bucket[i]) {
            const track = bucket[i];
            if (!seenIds.has(track.id)) {
              seenIds.add(track.id);
              seenArtists.add(track.artist.toLowerCase());
              interleaved.push(track);
            }
          }
        }
      }

      const finalTracks = interleaved.slice(0, 20);

      return corsJson(
        {
          mode: 'foryou',
          tracks: finalTracks,
          count: finalTracks.length,
          seedsUsed: selectedSeeds.length,
        },
        undefined,
        req
      );
    }

    /* ===================================================================== */
    /* 3. MODE: MOOD (Sonic Radar Online Explorer)                           */
    /* ===================================================================== */
    if (mode === 'mood') {
      const x = parseFloat(searchParams.get('x') || '0'); // -1 (Ambient) to +1 (Intense)
      const y = parseFloat(searchParams.get('y') || '0'); // -1 (Dark) to +1 (Bright)

      // Derive targeted musical genre / vibe from 2D coordinates
      let moodKeywords = 'dark synthwave phonk electronic';
      let moodLabel = 'Melodic Cybernetic';

      if (x > 0.25 && y < -0.2) {
        moodKeywords = 'aggressive drift phonk dark industrial cyberpunk';
        moodLabel = 'High Intensity / Dark';
      } else if (x < -0.25 && y < -0.2) {
        moodKeywords = 'dark ambient drone atmospheric deep melancholic';
        moodLabel = 'Calm / Melancholic Noir';
      } else if (x < -0.25 && y > 0.2) {
        moodKeywords = 'lofi chill study dreamy ambient aesthetic';
        moodLabel = 'Ambient / Euphoric Dream';
      } else if (x > 0.25 && y > 0.2) {
        moodKeywords = 'fast drum and bass euphoric melodic synthwave dance';
        moodLabel = 'High Intensity / Bright Outrun';
      } else if (x > 0.3) {
        moodKeywords = 'hardwave cyber techno electro bass';
        moodLabel = 'Intense Electronic';
      } else if (x < -0.3) {
        moodKeywords = 'serene ambient chillout synthesizer meditative';
        moodLabel = 'Deep Ambient Space';
      } else if (y > 0.3) {
        moodKeywords = 'retro 80s outrun synthwave bright neon';
        moodLabel = 'Bright Retro Wave';
      } else if (y < -0.3) {
        moodKeywords = 'witch house darkwave gothic coldwave';
        moodLabel = 'Sub-Zero Darkwave';
      }

      // Fetch tracks matching the mood
      const ytTracks = await fetchYouTubeSearch(moodKeywords, 14);

      // Add spatial coordinates with slight organic scatter around the pin
      const mappedTracks = ytTracks.map((t, idx) => {
        const scatterX = (Math.sin(idx * 1.7) * 0.18);
        const scatterY = (Math.cos(idx * 2.3) * 0.18);
        const finalX = Math.max(-1, Math.min(1, x + scatterX));
        const finalY = Math.max(-1, Math.min(1, y + scatterY));

        return {
          ...t,
          mood: { x: Number(finalX.toFixed(3)), y: Number(finalY.toFixed(3)) },
          album: `Radar: ${moodLabel}`,
          recommendReason: `Sonic Radar • ${Math.round(((finalX + 1) / 2) * 100)}% Intensity • ${Math.round(((finalY + 1) / 2) * 100)}% Valence`,
        };
      });

      return corsJson(
        {
          mode: 'mood',
          x,
          y,
          moodLabel,
          query: moodKeywords,
          tracks: mappedTracks,
          count: mappedTracks.length,
        },
        undefined,
        req
      );
    }

    return corsJson({ error: `Unsupported mode: ${mode}` }, { status: 400 }, req);
  } catch (err: any) {
    console.error('[RECOMMEND API ERROR]', err);
    return corsJson({ error: 'Internal Recommendation Engine Error' }, { status: 500 }, req);
  }
}
