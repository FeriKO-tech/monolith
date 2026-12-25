// ECHOLITH - Pure Cover Art URL Sizing & WebP Optimizer
// Isomorphic helper for Google/YouTube Music, SoundCloud, and Audius artwork.

export interface OptimizeCoverUrlOptions {
  dataSaver?: boolean;
}

const GOOGLE_COVER_HOSTS = new Set([
  'lh3.googleusercontent.com',
  'yt3.googleusercontent.com',
  'yt3.ggpht.com',
]);

const SOUNDCLOUD_SMALL_MAX_PX = 200;
const AUDIUS_SMALL_MAX_PX = 200;

const SOUNDCLOUD_T500_RE = /-t500x500(?=\.(?:jpg|jpeg|png|webp)(?:$|[?#]))/i;
const AUDIUS_EXPLICIT_SIZE_RE =
  /(\/(?:content|ipfs)\/[^/?#]+\/)(?:480x480|1000x1000)(\.(?:jpg|jpeg|png|webp))(?=$|[?#])/i;
const AUDIUS_DECENTRALIZED_CID_SIZE_RE =
  /(\/(?:content|ipfs)\/(?:ba[a-z0-9]{20,}|qm[a-z0-9]{40,})\/)(?:480x480|1000x1000)(\.(?:jpg|jpeg|png|webp))(?=$|[?#])/i;

function parseHttpHost(url: string): string | null {
  if (!url.startsWith('http://') && !url.startsWith('https://')) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isSoundCloudCoverHost(host: string): boolean {
  return host === 'sndcdn.com' || host.endsWith('.sndcdn.com');
}

function isAudiusExplicitHost(host: string): boolean {
  return host === 'audius.co' || host.endsWith('.audius.co') || host.includes('audius');
}

/**
 * Picks the closest sufficient 2x-DPR square pixel dimension and WebP quality for a target CSS slot size.
 */
export function pickGoogleCoverSpec(
  targetPx: number,
  dataSaver = false
): { px: number; quality: number } {
  const safePx = Number.isFinite(targetPx) && targetPx > 0 ? targetPx : 160;

  if (dataSaver) {
    if (safePx <= 48) return { px: 96, quality: 75 };
    if (safePx <= 180) return { px: 192, quality: 75 };
    return { px: 360, quality: 80 };
  }

  if (safePx <= 48) return { px: 96, quality: 80 };
  if (safePx <= 180) return { px: 288, quality: 80 };
  if (safePx <= 480) return { px: 544, quality: 90 };
  return { px: 800, quality: 90 };
}

/**
 * Optimizes artwork URLs to match targetPx:
 * - Google/YouTube Music (=wNNN-hNNN-... or =sNNN-...): 2x-DPR square WebP (-rw), preserving wide banners and =s0.
 * - SoundCloud (*.sndcdn.com): rewrites -t500x500 to -t200x200 for small slots (targetPx <= 200).
 * - Audius (explicit audius hosts and decentralized content-node CID paths): rewrites 480x480 / 1000x1000
 *   to 150x150 for small slots (targetPx <= 200), keeping full resolution for large covers (> 200).
 * - Leaves data:, blob:, relative paths, Spotify, and non-standard URLs untouched.
 */
export function optimizeCoverUrl(
  rawUrl?: string | null,
  targetPx = 160,
  options?: OptimizeCoverUrlOptions
): string {
  const url = (rawUrl || '').trim();
  if (!url) return '';

  // Never alter inline data:, blob:, or relative local asset paths
  if (
    url.startsWith('data:') ||
    url.startsWith('blob:') ||
    url.startsWith('/') ||
    url.startsWith('./')
  ) {
    return url;
  }

  const host = parseHttpHost(url);
  if (!host) {
    return url;
  }

  const safePx = Number.isFinite(targetPx) && targetPx > 0 ? targetPx : 160;

  // SoundCloud CDN artwork: downgrade -t500x500 -> -t200x200 only for small slots (<= 200px)
  if (isSoundCloudCoverHost(host)) {
    if (safePx <= SOUNDCLOUD_SMALL_MAX_PX && SOUNDCLOUD_T500_RE.test(url)) {
      return url.replace(SOUNDCLOUD_T500_RE, '-t200x200');
    }
    return url;
  }

  // Audius artwork (official hosts + decentralized community content nodes):
  // downgrade 480x480 / 1000x1000 -> 150x150 only for small slots (<= 200px)
  if (safePx <= AUDIUS_SMALL_MAX_PX) {
    if (isAudiusExplicitHost(host) && AUDIUS_EXPLICIT_SIZE_RE.test(url)) {
      return url.replace(AUDIUS_EXPLICIT_SIZE_RE, '$1150x150$2');
    }
    if (AUDIUS_DECENTRALIZED_CID_SIZE_RE.test(url)) {
      return url.replace(AUDIUS_DECENTRALIZED_CID_SIZE_RE, '$1150x150$2');
    }
  }

  if (!GOOGLE_COVER_HOSTS.has(host)) {
    return url;
  }

  // Keep explicit full-resolution (=s0) requests intact
  if (/=s0(?=$|[?#&])/i.test(url)) {
    return url;
  }

  const dataSaver = Boolean(options?.dataSaver);
  const { px, quality } = pickGoogleCoverSpec(safePx, dataSaver);

  const whMatch = url.match(/=w(\d+)-h(\d+)([^/?#&]*)/i);
  if (whMatch) {
    const origW = Number.parseInt(whMatch[1], 10) || px;
    const origH = Number.parseInt(whMatch[2], 10) || px;
    const isWideBanner = origW > origH * 1.2;

    if (isWideBanner) {
      const maxBannerW = dataSaver ? 640 : safePx >= 500 ? 1200 : safePx >= 300 ? 960 : 640;
      const bannerW = Math.min(Math.max(origW, maxBannerW), maxBannerW);
      const bannerH = Math.max(120, Math.round(bannerW * (origH / origW)));
      return url.replace(/=w\d+-h\d+[^/?#&]*/i, `=w${bannerW}-h${bannerH}-l85-rj-rw`);
    }

    return url.replace(/=w\d+-h\d+[^/?#&]*/i, `=w${px}-h${px}-l${quality}-rj-rw`);
  }

  if (/=s\d+[^/?#&]*/i.test(url)) {
    return url.replace(/=s\d+[^/?#&]*/i, `=s${px}-c-k-c0x00ffffff-no-rj-rw`);
  }

  return url;
}
