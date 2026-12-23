// ECHOLITH - SoundCloud Track, User, Playlist & Release Normalization Helpers
import { generateSyntheticWaveform } from '../waveformUtils';
import {
  MAX_TRACK_DURATION_MS,
  type RawSoundCloudPlaylist,
  type RawSoundCloudTrack,
  type RawSoundCloudUser,
  type SoundCloudNormalizedTrack,
  type SoundCloudPlaylistSummary,
  type SoundCloudReleaseCard,
  type SoundCloudSnipEntry,
  type SoundCloudUserSummary,
} from './types';
import { cleanText, hashSeed, isValidSoundCloudTrackId } from './state';
import { cacheTrackMetaFromRaw, isSoundCloudGoPlusSnipOrInvalid } from './streamResolver';

const SC_GENERIC_ARTIST_RE =
  /^(?:soundcloud\s*artist|youtube\s*(?:audio|artist|music)?|unknown(?:\s*artist)?|various\s*artists?|audius\s*creator|release)$/i;

const SC_OFFICIAL_SUFFIXES = [
  'official',
  'music',
  'records',
  'beats',
  'sound',
  'sounds',
  'archive',
  'tv',
  'vevo',
];

export function formatCompactCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '0';
  if (count >= 1_000_000) {
    const val = (count / 1_000_000).toFixed(count >= 10_000_000 ? 0 : 1);
    return `${val.replace(/\.0$/, '')}M`;
  }
  if (count >= 1_000) {
    const val = (count / 1_000).toFixed(count >= 100_000 ? 0 : 1);
    return `${val.replace(/\.0$/, '')}K`;
  }
  return String(Math.round(count));
}

export function normalizeScArtistCompare(raw: string): string {
  return (raw || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s*-\s*topic$/i, '')
    .replace(/\s*vevo$/i, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeScArtistSlug(raw: string): string {
  return normalizeScArtistCompare(raw).replace(/\s+/g, '');
}

function extractPermalinkSlug(permalinkOrUrl?: string | null): string {
  if (!permalinkOrUrl || typeof permalinkOrUrl !== 'string') return '';
  const trimmed = permalinkOrUrl.trim();
  if (!trimmed) return '';
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = new URL(trimmed);
      const firstSeg = u.pathname.split('/').filter(Boolean)[0] || '';
      return normalizeScArtistSlug(decodeURIComponent(firstSeg));
    }
  } catch {
    // fallback to plain text slug normalization
  }
  return normalizeScArtistSlug(trimmed);
}

/**
 * Strict SoundCloud artist name matcher (normalizes yo -> e, punctuation, and case).
 * Prevents blindly accepting candidates[0] when searching SoundCloud users by artist name.
 */
export function isStrictSoundCloudArtistNameMatch(
  requestedName: string,
  candidateName?: string | null,
  candidatePermalink?: string | null
): boolean {
  const cleanReq = cleanText(requestedName);
  if (!cleanReq || SC_GENERIC_ARTIST_RE.test(cleanReq)) return false;

  const reqNorm = normalizeScArtistCompare(cleanReq);
  const reqSlug = normalizeScArtistSlug(cleanReq);
  if (!reqNorm || !reqSlug) return false;

  const candNorm = normalizeScArtistCompare(candidateName || '');
  const candSlug = normalizeScArtistSlug(candidateName || '');
  const permSlug = extractPermalinkSlug(candidatePermalink);

  if (candNorm && reqNorm === candNorm) return true;
  if (reqSlug.length >= 2 && candSlug && reqSlug === candSlug) return true;
  if (reqSlug.length >= 3 && permSlug && reqSlug === permSlug) return true;

  if (candNorm) {
    for (const suffix of SC_OFFICIAL_SUFFIXES) {
      if (candNorm === `${reqNorm} ${suffix}`) return true;
      if (reqSlug.length >= 3 && candSlug === `${reqSlug}${suffix}`) return true;
    }
  }
  if (reqSlug.length >= 3 && permSlug) {
    for (const suffix of SC_OFFICIAL_SUFFIXES) {
      if (permSlug === `${reqSlug}${suffix}`) return true;
    }
  }

  return false;
}

export function upgradeSoundCloudArtworkUrl(rawUrl?: string | null): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) {
    return undefined;
  }
  if (/default_avatar/i.test(trimmed)) return undefined;
  return trimmed
    .replace(/^http:\/\//i, 'https://')
    .replace(/-large\./gi, '-t500x500.')
    .replace(/-(?:small|mini|tiny|badge|t120x120|t200x200|t300x300)\./gi, '-t500x500.');
}

/**
 * Cleanly remove redundant leading "Artist - " prefix from SoundCloud track titles
 * without damaging remixes, features, or collaborations.
 */
export function cleanSoundCloudTitle(rawTitle: string, artist: string): string {
  const title = cleanText(rawTitle);
  const cleanArtist = cleanText(artist);
  if (!title || !cleanArtist) return title;

  const sepMatch = title.match(/^(.{1,80}?)\s+[-\u2013\u2014|:]\s+(.{2,200})$/);
  if (!sepMatch) return title;

  const [, left, right] = sepMatch;
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9а-яёіїєґ]+/gi, '')
      .trim();
  const leftNorm = norm(left);
  const artistNorm = norm(cleanArtist);

  if (leftNorm && artistNorm && (leftNorm === artistNorm || artistNorm.includes(leftNorm))) {
    return cleanText(right) || title;
  }
  return title;
}

export function classifySoundCloudSetKind(
  raw: Pick<RawSoundCloudPlaylist, 'is_album' | 'set_type'> | null | undefined
): 'album' | 'playlist' {
  if (!raw) return 'playlist';
  if (raw.is_album === true) return 'album';
  const setType = typeof raw.set_type === 'string' ? raw.set_type.trim().toLowerCase() : '';
  if (setType === 'album' || setType === 'ep' || setType === 'single' || setType === 'compilation') {
    return 'album';
  }
  return 'playlist';
}

export function extractScYear(raw: {
  release_date?: string | null;
  display_date?: string | null;
  created_at?: string | null;
}): string | undefined {
  const src = raw.release_date || raw.display_date || raw.created_at || '';
  const m = String(src).match(/\b(19\d{2}|20\d{2})\b/);
  return m?.[1];
}

export function normalizeSoundCloudTrack(
  raw: RawSoundCloudTrack,
  options?: { allowCatalogFallback?: boolean }
): SoundCloudNormalizedTrack | null {
  const isBlockedForDirect = isSoundCloudGoPlusSnipOrInvalid(raw);
  if (isBlockedForDirect && !options?.allowCatalogFallback) return null;

  const idStr = raw?.id !== undefined && raw?.id !== null ? String(raw.id).trim() : '';
  if (!isValidSoundCloudTrackId(idStr)) return null;

  const rawTitle = cleanText(raw.title);
  if (!rawTitle) return null;

  const publisherArtist = cleanText(raw.publisher_metadata?.artist);
  const username = cleanText(raw.user?.username);
  if (isBlockedForDirect && !publisherArtist && !username) return null;
  let artist = publisherArtist || username || 'SoundCloud Artist';
  let title = cleanSoundCloudTitle(rawTitle, artist);
  let overriddenFromSplit = false;

  // If no publisher artist and title has "Artist - Track", split cleanly when uploader looks like a repost/label channel
  if (!publisherArtist && title === rawTitle) {
    const dashMatch = rawTitle.match(/^(.{2,60}?)\s+[-\u2013\u2014]\s+(.{2,140})$/);
    if (dashMatch) {
      const left = cleanText(dashMatch[1]);
      const right = cleanText(dashMatch[2]);
      if (left && right && !/^(?:prod\.?|feat\.?|ft\.?)/i.test(right)) {
        artist = left;
        title = right;
        overriddenFromSplit = true;
      }
    }
  }

  const rawUserId =
    raw.user?.id !== undefined && raw.user?.id !== null ? String(raw.user.id).trim() : '';
  const validUserId = /^\d{3,16}$/.test(rawUserId) ? rawUserId : '';
  const rawUserPermalink =
    typeof raw.user?.permalink_url === 'string' && raw.user.permalink_url.startsWith('https://')
      ? raw.user.permalink_url
      : undefined;
  const uploaderMatchesArtist =
    Boolean(validUserId) &&
    (!overriddenFromSplit
      ? !publisherArtist ||
        !username ||
        isStrictSoundCloudArtistNameMatch(
          publisherArtist,
          username,
          raw.user?.permalink || rawUserPermalink
        )
      : isStrictSoundCloudArtistNameMatch(
          artist,
          username,
          raw.user?.permalink || rawUserPermalink
        ));
  const artistId = uploaderMatchesArtist ? `sc-user-${validUserId}` : undefined;
  const artistUrl = uploaderMatchesArtist ? rawUserPermalink : undefined;
  const playbackCount =
    typeof raw.playback_count === 'number' && Number.isFinite(raw.playback_count) && raw.playback_count > 0
      ? Math.round(raw.playback_count)
      : undefined;

  // Always prefer full_duration over truncated 30s Go+ preview duration
  const fullDurMs = Number(raw.full_duration ?? 0);
  const rawDurMs = Number(raw.duration ?? 0);
  const durationMs =
    Number.isFinite(fullDurMs) && fullDurMs > 0
      ? fullDurMs
      : Number.isFinite(rawDurMs) && rawDurMs > 0
      ? rawDurMs
      : 0;
  if (isBlockedForDirect) {
    if (durationMs > MAX_TRACK_DURATION_MS) return null;
    if (durationMs > 0 && durationMs < 10_000) return null;
  }
  const duration = durationMs > 0 ? Math.max(1, Math.round(durationMs / 1000)) : 0;

  const primaryArt =
    upgradeSoundCloudArtworkUrl(raw.artwork_url) ||
    upgradeSoundCloudArtworkUrl(raw.user?.avatar_url);
  const largeFallback =
    typeof raw.artwork_url === 'string' && raw.artwork_url.startsWith('http')
      ? raw.artwork_url.replace(/^http:\/\//i, 'https://')
      : undefined;
  const coverFallbacks =
    largeFallback && largeFallback !== primaryArt ? [largeFallback] : undefined;

  const genre = cleanText(raw.genre) || 'SoundCloud';
  const album = cleanText(raw.publisher_metadata?.album_title) || 'SoundCloud';
  const externalUrl =
    typeof raw.permalink_url === 'string' && raw.permalink_url.startsWith('https://')
      ? raw.permalink_url
      : undefined;

  // Go+ SNIP / BLOCK / unstreamable track on an artist or album page:
  // Emit a catalog-resolvable track routed through /api/music/resolve-track (never plays 30s snip).
  if (isBlockedForDirect) {
    const resolveParams = new URLSearchParams({
      title: title.slice(0, 140),
      artist: artist.slice(0, 140),
    });
    if (duration > 0) {
      resolveParams.set('duration', String(duration));
    }
    if (album && album !== 'SoundCloud') {
      resolveParams.set('album', album.slice(0, 120));
    }
    const catalogId = `sc-cat-${idStr}`;
    return {
      id: catalogId,
      scTrackId: idStr,
      title,
      artist,
      ...(artistId ? { artistId } : {}),
      ...(artistUrl ? { artistUrl } : {}),
      album,
      genre,
      bpm: 0,
      duration,
      mood: { x: 0.15, y: 0.1 },
      tags: ['soundcloud', 'catalog'],
      coverSeed: hashSeed(catalogId),
      ...(primaryArt ? { coverUrl: primaryArt } : {}),
      ...(coverFallbacks ? { coverFallbacks } : {}),
      waveform: generateSyntheticWaveform(catalogId, 100),
      streamUrl: `/api/music/resolve-track?${resolveParams.toString()}`,
      source: 'soundcloud',
      catalogMeta: true,
      bitrate: 'Catalog Auto',
      sampleRate: '48.0 kHz',
      ...(externalUrl ? { externalUrl } : {}),
      ...(playbackCount ? { playbackCount } : {}),
    };
  }

  cacheTrackMetaFromRaw(raw);

  return {
    id: `sc-${idStr}`,
    scTrackId: idStr,
    title,
    artist,
    ...(artistId ? { artistId } : {}),
    ...(artistUrl ? { artistUrl } : {}),
    album,
    genre,
    bpm: 0,
    duration,
    mood: { x: 0.15, y: 0.1 },
    tags: ['soundcloud', 'stream'],
    coverSeed: hashSeed(`sc-${idStr}`),
    ...(primaryArt ? { coverUrl: primaryArt } : {}),
    ...(coverFallbacks ? { coverFallbacks } : {}),
    waveform: generateSyntheticWaveform(`sc-${idStr}`, 100),
    streamUrl: `/api/music/stream?provider=soundcloud&id=${idStr}`,
    source: 'soundcloud',
    bitrate: '128-256 kbps SC',
    sampleRate: '44.1 kHz',
    ...(externalUrl ? { externalUrl } : {}),
    ...(playbackCount ? { playbackCount } : {}),
  };
}

export function toSnipEntry(raw: RawSoundCloudTrack): SoundCloudSnipEntry | null {
  const idStr = raw?.id !== undefined && raw?.id !== null ? String(raw.id).trim() : '';
  const rawTitle = cleanText(raw?.title);
  if (!rawTitle) return null;
  const artist =
    cleanText(raw.publisher_metadata?.artist) ||
    cleanText(raw.user?.username) ||
    'SoundCloud Artist';
  const title = cleanSoundCloudTitle(rawTitle, artist);
  const rawFullMs = Number(raw.full_duration || 0);
  const rawDurMs = Number(raw.duration || 0);
  // On Go+ SNIP tracks, `duration` is often the 30s preview while `full_duration` holds the real length
  const effectiveMs = rawFullMs > 0 ? rawFullMs : rawDurMs > 35_000 ? rawDurMs : 0;
  const durationSec = effectiveMs > 0 ? Math.max(1, Math.round(effectiveMs / 1000)) : 0;
  const coverUrl =
    upgradeSoundCloudArtworkUrl(raw.artwork_url) ||
    upgradeSoundCloudArtworkUrl(raw.user?.avatar_url);
  return {
    scTrackId: idStr,
    title,
    artist,
    durationSec,
    ...(coverUrl ? { coverUrl } : {}),
    ...(typeof raw.permalink_url === 'string' && raw.permalink_url.startsWith('https://')
      ? { externalUrl: raw.permalink_url }
      : {}),
    isSnip: true,
  };
}

/**
 * Pure helper hydrating SoundCloud playlist track arrays where items after #5 may be ID-only stubs.
 */
export function hydrateSoundCloudPlaylistTracks(
  rawItems: RawSoundCloudTrack[],
  hydratedById: Map<string, RawSoundCloudTrack>,
  options?: { allowCatalogFallback?: boolean }
): { tracks: SoundCloudNormalizedTrack[]; snipTracks: SoundCloudSnipEntry[] } {
  const tracks: SoundCloudNormalizedTrack[] = [];
  const snipTracks: SoundCloudSnipEntry[] = [];
  const seenTrackIds = new Set<string>();
  const allowCatalogFallback = Boolean(options?.allowCatalogFallback);

  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const idStr = item.id !== undefined && item.id !== null ? String(item.id).trim() : '';
    const hasFullMedia =
      Boolean(item.title) &&
      Array.isArray(item.media?.transcodings) &&
      item.media.transcodings.length > 0;
    const fullRaw = hasFullMedia ? item : idStr ? hydratedById.get(idStr) || item : item;
    if (!fullRaw) continue;

    const normalized = normalizeSoundCloudTrack(fullRaw, { allowCatalogFallback });
    if (normalized) {
      if (!seenTrackIds.has(normalized.id)) {
        seenTrackIds.add(normalized.id);
        tracks.push(normalized);
      }
    } else {
      const snip = toSnipEntry(fullRaw);
      if (snip && (!snip.scTrackId || !seenTrackIds.has(`snip-${snip.scTrackId}`))) {
        if (snip.scTrackId) seenTrackIds.add(`snip-${snip.scTrackId}`);
        snipTracks.push(snip);
      }
    }
  }

  return { tracks, snipTracks };
}

export function normalizeSoundCloudUserSummary(
  raw: RawSoundCloudUser
): SoundCloudUserSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const uid = raw.id !== undefined && raw.id !== null ? String(raw.id).trim() : '';
  if (!/^\d{3,16}$/.test(uid)) return null;
  const name = cleanText(raw.username) || cleanText(raw.full_name);
  if (!name) return null;

  const followersCount =
    typeof raw.followers_count === 'number' && Number.isFinite(raw.followers_count)
      ? Math.max(0, Math.round(raw.followers_count))
      : 0;
  const trackCount =
    typeof raw.track_count === 'number' && Number.isFinite(raw.track_count)
      ? Math.max(0, Math.round(raw.track_count))
      : 0;
  const verified = Boolean(raw.verified || raw.badges?.verified);
  const avatarUrl = upgradeSoundCloudArtworkUrl(raw.avatar_url);
  const rawBanner = raw.visuals?.visuals?.[0]?.visual_url;
  const bannerUrl =
    typeof rawBanner === 'string' && rawBanner.startsWith('http')
      ? rawBanner.replace(/^http:\/\//i, 'https://')
      : undefined;
  const permalinkUrl =
    typeof raw.permalink_url === 'string' && raw.permalink_url.startsWith('https://')
      ? raw.permalink_url
      : undefined;

  const subscribers =
    followersCount > 0
      ? `${formatCompactCount(followersCount)} followers`
      : trackCount > 0
      ? `${trackCount} tracks`
      : undefined;

  return {
    id: `sc-user-${uid}`,
    scUserId: uid,
    name,
    ...(avatarUrl ? { avatarUrl } : {}),
    ...(bannerUrl ? { bannerUrl } : {}),
    ...(subscribers ? { subscribers } : {}),
    followersCount,
    trackCount,
    verified,
    ...(permalinkUrl ? { permalinkUrl } : {}),
    source: 'soundcloud',
  };
}

export function normalizeSoundCloudPlaylistSummary(
  raw: RawSoundCloudPlaylist
): SoundCloudPlaylistSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const pid = raw.id !== undefined && raw.id !== null ? String(raw.id).trim() : '';
  if (!/^\d{3,16}$/.test(pid)) return null;
  const title = cleanText(raw.title);
  if (!title) return null;

  const trackCount =
    typeof raw.track_count === 'number' && Number.isFinite(raw.track_count)
      ? Math.max(0, Math.round(raw.track_count))
      : Array.isArray(raw.tracks)
      ? raw.tracks.length
      : 0;
  if (trackCount <= 0) return null;

  const author = cleanText(raw.user?.username) || cleanText(raw.user?.full_name) || 'SoundCloud';
  const rawAuthorId =
    raw.user?.id !== undefined && raw.user?.id !== null ? String(raw.user.id).trim() : '';
  const authorId = /^\d{3,16}$/.test(rawAuthorId) ? `sc-user-${rawAuthorId}` : undefined;
  const authorUrl =
    typeof raw.user?.permalink_url === 'string' && raw.user.permalink_url.startsWith('https://')
      ? raw.user.permalink_url
      : undefined;
  const firstTrackArt = Array.isArray(raw.tracks)
    ? raw.tracks.find((t) => typeof t?.artwork_url === 'string' && t.artwork_url)?.artwork_url
    : undefined;
  const coverUrl =
    upgradeSoundCloudArtworkUrl(raw.artwork_url) ||
    upgradeSoundCloudArtworkUrl(firstTrackArt) ||
    upgradeSoundCloudArtworkUrl(raw.user?.avatar_url);
  const permalinkUrl =
    typeof raw.permalink_url === 'string' && raw.permalink_url.startsWith('https://')
      ? raw.permalink_url
      : undefined;
  const year = extractScYear(raw);
  const isAlbum = classifySoundCloudSetKind(raw) === 'album';
  const setType = cleanText(raw.set_type) || undefined;

  return {
    id: `sc-pl-${pid}`,
    scPlaylistId: pid,
    title,
    author,
    ...(authorId ? { authorId } : {}),
    ...(authorUrl ? { authorUrl } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    itemCount: `${trackCount} tracks`,
    trackCount,
    ...(year ? { year } : {}),
    isAlbum,
    ...(setType ? { setType } : {}),
    ...(permalinkUrl ? { permalinkUrl } : {}),
    source: 'soundcloud',
  };
}

export function toSoundCloudReleaseCard(raw: RawSoundCloudPlaylist): SoundCloudReleaseCard | null {
  const summary = normalizeSoundCloudPlaylistSummary(raw);
  if (!summary) return null;
  const kindLabel = summary.isAlbum
    ? summary.setType && summary.setType.toLowerCase() === 'ep'
      ? 'EP'
      : 'Album'
    : 'Playlist';
  const subtitleParts = [kindLabel, summary.year, `${summary.trackCount} tracks`].filter(Boolean);
  return {
    id: summary.id,
    title: summary.title,
    ...(summary.year ? { year: summary.year } : {}),
    ...(summary.coverUrl ? { coverUrl: summary.coverUrl } : {}),
    subtitle: subtitleParts.join(' · '),
    source: 'soundcloud',
    ...(summary.permalinkUrl ? { permalinkUrl: summary.permalinkUrl } : {}),
    trackCount: summary.trackCount,
  };
}
