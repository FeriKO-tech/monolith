// ECHOLITH - Pure Innertube Node Parsers & Track Normalization
import { cleanArtistName, extractCleanVideoId } from '../../yt-recommend';
import { generateSyntheticWaveform } from '../../waveformUtils';
import { upgradeSafeBaseCoverUrl } from '../../coverArt';
import { asRecord } from '../../typeGuards';
import {
  extractInnertubeArtistInfo,
  sanitizeRealArtistName,
} from './artistExtractor';
import {
  asYtNode,
  getRecordProp,
  type ArtistSummary,
  type NormalizedTrackItem,
  type PlaylistSummary,
  type YtArtistNodeLike,
  type YtMusicNodeLike,
} from './types';

const DURATION_TOKEN_RE = /(?:^|[^:\d])(\d{1,2}:[0-5]\d(?::[0-5]\d)?)(?!\d)/;

export function extractText(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'object') {
    const obj = val as { text?: unknown; toString?: () => string };
    if (typeof obj.text === 'string') return obj.text.trim();
    if (typeof obj.toString === 'function') {
      const s = obj.toString().trim();
      if (s && s !== '[object Object]' && s !== 'undefined') return s;
    }
  }
  return '';
}

export function extractThumbnails(rawNode: unknown): string[] {
  const node = asYtNode(rawNode);
  const candidates: { url: string; width: number }[] = [];
  const pushList = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const entry of arr) {
      const rec = asRecord(entry);
      if (rec && typeof rec.url === 'string') {
        const url = rec.url.trim();
        if (url.startsWith('http')) {
          candidates.push({
            url,
            width: Number(rec.width) || 0,
          });
        }
      }
    }
  };

  pushList(node?.thumbnails);
  pushList(getRecordProp(node?.thumbnail, 'contents'));
  pushList(node?.thumbnail);
  pushList(node?.foreground_thumbnail);

  candidates.sort((a, b) => b.width - a.width);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of candidates) {
    if (!seen.has(c.url)) {
      seen.add(c.url);
      out.push(c.url);
    }
  }
  return out;
}

export function extractBrowseId(rawNode: unknown): string | undefined {
  const node = asYtNode(rawNode);
  const direct = typeof node?.id === 'string' ? node.id.trim() : '';
  const ep =
    typeof node?.endpoint?.payload?.browseId === 'string'
      ? node.endpoint.payload.browseId.trim()
      : '';
  return ep || direct || undefined;
}

export function parseDurationTextToSeconds(raw: unknown): number {
  if (!raw) return 0;
  if (typeof raw === 'object' && raw !== null && Array.isArray((raw as { runs?: unknown[] }).runs)) {
    const runs = (raw as { runs: unknown[] }).runs;
    for (let i = runs.length - 1; i >= 0; i--) {
      const parsed = parseDurationTextToSeconds(runs[i]);
      if (parsed > 0) return parsed;
    }
  }
  const text = extractText(raw);
  if (!text) return 0;
  const match = text.match(DURATION_TOKEN_RE);
  if (!match?.[1]) return 0;
  const parts = match[1]
    .split(':')
    .map((p) => Number.parseInt(p, 10))
    .filter((n) => Number.isFinite(n) && n >= 0);
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

export function parseDurationSeconds(rawItem: unknown): number {
  const item = asYtNode(rawItem);
  if (!item) return 0;

  // 1. Explicit numeric seconds fields
  const secCandidates = [
    getRecordProp(item.duration, 'seconds'),
    item.durationSeconds,
    item.duration_sec,
    item.duration_seconds,
    item.lengthSeconds,
    item.length_seconds,
    getRecordProp(item.length, 'seconds'),
    item.seconds,
  ];
  for (const rawSec of secCandidates) {
    const sec = Number(rawSec);
    if (Number.isFinite(sec) && sec > 0) return Math.round(sec);
  }

  // 2. Explicit numeric millisecond fields
  const msCandidates = [
    item.duration_ms,
    item.durationMs,
    item.trackTimeMillis,
    item.lengthMs,
    item.approxDurationMs,
  ];
  for (const rawMs of msCandidates) {
    const ms = Number(rawMs);
    if (Number.isFinite(ms) && ms > 0) return Math.round(ms / 1000);
  }

  // 3. Direct duration/subtitle/overlay text fields
  const textCandidates = [
    getRecordProp(item.duration, 'text'),
    item.duration,
    item.lengthText,
    item.length_text,
    getRecordProp(item.length, 'text'),
    item.length,
    item.timestamp,
    item.overlay?.content?.time_status,
    item.overlay?.content?.text,
    item.overlay?.text,
    item.overlay,
    item.thumbnail_overlay?.time_status,
    item.thumbnail_overlay?.content?.text,
    item.thumbnail_overlay?.text,
    item.thumbnail_overlay,
    item.subtitle,
    item.second_subtitle,
  ];
  for (const cand of textCandidates) {
    const parsed = parseDurationTextToSeconds(cand);
    if (parsed > 0) return parsed;
  }

  // 4. Thumbnail overlays (e.g. ThumbnailOverlayTimeStatus, snake_case and camelCase)
  const overlayLists = [item?.thumbnail_overlays, item?.thumbnailOverlays];
  for (const overlays of overlayLists) {
    if (!Array.isArray(overlays)) continue;
    for (const ov of overlays) {
      const parsed =
        parseDurationTextToSeconds(ov?.text) ||
        parseDurationTextToSeconds(ov?.content?.text) ||
        parseDurationTextToSeconds(ov?.thumbnailOverlayTimeStatusRenderer?.text) ||
        parseDurationTextToSeconds(ov?.time_status) ||
        parseDurationTextToSeconds(ov);
      if (parsed > 0) return parsed;
    }
  }

  // 5. YouTube Music album/playlist rows often place track length in fixed_columns[0].title
  if (Array.isArray(item?.fixed_columns)) {
    for (const col of item.fixed_columns) {
      const parsed =
        parseDurationTextToSeconds(col?.title) ||
        parseDurationTextToSeconds(col?.text) ||
        parseDurationTextToSeconds(col);
      if (parsed > 0) return parsed;
    }
  }

  // 6. Fallback scan across flex_columns from right to left (where YTMusic puts duration metadata)
  if (Array.isArray(item?.flex_columns)) {
    for (let i = item.flex_columns.length - 1; i >= 0; i--) {
      const col = item.flex_columns[i];
      const parsed =
        parseDurationTextToSeconds(col?.title) ||
        parseDurationTextToSeconds(col?.text) ||
        parseDurationTextToSeconds(col);
      if (parsed > 0) return parsed;
    }
  }

  return 0;
}

export function computeSeed(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash) || 1;
}

export function normalizePlaylistId(raw?: string | null): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  // YTMusic playlist browseIds are prefixed with 'VL' (e.g., VLPL... -> PL...)
  if (trimmed.startsWith('VL') && trimmed.length > 10) {
    return trimmed.slice(2);
  }
  return trimmed;
}

function extractArtistRefs(item: YtMusicNodeLike): Array<{ name: string; id?: string }> {
  const rawArtistNodes: YtArtistNodeLike[] =
    Array.isArray(item.artists) && item.artists.length > 0
      ? item.artists
      : Array.isArray(item.authors) && item.authors.length > 0
      ? item.authors
      : [];

  const artistRefs: Array<{ name: string; id?: string }> = [];
  for (const node of rawArtistNodes) {
    const cleanName = cleanArtistName(extractText(node?.name ?? node));
    if (!cleanName) continue;
    const rawChanId =
      (typeof node?.channel_id === 'string' && node.channel_id.trim()) ||
      (typeof node?.endpoint?.payload?.browseId === 'string' &&
        node.endpoint.payload.browseId.trim()) ||
      (typeof node?.id === 'string' && node.id.trim()) ||
      '';
    const validChanId = /^(?:UC|FE)[A-Za-z0-9_-]{6,60}$/.test(rawChanId)
      ? rawChanId
      : undefined;
    artistRefs.push({ name: cleanName, ...(validChanId ? { id: validChanId } : {}) });
  }
  return artistRefs;
}

export function buildTrackFromYtItem(
  rawItem: unknown,
  fallbackArtist?: string,
  fallbackAlbum?: string,
  fallbackCover?: string
): NormalizedTrackItem | null {
  const item = asYtNode(rawItem);
  if (!item) return null;

  const firstFlexTitle = item.flex_columns?.[0]?.title;
  const firstFlexRuns = getRecordProp(firstFlexTitle, 'runs');
  const firstFlexRunVideoId = Array.isArray(firstFlexRuns)
    ? getRecordProp(
        getRecordProp(getRecordProp(firstFlexRuns[0], 'endpoint'), 'payload'),
        'videoId'
      )
    : undefined;

  const rawId =
    item.id ||
    item.video_id ||
    item.endpoint?.payload?.videoId ||
    item.overlay?.content?.endpoint?.payload?.videoId ||
    firstFlexRunVideoId;
  const videoId = extractCleanVideoId(typeof rawId === 'string' ? rawId : null);
  if (!videoId) return null;

  const rawTitle =
    extractText(item.title) ||
    extractText(item.name) ||
    extractText(item.flex_columns?.[0]?.title) ||
    'Unknown Track';

  const existingRefs = extractArtistRefs(item);
  const extractedArtist = extractInnertubeArtistInfo(
    item,
    rawTitle,
    fallbackArtist,
    'YouTube Music'
  );
  const artistRefs = existingRefs.length > 0 ? existingRefs : extractedArtist.artistRefs;
  const artist =
    existingRefs.length > 0
      ? existingRefs.map((r) => r.name).join(', ')
      : extractedArtist.artist;
  const title = extractedArtist.title || rawTitle;
  const primaryArtistId = artistRefs.find((r) => r.id)?.id;

  const albumName = extractText(item?.album?.name) || fallbackAlbum || '';
  const duration = parseDurationSeconds(item);
  const thumbs = extractThumbnails(item);
  const rawPrimaryCover =
    thumbs[0] || fallbackCover || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const primaryCover =
    upgradeSafeBaseCoverUrl(rawPrimaryCover, 'lg') ||
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const fallbacks = [
    rawPrimaryCover !== primaryCover ? rawPrimaryCover : '',
    ...thumbs.slice(1).map((u) => upgradeSafeBaseCoverUrl(u, 'lg')),
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
  ].filter((u, i, arr) => Boolean(u) && u !== primaryCover && arr.indexOf(u) === i);

  return {
    id: `yt-${videoId}`,
    title,
    artist,
    ...(primaryArtistId ? { artistId: primaryArtistId } : {}),
    ...(artistRefs.length > 0 ? { artistRefs } : {}),
    album: albumName,
    genre: 'YouTube Music',
    bpm: 0,
    duration,
    mood: { x: 0.1, y: 0 },
    tags: ['youtube', 'stream'],
    coverSeed: computeSeed(videoId),
    coverUrl: primaryCover,
    coverFallbacks: fallbacks.length > 0 ? fallbacks : undefined,
    waveform: generateSyntheticWaveform(videoId, 100),
    streamUrl: `/api/music/stream?provider=youtube&id=${videoId}`,
    source: 'youtube',
    bitrate: '256 kbps',
    sampleRate: '48.0 kHz',
  };
}

/**
 * Pure helper converting a YT Music album row that is missing a `videoId`
 * (e.g. regional restriction or unavailable art-track entry) into a catalog-resolvable
 * track routed through `/api/music/resolve-track` instead of silently dropping it.
 */
export function buildCatalogFallbackTrackFromYtAlbumItem(
  rawItem: unknown,
  fallbackArtist?: string,
  fallbackAlbum?: string,
  fallbackCover?: string
): NormalizedTrackItem | null {
  const item = asYtNode(rawItem);
  if (!item) return null;

  const rawTitle =
    extractText(item.title) ||
    extractText(item.name) ||
    extractText(item.flex_columns?.[0]?.title) ||
    '';
  const title = rawTitle.trim();
  if (!title || /^unknown track$/i.test(title)) return null;

  const existingRefs = extractArtistRefs(item);
  const extractedArtist = extractInnertubeArtistInfo(item, title, fallbackArtist, '');
  const artistRefs = existingRefs.length > 0 ? existingRefs : extractedArtist.artistRefs;
  const artist =
    existingRefs.length > 0
      ? existingRefs.map((r) => r.name).join(', ')
      : sanitizeRealArtistName(extractedArtist.artist);
  if (!artist) return null;
  const resolvedTitle = extractedArtist.title || title;

  const primaryArtistId = artistRefs.find((r) => r.id)?.id;
  const albumName = extractText(item?.album?.name) || fallbackAlbum || '';
  const duration = parseDurationSeconds(item);
  const thumbs = extractThumbnails(item);
  const rawPrimaryCover = thumbs[0] || fallbackCover;
  const primaryCover = rawPrimaryCover
    ? upgradeSafeBaseCoverUrl(rawPrimaryCover, 'lg')
    : undefined;

  const seedKey = `${artist.toLowerCase()}::${resolvedTitle.toLowerCase()}::${albumName.toLowerCase()}`;
  const catalogId = `yt-cat-${computeSeed(seedKey).toString(36)}`;

  const resolveParams = new URLSearchParams({
    title: resolvedTitle.slice(0, 140),
    artist: artist.slice(0, 140),
  });
  if (duration > 0) resolveParams.set('duration', String(duration));
  if (albumName) resolveParams.set('album', albumName.slice(0, 120));

  return {
    id: catalogId,
    title: resolvedTitle,
    artist,
    ...(primaryArtistId ? { artistId: primaryArtistId } : {}),
    ...(artistRefs.length > 0 ? { artistRefs } : {}),
    album: albumName,
    genre: 'YouTube Music',
    bpm: 0,
    duration,
    mood: { x: 0.1, y: 0 },
    tags: ['youtube', 'catalog'],
    coverSeed: computeSeed(catalogId),
    ...(primaryCover ? { coverUrl: primaryCover } : {}),
    waveform: generateSyntheticWaveform(catalogId, 100),
    streamUrl: `/api/music/resolve-track?${resolveParams.toString()}`,
    source: 'youtube',
    catalogMeta: true,
    bitrate: 'Catalog Auto',
    sampleRate: '48.0 kHz',
  };
}

export function extractRawChannelName(rawItem: unknown): string {
  const item = asYtNode(rawItem);
  if (!item) return '';
  if (Array.isArray(item.artists) && item.artists.length > 0) {
    const names = item.artists.map((a) => extractText(a?.name ?? a)).filter(Boolean);
    if (names.length > 0) return names.join(', ');
  }
  if (Array.isArray(item.authors) && item.authors.length > 0) {
    const names = item.authors.map((a) => extractText(a?.name ?? a)).filter(Boolean);
    if (names.length > 0) return names.join(', ');
  }
  const direct =
    extractText(getRecordProp(item.author, 'name')) ||
    extractText(item.author) ||
    extractText(item.channel?.name);
  if (direct) return direct;
  const extracted = extractInnertubeArtistInfo(item, '', '', '');
  return extracted.artist;
}

export function collectArtistsAndPlaylistsFromItem(
  rawItem: unknown,
  kind: 'artist' | 'playlist',
  artists: ArtistSummary[],
  playlists: PlaylistSummary[],
  seenArtists: Set<string>,
  seenPlaylists: Set<string>
): void {
  const item = asYtNode(rawItem);
  if (!item) return;

  if (kind === 'artist') {
    if (artists.length >= 8) return;
    const browseId = extractBrowseId(item);
    const name = cleanArtistName(extractText(item.name || item.title));
    if (!browseId || !name || seenArtists.has(browseId)) return;
    seenArtists.add(browseId);
    const thumbs = extractThumbnails(item);
    artists.push({
      id: browseId,
      name,
      subscribers: item.subscribers || extractText(item.subtitle) || undefined,
      avatarUrl: thumbs[0] ? upgradeSafeBaseCoverUrl(thumbs[0], 'lg') : undefined,
    });
    return;
  }

  if (playlists.length >= 8) return;
  const rawId = extractBrowseId(item);
  const listId = normalizePlaylistId(rawId);
  const title = extractText(item.title || item.name);
  if (!listId || !title || seenPlaylists.has(listId)) return;
  seenPlaylists.add(listId);
  const thumbs = extractThumbnails(item);
  const author =
    extractText(getRecordProp(item.author, 'name')) ||
    (Array.isArray(item.authors) ? extractText(item.authors[0]?.name) : '');
  playlists.push({
    id: listId,
    title,
    author: author || undefined,
    itemCount: item.item_count || item.song_count || undefined,
    coverUrl: thumbs[0] ? upgradeSafeBaseCoverUrl(thumbs[0], 'lg') : undefined,
  });
}

export function collectMusicItemsFromSearchPayload(
  rawRes: unknown,
  bucket: 'songs' | 'videos'
): YtMusicNodeLike[] {
  const res = asYtNode(rawRes);
  if (!res) return [];
  const collected: YtMusicNodeLike[] = [];
  const bucketNode = bucket === 'songs' ? res.songs : asRecord(res.videos);
  const direct = getRecordProp(bucketNode, 'contents');
  if (Array.isArray(direct) && direct.length > 0) {
    for (const d of direct) {
      const node = asYtNode(d);
      if (node) collected.push(node);
    }
  }

  const sections = [
    ...(Array.isArray(res.contents) ? res.contents : []),
    ...(Array.isArray(res.results) ? res.results : []),
  ];
  for (const section of sections) {
    if (!section || typeof section !== 'object') continue;
    const items = Array.isArray(section.contents) ? section.contents : [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const itemType = String(item.item_type || '').toLowerCase();
      if (bucket === 'songs') {
        if (
          itemType === 'artist' ||
          itemType === 'playlist' ||
          itemType.includes('album') ||
          itemType === 'video'
        ) {
          continue;
        }
      } else if (itemType === 'artist' || itemType === 'playlist' || itemType.includes('album')) {
        continue;
      }
      collected.push(item);
    }
  }
  return collected;
}
