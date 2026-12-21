import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonWithLimit,
  REQUEST_BODY_LIMITS,
  validationErrorResponse,
} from '@/lib/requestGuard';
import { getRequestId, serverLog } from '@/lib/observability/serverLogger';
import { parseForYouBody } from '@/lib/validation/apiSchemas';
import {
  buildForYouFeed,
  BuildForYouResult,
  extractCleanVideoId,
  ForYouMixMode,
  ForYouSeedInput,
} from '@/lib/yt-recommend';
import { hashCacheKey } from '@/lib/serverCache';
import { enrichTracksFromMetaCache } from '@/lib/trackMetaCache';
import { DEFAULT_MIN_ARTIST_GAP, spaceTracksByArtist } from '@/lib/trackFilterUtils';
import { isLikelyMusicTrack } from '@/lib/musicContentFilter';

interface ForYouLruEntry {
  data: BuildForYouResult;
  expiresAt: number;
}

interface ForYouServerCacheStore {
  lru: Map<string, ForYouLruEntry>;
  inflight: Map<string, Promise<BuildForYouResult>>;
}

const FOR_YOU_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const FOR_YOU_CACHE_MAX_ENTRIES = 120;

const globalForYouStore = globalThis as typeof globalThis & {
  __monolithForYouLru?: ForYouServerCacheStore;
};

function getForYouCacheStore(): ForYouServerCacheStore {
  if (!globalForYouStore.__monolithForYouLru) {
    globalForYouStore.__monolithForYouLru = {
      lru: new Map<string, ForYouLruEntry>(),
      inflight: new Map<string, Promise<BuildForYouResult>>(),
    };
  }
  return globalForYouStore.__monolithForYouLru;
}

function getForYouCached(key: string): BuildForYouResult | null {
  const { lru } = getForYouCacheStore();
  const entry = lru.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    lru.delete(key);
    return null;
  }
  // Refresh LRU order
  lru.delete(key);
  lru.set(key, entry);
  return entry.data;
}

function setForYouCached(key: string, data: BuildForYouResult): void {
  if (!Array.isArray(data?.tracks) || data.tracks.length === 0) return;
  const { lru } = getForYouCacheStore();
  if (lru.has(key)) {
    lru.delete(key);
  }
  while (lru.size >= FOR_YOU_CACHE_MAX_ENTRIES) {
    const oldestKey = lru.keys().next().value;
    if (!oldestKey) break;
    lru.delete(oldestKey);
  }
  lru.set(key, {
    data,
    expiresAt: Date.now() + FOR_YOU_CACHE_TTL_MS,
  });
}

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
  const startedAt = Date.now();
  const requestId = getRequestId(req);

  const blocked = guardApiRequest(req, 'for-you', RATE_LIMITS.forYou);
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await readJsonWithLimit<unknown>(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return validationErrorResponse(req, 'Invalid JSON payload');
  }

  const parsed = parseForYouBody(body);
  if (!parsed.ok) {
    return validationErrorResponse(req, parsed.error, parsed.issues);
  }

  const payload = parsed.data;
  const seeds = sanitizeSeeds(payload.seeds);
  const excludeIds = sanitizeIdArray(payload.excludeIds, 200);
  const excludeKeys = sanitizeStringArray(payload.excludeKeys, 120);
  const libraryIds = sanitizeIdArray(payload.libraryIds, 300);
  const dislikedIds = sanitizeIdArray(payload.dislikedIds, 200);
  const dislikedArtists = sanitizeStringArray(payload.dislikedArtists, 100);
  const favoriteArtists = sanitizeStringArray(payload.favoriteArtists, 50);
  const mode: ForYouMixMode = payload.mode;
  const limit = payload.limit;
  const refresh = payload.refresh;

  try {
    // Stable cache key by sorted seeds + dislikedIds hash (ignores volatile excludeIds so LRU hits reliably)
    const sortedSeedsKey = seeds
      .map((s) => `${s.id}:${Math.round(s.weight || 1)}`)
      .sort();
    const dislikedHash = hashCacheKey({
      dislikedIds: [...dislikedIds].sort(),
      dislikedArtists: [...dislikedArtists].map((a) => a.toLowerCase()).sort(),
    });
    const cacheKey = `fy15:v2:${hashCacheKey({
      mode,
      seeds: sortedSeedsKey,
      dislikedHash,
      limit,
    })}`;

    const store = getForYouCacheStore();
    let result: BuildForYouResult;
    let cacheStatus: 'HIT' | 'COALESCED' | 'MISS' | 'BYPASS' = 'MISS';

    if (!refresh) {
      const hit = getForYouCached(cacheKey);
      if (hit) {
        result = hit;
        cacheStatus = 'HIT';
      } else {
        const existingInflight = store.inflight.get(cacheKey);
        if (existingInflight) {
          result = await existingInflight;
          cacheStatus = 'COALESCED';
        } else {
          const job = buildForYouFeed({
            seeds,
            excludeIds,
            excludeKeys,
            libraryIds,
            dislikedIds,
            dislikedArtists,
            favoriteArtists,
            limit,
            refresh: false,
            mode,
          }).then((built) => {
            setForYouCached(cacheKey, built);
            return built;
          });
          store.inflight.set(cacheKey, job);
          try {
            result = await job;
          } finally {
            if (store.inflight.get(cacheKey) === job) {
              store.inflight.delete(cacheKey);
            }
          }
          cacheStatus = 'MISS';
        }
      }
    } else {
      cacheStatus = 'BYPASS';
      result = await buildForYouFeed({
        seeds,
        excludeIds,
        excludeKeys,
        libraryIds,
        dislikedIds,
        dislikedArtists,
        favoriteArtists,
        limit,
        refresh: true,
        mode,
      });
      setForYouCached(cacheKey, result);
    }

    let enrichedTracks = result?.tracks
      ? enrichTracksFromMetaCache(result.tracks).filter(
          (tr) =>
            tr.source !== 'youtube' ||
            isLikelyMusicTrack(
              { title: tr.title, artist: tr.artist, duration: tr.duration },
              { origin: 'ytmusic-song' }
            )
        )
      : [];

    if (mode === 'night' && enrichedTracks.length > 1) {
      const scoreNight = (tr: (typeof enrichedTracks)[number]) => {
        const bpm = Number(tr.bpm) || 0;
        const text = `${tr.title} ${tr.genre} ${(tr.tags || []).join(' ')}`.toLowerCase();
        const calmBonus = /chill|lofi|lo-fi|ambient|night|slow|acoustic|dream|piano|soft/.test(text) ? 4 : 0;
        if (bpm > 0 && bpm <= 112) return 100 - Math.abs(bpm - 90) * 0.2 + calmBonus;
        if (bpm === 0) return 45 + calmBonus;
        return 10 - (bpm - 112) * 0.1 + calmBonus;
      };
      enrichedTracks = spaceTracksByArtist(
        [...enrichedTracks].sort((a, b) => scoreNight(b) - scoreNight(a)),
        { minGap: DEFAULT_MIN_ARTIST_GAP }
      );
    } else if (mode === 'energy' && enrichedTracks.length > 1) {
      const scoreEnergy = (tr: (typeof enrichedTracks)[number]) => {
        const bpm = Number(tr.bpm) || 0;
        const text = `${tr.title} ${tr.genre} ${(tr.tags || []).join(' ')}`.toLowerCase();
        const energyBonus = /phonk|rock|metal|trap|dnb|drum|techno|hard|remix|club|fast|workout|hype/.test(text) ? 4 : 0;
        if (bpm >= 128) return 100 + Math.min(40, (bpm - 128) * 0.5) + energyBonus;
        if (bpm === 0) return 45 + energyBonus;
        return 10 + bpm * 0.1 + energyBonus;
      };
      enrichedTracks = spaceTracksByArtist(
        [...enrichedTracks].sort((a, b) => scoreEnergy(b) - scoreEnergy(a)),
        { minGap: DEFAULT_MIN_ARTIST_GAP }
      );
    }

    const enrichedResult = result?.tracks
      ? { ...result, tracks: enrichedTracks, mode }
      : result;

    const forYouCacheHeader: 'HIT' | 'MISS' = cacheStatus === 'HIT' ? 'HIT' : 'MISS';

    return corsJson(
      enrichedResult,
      {
        headers: {
          'X-Cache': cacheStatus,
          'X-ForYou-Cache': forYouCacheHeader,
        },
      },
      req
    );
  } catch (err) {
    serverLog.error({
      event: 'for_you_failed',
      requestId,
      route: '/api/music/for-you',
      status: 500,
      durationMs: Date.now() - startedAt,
      meta: { mode, seedsCount: seeds.length, error: err instanceof Error ? err.message : String(err) },
    });
    return corsJson(
      { error: 'Failed to generate personalized mix', requestId },
      { status: 500 },
      req
    );
  }
}
