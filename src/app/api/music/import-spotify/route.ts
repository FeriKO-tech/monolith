import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';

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
}

const MAX_SPOTIFY_TRACKS = 100;
const FETCH_TIMEOUT_MS = 12_000;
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

    if (tracks.length > 0) {
      return {
        title,
        ownerOrArtist,
        ...(coverUrl ? { coverUrl } : {}),
        tracks,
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
    body = await req.json();
  } catch {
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

    return corsJson(
      {
        ok: true,
        kind: target.kind,
        spotifyId: target.id,
        title: parsed.title,
        ownerOrArtist: parsed.ownerOrArtist,
        coverUrl: parsed.coverUrl,
        totalTracks: parsed.tracks.length,
        tracks: parsed.tracks,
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
