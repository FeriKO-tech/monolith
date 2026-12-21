// ECHOLITH - Pure Isomorphic Media Session Artwork & PositionState Helpers
// Optimized for iOS Lock Screen, AirPods, CarPlay, and Android MediaSession.

export interface NormalizedLockscreenArtwork {
  src: string;
  type: 'image/jpeg' | 'image/png';
}

export interface SafeMediaPositionState {
  duration: number;
  position: number;
  playbackRate: number;
}

/**
 * Normalizes a track cover URL into an iOS/Safari Lock Screen friendly JPEG or PNG URL:
 * - YouTube `i.ytimg.com/vi_webp/<id>/<file>.webp` -> `https://i.ytimg.com/vi/<id>/<file>.jpg`
 * - Google UserContent (`lh3.googleusercontent.com` / `yt3.ggpht.com`) strips `-rw` WebP flag
 * - SoundCloud (`sndcdn.com`) preserves `.jpg` and upgrades `-large` / small thumbnails to `-t500x500.jpg`
 * - Returns explicit `'image/jpeg'` or `'image/png'` MIME type (never empty or erroneous `image/webp`).
 */
export function normalizeLockscreenArtworkUrl(
  rawUrl?: string | null,
  baseOrigin?: string
): NormalizedLockscreenArtwork | null {
  const clean = (rawUrl || '').trim();
  if (!clean) return null;

  let resolved = clean;
  if (clean.startsWith('/')) {
    if (baseOrigin) {
      try {
        resolved = new URL(clean, baseOrigin).toString();
      } catch {
        return null;
      }
    } else {
      resolved = clean;
    }
  } else if (!/^https?:\/\//i.test(clean)) {
    return null;
  }

  try {
    if (/^https?:\/\//i.test(resolved)) {
      const parsed = new URL(resolved);
      const host = parsed.hostname.toLowerCase();

      // YouTube WebP -> JPEG (iOS Lock Screen rejects WebP artwork)
      if (
        host === 'i.ytimg.com' ||
        host === 'i9.ytimg.com' ||
        host === 'img.youtube.com'
      ) {
        const webpMatch = parsed.pathname.match(/^\/vi_webp\/([^/]+)\/([^/]+)\.webp$/i);
        if (webpMatch) {
          return {
            src: `https://i.ytimg.com/vi/${webpMatch[1]}/${webpMatch[2]}.jpg`,
            type: 'image/jpeg',
          };
        }
        const jpgMatch = parsed.pathname.match(/^\/vi\/([^/]+)\/([^/]+)\.(?:jpg|jpeg)$/i);
        if (jpgMatch) {
          return {
            src: `https://i.ytimg.com/vi/${jpgMatch[1]}/${jpgMatch[2]}.jpg`,
            type: 'image/jpeg',
          };
        }
      }

      // Google lh3 / yt3 artwork: strip `-rw` WebP suffix so Safari receives JPEG
      if (
        host.endsWith('.googleusercontent.com') ||
        host.endsWith('.ggpht.com')
      ) {
        const fixedPath = parsed.pathname.replace(/(=[^/]*?)-rw(?=[-$/]|$)/i, '$1');
        parsed.protocol = 'https:';
        parsed.pathname = fixedPath;
        return {
          src: parsed.toString(),
          type: 'image/jpeg',
        };
      }

      // SoundCloud artwork: request `-t500x500.jpg` JPEG
      if (host === 'sndcdn.com' || host.endsWith('.sndcdn.com')) {
        parsed.protocol = 'https:';
        parsed.pathname = parsed.pathname
          .replace(/\.webp$/i, '.jpg')
          .replace(
            /-(?:large|small|mini|tiny|badge|t120x120|t200x200|t300x300)\.(?:jpe?g|png)$/i,
            '-t500x500.jpg'
          );
        const isPng = parsed.pathname.toLowerCase().endsWith('.png');
        return {
          src: parsed.toString(),
          type: isPng ? 'image/png' : 'image/jpeg',
        };
      }

      const lowerPath = parsed.pathname.toLowerCase();
      return {
        src: parsed.toString(),
        type: lowerPath.endsWith('.png') ? 'image/png' : 'image/jpeg',
      };
    }
  } catch {
    return null;
  }

  return {
    src: resolved,
    type: resolved.toLowerCase().includes('.png') ? 'image/png' : 'image/jpeg',
  };
}

export function buildLockscreenArtworkList(
  coverUrl?: string | null,
  baseOrigin?: string
): MediaImage[] {
  const normalized = normalizeLockscreenArtworkUrl(coverUrl, baseOrigin);
  if (normalized) {
    return [
      { src: normalized.src, sizes: '256x256', type: normalized.type },
      { src: normalized.src, sizes: '512x512', type: normalized.type },
    ];
  }

  const fallback192 =
    normalizeLockscreenArtworkUrl('/icons/icon-192.png', baseOrigin)?.src || '/icons/icon-192.png';
  const fallback512 =
    normalizeLockscreenArtworkUrl('/icons/icon-512.png', baseOrigin)?.src || '/icons/icon-512.png';
  return [
    { src: fallback192, sizes: '192x192', type: 'image/png' },
    { src: fallback512, sizes: '512x512', type: 'image/png' },
  ];
}

/**
 * Computes a strictly spec-valid `MediaPositionState` payload for `navigator.mediaSession.setPositionState`.
 * - Protects against Safari's ~2x AVFoundation duration inflation when clean track metadata is available.
 * - Returns `null` when duration is missing, non-finite, or <= 0 (so caller skips invalid setPositionState).
 * - Clamps `position` strictly into `[0, duration]` (mapping NaN / negative -> 0, > duration -> duration).
 * - Clamps `playbackRate` strictly into `[0.25, 4]` (defaulting invalid/<=0 -> 1).
 */
export const MEDIA_SESSION_IDLE_PAUSE_DISMISS_MS = 90_000;

/**
 * Determines whether OS MediaSession / Android playback pill should be kept active.
 * Prevents ghost media pills on cold app launch (restored paused track) or after full stop.
 */
export function shouldPublishMediaSession(params: {
  hasTrack: boolean;
  isPlaying: boolean;
  hasPlayedInSession: boolean;
}): boolean {
  if (!params.hasTrack) return false;
  return params.isPlaying || params.hasPlayedInSession;
}

export function computeSafePositionState(input: {
  engineDurationSec?: number | null;
  trackDurationSec?: number | null;
  positionSec?: number | null;
  playbackRate?: number | null;
}): SafeMediaPositionState | null {
  const validEngineDur =
    typeof input.engineDurationSec === 'number' &&
    Number.isFinite(input.engineDurationSec) &&
    input.engineDurationSec > 0
      ? input.engineDurationSec
      : 0;
  const validTrackDur =
    typeof input.trackDurationSec === 'number' &&
    Number.isFinite(input.trackDurationSec) &&
    input.trackDurationSec > 0
      ? input.trackDurationSec
      : 0;

  const duration =
    validTrackDur >= 20 && validEngineDur > validTrackDur * 1.55
      ? validTrackDur
      : validEngineDur > 0
      ? validEngineDur
      : validTrackDur;

  if (!Number.isFinite(duration) || duration <= 0) {
    return null;
  }

  const rawPos =
    typeof input.positionSec === 'number' && Number.isFinite(input.positionSec)
      ? input.positionSec
      : 0;
  const position = Math.max(0, Math.min(duration, rawPos));

  const rawRate =
    typeof input.playbackRate === 'number' &&
    Number.isFinite(input.playbackRate) &&
    input.playbackRate > 0
      ? input.playbackRate
      : 1;
  const playbackRate = Math.max(0.25, Math.min(4, rawRate));

  return { duration, position, playbackRate };
}
