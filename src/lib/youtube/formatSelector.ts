// ECHOLITH - Pure YouTube Audio Format Selection, iOS Cache Protection, URL Deciphering & Header/Range Helpers
import type { Innertube, Types } from 'youtubei.js';
import {
  buildYtStreamCacheKey,
  isHeAacStreamUrl,
  isIosCompatibleAudio,
  shouldCacheYtStreamForKey,
  type YtStreamQuality,
} from '../ytCacheKey';
import {
  DEFAULT_USER_AGENT,
  extractErrorMessage,
  TV_USER_AGENT,
  type DecipherFormatOptions,
  type NDecipherStatus,
} from './types';

export {
  buildYtStreamCacheKey,
  isHeAacStreamUrl,
  isIosCompatibleAudio,
  shouldCacheYtStreamForKey,
};

export interface AudioFormatLike {
  itag: number;
  mime_type?: string;
  bitrate?: number;
  has_audio?: boolean;
  has_video?: boolean;
  is_type_otf?: boolean;
  is_dubbed?: boolean;
  url?: string;
  signature_cipher?: string;
  cipher?: string;
}

export interface RankedAudioFormatsResult<T extends AudioFormatLike> {
  candidates: T[];
  sawSabr: boolean;
  emptyReason?: string;
}

export interface PickAudioFormatResult {
  hit: {
    format: ReturnType<Awaited<ReturnType<Innertube['getBasicInfo']>>['chooseFormat']>;
    url: string;
    nStatus: NDecipherStatus;
  } | null;
  sawEnhancedExcept: boolean;
  sawBadNParam: boolean;
  sawSabr: boolean;
  lastError?: string;
}

export const INITIAL_UPSTREAM_RANGE_BYTES = 524_288; // 512 KB for start === 0
export const MAX_UPSTREAM_RANGE_BYTES = 1_048_576; // 1 MB hard cap per closed upstream Range request
export const POT_THRESHOLD_PROBE_RANGE = `bytes=${INITIAL_UPSTREAM_RANGE_BYTES}-${INITIAL_UPSTREAM_RANGE_BYTES + 1023}`;
export const SHORT_TRACK_PROBE_RANGE = 'bytes=0-1023';

export function buildYtDlpFormatSelector(
  quality: YtStreamQuality = 'high',
  preferMp4 = false
): string {
  // For iOS/Safari (preferMp4), strictly prioritize standard AAC-LC 44.1kHz itag 140 (mp4a.40.2)
  // even when quality === 'low', avoiding HE-AAC itag 139 (mp4a.40.5) unless 140 is unavailable.
  if (preferMp4) {
    return '140/bestaudio[ext=m4a][acodec^=mp4a.40.2][protocol^=http][protocol!*=m3u8]/bestaudio[ext=m4a][protocol^=http][protocol!*=m3u8]/bestaudio[acodec^=mp4a][protocol^=http][protocol!*=m3u8]/141/139';
  }
  if (quality === 'low') {
    return 'worstaudio[abr>=48][protocol^=http][protocol!*=m3u8]/bestaudio[abr<=80][protocol^=http][protocol!*=m3u8]/bestaudio[protocol^=http][protocol!*=m3u8]/bestaudio';
  }
  return 'bestaudio[ext=m4a][protocol^=http][protocol!*=m3u8]/bestaudio[ext=webm][protocol^=http][protocol!*=m3u8]/bestaudio[protocol^=http][protocol!*=m3u8]/bestaudio';
}

export function extractYtStreamItagAndClen(rawUrl?: string | null): {
  itag: string | null;
  clen: string | null;
} {
  if (!rawUrl) return { itag: null, clen: null };
  try {
    const parsed = new URL(rawUrl);
    const itag = parsed.searchParams.get('itag')?.trim() || null;
    const clen = parsed.searchParams.get('clen')?.trim() || null;
    return { itag, clen };
  } catch {
    const itagMatch = rawUrl.match(/[?&]itag=(\d+)/i);
    const clenMatch = rawUrl.match(/[?&]clen=(\d+)/i);
    return {
      itag: itagMatch ? itagMatch[1] : null,
      clen: clenMatch ? clenMatch[1] : null,
    };
  }
}

export function isByteIdenticalFastStartUrl(
  primaryUrl?: string | null,
  fastStartUrl?: string | null
): boolean {
  if (!primaryUrl || !fastStartUrl) return false;
  const primaryMeta = extractYtStreamItagAndClen(primaryUrl);
  const fastMeta = extractYtStreamItagAndClen(fastStartUrl);
  if (!primaryMeta.itag || !primaryMeta.clen || !fastMeta.itag || !fastMeta.clen) {
    return false;
  }
  return primaryMeta.itag === fastMeta.itag && primaryMeta.clen === fastMeta.clen;
}

export function inferMimeAndExt(
  rawMime?: string,
  extHint?: string
): { mimeType: string; ext: string } {
  const cleanMime = rawMime?.split(';')[0]?.trim().toLowerCase() || '';
  const hint = extHint?.trim().toLowerCase() || '';

  if (cleanMime.includes('mp4') || cleanMime.includes('m4a') || hint === 'm4a' || hint === 'mp4') {
    return { mimeType: 'audio/mp4', ext: 'm4a' };
  }
  if (cleanMime.includes('opus') || hint === 'opus') {
    return { mimeType: 'audio/opus', ext: 'opus' };
  }
  if (cleanMime.includes('mpeg') || hint === 'mp3') {
    return { mimeType: 'audio/mpeg', ext: 'mp3' };
  }
  return { mimeType: 'audio/webm', ext: 'webm' };
}

export function setPoTokenOnUrl(rawUrl: string, poToken: string | null): string {
  if (!poToken) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.set('pot', poToken);
    return parsed.toString();
  } catch {
    const stripped = rawUrl.replace(/([?&])pot=[^&]*&?/g, '$1').replace(/[?&]$/, '');
    return `${stripped}${stripped.includes('?') ? '&' : '?'}pot=${encodeURIComponent(poToken)}`;
  }
}

export function appendPoTokenIfMissing(rawUrl: string, poToken: string | null): string {
  if (!poToken) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const existing = parsed.searchParams.get('pot');
    if (!existing) {
      parsed.searchParams.set('pot', poToken);
    }
    return parsed.toString();
  } catch {
    return rawUrl.includes('pot=')
      ? rawUrl
      : `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}pot=${encodeURIComponent(poToken)}`;
  }
}

export function isPlayableHttpAudioUrl(rawUrl?: string | null): rawUrl is string {
  return Boolean(
    rawUrl &&
      rawUrl.startsWith('http') &&
      !rawUrl.includes('.m3u8') &&
      !rawUrl.includes('/manifest/hls')
  );
}

export function getInvalidAudioStreamUrlReason(rawUrl?: string | null): string | null {
  if (!isPlayableHttpAudioUrl(rawUrl)) return 'non_playable_url';
  if (rawUrl.includes('sabr=1')) return 'sabr=1';
  if (rawUrl.includes('enhanced_except_')) return 'enhanced_except_';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.searchParams.get('sabr') === '1') return 'sabr=1';
    const nParam = parsed.searchParams.get('n');
    if (nParam && nParam.includes('enhanced_except_')) return 'enhanced_except_';
  } catch {
    return 'malformed_url';
  }
  return null;
}

export function rawFormatLooksSabr(format: {
  url?: string;
  signature_cipher?: string;
  cipher?: string;
}): boolean {
  const combined = `${format.url || ''}|${format.signature_cipher || ''}|${format.cipher || ''}`;
  return (
    combined.includes('sabr=1') || combined.includes('sabr%3D1') || combined.includes('sabr%3d1')
  );
}

export function extractRawFormatNParam(format: {
  url?: string;
  signature_cipher?: string;
  cipher?: string;
}): string | null {
  try {
    if (format.url) {
      const n = new URL(format.url).searchParams.get('n');
      if (n) return n;
    }
    const cipherRaw = format.signature_cipher || format.cipher;
    if (cipherRaw) {
      const embeddedUrl = new URLSearchParams(cipherRaw).get('url');
      if (embeddedUrl) {
        const n = new URL(embeddedUrl).searchParams.get('n');
        if (n) return n;
      }
    }
  } catch {
    // Ignore malformed raw URL here; validation rejects it below
  }
  return null;
}

/**
 * Pure format filtering & ranking logic shared by Innertube direct format scan and offline tests:
 * - Excludes SABR formats and video-only formats.
 * - When `preferMp4` is true (iOS/Safari), strictly restricts to MP4 (no Opus) and ranks
 *   AAC-LC `itag 140` / `141` ahead of HE-AAC `itag 139` (`mp4a.40.5`), even for `quality='low'`.
 */
export function rankAudioFormats<T extends AudioFormatLike>(
  rawFormats: T[],
  quality: YtStreamQuality = 'high',
  preferMp4 = false
): RankedAudioFormatsResult<T> {
  const allFormats = rawFormats.filter((f): f is T =>
    Boolean(f && f.has_audio && (f.url || f.signature_cipher || f.cipher))
  );
  if (allFormats.length === 0) {
    return { candidates: [], sawSabr: false };
  }

  let sawSabr = false;
  const audioOnly = allFormats.filter((f) => !f.has_video);
  const nonSabrAudio = (audioOnly.length > 0 ? audioOnly : allFormats).filter((f) => {
    if (rawFormatLooksSabr(f)) {
      sawSabr = true;
      return false;
    }
    return true;
  });
  if (nonSabrAudio.length === 0) {
    return { candidates: [], sawSabr: true, emptyReason: 'sabr=1' };
  }

  const compatibleAudio = preferMp4
    ? nonSabrAudio.filter((f) => {
        const mime = (f.mime_type || '').toLowerCase();
        return mime.includes('mp4') && !mime.includes('opus');
      })
    : nonSabrAudio;
  if (compatibleAudio.length === 0) {
    return {
      candidates: [],
      sawSabr,
      emptyReason: preferMp4 ? 'no_mp4_audio_format' : undefined,
    };
  }

  const nonOtf = compatibleAudio.filter((f) => !f.is_type_otf);
  const pool = [...(nonOtf.length > 0 ? nonOtf : compatibleAudio)];
  // For iOS/Safari (preferMp4), strictly prioritize standard AAC-LC 44.1kHz (itag 140 / 141) over HE-AAC 139
  const preferredItags = preferMp4
    ? [140, 141, 139]
    : quality === 'low'
      ? [249, 250, 139, 140, 251]
      : [140, 251, 250, 249];

  pool.sort((a, b) => {
    const aOrig = a.is_dubbed ? 1 : 0;
    const bOrig = b.is_dubbed ? 1 : 0;
    if (aOrig !== bOrig) return aOrig - bOrig;

    if (preferMp4) {
      const aHeAac =
        a.itag === 139 || (a.mime_type || '').toLowerCase().includes('mp4a.40.5') ? 1 : 0;
      const bHeAac =
        b.itag === 139 || (b.mime_type || '').toLowerCase().includes('mp4a.40.5') ? 1 : 0;
      if (aHeAac !== bHeAac) return aHeAac - bHeAac;
    }

    const aPref = preferredItags.indexOf(a.itag);
    const bPref = preferredItags.indexOf(b.itag);
    if (aPref !== -1 || bPref !== -1) {
      if (aPref === -1) return 1;
      if (bPref === -1) return -1;
      if (aPref !== bPref) return aPref - bPref;
    }
    const aDirect = a.url && !a.signature_cipher && !a.cipher ? 0 : 1;
    const bDirect = b.url && !b.signature_cipher && !b.cipher ? 0 : 1;
    if (aDirect !== bDirect) return aDirect - bDirect;
    return quality === 'low'
      ? (a.bitrate || 0) - (b.bitrate || 0)
      : (b.bitrate || 0) - (a.bitrate || 0);
  });

  return { candidates: pool, sawSabr };
}

export async function decipherFormatUrl(
  format: ReturnType<Awaited<ReturnType<Innertube['getBasicInfo']>>['chooseFormat']>,
  player: Innertube['session']['player'],
  options?: DecipherFormatOptions
): Promise<{ url: string; reason?: string; nStatus: NDecipherStatus }> {
  const forceDecipher = Boolean(options?.forceDecipher);
  const logTag = `${options?.videoId || 'unknown'}${options?.client ? ` (${options.client})` : ''}`;

  if (!player) {
    if (forceDecipher) {
      console.warn(
        `[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: missing player instance`
      );
      return { url: '', reason: 'missing_player', nStatus: 'unchanged' };
    }
    const invalid = getInvalidAudioStreamUrlReason(format.url);
    return !invalid && format.url
      ? { url: format.url, nStatus: 'unchanged' }
      : { url: '', reason: invalid || 'missing_url', nStatus: 'unchanged' };
  }

  const nBefore = extractRawFormatNParam(format);

  try {
    const deciphered = await format.decipher(player);
    let nAfter: string | null = null;
    try {
      nAfter = new URL(deciphered).searchParams.get('n');
    } catch {
      console.warn(
        `[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: malformed_url after decipher`
      );
      return { url: '', reason: 'malformed_url', nStatus: 'unchanged' };
    }

    if (nBefore) {
      if (!nAfter) {
        console.warn(
          `[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: missing_n_param (nBefore=${nBefore}, nAfter=null)`
        );
        return { url: '', reason: 'missing_n_param', nStatus: 'unchanged' };
      }
      if (nAfter.startsWith('enhanced_except_') || nAfter.includes('enhanced_except_')) {
        console.warn(
          `[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: enhanced_except_ (nBefore=${nBefore}, nAfter=${nAfter})`
        );
        return { url: '', reason: 'enhanced_except_', nStatus: 'unchanged' };
      }
      if (nAfter === nBefore) {
        console.warn(
          `[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: nBefore === nAfter (${nBefore})`
        );
        return { url: '', reason: 'unchanged_n_param', nStatus: 'unchanged' };
      }
    }

    const invalid = getInvalidAudioStreamUrlReason(deciphered);
    if (invalid) {
      if (invalid === 'enhanced_except_') {
        console.warn(
          `[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: enhanced_except_ in URL`
        );
      }
      return { url: '', reason: invalid, nStatus: 'unchanged' };
    }

    const nStatus: NDecipherStatus =
      nBefore && nAfter && nAfter !== nBefore ? 'deciphered' : 'unchanged';
    return { url: deciphered, nStatus };
  } catch (err) {
    const errMsg = extractErrorMessage(err);
    console.warn(`[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: ${errMsg}`);
    return { url: '', reason: errMsg, nStatus: 'unchanged' };
  }
}

export async function pickAndDecipherAudioFormat(
  info: Awaited<ReturnType<Innertube['getBasicInfo']>>,
  player: Innertube['session']['player'],
  quality: YtStreamQuality,
  options?: DecipherFormatOptions
): Promise<PickAudioFormatResult> {
  type AudioFormat = ReturnType<Awaited<ReturnType<Innertube['getBasicInfo']>>['chooseFormat']>;
  const targetQuality = quality === 'low' ? 'bestefficiency' : 'best';
  const tried = new Set<AudioFormat>();
  let sawEnhancedExcept = false;
  let sawBadNParam = false;
  let sawSabr = false;
  let lastError: string | undefined;

  const tryFormat = async (
    candidate: AudioFormat | null | undefined
  ): Promise<{ format: AudioFormat; url: string; nStatus: NDecipherStatus } | null> => {
    if (!candidate || tried.has(candidate)) return null;
    tried.add(candidate);
    if (!candidate.url && !candidate.signature_cipher && !candidate.cipher) {
      return null;
    }
    if (candidate.has_video && candidate.mime_type?.toLowerCase().startsWith('video/')) {
      return null;
    }
    if (options?.preferMp4) {
      const candidateMime = (candidate.mime_type || '').toLowerCase();
      if (!candidateMime.includes('mp4') || candidateMime.includes('opus')) {
        return null;
      }
    }
    if (rawFormatLooksSabr(candidate)) {
      sawSabr = true;
      return null;
    }
    const res = await decipherFormatUrl(candidate, player, options);
    if (res.url) {
      return { format: candidate, url: res.url, nStatus: res.nStatus };
    }
    if (res.reason === 'sabr=1') {
      sawSabr = true;
    } else if (res.reason === 'enhanced_except_') {
      sawEnhancedExcept = true;
      sawBadNParam = true;
      lastError = 'enhanced_except_';
    } else if (
      res.reason === 'missing_n_param' ||
      res.reason === 'unchanged_n_param' ||
      res.reason === 'missing_player'
    ) {
      sawBadNParam = true;
      lastError = res.reason;
    } else if (res.reason) {
      lastError = res.reason;
    }
    return null;
  };

  // 1. Prefer widely compatible non-SABR audio containers (strictly mp4 only when preferMp4 is set for iOS/Safari)
  const preferredContainers = options?.preferMp4
    ? (['mp4'] as const)
    : (['mp4', 'webm', 'any'] as const);
  for (const preferredFmt of preferredContainers) {
    try {
      const candidate = info.chooseFormat({
        type: 'audio',
        quality: options?.preferMp4 ? 'best' : targetQuality,
        format: preferredFmt,
      });
      if (candidate?.is_type_otf) continue;
      if (
        options?.preferMp4 &&
        (candidate?.itag === 139 ||
          (candidate?.mime_type || '').toLowerCase().includes('mp4a.40.5'))
      ) {
        continue;
      }
      const hit = await tryFormat(candidate);
      if (hit) return { hit, sawEnhancedExcept, sawBadNParam, sawSabr };
      if (sawBadNParam) {
        return { hit: null, sawEnhancedExcept, sawBadNParam, sawSabr, lastError };
      }
    } catch {
      // Try next container
    }
  }

  // 2. Direct scan fallback over adaptive_formats + formats
  const rawFormats = [
    ...(info.streaming_data?.adaptive_formats || []),
    ...(info.streaming_data?.formats || []),
  ] as AudioFormat[];

  const ranked = rankAudioFormats(rawFormats, quality, Boolean(options?.preferMp4));
  sawSabr = sawSabr || ranked.sawSabr;
  if (ranked.candidates.length === 0) {
    return {
      hit: null,
      sawEnhancedExcept,
      sawBadNParam,
      sawSabr,
      lastError: ranked.emptyReason ?? lastError,
    };
  }

  for (const candidate of ranked.candidates.slice(0, 6)) {
    const hit = await tryFormat(candidate);
    if (hit) return { hit, sawEnhancedExcept, sawBadNParam, sawSabr };
    if (sawBadNParam) {
      return { hit: null, sawEnhancedExcept, sawBadNParam, sawSabr, lastError };
    }
  }

  return { hit: null, sawEnhancedExcept, sawBadNParam, sawSabr, lastError };
}

export function buildYtUpstreamRequestHeaders(
  streamHeaders?: Record<string, string> | null,
  rangeHeader?: string | null
): Record<string, string> {
  const result: Record<string, string> = {
    'User-Agent': DEFAULT_USER_AGENT,
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'identity',
  };
  if (streamHeaders) {
    for (const [k, v] of Object.entries(streamHeaders)) {
      if (typeof v !== 'string') continue;
      const cleanVal = v.replace(/[\r\n]+/g, ' ').trim();
      if (!cleanVal) continue;
      const lower = k.trim().toLowerCase();
      if (lower === 'user-agent') result['User-Agent'] = cleanVal;
      else if (lower === 'accept') result['Accept'] = cleanVal;
      else if (lower === 'accept-language') result['Accept-Language'] = cleanVal;
      else if (lower === 'origin') result['Origin'] = cleanVal;
      else if (lower === 'referer') result['Referer'] = cleanVal;
      else if (lower === 'accept-encoding') result['Accept-Encoding'] = 'identity';
    }
  }
  const cleanRange = rangeHeader?.replace(/[\r\n]+/g, ' ').trim();
  if (cleanRange) {
    result['Range'] = cleanRange;
  }
  return result;
}

export function buildAuthStreamHeaders(client: Types.InnerTubeClient): Record<string, string> {
  if (client === 'TV') {
    return buildYtUpstreamRequestHeaders({
      'User-Agent': TV_USER_AGENT,
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept-Encoding': 'identity',
      Origin: 'https://www.youtube.com',
      Referer: 'https://www.youtube.com/tv',
    });
  }
  return buildYtUpstreamRequestHeaders({
    'User-Agent': DEFAULT_USER_AGENT,
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'identity',
    Origin: 'https://www.youtube.com',
    Referer: 'https://www.youtube.com/',
  });
}

export function sanitizeYtDlpHeaders(
  rawHeaders?: Record<string, unknown> | string | null
): Record<string, string> {
  const defaults: Record<string, string> = {
    'User-Agent': DEFAULT_USER_AGENT,
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
  };
  if (!rawHeaders) {
    return defaults;
  }
  let parsed: Record<string, unknown> | null = null;
  if (typeof rawHeaders === 'string') {
    const trimmed = rawHeaders.trim();
    if (!trimmed || trimmed === 'NA' || trimmed === 'null' || !trimmed.startsWith('{')) {
      return defaults;
    }
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>;
      }
    } catch {
      return defaults;
    }
  } else if (typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
    parsed = rawHeaders;
  }
  if (!parsed) {
    return defaults;
  }

  const allowed = new Set(['user-agent', 'accept', 'accept-language', 'origin', 'referer']);
  const merged: Record<string, string> = { ...defaults };
  for (const [k, v] of Object.entries(parsed)) {
    const lower = k.trim().toLowerCase();
    if (!allowed.has(lower) || typeof v !== 'string') continue;
    const cleanVal = v.replace(/[\r\n]+/g, ' ').trim();
    if (!cleanVal || cleanVal.length > 512) continue;
    if (lower === 'user-agent') merged['User-Agent'] = cleanVal;
    else if (lower === 'accept') merged['Accept'] = cleanVal;
    else if (lower === 'accept-language') merged['Accept-Language'] = cleanVal;
    else if (lower === 'origin') merged['Origin'] = cleanVal;
    else if (lower === 'referer') merged['Referer'] = cleanVal;
  }
  return merged;
}

export function clampYtUpstreamRangeHeader(clientRange: string | null | undefined): string | null {
  const trimmed = clientRange?.replace(/[\r\n]+/g, ' ').trim();
  if (!trimmed) return null;

  const openMatch = trimmed.match(/^bytes\s*=\s*(\d+)\s*-\s*$/i);
  if (openMatch) {
    const start = Number.parseInt(openMatch[1], 10);
    if (!Number.isSafeInteger(start) || start < 0) return trimmed;
    const end =
      start === 0
        ? INITIAL_UPSTREAM_RANGE_BYTES - 1
        : start + MAX_UPSTREAM_RANGE_BYTES - 1;
    return `bytes=${start}-${end}`;
  }

  const closedMatch = trimmed.match(/^bytes\s*=\s*(\d+)\s*-\s*(\d+)\s*$/i);
  if (closedMatch) {
    const start = Number.parseInt(closedMatch[1], 10);
    const end = Number.parseInt(closedMatch[2], 10);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
      return trimmed;
    }
    if (end - start + 1 > MAX_UPSTREAM_RANGE_BYTES) {
      return `bytes=${start}-${start + MAX_UPSTREAM_RANGE_BYTES - 1}`;
    }
    return `bytes=${start}-${end}`;
  }

  return trimmed;
}

export function parseTotalBytesFromContentRange(header: string | null): number | null {
  if (!header) return null;
  const match = header.match(/\/(\d+)$/);
  if (!match?.[1]) return null;
  const total = Number.parseInt(match[1], 10);
  return Number.isFinite(total) && total > 0 ? total : null;
}
