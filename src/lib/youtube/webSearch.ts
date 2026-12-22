// ECHOLITH - Lightweight YouTube Web Search & Basic Metadata Fallback via youtubei.js
// Replaces deprecated yt-search (which pulled vulnerable cheerio/minimatch/redstar trees).

import { isTransientNetworkError } from '../cookiePool';
import { getLightInnertube } from './innertubeStrategy';
import { invalidateLightInnertube } from './state';
import { extractErrorMessage, isValidYtVideoId } from './types';

export interface YtWebVideoCandidate {
  videoId: string;
  title: string;
  author: { name: string };
  seconds: number;
  duration: { seconds: number; timestamp: string };
  timestamp: string;
  thumbnail?: string;
  image?: string;
  live: boolean;
  is_live: boolean;
  is_upcoming: boolean;
  badges?: unknown[];
  thumbnail_overlays?: unknown[];
}

export interface YtWebSearchResult {
  videos: YtWebVideoCandidate[];
}

export interface YtWebVideoMeta {
  videoId: string;
  title: string;
  author: { name: string };
  seconds: number;
  thumbnail?: string;
  image?: string;
}

export interface SearchYoutubeWebOptions {
  timeoutMs?: number;
  limit?: number;
  onError?: (err: unknown) => void;
}

function extractNodeText(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'object') {
    const obj = val as {
      text?: unknown;
      runs?: Array<{ text?: unknown }>;
      toString?: () => string;
    };
    if (typeof obj.text === 'string' && obj.text.trim()) {
      return obj.text.trim();
    }
    if (Array.isArray(obj.runs) && obj.runs.length > 0) {
      const joined = obj.runs
        .map((r) => (typeof r?.text === 'string' ? r.text : ''))
        .join('')
        .trim();
      if (joined) return joined;
    }
    if (typeof obj.toString === 'function') {
      const str = String(obj.toString()).trim();
      if (str && str !== '[object Object]' && str !== 'N/A') {
        return str;
      }
    }
  }
  return '';
}

function parseDurationTextToSeconds(raw: string): number {
  const cleaned = (raw || '').trim();
  if (!cleaned || !/^\d{1,2}(?::\d{2}){1,2}$/.test(cleaned)) return 0;
  const parts = cleaned.split(':').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function pickBestThumbUrl(list: unknown): string | undefined {
  if (!Array.isArray(list) || list.length === 0) return undefined;
  let bestUrl: string | undefined;
  let bestWidth = -1;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rawUrl = (item as { url?: unknown }).url;
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) continue;
    const normalized = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl.trim();
    if (!normalized.startsWith('http://') && !normalized.startsWith('https://')) continue;
    const width = Number((item as { width?: unknown }).width) || 0;
    if (width >= bestWidth) {
      bestWidth = width;
      bestUrl = normalized;
    }
  }
  return bestUrl;
}

function extractNodeThumbnail(node: Record<string, unknown>): string | undefined {
  const bestThumb =
    node.best_thumbnail && typeof node.best_thumbnail === 'object'
      ? (node.best_thumbnail as Record<string, unknown>)
      : null;
  const directBest = bestThumb?.url;
  if (typeof directBest === 'string' && directBest.trim()) {
    const norm = directBest.startsWith('//') ? `https:${directBest}` : directBest.trim();
    if (norm.startsWith('http://') || norm.startsWith('https://')) {
      return norm;
    }
  }
  const contentImg =
    node.content_image && typeof node.content_image === 'object'
      ? (node.content_image as Record<string, unknown>)
      : null;
  const primaryThumb =
    contentImg?.primary_thumbnail && typeof contentImg.primary_thumbnail === 'object'
      ? (contentImg.primary_thumbnail as Record<string, unknown>)
      : null;
  return (
    pickBestThumbUrl(node.thumbnails) ||
    pickBestThumbUrl(node.thumbnail) ||
    pickBestThumbUrl(contentImg?.image) ||
    pickBestThumbUrl(primaryThumb?.image)
  );
}

/**
 * Normalize a youtubei.js search node (Video / CompactVideo / GridVideo / LockupView)
 * into a flat shape compatible with ECHOLITH music filters and mirror resolvers.
 */
export function normalizeYoutubeSearchVideo(node: unknown): YtWebVideoCandidate | null {
  if (!node || typeof node !== 'object') return null;
  const raw = node as Record<string, unknown>;

  const rawId =
    (typeof raw.video_id === 'string' && raw.video_id) ||
    (typeof raw.id === 'string' && raw.id) ||
    (typeof raw.content_id === 'string' && raw.content_id) ||
    '';
  const videoId = rawId.trim();
  if (!isValidYtVideoId(videoId)) return null;

  const metadata =
    raw.metadata && typeof raw.metadata === 'object'
      ? (raw.metadata as Record<string, unknown>)
      : null;
  const title = extractNodeText(raw.title) || extractNodeText(metadata?.title) || '';
  if (!title) return null;

  const authorRec =
    raw.author && typeof raw.author === 'object' ? (raw.author as Record<string, unknown>) : null;
  const innerMeta =
    metadata?.metadata && typeof metadata.metadata === 'object'
      ? (metadata.metadata as Record<string, unknown>)
      : null;
  const metaRows = Array.isArray(innerMeta?.metadata_rows) ? innerMeta.metadata_rows : [];
  const firstRow =
    metaRows[0] && typeof metaRows[0] === 'object' ? (metaRows[0] as Record<string, unknown>) : null;
  const firstParts = Array.isArray(firstRow?.metadata_parts) ? firstRow.metadata_parts : [];
  const firstPart =
    firstParts[0] && typeof firstParts[0] === 'object'
      ? (firstParts[0] as Record<string, unknown>)
      : null;

  const authorName =
    extractNodeText(authorRec?.name) ||
    extractNodeText(raw.author) ||
    extractNodeText(firstPart?.text) ||
    '';

  const durationRec =
    raw.duration && typeof raw.duration === 'object'
      ? (raw.duration as Record<string, unknown>)
      : null;
  const timestamp =
    extractNodeText(durationRec?.text) || extractNodeText(raw.length_text) || '';

  const rawSeconds =
    typeof durationRec?.seconds === 'number' && Number.isFinite(durationRec.seconds)
      ? Math.round(durationRec.seconds)
      : 0;
  const seconds = rawSeconds > 0 ? rawSeconds : parseDurationTextToSeconds(timestamp);

  const isLive = raw.is_live === true || /^\s*LIVE(?:\s+NOW)?\s*$/i.test(timestamp);
  const isUpcoming = raw.is_upcoming === true || raw.is_premiere === true;
  const thumb = extractNodeThumbnail(raw);

  return {
    videoId,
    title,
    author: { name: authorName },
    seconds,
    duration: { seconds, timestamp },
    timestamp,
    ...(thumb ? { thumbnail: thumb, image: thumb } : {}),
    live: isLive || isUpcoming,
    is_live: isLive,
    is_upcoming: isUpcoming,
    ...(Array.isArray(raw.badges) ? { badges: raw.badges } : {}),
    ...(Array.isArray(raw.thumbnail_overlays)
      ? { thumbnail_overlays: raw.thumbnail_overlays }
      : {}),
  };
}

function raceWithCleanTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Search YouTube web videos via anonymous lightweight youtubei.js (`retrieve_player: false`).
 * Never throws on timeout or transient network failure; returns `{ videos: [] }`.
 */
export async function searchYoutubeWebVideos(
  query: string,
  options: SearchYoutubeWebOptions = {}
): Promise<YtWebSearchResult> {
  const trimmed = (query || '').trim();
  const timeoutMs = Math.max(300, options.timeoutMs ?? 3500);
  const limit = Math.max(1, Math.min(40, options.limit ?? 24));
  if (!trimmed) return { videos: [] };

  try {
    const searchRes = await raceWithCleanTimeout(
      (async () => {
        const yt = await getLightInnertube();
        return await yt.search(trimmed, { type: 'video' });
      })(),
      timeoutMs
    );

    if (!searchRes) {
      return { videos: [] };
    }

    const rawVideos: unknown[] =
      Array.isArray(searchRes.videos) && searchRes.videos.length > 0
        ? Array.from(searchRes.videos)
        : Array.isArray(searchRes.results)
          ? Array.from(searchRes.results)
          : [];

    const videos: YtWebVideoCandidate[] = [];
    const seenIds = new Set<string>();
    for (const node of rawVideos) {
      const normalized = normalizeYoutubeSearchVideo(node);
      if (!normalized || seenIds.has(normalized.videoId)) continue;
      seenIds.add(normalized.videoId);
      videos.push(normalized);
      if (videos.length >= limit) break;
    }

    return { videos };
  } catch (err) {
    const msg = extractErrorMessage(err);
    if (isTransientNetworkError(msg)) {
      invalidateLightInnertube();
    }
    options.onError?.(err);
    return { videos: [] };
  }
}

/**
 * Lightweight single-video metadata fallback via youtubei.js (IOS client) + YouTube oEmbed.
 * Used when the primary anonymous Innertube WEB getBasicInfo call did not yield a title.
 */
export async function fetchYoutubeVideoFallbackMeta(
  rawVideoId: string,
  timeoutMs = 2000
): Promise<YtWebVideoMeta | null> {
  const videoId = (rawVideoId || '').trim();
  if (!isValidYtVideoId(videoId)) return null;

  const deadline = Date.now() + Math.max(500, timeoutMs);

  // 1. Try light Innertube with IOS client
  try {
    const remaining = deadline - Date.now();
    if (remaining >= 300) {
      const info = await raceWithCleanTimeout(
        (async () => {
          const yt = await getLightInnertube();
          return await yt.getBasicInfo(videoId, { client: 'IOS' });
        })(),
        Math.min(1400, remaining)
      );
      const basic = (info as { basic_info?: Record<string, unknown> } | null)?.basic_info;
      const title = extractNodeText(basic?.title);
      if (title) {
        const channelRec =
          basic?.channel && typeof basic.channel === 'object'
            ? (basic.channel as Record<string, unknown>)
            : null;
        const authorName = extractNodeText(basic?.author) || extractNodeText(channelRec?.name) || '';
        const dur = Number(basic?.duration);
        const seconds = Number.isFinite(dur) && dur > 0 ? Math.round(dur) : 0;
        const thumb = pickBestThumbUrl(basic?.thumbnail);
        return {
          videoId,
          title,
          author: { name: authorName },
          seconds,
          ...(thumb ? { thumbnail: thumb, image: thumb } : {}),
        };
      }
    }
  } catch (err) {
    const msg = extractErrorMessage(err);
    if (isTransientNetworkError(msg)) {
      invalidateLightInnertube();
    }
  }

  // 2. Lightweight YouTube oEmbed JSON fallback (zero HTML scraping)
  const oembedRemaining = deadline - Date.now();
  if (oembedRemaining < 250) return null;

  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`
    )}&format=json`;
    const res = await fetch(oembedUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(oembedRemaining),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      title?: unknown;
      author_name?: unknown;
      thumbnail_url?: unknown;
    };
    const title = typeof data?.title === 'string' ? data.title.trim() : '';
    if (!title) return null;
    const authorName = typeof data?.author_name === 'string' ? data.author_name.trim() : '';
    const thumb =
      typeof data?.thumbnail_url === 'string' && data.thumbnail_url.startsWith('http')
        ? data.thumbnail_url
        : undefined;
    return {
      videoId,
      title,
      author: { name: authorName },
      seconds: 0,
      ...(thumb ? { thumbnail: thumb, image: thumb } : {}),
    };
  } catch {
    return null;
  }
}
