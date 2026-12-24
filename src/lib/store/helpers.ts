// ECHOLITH - Pure Store Helpers (Track Normalization, Queue Resolution, Error Formatting, Duration Guards)
import { upgradeSafeBaseCoverUrl } from '../coverArt';
import type { StreamSourceType } from '../audioEngine';
import type { PersistedPlaybackSession } from '../storage';
import type { HandoffTrackSnapshot } from '../cloudSync';
import type { ShelfTrackItem } from '../tasteEngine';
import type { JamTrackItem } from '../jamEngine';
import {
  getCachedDuration,
  getTrackMetaFromMap,
  resolveVerifiedTrackBpm,
} from '../bpmDetector';
import { normalizePrimaryArtistKey } from '../trackFilterUtils';
import { t, type Locale } from '../i18n/core';
import type { SupporterTier } from '../supportTypes';
import type {
  ArtistNavTarget,
  MoodTag,
  SessionSkipEntry,
  TrackItem,
} from './types';

export const PENDING_JAM_SESSION_KEY = 'monolith_pending_jam_room_id';
export const PENDING_COLLAB_SESSION_KEY = 'monolith_pending_collab_id';

export function hasSupporterPerks(tier?: SupporterTier | null): boolean {
  return tier === 'supporter' || tier === 'founder';
}

export function buildArtistNavTargetForTrack(
  track:
    | {
        artist?: string;
        artistId?: string;
        artistUrl?: string;
        source?: string;
      }
    | null
    | undefined,
  clickedName: string
): ArtistNavTarget {
  const cleanClicked = (clickedName || '').trim();
  if (!track) return { name: cleanClicked };
  const primaryArtist = (track.artist || '').trim();
  const sameAsPrimary =
    Boolean(cleanClicked) &&
    cleanClicked.toLowerCase() === primaryArtist.toLowerCase();
  if (sameAsPrimary && (track.artistId || track.artistUrl || track.source === 'soundcloud')) {
    return {
      id: track.artistId || undefined,
      name: cleanClicked || primaryArtist,
      source: track.source === 'soundcloud' ? 'soundcloud' : 'auto',
      artistUrl: track.artistUrl || undefined,
    };
  }
  return { name: cleanClicked || primaryArtist, source: 'auto' };
}

export function inferStreamSourceType(track: TrackItem, isOffline: boolean): StreamSourceType {
  if (isOffline) return 'OFFLINE VAULT';
  if (track.isLocal || track.source === 'local') return 'LOCAL FILE';
  if (track.source === 'audius') return 'AUDIUS';
  if (track.source === 'soundcloud' || track.id.startsWith('sc-')) return 'SOUNDCLOUD';
  return 'YT STREAM';
}

export function isNodeBackedStreamTrack(track: TrackItem): boolean {
  return (
    track.source === 'youtube' ||
    track.source === 'soundcloud' ||
    track.source === 'spotify' ||
    track.id.startsWith('yt-') ||
    track.id.startsWith('sc-') ||
    track.id.startsWith('sp-') ||
    track.id.startsWith('dz-') ||
    track.id.startsWith('it-')
  );
}

export function isCatalogTrackRequiringResolve(track: TrackItem): boolean {
  return (
    track.source === 'spotify' ||
    Boolean(track.catalogMeta) ||
    Boolean(track.streamUrl?.includes('/api/music/resolve-track'))
  );
}

export function isAnomalousDurationInflation(knownDur: number, incomingDur: number): boolean {
  if (!Number.isFinite(knownDur) || !Number.isFinite(incomingDur)) return false;
  if (knownDur < 20 || incomingDur <= knownDur) return false;
  // Guard against iOS Safari ~2x MP4/HE-AAC duration inflation (>35% above known valid metadata)
  return incomingDur > knownDur * 1.35;
}

export function isLikelyDoubledDurationPair(shorterDur: number, longerDur: number): boolean {
  if (!Number.isFinite(shorterDur) || !Number.isFinite(longerDur)) return false;
  if (shorterDur < 20 || longerDur <= shorterDur) return false;
  const ratio = longerDur / shorterDur;
  return ratio >= 1.65 && ratio <= 2.35;
}

export function resolveAuthoritativeExpectedDuration(
  track: TrackItem,
  trackMetaById: Record<string, { bpm?: number; duration?: number }>
): number {
  if (track.isLocal || track.source === 'local') return 0;
  const own =
    typeof track.duration === 'number' && Number.isFinite(track.duration) && track.duration > 0
      ? Math.round(track.duration)
      : 0;
  const meta = getTrackMetaFromMap(trackMetaById, track.id);
  const metaDur =
    typeof meta?.duration === 'number' && Number.isFinite(meta.duration) && meta.duration > 0
      ? Math.round(meta.duration)
      : 0;
  const cachedDur = getCachedDuration(track.id) ?? 0;
  // If one candidate looks like a 2x-poisoned version of another valid candidate, prefer the shorter true duration
  const candidates = [own, metaDur, cachedDur].filter((d) => d >= 20);
  if (candidates.length >= 2) {
    const minDur = Math.min(...candidates);
    if (candidates.some((d) => isLikelyDoubledDurationPair(minDur, d))) {
      return minDur;
    }
  }
  return own || metaDur || cachedDur || 0;
}

export function hydrateTrackWithCachedBpm<
  T extends {
    id: string;
    bpm: number;
    duration: number;
    source?: string;
    isLocal?: boolean;
    coverUrl?: string;
    coverFallbacks?: string[];
  }
>(track: T): T {
  const nextBpm = resolveVerifiedTrackBpm(track);
  const cachedDuration = getCachedDuration(track.id);
  const nextDuration =
    (!track.duration || track.duration <= 0) && cachedDuration
      ? cachedDuration
      : cachedDuration &&
        cachedDuration >= 20 &&
        isLikelyDoubledDurationPair(cachedDuration, track.duration)
      ? cachedDuration
      : track.duration;
  const rawCover = track.coverUrl;
  const upgradedCover = rawCover ? upgradeSafeBaseCoverUrl(rawCover, 'lg') : rawCover;
  const coverChanged = Boolean(upgradedCover && rawCover && upgradedCover !== rawCover);

  if (nextBpm === track.bpm && nextDuration === track.duration && !coverChanged) {
    return track;
  }

  const nextFallbacks = coverChanged
    ? Array.from(new Set([rawCover!, ...(track.coverFallbacks || [])])).filter(
        (u) => u && u !== upgradedCover
      )
    : track.coverFallbacks;

  return {
    ...track,
    bpm: nextBpm,
    duration: nextDuration,
    ...(coverChanged
      ? {
          coverUrl: upgradedCover,
          coverFallbacks: nextFallbacks,
        }
      : {}),
  };
}

export function stripTrackForSession(track: TrackItem): PersistedPlaybackSession['track'] {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album || '',
    genre: track.genre || 'Electronic',
    bpm: track.bpm > 0 ? Math.round(track.bpm) : 0,
    duration: track.duration || 0,
    mood: track.mood || { x: 0.5, y: 0.5 },
    tags: (track.tags || []) as string[],
    coverSeed: track.coverSeed || 0,
    coverUrl: track.coverUrl,
    coverFallbacks: track.coverFallbacks,
    streamUrl: track.streamUrl,
    source: track.source,
    bitrate: track.bitrate,
    sampleRate: track.sampleRate,
    hasStoredAudio: track.hasStoredAudio,
    isLocal: track.isLocal,
  };
}

export function toHandoffSnapshot(track: TrackItem): HandoffTrackSnapshot {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album || '',
    genre: track.genre || 'Electronic',
    bpm: track.bpm > 0 ? Math.round(track.bpm) : 0,
    duration: track.duration || 0,
    mood: track.mood || { x: 0, y: 0 },
    tags: (track.tags || []) as string[],
    coverSeed: track.coverSeed || 0,
    coverUrl: track.coverUrl,
    coverFallbacks: track.coverFallbacks,
    streamUrl: track.streamUrl,
    source: track.source,
    bitrate: track.bitrate,
    sampleRate: track.sampleRate,
  };
}

export function isWifiOrUnmeteredConnection(): boolean {
  if (typeof navigator === 'undefined') return true;
  if (!navigator.onLine) return false;
  const navConn = (
    navigator as Navigator & {
      connection?: { type?: string; effectiveType?: string; saveData?: boolean };
    }
  )?.connection;
  if (navConn?.saveData) return false;
  if (navConn?.type) {
    const connType = navConn.type.toLowerCase();
    if (connType === 'wifi' || connType === 'ethernet') return true;
    if (connType === 'cellular' || connType === 'none') return false;
  }
  const ua = navigator.userAgent || '';
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  if (!isMobile) return true;
  // On mobile when Network Information API doesn't expose `type`, allow only non-2g/3g
  const eff = (navConn?.effectiveType || '').toLowerCase();
  if (eff === 'slow-2g' || eff === '2g' || eff === '3g') return false;
  return true;
}

export function shelfTrackToTrackItem(tr: ShelfTrackItem): TrackItem {
  const validTags = (Array.isArray(tr.tags) ? tr.tags : []).filter((tag): tag is MoodTag =>
    [
      'dark',
      'aggressive',
      'melancholic',
      'euphoric',
      'ambient',
      'energetic',
      'chill',
      'intense',
      'atmospheric',
    ].includes(tag)
  );
  return {
    id: tr.id,
    title: tr.title,
    artist: tr.artist,
    ...(tr.artistId ? { artistId: tr.artistId } : {}),
    ...(tr.artistUrl ? { artistUrl: tr.artistUrl } : {}),
    album: tr.album || 'ECHOLITH Mix',
    genre: tr.genre || 'Music',
    bpm: tr.bpm || 0,
    duration: tr.duration || 0,
    mood: tr.mood || { x: 0.1, y: 0.1 },
    tags: validTags.length > 0 ? validTags : ['energetic'],
    coverSeed: tr.coverSeed || 41,
    ...(tr.coverUrl ? { coverUrl: tr.coverUrl } : {}),
    ...(tr.coverFallbacks ? { coverFallbacks: tr.coverFallbacks } : {}),
    ...(tr.streamUrl ? { streamUrl: tr.streamUrl } : {}),
    ...(tr.source ? { source: tr.source } : {}),
    ...(tr.externalUrl ? { externalUrl: tr.externalUrl } : {}),
    ...(tr.catalogMeta ? { catalogMeta: tr.catalogMeta } : {}),
    ...(tr.recommendReason ? { recommendReason: tr.recommendReason } : {}),
  };
}

export function collectRecentSkippedArtists(sessionSkips: SessionSkipEntry[]): string[] {
  const cutoff = Date.now() - 30 * 60 * 1000;
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = sessionSkips.length - 1; i >= 0; i--) {
    const entry = sessionSkips[i];
    if (!entry || entry.ts < cutoff || !entry.artist) continue;
    const norm = normalizePrimaryArtistKey(entry.artist) || entry.artist.trim().toLowerCase();
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(entry.artist.trim());
    if (out.length >= 15) break;
  }
  return out;
}

export function isTrackLocallyAvailable(
  track: TrackItem,
  offlineTrackIds: string[],
  autoOfflineIds: string[] = []
): boolean {
  return Boolean(
    track.isLocal ||
      track.source === 'local' ||
      track.hasStoredAudio ||
      track.buffer ||
      offlineTrackIds.includes(track.id) ||
      autoOfflineIds.includes(track.id)
  );
}

export function findNearestOfflineTrackInQueue(
  queue: TrackItem[],
  fromIndex: number,
  offlineTrackIds: string[],
  visitedIds: Set<string>,
  autoOfflineIds: string[] = []
): { track: TrackItem; index: number } | null {
  if (!Array.isArray(queue) || queue.length === 0) return null;
  const len = queue.length;
  const start = fromIndex >= 0 ? fromIndex : 0;
  for (let offset = 1; offset < len; offset++) {
    const idx = (start + offset) % len;
    const candidate = queue[idx];
    if (
      candidate &&
      !visitedIds.has(candidate.id) &&
      isTrackLocallyAvailable(candidate, offlineTrackIds, autoOfflineIds)
    ) {
      return { track: candidate, index: idx };
    }
  }
  return null;
}

export function resolvePlaybackQueueUpdate(
  currentQueue: TrackItem[],
  track: TrackItem,
  index?: number,
  contextQueue?: TrackItem[]
): { queue: TrackItem[]; targetIndex: number; didReplaceQueue: boolean } {
  // Explicit list context (For You, Search, Playlist, Album, Artist, Library, Radar, Local, Jam)
  if (Array.isArray(contextQueue) && contextQueue.length > 0) {
    const nextQueue = [...contextQueue];
    let targetIndex = -1;
    if (
      index !== undefined &&
      index >= 0 &&
      index < nextQueue.length &&
      nextQueue[index]?.id === track.id
    ) {
      targetIndex = index;
    } else {
      targetIndex = nextQueue.findIndex((t) => t.id === track.id);
      if (targetIndex === -1) {
        nextQueue.unshift(track);
        targetIndex = 0;
      }
    }
    const didReplace =
      nextQueue.length !== currentQueue.length ||
      nextQueue.some((t, i) => currentQueue[i]?.id !== t.id);
    return { queue: nextQueue, targetIndex, didReplaceQueue: didReplace };
  }

  // Explicit valid index inside current queue (QueuePanel click, Next/Prev, Repeat, Handoff)
  if (
    index !== undefined &&
    index >= 0 &&
    index < currentQueue.length &&
    currentQueue[index]?.id === track.id
  ) {
    return { queue: currentQueue, targetIndex: index, didReplaceQueue: false };
  }

  // Standalone single-track launch: preserve if already queued, else isolate [track]
  const existingIndex = currentQueue.findIndex((t) => t.id === track.id);
  if (existingIndex !== -1) {
    return { queue: currentQueue, targetIndex: existingIndex, didReplaceQueue: false };
  }

  return { queue: [track], targetIndex: 0, didReplaceQueue: true };
}

export function readPendingSessionKey(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.sessionStorage.getItem(key)?.trim();
    return val || null;
  } catch {
    return null;
  }
}

export function writePendingSessionKey(key: string, value: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = (value || '').trim();
    if (clean) {
      window.sessionStorage.setItem(key, clean);
    } else {
      window.sessionStorage.removeItem(key);
    }
  } catch {}
}

export function stripUrlQueryParams(keys: string[], stripShareHash = false): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    let changed = false;
    for (const key of keys) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    let nextHash = url.hash;
    if (stripShareHash && nextHash.includes('share=')) {
      nextHash = '';
      changed = true;
    }
    if (!changed) return;
    const nextUrl = `${url.pathname}${url.search}${nextHash}`;
    window.history.replaceState(window.history.state, '', nextUrl);
  } catch {}
}

export function isAutoplayBlockedError(err: unknown): boolean {
  const name = String((err as { name?: unknown })?.name || '').toLowerCase();
  const msg = String((err as { message?: unknown })?.message || err || '').toLowerCase();
  return (
    name === 'notallowederror' ||
    msg.includes('notallowederror') ||
    msg.includes("user didn't interact") ||
    msg.includes('autoplay') ||
    msg.includes('user gesture')
  );
}

export function formatAutoplayBlockedToast(locale: Locale, trackTitle?: string): string {
  const suffix = trackTitle ? ` «${trackTitle}»` : '';
  if (locale === 'ru') {
    return `Трек${suffix} загружен, нажмите Play, чтобы начать воспроизведение`;
  }
  if (locale === 'uk') {
    return `Трек${suffix} завантажено, натисніть Play, щоб почати відтворення`;
  }
  return `Track${suffix} loaded, press Play to start playback`;
}

export function buildPreservedJamQueue(
  tracks: TrackItem[],
  existingJamQueue: JamTrackItem[],
  actor: { uid: string; name: string },
  toJamTrack: (track: TrackItem, addedBy: { uid: string; name: string }) => JamTrackItem | null
): JamTrackItem[] {
  const existingMap = new Map<string, JamTrackItem>();
  existingJamQueue.forEach((jt) => existingMap.set(jt.id, jt));

  return tracks
    .map((tr) => existingMap.get(tr.id) || toJamTrack(tr, actor))
    .filter((tr): tr is JamTrackItem => Boolean(tr))
    .slice(0, 60);
}

const RAW_MEDIA_ERROR_PATTERNS = [
  'no supported source',
  'supported sources',
  'media_err_',
  'demuxer_error',
  'pipelinestatus',
  'pipeline_error',
  'no_supported_streams',
  'not supported',
  'no_audio_source',
  'stream source playback error',
  'could not be loaded',
  'deck audio stream error',
  'failed to resume stream playback',
  'failed to play audio buffer',
  'format error',
  'network error',
];

export function formatFriendlyPlaybackError(
  rawMessage: string | null | undefined,
  track: TrackItem | null,
  locale: Locale,
  mode: 'skipping' | 'stopped_fuse' | 'single'
): string {
  if (mode === 'stopped_fuse') {
    return t(locale, 'player.playbackStoppedErrors');
  }
  const isYoutube = Boolean(track && (track.source === 'youtube' || track.id.startsWith('yt-')));
  const lower = (rawMessage || '').trim().toLowerCase();
  const isRateLimited =
    lower.includes('http_429') ||
    lower.includes('rate_limit') ||
    lower.includes('rate limit') ||
    /\b429\b/.test(lower);
  const isServerOverloaded =
    lower.includes('http_503') ||
    lower.includes('server_overloaded') ||
    lower.includes('server busy') ||
    lower.includes('service unavailable') ||
    /\b(?:503|504)\b/.test(lower);
  const isConfirmedUnavailable =
    lower.includes('video_unavailable') ||
    lower.includes('track unavailable on youtube') ||
    lower.includes('unavailable on youtube') ||
    /\b(?:404|410)\b/.test(lower);
  const isDecodeOrFormatError =
    lower.includes('media_err_decode') ||
    lower.includes('media_err_src_not_supported') ||
    lower.includes('demuxer_error') ||
    lower.includes('pipelinestatus') ||
    lower.includes('pipeline_error') ||
    lower.includes('no_supported_streams') ||
    lower.includes('no supported source') ||
    lower.includes('format error');
  const isNetworkError =
    lower.includes('media_err_network') ||
    lower.includes('network error') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('reconnect') ||
    lower.includes('recovery exhausted');
  const isRawBrowserMediaError =
    !lower || RAW_MEDIA_ERROR_PATTERNS.some((pat) => lower.includes(pat));

  if (isRateLimited) {
    if (locale === 'ru') {
      return 'Слишком частые переключения треков. Подождите пару секунд и нажмите Play';
    }
    if (locale === 'uk') {
      return 'Занадто часті перемикання треків. Зачекайте пару секунд і натисніть Play';
    }
    return 'Too many rapid track switches. Wait a couple seconds and press Play';
  }

  if (isServerOverloaded) {
    if (locale === 'ru') {
      return 'Аудиосервер временно перегружен. Подождите пару секунд и попробуйте снова';
    }
    if (locale === 'uk') {
      return 'Аудіосервер тимчасово перевантажений. Зачекайте пару секунд і спробуйте ще раз';
    }
    return 'Audio server is temporarily busy. Please retry in a few seconds';
  }

  if (isYoutube && isConfirmedUnavailable) {
    return t(
      locale,
      mode === 'skipping' ? 'player.trackUnavailableYtSkipping' : 'player.trackUnavailableYt'
    );
  }

  if (isDecodeOrFormatError) {
    if (locale === 'ru') {
      return mode === 'skipping'
        ? 'Ошибка формата или декодирования аудио, переключение на следующий'
        : 'Ошибка формата или декодирования аудио. Попробуйте снова или другой трек';
    }
    if (locale === 'uk') {
      return mode === 'skipping'
        ? 'Помилка формату або декодування аудіо, перемикання на наступний'
        : 'Помилка формату або декодування аудіо. Спробуйте ще раз або інший трек';
    }
    return mode === 'skipping'
      ? 'Audio format or decoder error, skipping to next'
      : 'Audio format or decoder error. Please retry or pick another track';
  }

  if (isNetworkError) {
    if (locale === 'ru') {
      return mode === 'skipping'
        ? 'Ошибка сети при загрузке аудио, переключение на следующий'
        : 'Ошибка сети при загрузке аудио. Проверьте соединение и попробуйте снова';
    }
    if (locale === 'uk') {
      return mode === 'skipping'
        ? 'Помилка мережі під час завантаження аудіо, перемикання на наступний'
        : "Помилка мережі під час завантаження аудіо. Перевірте з'єднання та спробуйте ще раз";
    }
    return mode === 'skipping'
      ? 'Network error loading audio, skipping to next'
      : 'Network error loading audio. Check your connection and retry';
  }

  if (isRawBrowserMediaError) {
    return t(
      locale,
      mode === 'skipping' ? 'player.streamUnavailableSkipping' : 'player.streamUnavailable'
    );
  }

  return rawMessage!.trim();
}
