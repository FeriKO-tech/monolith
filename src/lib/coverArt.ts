// Unified Cover Art URL Upgrade & High-Resolution Fallback Cascade
// Isomorphic (safe for both Next.js Server API routes and Client React components).

export type CoverSizePreset = 'thumb' | 'sm' | 'md' | 'lg' | 'xl';

export interface CoverUpgradeOptions {
  dataSaver?: boolean;
}

const GOOGLE_ART_HOSTS = new Set([
  'lh3.googleusercontent.com',
  'yt3.ggpht.com',
  'yt3.googleusercontent.com',
]);

const YT_IMG_HOSTS = new Set(['i.ytimg.com', 'img.youtube.com']);

const YT_THUMB_ID_RE = /\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\/([a-z0-9_]+)\.(?:jpg|jpeg|webp)/i;

function parseHostSafe(url: string): string | null {
  if (!url.startsWith('http://') && !url.startsWith('https://')) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function resolveCoverPreset(size: CoverSizePreset | number = 'lg'): CoverSizePreset {
  if (typeof size === 'string') return size;
  if (size <= 44) return 'thumb';
  if (size <= 96) return 'sm';
  if (size <= 200) return 'md';
  if (size <= 480) return 'lg';
  return 'xl';
}

function getTargetGooglePixels(
  preset: CoverSizePreset,
  dataSaver: boolean
): number {
  if (dataSaver) {
    if (preset === 'thumb' || preset === 'sm') return 120;
    if (preset === 'md') return 240;
    return 480;
  }
  switch (preset) {
    case 'thumb':
    case 'sm':
      return 240; // Sharp on 2x/3x Retina list rows and dock mini-cover
    case 'md':
      return 544; // Sharp for ArtistView / AlbumView cards
    case 'lg':
    case 'xl':
    default:
      return 800; // Full clarity in TheaterMode, hero banners, and ShareCardModal PNGs
  }
}

export function extractYtThumbVideoId(url?: string | null): string | null {
  if (!url || typeof url !== 'string') return null;
  const host = parseHostSafe(url.trim());
  if (!host || !YT_IMG_HOSTS.has(host)) return null;
  const match = url.match(YT_THUMB_ID_RE);
  return match?.[1] || null;
}

/**
 * Returns true when the URL is a 4:3 YouTube video thumbnail (hqdefault/sddefault/default/0.jpg)
 * which carries black letterbox bars top & bottom on 16:9 music videos.
 * Square Google/YTMusic album covers (lh3.googleusercontent.com) and 16:9 maxresdefault return false.
 */
export function isLetterboxedYtThumbUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  const host = parseHostSafe(url.trim());
  if (!host || !YT_IMG_HOSTS.has(host)) return false;
  return /\/(?:hqdefault|sddefault|default|0)\.(?:jpg|jpeg|webp)(?:$|\?)/i.test(url);
}

/**
 * Returns true when the URL is a high-res YouTube thumbnail endpoint (maxresdefault / sddefault)
 * where YouTube returns a 120x90 placeholder image with HTTP 200 if the resolution is unavailable.
 */
export function isYoutubeHighResProbeUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  const host = parseHostSafe(url.trim());
  if (!host || !YT_IMG_HOSTS.has(host)) return false;
  return /\/(?:maxresdefault|sddefault)\.(?:jpg|jpeg|webp)(?:$|\?)/i.test(url);
}

/**
 * Upgrades a cover art URL (lh3.googleusercontent.com, yt3.ggpht.com, i.ytimg.com)
 * to crisp resolution matching the requested display size while preserving non-square banners.
 */
export function upgradeCoverUrl(
  rawUrl?: string | null,
  size: CoverSizePreset | number = 'lg',
  options?: CoverUpgradeOptions
): string {
  const url = (rawUrl || '').trim();
  if (!url) return '';

  const host = parseHostSafe(url);
  if (!host) return url;

  const preset = resolveCoverPreset(size);
  const dataSaver = Boolean(options?.dataSaver);

  // 1. Google / YouTube Music square album covers & artist avatars/banners
  if (GOOGLE_ART_HOSTS.has(host)) {
    const targetPx = getTargetGooglePixels(preset, dataSaver);

    // Already requested original full-size (=s0)
    if (/=s0(?=$|[?#&])/i.test(url)) {
      return url;
    }

    // Handle =wNNN-hNNN... (preserves aspect ratio for wide artist banners!)
    const whMatch = url.match(/=w(\d+)-h(\d+)([^/?#&]*)/i);
    if (whMatch) {
      const origW = Number.parseInt(whMatch[1], 10) || targetPx;
      const origH = Number.parseInt(whMatch[2], 10) || targetPx;
      const isWideBanner = origW > origH * 1.2;

      if (isWideBanner) {
        const bannerW = dataSaver ? Math.min(origW, 640) : Math.max(origW, targetPx === 800 ? 1200 : targetPx);
        const bannerH = Math.max(120, Math.round(bannerW * (origH / origW)));
        return url.replace(/=w\d+-h\d+[^/?#&]*/i, `=w${bannerW}-h${bannerH}-l90-rj`);
      }

      return url.replace(/=w\d+-h\d+[^/?#&]*/i, `=w${targetPx}-h${targetPx}-l90-rj`);
    }

    // Handle =sNNN...
    if (/=s\d+[^/?#&]*/i.test(url)) {
      return url.replace(/=s\d+[^/?#&]*/i, `=s${targetPx}-c-k-c0x00ffffff-no-rj`);
    }

    return url;
  }

  // 2. YouTube video thumbnails (i.ytimg.com / img.youtube.com)
  if (YT_IMG_HOSTS.has(host)) {
    const videoId = extractYtThumbVideoId(url);
    if (!videoId) return url;

    if (dataSaver) {
      return preset === 'thumb' || preset === 'sm'
        ? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`
        : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    }

    if (preset === 'lg' || preset === 'xl') {
      return `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;
    }
    if (preset === 'md') {
      return `https://i.ytimg.com/vi/${videoId}/sddefault.jpg`;
    }
    // thumb / sm: crisp hqdefault instead of blurry default.jpg/mqdefault.jpg
    return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }

  return url;
}

/**
 * Upgrades Google/YTMusic cover URLs (lh3.googleusercontent.com / yt3.ggpht.com) to crisp HD
 * while keeping i.ytimg.com at guaranteed-existent hqdefault.jpg (avoiding unguarded 120x90
 * maxresdefault placeholders in MediaSession, Discord RPC, or CSS background images).
 * CoverArt and ShareCardModal still probe maxresdefault -> sddefault -> hqdefault with naturalWidth checks.
 */
export function upgradeSafeBaseCoverUrl(
  rawUrl?: string | null,
  size: CoverSizePreset | number = 'lg'
): string {
  const url = (rawUrl || '').trim();
  if (!url) return '';
  const host = parseHostSafe(url);
  if (!host) return url;
  if (GOOGLE_ART_HOSTS.has(host)) {
    return upgradeCoverUrl(url, size);
  }
  if (YT_IMG_HOSTS.has(host)) {
    const videoId = extractYtThumbVideoId(url);
    if (videoId && /\/(?:default|mqdefault)\.(?:jpg|jpeg|webp)(?:$|\?)/i.test(url)) {
      return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    }
  }
  return url;
}

/**
 * Builds an ordered, deduplicated cover art candidate cascade for CoverArt and ShareCardModal.
 * - Keeps upgraded native square lh3.googleusercontent.com / yt3.ggpht.com URLs first (no black bars).
 * - For i.ytimg.com video covers at large sizes, expands into:
 *   maxresdefault.jpg -> sddefault.jpg -> hqdefault.jpg (with mqdefault.jpg as final safety net).
 */
export function buildCoverCascade(
  coverUrl?: string | null,
  coverFallbacks?: string[] | null,
  size: CoverSizePreset | number = 'lg',
  options?: CoverUpgradeOptions
): string[] {
  const preset = resolveCoverPreset(size);
  const dataSaver = Boolean(options?.dataSaver);
  const rawList = [coverUrl, ...(coverFallbacks || [])]
    .map((u) => (typeof u === 'string' ? u.trim() : ''))
    .filter(Boolean);

  if (rawList.length === 0) return [];

  const result: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (u: string) => {
    if (!u || seen.has(u)) return;
    seen.add(u);
    result.push(u);
  };

  for (const raw of rawList) {
    const host = parseHostSafe(raw);

    if (host && GOOGLE_ART_HOSTS.has(host)) {
      const upgraded = upgradeCoverUrl(raw, preset, { dataSaver });
      pushUnique(upgraded);
      // Keep original URL right behind as fallback in case a specific resize token fails
      if (raw !== upgraded) {
        pushUnique(raw);
      }
      continue;
    }

    if (host && YT_IMG_HOSTS.has(host)) {
      const vid = extractYtThumbVideoId(raw);
      if (vid) {
        if (dataSaver) {
          if (preset === 'thumb' || preset === 'sm') {
            pushUnique(`https://i.ytimg.com/vi/${vid}/mqdefault.jpg`);
            pushUnique(`https://i.ytimg.com/vi/${vid}/hqdefault.jpg`);
          } else {
            pushUnique(`https://i.ytimg.com/vi/${vid}/hqdefault.jpg`);
            pushUnique(`https://i.ytimg.com/vi/${vid}/mqdefault.jpg`);
          }
        } else if (preset === 'lg' || preset === 'xl') {
          pushUnique(`https://i.ytimg.com/vi/${vid}/maxresdefault.jpg`);
          pushUnique(`https://i.ytimg.com/vi/${vid}/sddefault.jpg`);
          pushUnique(`https://i.ytimg.com/vi/${vid}/hqdefault.jpg`);
          pushUnique(`https://i.ytimg.com/vi/${vid}/mqdefault.jpg`);
        } else if (preset === 'md') {
          pushUnique(`https://i.ytimg.com/vi/${vid}/sddefault.jpg`);
          pushUnique(`https://i.ytimg.com/vi/${vid}/hqdefault.jpg`);
          pushUnique(`https://i.ytimg.com/vi/${vid}/mqdefault.jpg`);
        } else {
          pushUnique(`https://i.ytimg.com/vi/${vid}/hqdefault.jpg`);
          pushUnique(`https://i.ytimg.com/vi/${vid}/mqdefault.jpg`);
        }
        continue;
      }
    }

    pushUnique(raw);
  }

  return result;
}
