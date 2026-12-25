// ECHOLITH - Pure Cover Art URL Sizing & WebP Optimizer
// Isomorphic helper for Google/YouTube Music artwork (yt3/lh3.googleusercontent.com, yt3.ggpht.com).

export interface OptimizeCoverUrlOptions {
  dataSaver?: boolean;
}

const GOOGLE_COVER_HOSTS = new Set([
  'lh3.googleusercontent.com',
  'yt3.googleusercontent.com',
  'yt3.ggpht.com',
]);

function parseHttpHost(url: string): string | null {
  if (!url.startsWith('http://') && !url.startsWith('https://')) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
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
 * Optimizes Google/YouTube Music artwork URLs (=wNNN-hNNN-... or =sNNN-...) to match targetPx
 * at 2x DPR with Google's WebP (-rw) delivery flag while preserving wide banners and leaving
 * data:, blob:, SoundCloud, Audius, Spotify, and local URLs untouched.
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
  if (!host || !GOOGLE_COVER_HOSTS.has(host)) {
    return url;
  }

  // Keep explicit full-resolution (=s0) requests intact
  if (/=s0(?=$|[?#&])/i.test(url)) {
    return url;
  }

  const dataSaver = Boolean(options?.dataSaver);
  const { px, quality } = pickGoogleCoverSpec(targetPx, dataSaver);

  const whMatch = url.match(/=w(\d+)-h(\d+)([^/?#&]*)/i);
  if (whMatch) {
    const origW = Number.parseInt(whMatch[1], 10) || px;
    const origH = Number.parseInt(whMatch[2], 10) || px;
    const isWideBanner = origW > origH * 1.2;

    if (isWideBanner) {
      const maxBannerW = dataSaver ? 640 : targetPx >= 500 ? 1200 : targetPx >= 300 ? 960 : 640;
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
