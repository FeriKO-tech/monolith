import { NextRequest } from 'next/server';
import { generateSyntheticWaveform } from '@/lib/waveformUtils';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { getCachedOrCoalesce, hashCacheKey } from '@/lib/serverCache';
import { isValidYtVideoId } from '@/lib/yt-stream-resolver';
import {
  extractCleanVideoId,
  getRelatedTracks,
  searchRecommendedTracksFast,
} from '@/lib/yt-recommend';
import { enrichTracksFromMetaCache } from '@/lib/trackMetaCache';
import {
  DEFAULT_MIN_ARTIST_GAP,
  isJunkRecommendationTrack,
  normalizePrimaryArtistKey,
  normalizeTrackDedupeKey,
  spaceTracksByArtist,
} from '@/lib/trackFilterUtils';
import { filterMusicOnlyTracks, isLikelyMusicTrack } from '@/lib/musicContentFilter';

const RECOMMEND_ROUTE_CACHE_VERSION = 'v2';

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

function parseNormalizedStringParam(
  raw: string | null,
  maxItems = 80,
  normalizer?: (s: string) => string
): Set<string> {
  const out = new Set<string>();
  if (!raw) return out;
  const pushVal = (val: string) => {
    if (out.size >= maxItems) return;
    const trimmed = val.trim();
    if (!trimmed) return;
    const norm = normalizer ? normalizer(trimmed) : trimmed.toLowerCase();
    if (norm) out.add(norm);
  };
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === 'string') pushVal(item);
      }
      return out;
    }
  } catch {}
  for (const part of raw.split(',')) {
    pushVal(part);
  }
  return out;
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
    } catch {}
  }
  return null;
}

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
  const duration = typeof t.duration === 'number' && t.duration > 0 ? Math.round(t.duration) : 0;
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
    bpm: typeof t.bpm === 'number' && Number.isFinite(t.bpm) && t.bpm > 0 ? Math.round(t.bpm) : 0,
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
    /* 1. MODE: RELATED (Infinite Track Radio — 100% Innertube, ZERO yt-dlp) */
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

      const dislikedArtistSet = parseNormalizedStringParam(
        searchParams.get('dislikedArtists'),
        80,
        (a) => normalizePrimaryArtistKey(a) || a.toLowerCase()
      );
      const excludeKeySet = parseNormalizedStringParam(searchParams.get('excludeKeys'), 80);
      const seedKey = normalizeTrackDedupeKey(artist, title);
      if (seedKey) excludeKeySet.add(seedKey);
      const seedTitles = title ? [title] : [];

      if (!rawId && !artist && !title) {
        return corsJson({ error: 'Missing track parameters' }, { status: 400 }, req);
      }

      const cacheKey = `rec:related:${RECOMMEND_ROUTE_CACHE_VERSION}:${hashCacheKey({
        provider,
        rawId,
        artist: artist.toLowerCase(),
        title: title.toLowerCase(),
        genre: genre.toLowerCase(),
        filter: [...filterSet].sort(),
        dislikedArtists: [...dislikedArtistSet].sort(),
        excludeKeys: [...excludeKeySet].sort().slice(0, 40),
      })}`;

      const { data: payload, cacheStatus } = await getCachedOrCoalesce(
        'recommend',
        cacheKey,
        async () => {
          let tracks: any[] = [];
          const seenTrackIds = new Set<string>();
          const seenDedupeKeys = new Set<string>(excludeKeySet);

          const pushUniqueFiltered = (candidates: any[]) => {
            for (const item of candidates) {
              if (!item?.id) continue;
              const clean = String(item.id).replace(/^(yt-|audius-)/, '');
              if (filterSet.has(item.id) || filterSet.has(clean) || seenTrackIds.has(item.id)) {
                continue;
              }
              const artistNorm = normalizePrimaryArtistKey(item.artist);
              const artistLower = (item.artist || '').trim().toLowerCase();
              if (
                (artistNorm && dislikedArtistSet.has(artistNorm)) ||
                (artistLower && dislikedArtistSet.has(artistLower))
              ) {
                continue;
              }
              if (isJunkRecommendationTrack(item.title, item.duration, seedTitles)) {
                continue;
              }
              if (
                (item.source === 'youtube' || String(item.id).startsWith('yt-')) &&
                !isLikelyMusicTrack(
                  { title: item.title, artist: item.artist, duration: item.duration },
                  { origin: 'ytmusic-song' }
                )
              ) {
                continue;
              }
              const dedupeKey = normalizeTrackDedupeKey(item.artist, item.title);
              if (dedupeKey && seenDedupeKeys.has(dedupeKey)) {
                continue;
              }
              seenTrackIds.add(item.id);
              if (dedupeKey) seenDedupeKeys.add(dedupeKey);
              tracks.push(item);
            }
          };

          if (provider === 'youtube' && (isValidYtVideoId(rawId) || artist || title)) {
            if (isValidYtVideoId(rawId)) {
              const fastRelated = await getRelatedTracks(rawId);
              pushUniqueFiltered(fastRelated);
            }

            if (tracks.length < 6) {
              const fallbackQuery = artist
                ? `${artist}${genre ? ` ${genre}` : ''}`.trim()
                : `${title} ${genre}`.trim();
              if (fallbackQuery) {
                const fastSearchTracks = await searchRecommendedTracksFast(fallbackQuery, 16, {
                  album: 'YouTube Radio Mix',
                  tags: ['youtube', 'radio'],
                  seedTitles,
                });
                pushUniqueFiltered(fastSearchTracks);
              }
            }

            tracks = filterMusicOnlyTracks(
              spaceTracksByArtist(tracks, {
                minGap: DEFAULT_MIN_ARTIST_GAP,
                maxPerArtist: 2,
                recentTailArtists: artist ? [artist] : [],
                limit: 18,
              }),
              { origin: 'ytmusic-song' }
            ).map((t) => ({
              ...t,
              recommendReason: title
                ? `Mix based on ${title}`
                : `Similar to ${artist || 'your music'}`,
            }));
          } else if (provider === 'audius') {
            const audiusData = await fetchAudius(
              `/v1/tracks/search?query=${encodeURIComponent(genre || artist || 'electronic')}&app_name=MONOLITH`
            );
            if (audiusData?.data && Array.isArray(audiusData.data)) {
              const mapped = audiusData.data.map((t: any) =>
                normalizeAudiusTrack(t, `Similar to ${artist || title || 'Audius stream'}`)
              );
              pushUniqueFiltered(mapped);
              tracks = spaceTracksByArtist(tracks, {
                minGap: DEFAULT_MIN_ARTIST_GAP,
                maxPerArtist: 2,
                recentTailArtists: artist ? [artist] : [],
                limit: 15,
              });
            }
          }

          return {
            mode: 'related',
            tracks,
            count: tracks.length,
            baseTrack: { id: rawId, artist, title },
          };
        },
        {
          shouldCache: (res) => Array.isArray(res?.tracks) && res.tracks.length > 0,
        }
      );

      const enrichedPayload = payload?.tracks
        ? { ...payload, tracks: enrichTracksFromMetaCache(payload.tracks) }
        : payload;

      return corsJson(
        enrichedPayload,
        {
          headers: {
            'X-Cache': cacheStatus,
          },
        },
        req
      );
    }

    /* ===================================================================== */
    /* 2. MODE: FOR YOU (Legacy GET Wave — 100% Innertube, ZERO yt-dlp)      */
    /* ===================================================================== */
    if (mode === 'foryou') {
      let seeds: { id?: string; artist?: string; genre?: string; title?: string }[] = [];
      let excludeIds: string[] = [];

      try {
        const rawSeeds = searchParams.get('seeds');
        if (rawSeeds) {
          const parsedSeeds = JSON.parse(rawSeeds);
          if (Array.isArray(parsedSeeds)) {
            seeds = parsedSeeds.filter(
              (item): item is { id?: string; artist?: string; genre?: string; title?: string } =>
                Boolean(item) && typeof item === 'object' && !Array.isArray(item)
            );
          }
        }
      } catch {}

      excludeIds = Array.from(parseIdFilterParam(searchParams.get('excludeIds'))).slice(0, 200);

      if (!Array.isArray(seeds) || seeds.length === 0) {
        seeds = [
          { artist: 'Kordhell', genre: 'Phonk', title: 'Murder In My Mind' },
          { artist: 'Kavinsky', genre: 'Dark Synthwave', title: 'Nightcall' },
          { artist: 'Crystal Castles', genre: 'Cyberpunk', title: 'Transgender' },
        ];
      }

      const selectedSeeds = seeds.slice(0, 3);
      const seedTitles = selectedSeeds
        .map((s) => s.title)
        .filter((v): v is string => Boolean(v));
      const cacheKey = `rec:foryou:${RECOMMEND_ROUTE_CACHE_VERSION}:${hashCacheKey({
        selectedSeeds,
        excludeIds: [...excludeIds].sort(),
      })}`;

      const { data: payload, cacheStatus } = await getCachedOrCoalesce(
        'recommend',
        cacheKey,
        async () => {
          const seedResults: any[][] = [];

          await Promise.all(
            selectedSeeds.map(async (seed) => {
              let list: any[] = [];
              const cleanId = (seed.id || '').replace(/^(yt-|audius-)/, '');

              if (isValidYtVideoId(cleanId) && !seed.id?.startsWith('audius-')) {
                list = await getRelatedTracks(cleanId);
              }

              if (list.length < 3) {
                const query = `${seed.artist || ''} ${seed.genre || 'electronic'}`.trim();
                list = await searchRecommendedTracksFast(query, 10, {
                  album: 'Recommended Single',
                  tags: ['youtube', 'recommendation'],
                  seedTitles,
                });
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

          try {
            const audiusData = await fetchAudius('/v1/tracks/trending?app_name=MONOLITH');
            if (audiusData?.data && Array.isArray(audiusData.data)) {
              const audiusPicks = audiusData.data
                .slice(0, 4)
                .map((t: any) => normalizeAudiusTrack(t, 'Decentralized Trending Wave'));
              seedResults.push(audiusPicks);
            }
          } catch {}

          const interleaved: any[] = [];
          const seenIds = new Set<string>(excludeIds);
          const seenKeys = new Set<string>();
          for (const seed of selectedSeeds) {
            const sk = normalizeTrackDedupeKey(seed.artist, seed.title);
            if (sk) seenKeys.add(sk);
          }

          const maxLen = Math.max(...seedResults.map((r) => r.length), 0);
          for (let i = 0; i < maxLen; i++) {
            for (const bucket of seedResults) {
              if (bucket[i]) {
                const track = bucket[i];
                if (seenIds.has(track.id)) continue;
                if (isJunkRecommendationTrack(track.title, track.duration, seedTitles)) continue;
                if (
                  (track.source === 'youtube' || String(track.id).startsWith('yt-')) &&
                  !isLikelyMusicTrack(
                    { title: track.title, artist: track.artist, duration: track.duration },
                    { origin: 'ytmusic-song' }
                  )
                ) {
                  continue;
                }
                const key = normalizeTrackDedupeKey(track.artist, track.title);
                if (key && seenKeys.has(key)) continue;
                seenIds.add(track.id);
                if (key) seenKeys.add(key);
                interleaved.push(track);
              }
            }
          }

          const finalTracks = spaceTracksByArtist(interleaved, {
            minGap: DEFAULT_MIN_ARTIST_GAP,
            maxPerArtist: 2,
            limit: 20,
          });

          return {
            mode: 'foryou',
            tracks: finalTracks,
            count: finalTracks.length,
            seedsUsed: selectedSeeds.length,
          };
        },
        {
          shouldCache: (res) => Array.isArray(res?.tracks) && res.tracks.length > 0,
        }
      );

      const enrichedForYou = payload?.tracks
        ? { ...payload, tracks: enrichTracksFromMetaCache(payload.tracks) }
        : payload;

      return corsJson(
        enrichedForYou,
        {
          headers: {
            'X-Cache': cacheStatus,
          },
        },
        req
      );
    }

    /* ===================================================================== */
    /* 3. MODE: MOOD (Sonic Radar Online Explorer — ZERO yt-dlp)             */
    /* ===================================================================== */
    if (mode === 'mood') {
      const x = parseFloat(searchParams.get('x') || '0');
      const y = parseFloat(searchParams.get('y') || '0');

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

      const searchKeywords = moodKeywords.trim();

      const cacheKey = `rec:mood:${RECOMMEND_ROUTE_CACHE_VERSION}:${hashCacheKey({
        x: Number(x.toFixed(1)),
        y: Number(y.toFixed(1)),
        moodKeywords: searchKeywords,
      })}`;

      const { data: payload, cacheStatus } = await getCachedOrCoalesce(
        'recommend',
        cacheKey,
        async () => {
          const ytTracks = filterMusicOnlyTracks(
            await searchRecommendedTracksFast(searchKeywords, 18, {
              album: `Radar: ${moodLabel}`,
              tags: ['youtube', 'radar'],
            }),
            { origin: 'ytmusic-song' }
          );
          const spacedTracks = spaceTracksByArtist(ytTracks, {
            minGap: DEFAULT_MIN_ARTIST_GAP,
            maxPerArtist: 2,
            limit: 14,
          });
          const mappedTracks = spacedTracks.map((t, idx) => {
            const scatterX = Math.sin(idx * 1.7) * 0.18;
            const scatterY = Math.cos(idx * 2.3) * 0.18;
            const finalX = Math.max(-1, Math.min(1, x + scatterX));
            const finalY = Math.max(-1, Math.min(1, y + scatterY));

            return {
              ...t,
              mood: { x: Number(finalX.toFixed(3)), y: Number(finalY.toFixed(3)) },
              album: `Radar: ${moodLabel}`,
              recommendReason: `Sonic Radar • ${Math.round(((finalX + 1) / 2) * 100)}% Intensity • ${Math.round(((finalY + 1) / 2) * 100)}% Valence`,
            };
          });

          return {
            mode: 'mood',
            x,
            y,
            moodLabel,
            query: moodKeywords,
            tracks: mappedTracks,
            count: mappedTracks.length,
          };
        },
        {
          shouldCache: (res) => Array.isArray(res?.tracks) && res.tracks.length > 0,
        }
      );

      const enrichedMoodPayload = payload?.tracks
        ? { ...payload, tracks: enrichTracksFromMetaCache(payload.tracks) }
        : payload;

      return corsJson(
        enrichedMoodPayload,
        {
          headers: {
            'X-Cache': cacheStatus,
          },
        },
        req
      );
    }

    return corsJson({ error: `Unsupported mode: ${mode}` }, { status: 400 }, req);
  } catch (err: any) {
    console.error('[RECOMMEND API ERROR]', err);
    return corsJson({ error: 'Internal Recommendation Engine Error' }, { status: 500 }, req);
  }
}
