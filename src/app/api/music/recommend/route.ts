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
  searchSoundCloudTracks,
} from '@/lib/soundcloud';
import {
  balanceRadarDualSourceTracks,
  clampCoord,
  estimateTrackRadarCoords,
  fetchRadarSoundCloudWithFallback,
  getRadarVectorProfile,
  isValidRadarTrack,
  scoreTrackForRadarVector,
  type RadarScopeMode,
} from '@/lib/sonicRadarEngine';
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

interface AudiusRawTrack {
  id: string;
  title?: string;
  duration?: number;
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

interface AudiusApiResponse {
  data?: AudiusRawTrack[];
}

interface RecommendTrackItem {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
  album: string;
  genre: string;
  bpm: number;
  duration: number;
  mood: { x: number; y: number };
  tags: string[];
  coverSeed: number;
  coverUrl?: string;
  coverFallbacks?: string[];
  waveform: number[];
  streamUrl: string;
  source?: string;
  catalogMeta?: boolean;
  externalUrl?: string;
  bitrate?: string;
  sampleRate?: string;
  recommendReason?: string;
}

async function fetchAudius(endpoint: string): Promise<AudiusApiResponse | null> {
  for (const host of AUDIUS_HOSTS) {
    try {
      const res = await fetch(`${host}${endpoint}`, {
        headers: { Accept: 'application/json' },
        next: { revalidate: 60 },
      });
      if (res.ok) {
        return (await res.json()) as AudiusApiResponse;
      }
    } catch {}
  }
  return null;
}

function normalizeAudiusTrack(t: AudiusRawTrack, reason?: string): RecommendTrackItem {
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
  tracks: Array<{
    id?: string;
    artist?: string;
    artistId?: string;
    artistUrl?: string;
    coverUrl?: string;
    source?: string;
  }>,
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
      let youtubeTracks: RecommendTrackItem[] = [];
      let soundcloudTracks: RecommendTrackItem[] = [];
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
              )}&app_name=ECHOLITH`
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
          youtubeTracks = audiusData.data.map((t) =>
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
      // Avoid pinning transient SoundCloud timeouts ("SC 0") into the shared LRU cache
      shouldCache: (res) =>
        Array.isArray(res?.tracks) &&
        res.tracks.length > 0 &&
        (res.sourceMix?.soundcloud ?? 0) > 0,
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

interface PersonalizedRadarInput {
  radarScope: Exclude<RadarScopeMode, 'vault'>;
  x: number;
  y: number;
  seeds: Array<{ id: string; title?: string; artist?: string; weight?: number }>;
  currentTrack: {
    id: string;
    title: string;
    artist: string;
    genre: string;
    source: string;
  } | null;
  favoriteArtists: string[];
  familiarIds: string[];
  familiarArtists: string[];
  dislikedIds: string[];
  dislikedArtists: string[];
  excludeIds: string[];
  limit: number;
}

async function handlePersonalizedRadarRecommend(
  req: NextRequest,
  input: PersonalizedRadarInput
) {
  const x = clampCoord(input.x);
  const y = clampCoord(input.y);
  const vector = getRadarVectorProfile(x, y);
  const effectiveScope: Exclude<RadarScopeMode, 'vault'> =
    input.radarScope === 'track' && !input.currentTrack ? 'taste' : input.radarScope;

  const favoriteArtistSet = new Set(
    input.favoriteArtists
      .map((a) => normalizePrimaryArtistKey(a))
      .filter(Boolean)
  );
  const familiarArtistSet = new Set(
    input.familiarArtists
      .map((a) => normalizePrimaryArtistKey(a))
      .filter(Boolean)
  );
  const familiarIdSet = new Set<string>();
  for (const rawId of input.familiarIds) {
    familiarIdSet.add(rawId);
    const clean = extractCleanVideoId(rawId);
    if (clean) {
      familiarIdSet.add(clean);
      familiarIdSet.add(`yt-${clean}`);
    }
  }
  const dislikedIdSet = new Set<string>();
  for (const rawId of input.dislikedIds) {
    dislikedIdSet.add(rawId);
    const clean = extractCleanVideoId(rawId);
    if (clean) {
      dislikedIdSet.add(clean);
      dislikedIdSet.add(`yt-${clean}`);
    }
  }
  const dislikedArtistSet = new Set(
    input.dislikedArtists
      .map((a) => normalizePrimaryArtistKey(a))
      .filter(Boolean)
  );
  const excludeIdSet = new Set<string>();
  for (const rawId of input.excludeIds) {
    excludeIdSet.add(rawId);
    const clean = extractCleanVideoId(rawId);
    if (clean) {
      excludeIdSet.add(clean);
      excludeIdSet.add(`yt-${clean}`);
    }
  }
  if (input.currentTrack?.id && effectiveScope === 'track') {
    excludeIdSet.add(input.currentTrack.id);
    const cleanCur = extractCleanVideoId(input.currentTrack.id);
    if (cleanCur) {
      excludeIdSet.add(cleanCur);
      excludeIdSet.add(`yt-${cleanCur}`);
    }
  }

  const cacheKey = `rec:radar:v5:${hashCacheKey({
    scope: effectiveScope,
    x: Number(x.toFixed(1)),
    y: Number(y.toFixed(1)),
    seeds: input.seeds.slice(0, 3).map((s) => s.id),
    cur: effectiveScope === 'track' ? input.currentTrack?.id || '' : '',
    fav: input.favoriteArtists.slice(0, 4).map((a) => a.toLowerCase()),
    disliked: [...dislikedIdSet].slice(0, 20).sort(),
    limit: input.limit,
  })}`;

  const { data: payload, cacheStatus } = await getCachedOrCoalesce(
    'recommend',
    cacheKey,
    async () => {
      const targetScRatio =
        effectiveScope === 'discover'
          ? Math.max(0.45, vector.soundcloudRatio)
          : vector.soundcloudRatio;
      const scFetchLimit = Math.max(6, Math.min(14, Math.round(input.limit * targetScRatio) + 5));

      const topFavArtist =
        input.favoriteArtists.find(
          (a) => a.trim().length >= 2 && !dislikedArtistSet.has(normalizePrimaryArtistKey(a))
        ) ||
        input.seeds.find((s) => s.artist && s.artist.trim().length >= 2)?.artist ||
        '';

      const tasks: Array<
        Promise<{ origin: 'seed' | 'yt-vibe' | 'sc-vibe' | 'sc-rel'; tracks: RecommendTrackItem[] }>
      > = [];

      if (effectiveScope === 'track' && input.currentTrack) {
        const cur = input.currentTrack;
        const scCandidate = cur.id.replace(/^sc-(?:cat-)?/, '');
        const isScCur =
          (cur.source === 'soundcloud' || cur.id.startsWith('sc-')) &&
          isValidSoundCloudTrackId(scCandidate);
        const ytCurId = !isScCur ? extractCleanVideoId(cur.id) : null;

        if (ytCurId) {
          tasks.push(
            withSoftTimeout(getRelatedTracks(ytCurId), 2300, []).then((tracks) => ({
              origin: 'seed' as const,
              tracks,
            }))
          );
        } else if (isScCur) {
          tasks.push(
            withSoftTimeout(
              getSoundCloudRelatedTracks(scCandidate, { limit: 14, timeoutMs: 2200 }),
              2300,
              []
            ).then((tracks) => ({ origin: 'sc-rel' as const, tracks }))
          );
        }

        const shiftQuery =
          vector.quadrant === 'balanced'
            ? `${cur.artist} ${cur.title}`.trim()
            : `${cur.artist} ${vector.artistShiftToken}`.trim();
        tasks.push(
          withSoftTimeout(
            searchRecommendedTracksFast(shiftQuery || vector.ytKeywords, 14, {
              album: 'Sonic Radar',
              tags: ['youtube', 'radar'],
              budgetMs: 2200,
            }),
            2400,
            []
          ).then((tracks) => ({ origin: 'yt-vibe' as const, tracks }))
        );

        const scShiftQuery = `${cur.artist} ${vector.scKeywords}`.trim();
        tasks.push(
          withSoftTimeout(
            fetchRadarSoundCloudWithFallback({
              vector,
              primaryQuery: scShiftQuery,
              minValidCount: Math.min(4, scFetchLimit),
              limit: scFetchLimit,
              searchFn: (q, lim) =>
                searchSoundCloudTracks(q, {
                  limit: lim,
                  timeoutMs: 3200,
                  signal: req.signal,
                }),
            }),
            3800,
            []
          ).then((tracks) => ({ origin: 'sc-vibe' as const, tracks }))
        );
      } else if (effectiveScope === 'discover') {
        // Maximize unfamiliar tracks + SoundCloud underground in the chosen quadrant
        const ytSeed = input.seeds.find((s) => Boolean(extractCleanVideoId(s.id)));
        const ytSeedId = ytSeed ? extractCleanVideoId(ytSeed.id) : null;
        if (ytSeedId) {
          tasks.push(
            withSoftTimeout(getRelatedTracks(ytSeedId), 2100, []).then((tracks) => ({
              origin: 'seed' as const,
              tracks,
            }))
          );
        }
        tasks.push(
          withSoftTimeout(
            searchRecommendedTracksFast(vector.ytKeywords, 16, {
              album: 'Sonic Radar',
              tags: ['youtube', 'radar', 'discover'],
              budgetMs: 2200,
            }),
            2400,
            []
          ).then((tracks) => ({ origin: 'yt-vibe' as const, tracks }))
        );
        const discoverScLimit = Math.max(10, scFetchLimit);
        tasks.push(
          withSoftTimeout(
            fetchRadarSoundCloudWithFallback({
              vector,
              primaryQuery: vector.scKeywords,
              minValidCount: Math.min(5, discoverScLimit),
              limit: discoverScLimit,
              searchFn: (q, lim) =>
                searchSoundCloudTracks(q, {
                  limit: lim,
                  timeoutMs: 3200,
                  signal: req.signal,
                }),
            }),
            3800,
            []
          ).then((tracks) => ({ origin: 'sc-vibe' as const, tracks }))
        );
      } else {
        // Default: 'taste' ("My Taste") - anchor on user's top tasteEngine seeds + quadrant bias
        const activeSeeds = input.seeds.slice(0, 2);
        for (const seed of activeSeeds) {
          const scSeedId = seed.id.replace(/^sc-(?:cat-)?/, '');
          if (seed.id.startsWith('sc-') && isValidSoundCloudTrackId(scSeedId)) {
            tasks.push(
              withSoftTimeout(
                getSoundCloudRelatedTracks(scSeedId, { limit: 10, timeoutMs: 2500 }),
                2700,
                []
              ).then((tracks) => ({ origin: 'sc-rel' as const, tracks }))
            );
          } else {
            const cleanYt = extractCleanVideoId(seed.id);
            if (cleanYt) {
              tasks.push(
                withSoftTimeout(getRelatedTracks(cleanYt), 2100, []).then((tracks) => ({
                  origin: 'seed' as const,
                  tracks,
                }))
              );
            }
          }
        }

        // Personalized quadrant shift query: combine user's favorite artist with quadrant vibe when shifted
        const ytVibeQuery =
          topFavArtist && vector.quadrant !== 'balanced'
            ? `${topFavArtist} ${vector.artistShiftToken}`
            : vector.ytKeywords;
        tasks.push(
          withSoftTimeout(
            searchRecommendedTracksFast(ytVibeQuery, 14, {
              album: 'Sonic Radar',
              tags: ['youtube', 'radar'],
              budgetMs: 2200,
            }),
            2400,
            []
          ).then((tracks) => ({ origin: 'yt-vibe' as const, tracks }))
        );

        // Also pull pure quadrant tracks when shifted far from center so extreme corners always transform the sound
        if (Math.abs(x) > 0.45 || Math.abs(y) > 0.45) {
          tasks.push(
            withSoftTimeout(
              searchRecommendedTracksFast(vector.ytKeywords, 10, {
                album: 'Sonic Radar',
                tags: ['youtube', 'radar'],
                budgetMs: 2100,
              }),
              2300,
              []
            ).then((tracks) => ({ origin: 'yt-vibe' as const, tracks }))
          );
        }

        const scVibeQuery =
          topFavArtist && (vector.quadrant === 'dark-energetic' || vector.quadrant === 'dark-calm')
            ? `${topFavArtist} ${vector.scKeywords}`
            : vector.scKeywords;
        tasks.push(
          withSoftTimeout(
            fetchRadarSoundCloudWithFallback({
              vector,
              primaryQuery: scVibeQuery,
              minValidCount: Math.min(4, scFetchLimit),
              limit: scFetchLimit,
              searchFn: (q, lim) =>
                searchSoundCloudTracks(q, {
                  limit: lim,
                  timeoutMs: 3200,
                  signal: req.signal,
                }),
            }),
            3800,
            []
          ).then((tracks) => ({ origin: 'sc-vibe' as const, tracks }))
        );
      }

      const settled = await Promise.all(tasks);
      const rawPool: Array<{ track: RecommendTrackItem; baseRank: number }> = [];

      for (const bucket of settled) {
        const originBoost =
          bucket.origin === 'seed' || bucket.origin === 'sc-rel'
            ? effectiveScope === 'discover'
              ? 8
              : 13
            : bucket.origin === 'sc-vibe'
            ? vector.soundcloudRatio >= 0.4 || effectiveScope === 'discover'
              ? 12
              : 9.5
            : 11;
        bucket.tracks.forEach((tr, idx) => {
          rawPool.push({
            track: tr,
            baseRank: originBoost - idx * 0.25,
          });
        });
      }

      // Enrich cached durations & BPMs BEFORE strict radar filtering and vector scoring
      const enrichedTracks = enrichTracksFromMetaCache(rawPool.map((p) => p.track));
      const seedArtistNorm = input.currentTrack?.artist
        ? normalizePrimaryArtistKey(input.currentTrack.artist)
        : undefined;

      const dedupedScored: Array<{ track: RecommendTrackItem; score: number; isSc: boolean }> = [];
      const seenIds = new Set<string>();
      const seenKeys = new Set<string>();

      for (let i = 0; i < enrichedTracks.length; i++) {
        const tr = enrichedTracks[i];
        const baseRank = rawPool[i]?.baseRank ?? 10;
        if (!tr?.id || seenIds.has(tr.id)) continue;

        const cleanYtId = extractCleanVideoId(tr.id);
        if (
          dislikedIdSet.has(tr.id) ||
          (cleanYtId && dislikedIdSet.has(cleanYtId)) ||
          excludeIdSet.has(tr.id) ||
          (cleanYtId && excludeIdSet.has(cleanYtId))
        ) {
          continue;
        }

        const primaryArtistNorm = normalizePrimaryArtistKey(tr.artist || '');
        if (primaryArtistNorm && dislikedArtistSet.has(primaryArtistNorm)) continue;

        if (!isValidRadarTrack(tr)) continue;
        if (isJunkRecommendationTrack(tr.title, tr.duration)) continue;

        const isSc = tr.source === 'soundcloud' || String(tr.id).startsWith('sc-');
        if (
          !isSc &&
          !isLikelyMusicTrack(
            { title: tr.title, artist: tr.artist, duration: tr.duration },
            { origin: 'ytmusic-song' }
          )
        ) {
          continue;
        }

        const dedupeKey = normalizeTrackDedupeKey(tr.artist, tr.title);
        if (dedupeKey && seenKeys.has(dedupeKey)) continue;

        seenIds.add(tr.id);
        if (cleanYtId) seenIds.add(cleanYtId);
        if (dedupeKey) seenKeys.add(dedupeKey);

        const score = scoreTrackForRadarVector(tr, vector, {
          radarScope: effectiveScope,
          favoriteArtists: favoriteArtistSet,
          familiarArtists: familiarArtistSet,
          familiarIds: familiarIdSet,
          seedArtistNorm,
          baseRankScore: baseRank,
        });

        dedupedScored.push({ track: tr, score, isSc });
      }

      // Balance YouTube vs SoundCloud according to quadrant + scope ratio
      const ytRanked = dedupedScored.filter((c) => !c.isSc).sort((a, b) => b.score - a.score);
      const scRanked = dedupedScored.filter((c) => c.isSc).sort((a, b) => b.score - a.score);

      const mergedOrdered = balanceRadarDualSourceTracks({
        ytRanked,
        scRanked,
        limit: input.limit,
        targetScRatio,
      });

      const spaced = spaceTracksByArtist(mergedOrdered, {
        minGap: DEFAULT_MIN_ARTIST_GAP,
        maxPerArtist: 2,
        limit: input.limit,
      });

      let ytCount = 0;
      let scCount = 0;
      const mappedTracks = spaced.map((tr, idx) => {
        const isSc = tr.source === 'soundcloud' || String(tr.id).startsWith('sc-');
        if (isSc) scCount += 1;
        else ytCount += 1;
        const coords = estimateTrackRadarCoords(tr, x, y, idx, spaced.length);
        return {
          ...tr,
          mood: coords,
          recommendReason: `Sonic Radar · ${vector.quadrant}`,
        };
      });

      return {
        mode: 'radar',
        radarScope: effectiveScope,
        x,
        y,
        quadrant: vector.quadrant,
        zoneKey: vector.zoneKey,
        radioFilter: vector.radioFilter,
        sourceMix: { youtube: ytCount, soundcloud: scCount },
        tracks: mappedTracks,
        count: mappedTracks.length,
      };
    },
    {
      // Avoid pinning transient SoundCloud timeouts ("SC 0") into the shared LRU cache
      shouldCache: (res) =>
        Array.isArray(res?.tracks) &&
        res.tracks.length > 0 &&
        (res.sourceMix?.soundcloud ?? 0) > 0,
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

  if (rawMode === 'radar') {
    const rawScope = typeof obj.radarScope === 'string' ? obj.radarScope.trim().toLowerCase() : 'taste';
    const radarScope: Exclude<RadarScopeMode, 'vault'> =
      rawScope === 'track' || rawScope === 'discover' ? rawScope : 'taste';
    const x = Number(obj.x ?? 0);
    const y = Number(obj.y ?? 0);
    const rawLimit = Number(obj.limit);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(8, Math.min(24, Math.round(rawLimit)))
      : 18;

    const rawSeeds = Array.isArray(obj.seeds) ? obj.seeds : [];
    const seeds: PersonalizedRadarInput['seeds'] = [];
    for (const item of rawSeeds) {
      if (!item || typeof item !== 'object') continue;
      const sObj = item as Record<string, unknown>;
      const id = typeof sObj.id === 'string' ? sObj.id.trim() : '';
      if (!id) continue;
      seeds.push({
        id,
        title: typeof sObj.title === 'string' ? sObj.title.trim().slice(0, 140) : undefined,
        artist: typeof sObj.artist === 'string' ? sObj.artist.trim().slice(0, 100) : undefined,
        weight: Number.isFinite(Number(sObj.weight)) ? Number(sObj.weight) : 1,
      });
      if (seeds.length >= 6) break;
    }

    let currentTrack: PersonalizedRadarInput['currentTrack'] = null;
    if (obj.currentTrack && typeof obj.currentTrack === 'object') {
      const ct = obj.currentTrack as Record<string, unknown>;
      const ctId = typeof ct.id === 'string' ? ct.id.trim() : '';
      const ctTitle = typeof ct.title === 'string' ? ct.title.trim().slice(0, 160) : '';
      const ctArtist = typeof ct.artist === 'string' ? ct.artist.trim().slice(0, 160) : '';
      if (ctId || ctTitle || ctArtist) {
        currentTrack = {
          id: ctId,
          title: ctTitle,
          artist: ctArtist,
          genre: typeof ct.genre === 'string' ? ct.genre.trim().slice(0, 80) : '',
          source: typeof ct.source === 'string' ? ct.source.trim().toLowerCase() : 'youtube',
        };
      }
    }

    try {
      return await handlePersonalizedRadarRecommend(req, {
        radarScope,
        x,
        y,
        seeds,
        currentTrack,
        favoriteArtists: sanitizeStringList(obj.favoriteArtists, 20),
        familiarIds: sanitizeStringList(obj.familiarIds, 60),
        familiarArtists: sanitizeStringList(obj.familiarArtists, 20),
        dislikedIds: sanitizeStringList(obj.dislikedIds, 80),
        dislikedArtists: sanitizeStringList(obj.dislikedArtists, 40),
        excludeIds: sanitizeStringList(obj.excludeIds, 60),
        limit,
      });
    } catch (err) {
      console.error('[RADAR POST ERROR]', err);
      return corsJson({ error: 'Internal Radar Engine Error' }, { status: 500 }, req);
    }
  }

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
          const seedResults: RecommendTrackItem[][] = [];

          await Promise.all(
            selectedSeeds.map(async (seed) => {
              let list: RecommendTrackItem[] = [];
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
            const audiusData = await fetchAudius('/v1/tracks/trending?app_name=ECHOLITH');
            if (audiusData?.data && Array.isArray(audiusData.data)) {
              const audiusPicks = audiusData.data
                .slice(0, 4)
                .map((t) => normalizeAudiusTrack(t, 'Decentralized Trending Wave'));
              seedResults.push(audiusPicks);
            }
          } catch {}

          const interleaved: RecommendTrackItem[] = [];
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
    /* 3. MODE: MOOD (Legacy GET Sonic Radar - aligned axes & <= 720s guard) */
    /* ===================================================================== */
    if (mode === 'mood') {
      const x = clampCoord(parseFloat(searchParams.get('x') || '0'));
      const y = clampCoord(parseFloat(searchParams.get('y') || '0'));
      const vector = getRadarVectorProfile(x, y);

      const cacheKey = `rec:mood:v4:${hashCacheKey({
        x: Number(x.toFixed(1)),
        y: Number(y.toFixed(1)),
        quadrant: vector.quadrant,
      })}`;

      const { data: payload, cacheStatus } = await getCachedOrCoalesce(
        'recommend',
        cacheKey,
        async () => {
          const [ytRaw, scRaw] = await Promise.all([
            withSoftTimeout(
              searchRecommendedTracksFast(vector.ytKeywords, 18, {
                album: 'Sonic Radar',
                tags: ['youtube', 'radar'],
                budgetMs: 2200,
              }),
              2400,
              []
            ),
            withSoftTimeout(
              searchSoundCloudTracks(vector.scKeywords, {
                limit: 8,
                timeoutMs: 2200,
              }),
              2400,
              []
            ),
          ]);

          const combined = enrichTracksFromMetaCache([
            ...filterMusicOnlyTracks(ytRaw, { origin: 'ytmusic-song' }),
            ...scRaw,
          ]).filter((tr) => isValidRadarTrack(tr) && !isJunkRecommendationTrack(tr.title, tr.duration));

          const spacedTracks = spaceTracksByArtist(combined, {
            minGap: DEFAULT_MIN_ARTIST_GAP,
            maxPerArtist: 2,
            limit: 16,
          });
          const mappedTracks = spacedTracks.map((t, idx) => {
            const coords = estimateTrackRadarCoords(t, x, y, idx, spacedTracks.length);
            return {
              ...t,
              mood: coords,
              recommendReason: `Sonic Radar · ${vector.quadrant}`,
            };
          });

          return {
            mode: 'mood',
            x,
            y,
            quadrant: vector.quadrant,
            zoneKey: vector.zoneKey,
            radioFilter: vector.radioFilter,
            tracks: mappedTracks,
            count: mappedTracks.length,
          };
        },
        {
          shouldCache: (res) => Array.isArray(res?.tracks) && res.tracks.length > 0,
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

    return corsJson({ error: `Unsupported mode: ${mode}` }, { status: 400 }, req);
  } catch (err: unknown) {
    console.error('[RECOMMEND API ERROR]', err);
    return corsJson({ error: 'Internal Recommendation Engine Error' }, { status: 500 }, req);
  }
}
