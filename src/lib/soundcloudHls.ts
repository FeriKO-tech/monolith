// ECHOLITH - Pure RFC 8216 HLS (.m3u8) Parser, Apple HLS Rewriter & Audio Container Sniffer for SoundCloud
import crypto from 'node:crypto';

export interface HlsByteRange {
  length: number;
  offset: number;
}

export interface HlsMediaSegment {
  url: string;
  byteRange?: HlsByteRange;
  durationSec?: number;
}

export interface HlsMasterVariant {
  url: string;
  bandwidth: number;
  codecs?: string;
}

export type ParsedHlsPlaylist =
  | {
      kind: 'master';
      variants: HlsMasterVariant[];
    }
  | {
      kind: 'media';
      initSegment: HlsMediaSegment | null;
      segments: HlsMediaSegment[];
    };

export type DetectedAudioContainer = 'fmp4' | 'mpegts' | 'adts' | 'mp3' | 'ogg' | 'unknown';

export const SC_HLS_DOWNLOAD_CONCURRENCY = 12;

export type ScFfmpegOutputFormat = 'mp4' | 'mp3' | 'ogg';

/**
 * Only MPEG-TS and raw ADTS streams require ffmpeg `-c copy -bsf:a aac_adtstoasc` remuxing.
 * fMP4 (`ftyp` / `#EXT-X-MAP`), MP3, and OGG are served with ZERO ffmpeg CPU overhead.
 */
export function shouldRunFfmpegRemuxForSoundCloudHls(
  container: DetectedAudioContainer
): boolean {
  return container === 'mpegts' || container === 'adts';
}

export interface BufferHttpRangeResult {
  status: 200 | 206 | 416;
  body: Uint8Array | null;
  start: number;
  end: number;
  totalSize: number;
  contentRange?: string;
}

/**
 * RFC 7233 single-range byte slicing directly over an in-memory Buffer
 * so the first request responds immediately before background disk persistence completes.
 */
export function sliceBufferForHttpRange(
  buf: Uint8Array,
  rangeHeader: string | null | undefined
): BufferHttpRangeResult {
  const totalSize = buf.byteLength;
  if (!rangeHeader || !rangeHeader.trim()) {
    return {
      status: 200,
      body: buf,
      start: 0,
      end: Math.max(0, totalSize - 1),
      totalSize,
    };
  }

  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match || totalSize <= 0) {
    return {
      status: 416,
      body: null,
      start: 0,
      end: 0,
      totalSize,
      contentRange: `bytes */${totalSize}`,
    };
  }

  const [, rawStart, rawEnd] = match;
  let start = 0;
  let end = totalSize - 1;

  if (!rawStart && !rawEnd) {
    return {
      status: 416,
      body: null,
      start: 0,
      end: 0,
      totalSize,
      contentRange: `bytes */${totalSize}`,
    };
  }

  if (!rawStart && rawEnd) {
    const suffixLen = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
      return {
        status: 416,
        body: null,
        start: 0,
        end: 0,
        totalSize,
        contentRange: `bytes */${totalSize}`,
      };
    }
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : totalSize - 1;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start >= totalSize ||
      end < start
    ) {
      return {
        status: 416,
        body: null,
        start: 0,
        end: 0,
        totalSize,
        contentRange: `bytes */${totalSize}`,
      };
    }
    end = Math.min(end, totalSize - 1);
  }

  // Use subarray() for zero-copy slicing; caller lets Buffer be GC'd after response completes
  const sliced = buf.subarray(start, end + 1);
  return {
    status: 206,
    body: sliced,
    start,
    end,
    totalSize,
    contentRange: `bytes ${start}-${end}/${totalSize}`,
  };
}

/**
 * Build temp output filename with the real audio extension at the end (e.g. `12345.abc.tmp.m4a`)
 * so ffmpeg never fails with "Unable to find a suitable output format for ...tmp".
 */
export function buildScTempOutputFilename(
  scTrackId: string,
  nonce: string,
  ext: 'm4a' | 'mp3' | 'ogg'
): string {
  return `${scTrackId}.${nonce}.tmp.${ext}`;
}

/**
 * Build strictly zero-CPU stream-copy ffmpeg arguments (`-c copy`, NEVER re-encodes audio)
 * with explicit `-f <format>` flag (`-f mp4`, `-f mp3`, `-f ogg`).
 */
export function buildScFfmpegRemuxArgs(
  inputPath: string,
  outputPath: string,
  container: DetectedAudioContainer,
  format: ScFfmpegOutputFormat = 'mp4'
): string[] {
  const args = ['-y', '-nostdin', '-loglevel', 'error', '-i', inputPath, '-c', 'copy'];
  if (format === 'mp4' && (container === 'mpegts' || container === 'adts')) {
    args.push('-bsf:a', 'aac_adtstoasc');
  }
  args.push('-vn');
  if (format === 'mp4') {
    args.push('-movflags', '+faststart', '-f', 'mp4', outputPath);
  } else if (format === 'mp3') {
    args.push('-f', 'mp3', outputPath);
  } else {
    args.push('-f', 'ogg', outputPath);
  }
  return args;
}

export type HlsUrlValidator = (candidateUrl: string) => string | null;

function defaultHttpsValidator(candidateUrl: string): string | null {
  try {
    const parsed = new URL(candidateUrl);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Parse RFC 8216 attribute list like:
 *   URI="init.mp4",BYTERANGE="720@0"
 *   BANDWIDTH=160000,CODECS="mp4a.40.2"
 */
export function parseHlsAttributeList(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const str = (raw || '').trim();
  let i = 0;

  while (i < str.length) {
    while (i < str.length && (str[i] === ',' || str[i] === ' ' || str[i] === '\t')) {
      i++;
    }
    if (i >= str.length) break;

    const eqIdx = str.indexOf('=', i);
    if (eqIdx === -1) break;
    const key = str.slice(i, eqIdx).trim().toUpperCase();
    i = eqIdx + 1;

    let value = '';
    if (str[i] === '"') {
      i++;
      const start = i;
      while (i < str.length && str[i] !== '"') {
        i++;
      }
      value = str.slice(start, i);
      if (str[i] === '"') i++;
    } else {
      const start = i;
      while (i < str.length && str[i] !== ',') {
        i++;
      }
      value = str.slice(start, i).trim();
    }

    if (key) {
      attrs[key] = value;
    }
  }

  return attrs;
}

/**
 * Parse an HLS BYTERANGE specification (`<length>[@<offset>]`).
 * If `@<offset>` is omitted, continues immediately at `prevEndOffset`.
 */
export function parseHlsByteRange(
  rawSpec: string | undefined,
  prevEndOffset = 0
): HlsByteRange | null {
  if (!rawSpec) return null;
  const cleaned = rawSpec.trim().replace(/^"|"$/g, '');
  const match = cleaned.match(/^(\d+)(?:@(\d+))?$/);
  if (!match) return null;

  const length = Number.parseInt(match[1], 10);
  const offset = match[2] !== undefined ? Number.parseInt(match[2], 10) : prevEndOffset;
  if (!Number.isFinite(length) || length <= 0 || !Number.isFinite(offset) || offset < 0) {
    return null;
  }
  return { length, offset };
}

export function formatHlsByteRangeHeader(range: HlsByteRange): string {
  const end = range.offset + range.length - 1;
  return `bytes=${range.offset}-${end}`;
}

function resolveValidatedHlsUrl(
  rawLine: string,
  playlistUrl: string,
  validateUrl: HlsUrlValidator
): string | null {
  try {
    const resolved = new URL(rawLine.trim(), playlistUrl).toString();
    return validateUrl(resolved);
  } catch {
    return null;
  }
}

/**
 * Full RFC 8216 parser supporting:
 * - Master playlists (`#EXT-X-STREAM-INF`) with bandwidth/codec preference sorting
 * - Media playlists with `#EXT-X-MAP:URI="..."` (and optional `BYTERANGE`)
 * - Media segments (`#EXTINF`) with optional `#EXT-X-BYTERANGE` and relative URL resolution
 */
export function parseHlsPlaylist(
  m3u8Text: string,
  playlistUrl: string,
  validateUrl: HlsUrlValidator = defaultHttpsValidator
): ParsedHlsPlaylist {
  const lines = (m3u8Text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF:'));

  if (isMaster) {
    const variants: HlsMasterVariant[] = [];
    let pendingAttrs: Record<string, string> | null = null;

    for (const line of lines) {
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        pendingAttrs = parseHlsAttributeList(line.slice('#EXT-X-STREAM-INF:'.length));
        continue;
      }
      if (line.startsWith('#')) continue;

      if (pendingAttrs) {
        const url = resolveValidatedHlsUrl(line, playlistUrl, validateUrl);
        if (url) {
          const bw = Number.parseInt(
            pendingAttrs['AVERAGE-BANDWIDTH'] || pendingAttrs['BANDWIDTH'] || '0',
            10
          );
          variants.push({
            url,
            bandwidth: Number.isFinite(bw) && bw > 0 ? bw : 0,
            ...(pendingAttrs['CODECS'] ? { codecs: pendingAttrs['CODECS'] } : {}),
          });
        }
        pendingAttrs = null;
      }
    }

    // Prefer audio-friendly MP4A / highest bandwidth variant first
    variants.sort((a, b) => {
      const aMp4a = (a.codecs || '').toLowerCase().includes('mp4a') ? 1 : 0;
      const bMp4a = (b.codecs || '').toLowerCase().includes('mp4a') ? 1 : 0;
      if (bMp4a !== aMp4a) return bMp4a - aMp4a;
      return b.bandwidth - a.bandwidth;
    });

    return { kind: 'master', variants };
  }

  let initSegment: HlsMediaSegment | null = null;
  const segments: HlsMediaSegment[] = [];
  let pendingByteRange: HlsByteRange | null = null;
  let pendingDuration: number | undefined;
  let lastByteEnd = 0;

  for (const line of lines) {
    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseHlsAttributeList(line.slice('#EXT-X-MAP:'.length));
      if (attrs['URI']) {
        const mapUrl = resolveValidatedHlsUrl(attrs['URI'], playlistUrl, validateUrl);
        if (mapUrl) {
          const mapRange = parseHlsByteRange(attrs['BYTERANGE'], 0);
          initSegment = {
            url: mapUrl,
            ...(mapRange ? { byteRange: mapRange } : {}),
          };
        }
      }
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      const durPart = line.slice('#EXTINF:'.length).split(',')[0]?.trim();
      const parsedDur = durPart ? Number.parseFloat(durPart) : NaN;
      pendingDuration = Number.isFinite(parsedDur) && parsedDur > 0 ? parsedDur : undefined;
      continue;
    }

    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const spec = line.slice('#EXT-X-BYTERANGE:'.length).trim();
      pendingByteRange = parseHlsByteRange(spec, lastByteEnd);
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    const segUrl = resolveValidatedHlsUrl(line, playlistUrl, validateUrl);
    if (segUrl) {
      segments.push({
        url: segUrl,
        ...(pendingByteRange ? { byteRange: pendingByteRange } : {}),
        ...(pendingDuration !== undefined ? { durationSec: pendingDuration } : {}),
      });
      lastByteEnd = pendingByteRange
        ? pendingByteRange.offset + pendingByteRange.length
        : 0;
    }
    pendingByteRange = null;
    pendingDuration = undefined;
  }

  return {
    kind: 'media',
    initSegment,
    segments,
  };
}

/**
 * Sniff container format from leading stream bytes to pick the exact zero-CPU `-c copy` remux mode.
 */
export function detectAudioStreamContainer(
  headBytes: Uint8Array,
  hasInitMap = false
): DetectedAudioContainer {
  if (!headBytes || headBytes.byteLength < 4) {
    return hasInitMap ? 'fmp4' : 'unknown';
  }

  const b0 = headBytes[0];
  const b1 = headBytes[1];
  const b2 = headBytes[2];
  const b3 = headBytes[3];

  // ISO-BMFF / fMP4: box type at bytes 4..7 is 'ftyp', 'styp', 'moov', or 'moof'
  if (headBytes.byteLength >= 8) {
    const boxType = String.fromCharCode(
      headBytes[4],
      headBytes[5],
      headBytes[6],
      headBytes[7]
    );
    if (boxType === 'ftyp' || boxType === 'styp' || boxType === 'moov' || boxType === 'moof') {
      return 'fmp4';
    }
  }

  if (hasInitMap) {
    return 'fmp4';
  }

  // Ogg container ('OggS')
  if (b0 === 0x4f && b1 === 0x67 && b2 === 0x67 && b3 === 0x53) {
    return 'ogg';
  }

  // MPEG-TS sync byte 0x47 (verified at offset 188 if enough bytes exist)
  if (b0 === 0x47 && (headBytes.byteLength < 189 || headBytes[188] === 0x47)) {
    return 'mpegts';
  }

  // Raw ADTS AAC frame header (0xFF 0xF1 or 0xFF 0xF9: sync 12 bits + layer == 00)
  if (b0 === 0xff && (b1 & 0xf6) === 0xf0) {
    return 'adts';
  }

  // ID3 tag or MPEG audio Layer I/II/III frame sync (layer bits != 00)
  if (
    (b0 === 0x49 && b1 === 0x44 && b2 === 0x33) ||
    (b0 === 0xff && (b1 & 0xe0) === 0xe0 && (b1 & 0x06) !== 0x00)
  ) {
    return 'mp3';
  }

  return 'unknown';
}

const SC_HLS_ALLOWED_SUFFIXES = ['sndcdn.com', 'soundcloud.com', 'soundcloud.cloud'] as const;

export function isAllowedSoundCloudHlsHost(hostname: string): boolean {
  const clean = (hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!clean) return false;
  for (const domain of SC_HLS_ALLOWED_SUFFIXES) {
    if (clean === domain || clean.endsWith(`.${domain}`)) {
      return true;
    }
  }
  return false;
}

/**
 * Strict anti-SSRF validator for SoundCloud HLS manifests and segments.
 * Permits ONLY https:// URLs on *.sndcdn.com, *.soundcloud.com, or *.soundcloud.cloud
 * with no credentials and no non-standard port.
 */
export function isAllowedSoundCloudHlsUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL((rawUrl || '').trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== '443') return null;
    if (!isAllowedSoundCloudHlsHost(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

const globalScHlsSecretState = globalThis as typeof globalThis & {
  __monolithScHlsTokenSecret?: string;
  __monolithScHlsMissingSecretLogged?: boolean;
};

/**
 * Resolve the dedicated HMAC signing secret for SoundCloud HLS proxy tokens.
 * Reads ONLY `SC_HLS_TOKEN_SECRET` (never falls back to `MONOLITH_ADMIN_TOKEN`).
 * When unset, logs an explicit error in production and falls back to an ephemeral
 * per-process random 256-bit secret so local runs and tests keep working safely.
 */
export function resolveSoundCloudHlsSigningSecret(
  env: NodeJS.ProcessEnv = process.env
): string {
  const configured = (env.SC_HLS_TOKEN_SECRET || '').trim();
  if (configured) {
    return configured;
  }

  if (env.NODE_ENV === 'production' && !globalScHlsSecretState.__monolithScHlsMissingSecretLogged) {
    globalScHlsSecretState.__monolithScHlsMissingSecretLogged = true;
    console.error(
      '[SC-HLS SECURITY] SC_HLS_TOKEN_SECRET is not set in production. ' +
        'Falling back to an ephemeral per-process secret (tokens will invalidate on restart). ' +
        'Configure a dedicated SC_HLS_TOKEN_SECRET; MONOLITH_ADMIN_TOKEN is never used.'
    );
  }

  if (!globalScHlsSecretState.__monolithScHlsTokenSecret) {
    globalScHlsSecretState.__monolithScHlsTokenSecret = crypto.randomBytes(32).toString('hex');
  }
  return globalScHlsSecretState.__monolithScHlsTokenSecret;
}

export function resetSoundCloudHlsSigningSecretForTests(): void {
  delete globalScHlsSecretState.__monolithScHlsTokenSecret;
  delete globalScHlsSecretState.__monolithScHlsMissingSecretLogged;
}

export function signSoundCloudHlsProxyToken(
  targetUrl: string,
  expUnixSec: number,
  secret: string,
  contentTypeTag: 'mp4' | 'mp3' = 'mp4'
): string {
  const payload = `${expUnixSec}|${contentTypeTag}|${targetUrl}`;
  return crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url')
    .slice(0, 24);
}

export function verifySoundCloudHlsProxyToken(
  targetUrl: string,
  expUnixSec: number,
  providedSig: string,
  secret: string,
  contentTypeTag: 'mp4' | 'mp3' = 'mp4',
  nowUnixSec: number = Math.floor(Date.now() / 1000)
): boolean {
  if (!Number.isSafeInteger(expUnixSec) || expUnixSec <= nowUnixSec) {
    return false;
  }
  if (!providedSig || !secret) return false;
  const expected = signSoundCloudHlsProxyToken(targetUrl, expUnixSec, secret, contentTypeTag);
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export interface RewriteSoundCloudHlsOptions {
  buildSegmentProxyUrl: (segment: HlsMediaSegment, isInit: boolean) => string;
  validateUrl?: (candidateUrl: string) => URL | null;
}

/**
 * Rewrites a parsed SoundCloud HLS media playlist into an Apple-compliant VOD `.m3u8`
 * whose `#EXT-X-MAP` and media segment URIs point to our signed/allowlisted proxy,
 * strictly dropping any non-SoundCloud URI and preserving `#EXT-X-BYTERANGE` + `#EXTINF`.
 */
export function rewriteSoundCloudHlsPlaylist(
  media: { initSegment: HlsMediaSegment | null; segments: HlsMediaSegment[] },
  options: RewriteSoundCloudHlsOptions
): string | null {
  const validate = options.validateUrl ?? isAllowedSoundCloudHlsUrl;
  const validSegments: HlsMediaSegment[] = [];
  for (const seg of media.segments || []) {
    if (!seg?.url || !validate(seg.url)) continue;
    validSegments.push(seg);
  }
  if (validSegments.length === 0) return null;

  let validInit: HlsMediaSegment | null = null;
  if (media.initSegment?.url) {
    if (!validate(media.initSegment.url)) {
      return null;
    }
    validInit = media.initSegment;
  }

  let maxDurationSec = 1;
  let hasByteRange = Boolean(validInit?.byteRange);
  for (const seg of validSegments) {
    if (typeof seg.durationSec === 'number' && Number.isFinite(seg.durationSec) && seg.durationSec > maxDurationSec) {
      maxDurationSec = seg.durationSec;
    }
    if (seg.byteRange) {
      hasByteRange = true;
    }
  }

  const version = validInit ? 7 : hasByteRange ? 4 : 3;
  const lines: string[] = [
    '#EXTM3U',
    `#EXT-X-VERSION:${version}`,
    '#EXT-X-PLAYLIST-TYPE:VOD',
    `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(maxDurationSec))}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
  ];

  if (validInit) {
    lines.push('#EXT-X-INDEPENDENT-SEGMENTS');
    const initProxyUri = options.buildSegmentProxyUrl(validInit, true);
    const mapRangeAttr = validInit.byteRange
      ? `,BYTERANGE="${validInit.byteRange.length}@${validInit.byteRange.offset}"`
      : '';
    lines.push(`#EXT-X-MAP:URI="${initProxyUri}"${mapRangeAttr}`);
  }

  for (const seg of validSegments) {
    const dur =
      typeof seg.durationSec === 'number' && Number.isFinite(seg.durationSec) && seg.durationSec > 0
        ? seg.durationSec
        : 10;
    lines.push(`#EXTINF:${dur.toFixed(6)},`);
    if (seg.byteRange) {
      lines.push(`#EXT-X-BYTERANGE:${seg.byteRange.length}@${seg.byteRange.offset}`);
    }
    lines.push(options.buildSegmentProxyUrl(seg, false));
  }

  lines.push('#EXT-X-ENDLIST');
  return `${lines.join('\n')}\n`;
}
