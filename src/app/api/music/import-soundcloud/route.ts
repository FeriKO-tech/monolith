import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonWithLimit,
  REQUEST_BODY_LIMITS,
} from '@/lib/requestGuard';
import { isYtDlpBusyError, runYtDlp } from '@/lib/ytdlp';
import {
  resolveSoundCloudUrl,
  type SoundCloudNormalizedTrack,
} from '@/lib/soundcloud';

export interface SoundCloudTrackEntry {
  title: string;
  artist: string;
  durationSec: number;
  coverUrl?: string;
  nativeTrack?: SoundCloudNormalizedTrack;
  needsYoutubeMatch?: boolean;
}

const MAX_SOUNDCLOUD_TRACKS = 500;
const YTDLP_TIMEOUT_MS = 45_000;
const YTDLP_MAX_BUFFER_BYTES = 12 * 1024 * 1024;
const SHORT_LINK_TIMEOUT_MS = 8_000;

const ALLOWED_SC_HOSTS = new Set([
  'soundcloud.com',
  'www.soundcloud.com',
  'm.soundcloud.com',
  'on.soundcloud.com',
]);

const RESOLVED_SC_HOSTS = new Set([
  'soundcloud.com',
  'www.soundcloud.com',
  'm.soundcloud.com',
]);

const DESKTOP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function cleanText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function upgradeSoundCloudCover(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) {
    return undefined;
  }
  return trimmed
    .replace(/-large\./gi, '-t500x500.')
    .replace(/-(?:small|mini|tiny)\./gi, '-t500x500.');
}

function pickBestThumbnail(obj: Record<string, unknown> | undefined | null): string | undefined {
  if (!obj) return undefined;
  if (typeof obj.thumbnail === 'string' && obj.thumbnail.trim()) {
    return upgradeSoundCloudCover(obj.thumbnail);
  }
  const thumbs = Array.isArray(obj.thumbnails)
    ? (obj.thumbnails as { url?: unknown }[])
    : null;
  if (thumbs && thumbs.length > 0) {
    for (let i = thumbs.length - 1; i >= 0; i--) {
      const upgraded = upgradeSoundCloudCover(thumbs[i]?.url);
      if (upgraded) return upgraded;
    }
  }
  return undefined;
}

function parseEntryArtistAndTitle(
  rawTitle: string,
  fallbackArtist: string
): { artist: string; title: string } {
  const cleanedTitle = cleanText(rawTitle);
  const dashMatch = cleanedTitle.match(/^(.{2,70}?)\s[-–—]\s(.{2,140})$/);
  if (dashMatch) {
    const [, leftSide, rightSide] = dashMatch;
    return {
      artist: cleanText(leftSide) || fallbackArtist || 'Unknown',
      title: cleanText(rightSide) || cleanedTitle,
    };
  }
  return {
    artist: cleanText(fallbackArtist) || 'Unknown',
    title: cleanedTitle,
  };
}

function validateHttpsSoundCloudUrl(raw: string, allowedHosts: Set<string>): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  const host = parsed.hostname.toLowerCase();
  if (!allowedHosts.has(host)) return null;
  return parsed;
}

async function resolveSoundCloudTargetUrl(rawUrl: string): Promise<string | null> {
  const initial = validateHttpsSoundCloudUrl(rawUrl, ALLOWED_SC_HOSTS);
  if (!initial) return null;

  let resolved = initial;
  if (initial.hostname.toLowerCase() === 'on.soundcloud.com') {
    let current = initial;
    let hops = 0;
    const MAX_REDIRECT_HOPS = 3;

    while (hops < MAX_REDIRECT_HOPS) {
      const res = await fetch(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': DESKTOP_USER_AGENT,
        },
        signal: AbortSignal.timeout(SHORT_LINK_TIMEOUT_MS),
      });

      const location = res.headers.get('location');
      try {
        await res.body?.cancel();
      } catch {}

      if (res.status >= 300 && res.status < 400 && location) {
        let nextUrlRaw: string;
        try {
          nextUrlRaw = new URL(location, current).toString();
        } catch {
          return null;
        }
        const nextVerified = validateHttpsSoundCloudUrl(nextUrlRaw, ALLOWED_SC_HOSTS);
        if (!nextVerified) return null;

        current = nextVerified;
        hops += 1;

        if (RESOLVED_SC_HOSTS.has(current.hostname.toLowerCase())) {
          break;
        }
        continue;
      }

      break;
    }

    const verified = validateHttpsSoundCloudUrl(current.toString(), RESOLVED_SC_HOSTS);
    if (!verified) return null;
    resolved = verified;
  }

  // Strip benign analytics tracking parameters while preserving secret_token if any
  for (const key of Array.from(resolved.searchParams.keys())) {
    if (
      key.startsWith('utm_') ||
      key === 'si' ||
      key === 'ref' ||
      key === 'in_system_playlist'
    ) {
      resolved.searchParams.delete(key);
    }
  }
  return resolved.toString();
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const blocked = guardApiRequest(req, 'import-soundcloud', RATE_LIMITS.importSoundcloud);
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

  if (!rawUrl.trim()) {
    return corsJson(
      { error: 'Please provide a SoundCloud playlist, album, or profile tracks URL.' },
      { status: 400 },
      req
    );
  }

  let normalizedUrl: string | null = null;
  try {
    normalizedUrl = await resolveSoundCloudTargetUrl(rawUrl);
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'TimeoutError';
    return corsJson(
      {
        error: isAbort
          ? 'Timed out while resolving short SoundCloud link.'
          : 'Unable to resolve SoundCloud link.',
      },
      { status: isAbort ? 504 : 400 },
      req
    );
  }

  if (!normalizedUrl) {
    return corsJson(
      {
        error:
          'Invalid SoundCloud URL. Only https:// links on soundcloud.com, m.soundcloud.com, or on.soundcloud.com are allowed.',
      },
      { status: 400 },
      req
    );
  }

  // Fast path: resolve SoundCloud playlists/tracks natively via lightweight HTTP API
  // without consuming the yt-dlp semaphore. Playable tracks include ready-to-play `nativeTrack`,
  // while Go+ 30s preview (SNIP) tracks are flagged with `needsYoutubeMatch: true` so the client
  // matches full-length versions on YouTube instead of playing 30s previews.
  try {
    const nativeResolved = await resolveSoundCloudUrl(normalizedUrl, {
      timeoutMs: 15_000,
      signal: req.signal,
    });

    if (
      nativeResolved &&
      (nativeResolved.tracks.length > 0 || nativeResolved.snipTracks.length > 0)
    ) {
      const combinedTracks: SoundCloudTrackEntry[] = [];

      for (const item of nativeResolved.tracks) {
        if (combinedTracks.length >= MAX_SOUNDCLOUD_TRACKS) break;
        combinedTracks.push({
          title: item.title,
          artist: item.artist,
          durationSec: item.duration,
          ...(item.coverUrl ? { coverUrl: item.coverUrl } : {}),
          nativeTrack: item,
        });
      }

      for (const snip of nativeResolved.snipTracks) {
        if (combinedTracks.length >= MAX_SOUNDCLOUD_TRACKS) break;
        combinedTracks.push({
          title: snip.title,
          artist: snip.artist,
          durationSec: snip.durationSec,
          ...(snip.coverUrl ? { coverUrl: snip.coverUrl } : {}),
          needsYoutubeMatch: true,
        });
      }

      if (combinedTracks.length > 0) {
        const coverUrl =
          nativeResolved.coverUrl || combinedTracks.find((t) => t.coverUrl)?.coverUrl;
        return corsJson(
          {
            ok: true,
            source: 'soundcloud',
            resolvedVia: 'native',
            title: nativeResolved.title || 'SoundCloud Playlist',
            ...(coverUrl ? { coverUrl } : {}),
            totalTracks: combinedTracks.length,
            nativeCount: nativeResolved.tracks.length,
            snipCount: nativeResolved.snipTracks.length,
            tracks: combinedTracks,
          },
          {
            status: 200,
            headers: {
              'Cache-Control': 'no-store',
            },
          },
          req
        );
      }
    }
  } catch {
    // Fall through to yt-dlp fallback for profile URLs or non-standard SoundCloud pages
  }

  try {
    const args = [
      '--ignore-config',
      '--force-ipv4',
      '--flat-playlist',
      '--dump-single-json',
      '--playlist-end',
      String(MAX_SOUNDCLOUD_TRACKS),
      '--no-warnings',
      '--',
      normalizedUrl,
    ];

    const { stdout } = await runYtDlp(args, {
      timeoutMs: YTDLP_TIMEOUT_MS,
      maxBuffer: YTDLP_MAX_BUFFER_BYTES,
      signal: req.signal,
      allowPlaylist: true,
      skipYouTubeExtras: true,
    });

    const trimmedOut = (stdout || '').trim();
    if (!trimmedOut) {
      return corsJson(
        { error: 'SoundCloud playlist returned no data or may be private.' },
        { status: 404 },
        req
      );
    }

    const data = JSON.parse(trimmedOut) as Record<string, unknown>;
    const playlistUploader = cleanText(data.uploader || data.channel || data.creator);
    const playlistTitle =
      cleanText(data.title || data.playlist_title) || 'SoundCloud Playlist';

    const rawEntries = Array.isArray(data.entries)
      ? (data.entries as Record<string, unknown>[])
      : data.title
      ? [data]
      : [];

    const tracks: SoundCloudTrackEntry[] = [];
    for (const entry of rawEntries.slice(0, MAX_SOUNDCLOUD_TRACKS)) {
      if (!entry || typeof entry !== 'object') continue;
      const entryTitle = cleanText(entry.title);
      if (!entryTitle) continue;

      const entryUploader = cleanText(
        entry.uploader || entry.artist || entry.channel || entry.creator || playlistUploader
      );
      const { artist, title } = parseEntryArtistAndTitle(entryTitle, entryUploader);
      if (!title) continue;

      const rawDur = Number(entry.duration ?? 0);
      const durationSec =
        Number.isFinite(rawDur) && rawDur > 0 ? Math.max(1, Math.round(rawDur)) : 0;
      const entryCover = pickBestThumbnail(entry);

      tracks.push({
        title,
        artist,
        durationSec,
        ...(entryCover ? { coverUrl: entryCover } : {}),
      });
    }

    if (tracks.length === 0) {
      return corsJson(
        {
          error:
            'This SoundCloud link contains no playable tracks or is private/unavailable.',
        },
        { status: 404 },
        req
      );
    }

    const coverUrl = pickBestThumbnail(data) || tracks.find((t) => t.coverUrl)?.coverUrl;

    return corsJson(
      {
        ok: true,
        source: 'soundcloud',
        title: playlistTitle,
        ...(coverUrl ? { coverUrl } : {}),
        totalTracks: tracks.length,
        tracks,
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
    if (isYtDlpBusyError(err)) {
      return corsJson(
        { error: 'Server is busy importing media. Please try again in a moment.' },
        { status: 503 },
        req
      );
    }
    const errObj = err as { stderr?: string; message?: string; killed?: boolean };
    const stderrLower = (errObj?.stderr || errObj?.message || '').toLowerCase();
    if (errObj?.killed || stderrLower.includes('timed out')) {
      return corsJson(
        { error: 'Timed out while loading playlist from SoundCloud.' },
        { status: 504 },
        req
      );
    }
    if (stderrLower.includes('404') || stderrLower.includes('not found') || stderrLower.includes('private')) {
      return corsJson(
        { error: 'SoundCloud playlist or track not found or is private.' },
        { status: 404 },
        req
      );
    }
    return corsJson(
      {
        error:
          'Unable to extract tracks from this SoundCloud URL. Ensure the link is public.',
      },
      { status: 400 },
      req
    );
  }
}
