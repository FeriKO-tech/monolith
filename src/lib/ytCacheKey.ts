// ECHOLITH - Pure Isomorphic YouTube Stream & Head-Chunk Cache Key Helpers
// Shared across yt-stream-resolver.ts, ytHeadChunkCache.ts, and offline unit tests.

export type YtStreamQuality = 'high' | 'low';

/**
 * Builds the stream URL cache key:
 * - On iOS (`preferMp4 === true`), both `high` and `low` intentionally resolve to AAC-LC `itag 140`
 *   to avoid Safari's 2x duration bug on HE-AAC `itag 139`, so they share ONE cache key (`:ios-mp4`).
 * - On Desktop / Android (`preferMp4 === false`), `high` and `low` remain separate.
 */
export function buildYtStreamCacheKey(
  videoId: string,
  quality: YtStreamQuality = 'high',
  preferMp4 = false
): string {
  return preferMp4 ? `${videoId}:ios-mp4` : `${videoId}:${quality}`;
}

/**
 * Builds the 512 KB head-chunk & HLS init/sidx cache key.
 * Independent of `high`/`low` quality on iOS (`ios-mp4`).
 */
export function buildYtHeadCacheKey(
  videoId: string,
  preferMp4: boolean,
  itag: string | null,
  clen: string | null
): string {
  return `${videoId}:${preferMp4 ? 'ios-mp4' : 'any'}:${itag || 'x'}:${clen || 'x'}`;
}

export function isIosCompatibleAudio(
  mimeType?: string | null,
  ext?: string | null
): boolean {
  const mime = (mimeType || '').split(';')[0].trim().toLowerCase();
  const cleanExt = (ext || '').trim().toLowerCase().replace(/^\./, '');
  if (mime.includes('webm') || mime.includes('opus') || mime.includes('ogg')) {
    return false;
  }
  if (cleanExt === 'webm' || cleanExt === 'opus' || cleanExt === 'ogg') {
    return false;
  }
  return (
    mime === 'audio/mp4' ||
    mime === 'audio/x-m4a' ||
    mime === 'audio/m4a' ||
    mime === 'audio/aac' ||
    mime === 'audio/mpeg' ||
    cleanExt === 'm4a' ||
    cleanExt === 'mp4' ||
    cleanExt === 'aac' ||
    cleanExt === 'mp3'
  );
}

export function isHeAacStreamUrl(
  rawUrl?: string | null,
  mimeType?: string | null
): boolean {
  if (mimeType && mimeType.toLowerCase().includes('mp4a.40.5')) return true;
  if (!rawUrl) return false;
  return /[?&]itag=139(?:&|$)/i.test(rawUrl);
}

/**
 * Ensures fallback HE-AAC (`itag 139` / `mp4a.40.5`) or non-iOS formats NEVER poison
 * the shared iOS `:ios-mp4` cache slot.
 */
export function shouldCacheYtStreamForKey(
  cacheKey: string,
  stream: { url?: string | null; mimeType?: string | null; ext?: string | null }
): boolean {
  if (cacheKey.endsWith(':ios-mp4')) {
    return (
      isIosCompatibleAudio(stream.mimeType, stream.ext) &&
      !isHeAacStreamUrl(stream.url, stream.mimeType)
    );
  }
  return true;
}
