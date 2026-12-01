import { NextRequest } from 'next/server';
import { checkRateLimit, RATE_LIMITS } from '@/lib/rateLimit';

const WEB_APP_ORIGIN = 'https://monolith-audio.web.app';
const DEFAULT_OG_IMAGE = `${WEB_APP_ORIGIN}/icons/icon-512.png`;
const YT_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{2,80}$/;

const MAX_OEMBED_CACHE = 300;
const OEMBED_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

interface CachedOEmbedEntry {
  title?: string;
  author?: string;
  thumbnail?: string;
  expiresAt: number;
}

const globalOgCache = globalThis as typeof globalThis & {
  __monolithShareOgOEmbedCache?: Map<string, CachedOEmbedEntry>;
};

function getOEmbedCache(): Map<string, CachedOEmbedEntry> {
  if (!globalOgCache.__monolithShareOgOEmbedCache) {
    globalOgCache.__monolithShareOgOEmbedCache = new Map<string, CachedOEmbedEntry>();
  }
  return globalOgCache.__monolithShareOgOEmbedCache;
}

function readCachedOEmbed(
  videoId: string
): { title?: string; author?: string; thumbnail?: string } | null {
  const cache = getOEmbedCache();
  const entry = cache.get(videoId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(videoId);
    return null;
  }
  // Refresh LRU recency
  cache.delete(videoId);
  cache.set(videoId, entry);
  return { title: entry.title, author: entry.author, thumbnail: entry.thumbnail };
}

function writeCachedOEmbed(
  videoId: string,
  val: { title?: string; author?: string; thumbnail?: string }
): void {
  const cache = getOEmbedCache();
  cache.delete(videoId);
  cache.set(videoId, {
    ...val,
    expiresAt: Date.now() + OEMBED_CACHE_TTL_MS,
  });
  while (cache.size > MAX_OEMBED_CACHE) {
    const oldestKey = cache.keys().next().value;
    if (!oldestKey) break;
    cache.delete(oldestKey);
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHttpsImage(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, 500);
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {}
  return '';
}

async function fetchYoutubeOEmbed(
  videoId: string
): Promise<{ title?: string; author?: string; thumbnail?: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`
    )}&format=json`;
    const res = await fetch(oembedUrl, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      title?: string;
      author_name?: string;
      thumbnail_url?: string;
    };
    return {
      title: typeof data.title === 'string' ? data.title.trim().slice(0, 140) : undefined,
      author: typeof data.author_name === 'string' ? data.author_name.trim().slice(0, 100) : undefined,
      thumbnail: sanitizeHttpsImage(data.thumbnail_url),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const rawType = (searchParams.get('type') || 'track').toLowerCase();
  const type = rawType === 'playlist' ? 'playlist' : 'track';
  const rawId = (searchParams.get('id') || '').trim();
  const safeId = SAFE_ID_RE.test(rawId) ? rawId : '';

  let title = (searchParams.get('t') || '').trim().slice(0, 140);
  let artist = (searchParams.get('a') || '').trim().slice(0, 100);
  let image = sanitizeHttpsImage(searchParams.get('c'));

  const cleanYtId = safeId.startsWith('yt-') ? safeId.slice(3) : safeId;
  const isYtTrack = type === 'track' && YT_ID_RE.test(cleanYtId);

  if (isYtTrack && (!title || !image)) {
    let oembed = readCachedOEmbed(cleanYtId);
    if (!oembed) {
      // Lightweight IP rate-limit only on oEmbed cache misses; never enforce Origin so preview bots work
      const rateLimited = checkRateLimit(req, 'shareOgOembed', RATE_LIMITS.shareOgOembed);
      if (!rateLimited) {
        oembed = await fetchYoutubeOEmbed(cleanYtId);
        if (oembed) {
          writeCachedOEmbed(cleanYtId, oembed);
        }
      }
    }
    if (oembed) {
      if (!title && oembed.title) title = oembed.title;
      if (!artist && oembed.author) artist = oembed.author;
      if (!image && oembed.thumbnail) image = oembed.thumbnail;
    }
    if (!image) {
      image = `https://i.ytimg.com/vi/${cleanYtId}/hqdefault.jpg`;
    }
  }

  if (!image) {
    image = DEFAULT_OG_IMAGE;
  }

  // Strictly build redirect URL pinned to https://monolith-audio.web.app/
  let targetUrl = `${WEB_APP_ORIGIN}/`;
  if (safeId) {
    if (type === 'playlist') {
      targetUrl = `${WEB_APP_ORIGIN}/?playlist=${encodeURIComponent(safeId)}`;
    } else {
      const qs = new URLSearchParams();
      qs.set('track', isYtTrack ? cleanYtId : safeId);
      if (title) qs.set('title', title);
      if (artist) qs.set('artist', artist);
      targetUrl = `${WEB_APP_ORIGIN}/?${qs.toString()}`;
    }
  }

  // Double-check origin invariant
  if (!targetUrl.startsWith(`${WEB_APP_ORIGIN}/`)) {
    targetUrl = `${WEB_APP_ORIGIN}/`;
  }

  const ogTitle =
    type === 'playlist'
      ? title
        ? `${title} — MONOLITH Playlist`
        : 'Shared Playlist — MONOLITH'
      : title && artist
      ? `${artist} — ${title}`
      : title || 'MONOLITH // Audio Lab';

  const ogDescription =
    type === 'playlist'
      ? 'Listen to this shared playlist on MONOLITH // Audio Lab — ad-free streaming, live DSP & Sonic Radar.'
      : 'Listen on MONOLITH // Audio Lab — ad-free streaming, Slowed + Reverb, 8D spatial audio & lyrics.';

  const ogType = type === 'playlist' ? 'music.playlist' : 'music.song';

  const escTitle = escapeHtml(ogTitle);
  const escDesc = escapeHtml(ogDescription);
  const escImage = escapeHtml(image);
  const escTarget = escapeHtml(targetUrl);
  const jsTarget = JSON.stringify(targetUrl).replace(/</g, '\\u003c');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escTitle}</title>
  <meta property="og:type" content="${ogType}" />
  <meta property="og:site_name" content="MONOLITH // Audio Lab" />
  <meta property="og:title" content="${escTitle}" />
  <meta property="og:description" content="${escDesc}" />
  <meta property="og:image" content="${escImage}" />
  <meta property="og:url" content="${escTarget}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escTitle}" />
  <meta name="twitter:description" content="${escDesc}" />
  <meta name="twitter:image" content="${escImage}" />
  <meta name="theme-color" content="#09090d" />
  <meta http-equiv="refresh" content="0;url=${escTarget}" />
</head>
<body style="background:#09090d;color:#fff;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;">
  <p style="opacity:0.7;font-size:14px;">Opening <a href="${escTarget}" style="color:#fff;">${escTitle}</a> in MONOLITH…</p>
  <script>window.location.replace(${jsTarget});</script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300, s-maxage=600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
