import { NextRequest } from 'next/server';
import { generateSyntheticWaveform } from '@/lib/waveformUtils';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonWithLimit,
  REQUEST_BODY_LIMITS,
} from '@/lib/requestGuard';
import { getCachedOrCoalesce, hashCacheKey } from '@/lib/serverCache';
import { isValidYtVideoId } from '@/lib/yt-stream-resolver';
import {
  extractCleanVideoId,
  getRelatedTracks,
  searchRecommendedTracksFast,
} from '@/lib/yt-recommend';
import { fetchArtistProfile, ArtistSummary } from '@/lib/yt-music-helpers';
import {
  getSoundCloudRelatedTracks,
  isValidSoundCloudTrackId,
} from '@/lib/soundcloud';
import {
  normalizeRadioFilter,
  RadioFilter,
  rankAndMixDualGraphRadio,
} from '@/lib/radioRanker';
import { enrichTracksFromMetaCache } from '@/lib/trackMetaCache';
import {
  DEFAULT_MIN_ARTIST_GAP,
  isJunkRecommendationTrack,
  normalizePrimaryArtistKey,
  normalizeTrackDedupeKey,
  spaceTracksByArtist,
} from '@/lib/trackFilterUtils';
import { filterMusicOnlyTracks, isLikelyMusicTrack } from '@/lib/musicContentFilter';

const RECOMMEND_ROUTE_CACHE_VERSION = 'v3';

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

function sanitizeStringList(raw: unknown, maxItems: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed.slice(0, 140));
    if (out.length >= maxItems) break;
  }
  return out;
}

function withSoftTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    promise
      .then((val) => resolve(val))
      .catch(() => resolve(fallback))
      .finally(() => {
        if (timer) clearTimeout(timer);
      });
  });
}

interface DualGraphRequestInput {
  mode: 'radio' | 'related';
  seedId: string;
  provider: string;
  title: string;
  artist: string;
  genre: string;
  filter: RadioFilter;
  familiarIds: string[];
  familiarArtists: string[];
  excludeIds: string[];
  excludeKeys: string[];
  dislikedIds: string[];
  dislikedArtists: string[];
  skippedArtists: string[];
  limit: number;
}

function buildSimilarArtistsList(
  tracks: any[],
  seedArtist: string,
  profileRelatedArtists: ArtistSummary[] = [],
  maxCount = 8
): ArtistSummary[] {
  const seedNorm = normalizePrimaryArtistKey(seedArtist);
  const out: ArtistSummary[] = [];
  const seenNorm = new Set<string>();
  if (seedNorm) seenNorm.add(seedNorm);

  const pushArtist = (cand: ArtistSummary) => {
    if (out.length >= maxCount) return;
    const cleanName = (cand.name || '').trim();
    if (!cleanName || /^(?:youtube|soundcloud|various|unknown)/i.test(cleanName)) return;
    const norm = normalizePrimaryArtistKey(cleanName);
    if (!norm || seenNorm.has(norm)) return;
    seenNorm.add(norm);
    out.push({
      ...cand,
      name: cleanName,
    });
  };

  for (const rel of profileRelatedArtists) {
    pushArtist(rel);
  }

  for (const tr of tracks) {
    if (out.length >= maxCount) break;
    const primaryName = (tr?.artist || '')
      .split(/,|&|\b(?:feat|ft|featuring)\b|\s\/\s/i)[0]
      ?.trim();
    if (!primaryName) continue;
    const isSc = tr?.source === 'soundcloud' || String(tr?.id || '').startsWith('sc-');
    pushArtist({
      id:
        (typeof tr?.artistId === 'string' && tr.artistId.trim()) ||
        `artist-ref-${normalizePrimaryArtistKey(primaryName).replace(/\s+/g, '-')}`,
      name: primaryName,
      avatarUrl: typeof tr?.coverUrl === 'string' ? tr.coverUrl : undefined,
      source: isSc ? 'soundcloud' : 'youtube',
      ...(typeof tr?.artistUrl === 'string' ? { artistUrl: tr.artistUrl } : {}),
    });
  }

  return out;
}

async function handleDualGraphRecommend(req: NextRequest, input: DualGraphRequestInput) {
  const {
    mode,
    seedId,
    provider,
    title,
    artist,
    genre,
    filter,
    familiarIds,
    familiarArtists,
    excludeIds,
    excludeKeys,
    dislikedIds,
    dislikedArtists,
    skippedArtists,
    limit,
  } = input;

  if (!seedId && !artist && !title) {
    return corsJson({ error: 'Missing track parameters' }, { status: 400 }, req);
  }

  const scIdCandidate = seedId.replace(/^sc-(?:cat-)?/, '');
  const isScSeed =
    (seedId.startsWith('sc-') || provider === 'soundcloud') &&
    isValidSoundCloudTrackId(scIdCandidate);
  const ytVideoId = !isScSeed ? extractCleanVideoId(seedId) : null;
  const isAudiusSeed = provider === 'audius' || seedId.startsWith('audius-');

  const cacheKey = `rec:dual:${RECOMMEND_ROUTE_CACHE_VERSION}:${hashCacheKey({
    mode,
    seedId,
    provider,
    artist: artist.toLowerCase(),
    title: title.toLowerCase(),
    genre: genre.toLowerCase(),
    filter,
    limit,
    familiarIds: [...familiarIds].sort().slice(0, 30),
    familiarArtists: [...familiarArtists].sort().slice(0, 12),
    excludeIds: [...excludeIds].sort().slice(0, 30),
    dislikedIds: [...dislikedIds].sort().slice(0, 40),
    dislikedArtists: [...dislikedArtists].sort().slice(0, 25),
    skippedArtists: [...skippedArtists].sort().slice(0, 15),
  })}`;

  const { data: payload, cacheStatus } = await getCachedOrCoalesce(
    'recommend',
    cacheKey,
    async () => {
      let youtubeTracks: any[] = [];
      let soundcloudTracks: any[] = [];
      let profileRelatedArtists: ArtistSummary[] = [];

      const seedTitles = title ? [title] : [];
      const shouldQuerySoundCloudWeave =
        mode === 'related' ||
        filter === 'all' ||
        filter === 'discover' ||
        filter === 'underground' ||
        filter === 'energy' ||
        filter === 'chill';

      if (isScSeed) {
        // SoundCloud seed: SC related primary + parallel YT Music fill up to 20 tracks (<= 2.4s budget)
        const scPromise = withSoftTimeout(
          getSoundCloudRelatedTracks(scIdCandidate, {
            limit: 18,
            timeoutMs: 2250,
            signal: req.signal,
          }),
          2350,
          []
        );

        const ytQuery = artist && title ? `${artist} ${title}` : artist || title || genre;
        const ytPromise = ytQuery
          ? withSoftTimeout(
              searchRecommendedTracksFast(ytQuery, 14, {
                album: 'Radio Mix',
                tags: ['youtube', 'radio'],
                seedTitles,
              }),
              2000,
              []
            )
          : Promise.resolve([]);

        const artistRelPromise =
          mode === 'related' && artist
            ? withSoftTimeout(
                fetchArtistProfile({ name: artist }).then((p) => p?.relatedArtists || []),
                1500,
                []
              )
            : Promise.resolve([]);

        const [scRes, ytRes, relArtRes] = await Promise.all([
          scPromise,
          ytPromise,
          artistRelPromise,
        ]);

        soundcloudTracks = scRes;
        youtubeTracks = filterMusicOnlyTracks(ytRes, { origin: 'ytmusic-song' });
        profileRelatedArtists = relArtRes;
      } else if (isAudiusSeed) {
        const [audiusData, scRes] = await Promise.all([
          withSoftTimeout(
            fetchAudius(
              `/v1/tracks/search?query=${encodeURIComponent(
                genre || artist || 'electronic'
              )}&app_name=MONOLITH`
            ),
            2000,
            null
          ),
          artist || title
            ? withSoftTimeout(
                getSoundCloudRelatedTracks(
                  { title, artist },
                  { limit: 8, timeoutMs: 2100, signal: req.signal }
                ),
                2200,
                []
              )
            : Promise.resolve([]),
        ]);
        if (audiusData?.data && Array.isArray(audiusData.data)) {
          youtubeTracks = audiusData.data.map((t: any) =>
            normalizeAudiusTrack(t, `Similar to ${artist || title || 'Audius stream'}`)
          );
        }
        soundcloudTracks = scRes;
      } else {
        // YouTube / Catalog seed: YT Music Up Next + parallel SoundCloud Related weave (<= 2.4s budget)
        const ytUpNextPromise =
          ytVideoId && isValidYtVideoId(ytVideoId)
            ? withSoftTimeout(getRelatedTracks(ytVideoId), 2250, [])
            : Promise.resolve([]);

        const scWeavePromise =
          shouldQuerySoundCloudWeave && (title || artist)
            ? withSoftTimeout(
                getSoundCloudRelatedTracks(
                  { title, artist },
                  {
                    limit: filter === 'underground' ? 14 : 8,
                    timeoutMs: 2200,
                    signal: req.signal,
                  }
                ),
                2300,
                []
              )
            : Promise.resolve([]);

        const artistRelPromise =
          mode === 'related' && artist
            ? withSoftTimeout(
                fetchArtistProfile({ name: artist }).then((p) => p?.relatedArtists || []),
                1500,
                []
              )
            : Promise.resolve([]);

        const [ytUpNext, scWeave, relArtRes] = await Promise.all([
          ytUpNextPromise,
          scWeavePromise,
          artistRelPromise,
        ]);

        youtubeTracks = filterMusicOnlyTracks(ytUpNext, { origin: 'ytmusic-song' });
        soundcloudTracks = scWeave;
        profileRelatedArtists = relArtRes;

        if (youtubeTracks.length < 6 && !req.signal.aborted) {
          const fallbackQuery = artist
            ? `${artist}${genre ? ` ${genre}` : ''}`.trim()
            : `${title} ${genre}`.trim();
          if (fallbackQuery) {
            const fastSearchTracks = await withSoftTimeout(
              searchRecommendedTracksFast(fallbackQuery, 16, {
                album: 'YouTube Radio Mix',
                tags: ['youtube', 'radio'],
                seedTitles,
              }),
              1600,
              []
            );
            youtubeTracks = [
              ...youtubeTracks,
              ...filterMusicOnlyTracks(fastSearchTracks, { origin: 'ytmusic-song' }),
            ];
          }
        }
      }

      // Enrich candidates with cached BPM/duration BEFORE ranking so energy/chill filters use real BPMs
      const enrichedYt = enrichTracksFromMetaCache(youtubeTracks);
      const enrichedSc = enrichTracksFromMetaCache(soundcloudTracks);

      const ranked = rankAndMixDualGraphRadio({
        youtubeTracks: enrichedYt,
        soundcloudTracks: enrichedSc,
        options: {
          filter,
          seedId,
          seedArtist: artist,
          seedTitle: title,
          seedSource: isScSeed ? 'soundcloud' : isAudiusSeed ? 'other' : 'youtube',
          familiarIds,
          familiarArtists,
          excludeIds,
          excludeKeys,
          dislikedIds,
          dislikedArtists,
          skippedArtists,
          limit,
        },
      });

      const reasonLabel = title
        ? `Mix based on ${title}`
        : `Similar to ${artist || 'your music'}`;

      const finalTracks = ranked.tracks.map((tr) => ({
        ...tr,
        recommendReason: tr.recommendReason || reasonLabel,
      }));

      const similarArtists = buildSimilarArtistsList(
        finalTracks,
        artist,
        profileRelatedArtists,
        8
      );

      const radioTitle =
        artist && title
          ? `${artist} - ${title}`
          : title || artist || 'ECHOLITH Radio';

      return {
        mode,
        tracks: finalTracks,
        count: finalTracks.length,
        similarArtists,
        radioTitle,
        filter,
        sourceMix: ranked.sourceMix,
        baseTrack: { id: seedId, artist, title },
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

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const blocked = guardApiRequest(req, 'recommend', RATE_LIMITS.recommend);
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await readJsonWithLimit<unknown>(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return corsJson({ error: 'Invalid JSON payload' }, { status: 400 }, req);
  }

  const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const rawMode = typeof obj.mode === 'string' ? obj.mode.trim().toLowerCase() : 'radio';
  const mode: 'radio' | 'related' = rawMode === 'related' ? 'related' : 'radio';
  const seedId =
    typeof obj.seedId === 'string'
      ? obj.seedId.trim()
      : typeof obj.id === 'string'
      ? obj.id.trim()
      : '';
  const provider =
    typeof obj.provider === 'string' ? obj.provider.trim().toLowerCase() : 'auto';
  const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 160) : '';
  const artist = typeof obj.artist === 'string' ? obj.artist.trim().slice(0, 160) : '';
  const genre = typeof obj.genre === 'string' ? obj.genre.trim().slice(0, 80) : '';
  const filter = normalizeRadioFilter(obj.filter);
  const rawLimit = Number(obj.limit);
  const limit = Number.isFinite(rawLimit)
    ? Math.max(6, Math.min(25, Math.round(rawLimit)))
    : mode === 'related'
    ? 12
    : 20;

  try {
    return await handleDualGraphRecommend(req, {
      mode,
      seedId,
      provider,
      title,
      artist,
      genre,
      filter,
      familiarIds: sanitizeStringList(obj.familiarIds, 40),
      familiarArtists: sanitizeStringList(obj.familiarArtists, 15),
      excludeIds: sanitizeStringList(obj.excludeIds, 60),
      excludeKeys: sanitizeStringList(obj.excludeKeys, 50),
      dislikedIds: sanitizeStringList(obj.dislikedIds, 80),
      dislikedArtists: sanitizeStringList(obj.dislikedArtists, 40),
      skippedArtists: sanitizeStringList(obj.skippedArtists, 20),
      limit,
    });
  } catch (err) {
    console.error('[RECOMMEND POST ERROR]', err);
    return corsJson({ error: 'Internal Recommendation Engine Error' }, { status: 500 }, req);
  }
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'recommend', RATE_LIMITS.recommend);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const mode = searchParams.get('mode') || 'foryou';

  try {
    /* ===================================================================== */
    /* 1. MODE: RELATED / RADIO (Dual Graph YT Music + SoundCloud Related)   */
    /* ===================================================================== */
    if (mode === 'related' || mode === 'radio') {
      const provider = (searchParams.get('provider') || 'auto').toLowerCase();
      const rawSeedId = (
        searchParams.get('seedId') ||
        searchParams.get('id') ||
        ''
      ).trim();
      const artist = (searchParams.get('artist') || '').trim().slice(0, 160);
      const title = (searchParams.get('title') || '').trim().slice(0, 160);
      const genre = (searchParams.get('genre') || '').trim().slice(0, 80);
      const filter = normalizeRadioFilter(searchParams.get('filter'));
      const rawLimit = Number(searchParams.get('limit'));
      const limit =
        Number.isFinite(rawLimit) && rawLimit > 0
          ? Math.max(6, Math.min(25, Math.round(rawLimit)))
          : mode === 'related'
          ? 12
          : 20;

      return await handleDualGraphRecommend(req, {
        mode: mode === 'related' ? 'related' : 'radio',
        seedId: rawSeedId,
        provider,
        title,
        artist,
        genre,
        filter,
        familiarIds: Array.from(parseIdFilterParam(searchParams.get('familiarIds'))).slice(0, 40),
        familiarArtists: Array.from(
          parseNormalizedStringParam(searchParams.get('familiarArtists'), 15)
        ),
        excludeIds: Array.from(parseIdFilterParam(searchParams.get('excludeIds'))).slice(0, 60),
        excludeKeys: Array.from(parseNormalizedStringParam(searchParams.get('excludeKeys'), 50)),
        dislikedIds: Array.from(parseIdFilterParam(searchParams.get('dislikedIds'))).slice(0, 80),
        dislikedArtists: Array.from(
          parseNormalizedStringParam(searchParams.get('dislikedArtists'), 40)
        ),
        skippedArtists: Array.from(
          parseNormalizedStringParam(searchParams.get('skippedArtists'), 20)
        ),
        limit,
      });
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
