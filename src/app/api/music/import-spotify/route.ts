import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonWithLimit,
  REQUEST_BODY_LIMITS,
} from '@/lib/requestGuard';

export interface SpotifyTrackEntry {
  title: string;
  artist: string;
  durationSec: number;
}

interface ParsedSpotifyEmbed {
  title: string;
  ownerOrArtist: string;
  coverUrl?: string;
  tracks: SpotifyTrackEntry[];
  totalCount?: number;
  accessToken?: string;
}

const MAX_SPOTIFY_TRACKS = 1000;
const FETCH_TIMEOUT_MS = 12_000;
const PAGINATION_TOTAL_BUDGET_MS = 35_000;
const DESKTOP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SPOTIFY_URL_RE =
  /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?(playlist|album)\/([A-Za-z0-9]{10,40})(?:[/?#].*)?$/i;
const SPOTIFY_URI_RE = /^spotify:(playlist|album):([A-Za-z0-9]{10,40})$/i;

function parseSpotifyTarget(rawUrl: string): { kind: 'playlist' | 'album'; id: string } | null {
  const trimmed = rawUrl.trim();
  const webMatch = trimmed.match(SPOTIFY_URL_RE);
  if (webMatch?.[1] && webMatch?.[2]) {
    return {
      kind: webMatch[1].toLowerCase() as 'playlist' | 'album',
      id: webMatch[2],
    };
  }
  const uriMatch = trimmed.match(SPOTIFY_URI_RE);
  if (uriMatch?.[1] && uriMatch?.[2]) {
    return {
      kind: uriMatch[1].toLowerCase() as 'playlist' | 'album',
      id: uriMatch[2],
    };
  }
  return null;
}

function cleanText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractImageUrl(obj: Record<string, unknown>): string | undefined {
  const coverArt = obj.coverArt as { sources?: { url?: string }[] } | undefined;
  if (Array.isArray(coverArt?.sources) && coverArt.sources[0]?.url) {
    return coverArt.sources[0].url;
  }

  const visual = obj.visualIdentity as { image?: { url?: string }[] } | undefined;
  if (Array.isArray(visual?.image) && visual.image[0]?.url) {
    return visual.image[0].url;
  }

  const images = obj.images as { url?: string }[] | undefined;
  if (Array.isArray(images) && images[0]?.url) {
    return images[0].url;
  }

  return undefined;
}

function normalizeTracksFromEntity(entity: Record<string, unknown>, fallbackArtist: string): SpotifyTrackEntry[] {
  const out: SpotifyTrackEntry[] = [];
  const rawList = Array.isArray(entity.trackList) ? entity.trackList : null;

  if (rawList && rawList.length > 0) {
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const title = cleanText(r.title || r.name);
      if (!title) continue;
      const artist = cleanText(r.subtitle || r.artistsText) || fallbackArtist || 'Unknown Artist';
      const durationMs = Number(r.duration ?? r.duration_ms ?? 0);
      const durationSec = Number.isFinite(durationMs) && durationMs > 0
        ? Math.max(1, Math.round(durationMs > 2000 ? durationMs / 1000 : durationMs))
        : 0;
      out.push({ title, artist, durationSec });
      if (out.length >= MAX_SPOTIFY_TRACKS) break;
    }
    return out;
  }

  // Alternate Spotify embed JSON format: tracks.items[].track or items[]
  const tracksObj = entity.tracks as { items?: unknown[] } | undefined;
  const legacyItems = Array.isArray(tracksObj?.items) ? tracksObj.items : null;
  if (legacyItems && legacyItems.length > 0) {
    for (const entry of legacyItems) {
      if (!entry || typeof entry !== 'object') continue;
      const row = entry as Record<string, unknown>;
      const t = (row.track && typeof row.track === 'object' ? row.track : row) as Record<string, unknown>;
      const title = cleanText(t.name || t.title);
      if (!title) continue;
      const artistsArr = Array.isArray(t.artists)
        ? t.artists
            .map((a) => cleanText((a as { name?: unknown })?.name))
            .filter(Boolean)
        : [];
      const artist = artistsArr.join(', ') || cleanText(t.subtitle) || fallbackArtist || 'Unknown Artist';
      const durationMs = Number(t.duration_ms ?? t.duration ?? 0);
      const durationSec = Number.isFinite(durationMs) && durationMs > 0
        ? Math.max(1, Math.round(durationMs / 1000))
        : 0;
      out.push({ title, artist, durationSec });
      if (out.length >= MAX_SPOTIFY_TRACKS) break;
    }
  }

  return out;
}

function findEntityDeep(node: unknown, depth = 0): Record<string, unknown> | null {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  const record = node as Record<string, unknown>;

  if (
    Array.isArray(record.trackList) ||
    (record.tracks &&
      typeof record.tracks === 'object' &&
      Array.isArray((record.tracks as { items?: unknown[] }).items))
  ) {
    return record;
  }

  if (record.entity && typeof record.entity === 'object') {
    const found = findEntityDeep(record.entity, depth + 1);
    if (found) return found;
  }

  for (const val of Object.values(record)) {
    if (val && typeof val === 'object') {
      const hit = findEntityDeep(val, depth + 1);
      if (hit) return hit;
    }
  }

  return null;
}

function findAccessTokenDeep(node: unknown, depth = 0): string | null {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  const record = node as Record<string, unknown>;

  for (const key of ['accessToken', 'anonymousAccessToken']) {
    const val = record[key];
    if (typeof val === 'string' && val.trim().length >= 20 && !val.startsWith('http')) {
      return val.trim();
    }
  }

  for (const val of Object.values(record)) {
    if (val && typeof val === 'object') {
      const hit = findAccessTokenDeep(val, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function extractTotalTrackCount(entity: Record<string, unknown>, parsedLength: number): number {
  const tracksObj = entity.tracks as { total?: unknown; totalCount?: unknown } | undefined;
  const candidates = [
    entity.totalTracks,
    entity.totalCount,
    entity.total,
    tracksObj?.total,
    tracksObj?.totalCount,
  ];
  for (const raw of candidates) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > parsedLength) {
      return Math.floor(n);
    }
  }
  return parsedLength;
}

async function fetchAnonymousSpotifyToken(signal: AbortSignal): Promise<string | null> {
  try {
    const res = await fetch(
      'https://open.spotify.com/get_access_token?reason=transport&productType=web_player',
      {
        method: 'GET',
        headers: {
          'User-Agent': DESKTOP_USER_AGENT,
          Accept: 'application/json',
        },
        signal,
      }
    );
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as { accessToken?: unknown } | null;
    if (typeof json?.accessToken === 'string' && json.accessToken.trim().length >= 20) {
      return json.accessToken.trim();
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchPaginatedSpotifyTracks(opts: {
  kind: 'playlist' | 'album';
  spotifyId: string;
  initialTracks: SpotifyTrackEntry[];
  declaredTotal: number;
  initialAccessToken?: string;
  fallbackArtist: string;
}): Promise<{
  tracks: SpotifyTrackEntry[];
  reportedTotal: number;
  truncatedBySpotifyLimit: boolean;
}> {
  const initialCount = opts.initialTracks.length;
  const needsMore =
    (opts.declaredTotal > initialCount || initialCount >= 100) &&
    initialCount < MAX_SPOTIFY_TRACKS;

  if (!needsMore) {
    return {
      tracks: opts.initialTracks,
      reportedTotal: Math.max(opts.declaredTotal, initialCount),
      truncatedBySpotifyLimit: false,
    };
  }

  const controller = new AbortController();
  const budgetTimer = setTimeout(() => controller.abort(), PAGINATION_TOTAL_BUDGET_MS);
  const collected = [...opts.initialTracks];
  let knownTotal = Math.max(opts.declaredTotal, initialCount);
  let paginationBlocked = false;

  try {
    let token = opts.initialAccessToken || (await fetchAnonymousSpotifyToken(controller.signal));
    if (!token) {
      return {
        tracks: collected,
        reportedTotal: knownTotal,
        truncatedBySpotifyLimit:
          opts.declaredTotal > initialCount || (opts.kind === 'playlist' && initialCount >= 100),
      };
    }

    const limit = opts.kind === 'playlist' ? 100 : 50;
    let offset = initialCount;
    let loopTarget = opts.declaredTotal > initialCount ? opts.declaredTotal : initialCount + 1;
    let refreshedAnonToken = !opts.initialAccessToken;

    while (collected.length < MAX_SPOTIFY_TRACKS && offset < loopTarget) {
      const apiUrl =
        opts.kind === 'playlist'
          ? `https://api.spotify.com/v1/playlists/${opts.spotifyId}/tracks?offset=${offset}&limit=${limit}`
          : `https://api.spotify.com/v1/albums/${opts.spotifyId}/tracks?offset=${offset}&limit=${limit}`;

      const pageRes = await fetch(apiUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': DESKTOP_USER_AGENT,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      if (pageRes.status === 401 && !refreshedAnonToken) {
        refreshedAnonToken = true;
        const fresh = await fetchAnonymousSpotifyToken(controller.signal);
        if (fresh && fresh !== token) {
          token = fresh;
          continue;
        }
        paginationBlocked = true;
        break;
      }

      if (!pageRes.ok) {
        paginationBlocked = true;
        break;
      }

      const pageData = (await pageRes.json().catch(() => null)) as {
        items?: unknown[];
        total?: number;
        next?: string | null;
      } | null;

      if (!pageData || !Array.isArray(pageData.items) || pageData.items.length === 0) {
        break;
      }

      if (typeof pageData.total === 'number' && Number.isFinite(pageData.total) && pageData.total > 0) {
        knownTotal = Math.max(knownTotal, pageData.total);
        loopTarget = pageData.total;
      }

      for (const entry of pageData.items) {
        if (collected.length >= MAX_SPOTIFY_TRACKS) break;
        if (!entry || typeof entry !== 'object') continue;
        const row = entry as Record<string, unknown>;
        if (row.is_local === true) continue;

        const trackObj = (
          opts.kind === 'playlist'
            ? row.track && typeof row.track === 'object'
              ? row.track
              : null
            : row
        ) as Record<string, unknown> | null;
        if (!trackObj || trackObj.is_local === true) continue;

        const title = cleanText(trackObj.name || trackObj.title);
        if (!title) continue;

        const artistsArr = Array.isArray(trackObj.artists)
          ? trackObj.artists
              .map((a) => cleanText((a as { name?: unknown })?.name))
              .filter(Boolean)
          : [];
        const artist =
          artistsArr.join(', ') || opts.fallbackArtist || 'Unknown Artist';
        const durationMs = Number(trackObj.duration_ms ?? trackObj.duration ?? 0);
        const durationSec =
          Number.isFinite(durationMs) && durationMs > 0
            ? Math.max(1, Math.round(durationMs / 1000))
            : 0;

        collected.push({ title, artist, durationSec });
      }

      offset += pageData.items.length;
      if (!pageData.next) {
        break;
      }
    }

    const reportedTotal = Math.max(knownTotal, collected.length);
    const truncatedBySpotifyLimit = Boolean(
      (reportedTotal > collected.length && collected.length < MAX_SPOTIFY_TRACKS) ||
        (paginationBlocked && opts.kind === 'playlist' && collected.length >= 100 && collected.length < MAX_SPOTIFY_TRACKS)
    );

    return {
      tracks: collected,
      reportedTotal,
      truncatedBySpotifyLimit,
    };
  } catch {
    const reportedTotal = Math.max(knownTotal, collected.length);
    return {
      tracks: collected,
      reportedTotal,
      truncatedBySpotifyLimit:
        reportedTotal > collected.length ||
        (opts.kind === 'playlist' && collected.length >= 100 && collected.length < MAX_SPOTIFY_TRACKS),
    };
  } finally {
    clearTimeout(budgetTimer);
  }
}

function parseSpotifyEmbedHtml(html: string, kind: 'playlist' | 'album'): ParsedSpotifyEmbed | null {
  const candidates: unknown[] = [];

  // 1. Primary: Next.js __NEXT_DATA__ script JSON
  const nextDataMatch = html.match(
    /<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (nextDataMatch?.[1]) {
    try {
      candidates.push(JSON.parse(nextDataMatch[1]));
    } catch {}
  }

  // 2. Fallback: <script id="initial-state"> (often base64-encoded JSON)
  const initialStateMatch = html.match(
    /<script[^>]*id=["']initial-state["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (initialStateMatch?.[1]) {
    const raw = initialStateMatch[1].trim();
    try {
      candidates.push(JSON.parse(raw));
    } catch {
      try {
        const decoded = Buffer.from(raw, 'base64').toString('utf8');
        candidates.push(JSON.parse(decoded));
      } catch {}
    }
  }

  // 3. Fallback: <script id="resource"> JSON or URI-encoded JSON
  const resourceMatch = html.match(
    /<script[^>]*id=["']resource["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (resourceMatch?.[1]) {
    const raw = resourceMatch[1].trim();
    try {
      candidates.push(JSON.parse(raw));
    } catch {
      try {
        candidates.push(JSON.parse(decodeURIComponent(raw)));
      } catch {}
    }
  }

  let extractedAccessToken: string | undefined;
  for (const jsonCandidate of candidates) {
    if (!extractedAccessToken) {
      extractedAccessToken = findAccessTokenDeep(jsonCandidate) || undefined;
    }
  }

  for (const jsonCandidate of candidates) {
    const entity = findEntityDeep(jsonCandidate);
    if (!entity) continue;

    const title = cleanText(entity.name || entity.title) || (kind === 'album' ? 'Spotify Album' : 'Spotify Playlist');
    const artistList = Array.isArray(entity.artists)
      ? entity.artists.map((a) => cleanText((a as { name?: unknown })?.name)).filter(Boolean).join(', ')
      : '';
    const ownerOrArtist = cleanText(entity.subtitle) || artistList || 'Spotify';
    const coverUrl = extractImageUrl(entity);
    const tracks = normalizeTracksFromEntity(entity, kind === 'album' ? ownerOrArtist : '');
    const totalCount = extractTotalTrackCount(entity, tracks.length);

    if (tracks.length > 0) {
      return {
        title,
        ownerOrArtist,
        ...(coverUrl ? { coverUrl } : {}),
        tracks,
        totalCount,
        ...(extractedAccessToken ? { accessToken: extractedAccessToken } : {}),
      };
    }
  }

  return null;
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const blocked = guardApiRequest(req, 'import-spotify', RATE_LIMITS.importSpotify);
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await readJsonWithLimit<unknown>(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return corsJson({ error: 'Invalid JSON payload.' }, { status: 400 }, req);
  }

  const rawUrl =
    body && typeof body === 'object' && typeof (body as { url?: unknown }).url === 'string'
      ? (body as { url: string }).url
      : '';

  const target = parseSpotifyTarget(rawUrl);
  if (!target) {
    return corsJson(
      {
        error:
          'Invalid Spotify URL. Provide a public link like https://open.spotify.com/playlist/<id> or https://open.spotify.com/album/<id>.',
      },
      { status: 400 },
      req
    );
  }

  const embedUrl = `https://open.spotify.com/embed/${target.kind}/${target.id}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(embedUrl, {
      method: 'GET',
      headers: {
        'User-Agent': DESKTOP_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
      signal: controller.signal,
    });

    if (!res.ok) {
      return corsJson(
        {
          error:
            res.status === 404
              ? 'Spotify playlist or album not found or is private.'
              : `Spotify embed returned status ${res.status}.`,
        },
        { status: res.status === 404 ? 404 : 502 },
        req
      );
    }

    const html = await res.text();
    const parsed = parseSpotifyEmbedHtml(html, target.kind);

    if (!parsed || parsed.tracks.length === 0) {
      return corsJson(
        {
          error:
            'Unable to extract tracks from this Spotify link. Make sure the playlist/album is public and not empty.',
        },
        { status: 422 },
        req
      );
    }

    clearTimeout(timer);

    const paginated = await fetchPaginatedSpotifyTracks({
      kind: target.kind,
      spotifyId: target.id,
      initialTracks: parsed.tracks,
      declaredTotal: parsed.totalCount ?? parsed.tracks.length,
      initialAccessToken: parsed.accessToken,
      fallbackArtist: target.kind === 'album' ? parsed.ownerOrArtist : '',
    });

    return corsJson(
      {
        ok: true,
        kind: target.kind,
        spotifyId: target.id,
        title: parsed.title,
        ownerOrArtist: parsed.ownerOrArtist,
        coverUrl: parsed.coverUrl,
        totalTracks: paginated.reportedTotal,
        fetchedTracks: paginated.tracks.length,
        truncatedBySpotifyLimit: paginated.truncatedBySpotifyLimit,
        tracks: paginated.tracks,
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store',
        },
      },
      req
    );
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return corsJson(
      {
        error: isAbort
          ? 'Timed out while contacting Spotify embed service.'
          : err instanceof Error
          ? err.message
          : 'Failed to load Spotify tracks.',
      },
      { status: 504 },
      req
    );
  } finally {
    clearTimeout(timer);
  }
}
