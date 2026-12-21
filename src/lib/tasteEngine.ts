// MONOLITH — Multi-User Client Taste Profile Engine
// Stores per-user listening behavior in browser localStorage (synced to users/{uid} when signed in)

import { normalizeTrackDedupeKey } from './trackFilterUtils';

export interface TasteSeed {
  id: string;
  title: string;
  artist: string;
  genre: string;
  timestamp: number;
}

export interface RecentPlay {
  videoId: string;
  title: string;
  artist: string;
  playCount: number;
  completedCount: number;
  skipCount: number;
  lastPlayedAt: number;
}

export type ListeningHistorySource = 'youtube' | 'soundcloud' | 'audius' | 'spotify' | 'local';

export interface ListeningHistoryEntry {
  id: string;
  source: ListeningHistorySource;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
  coverUrl?: string;
  streamUrl?: string;
  duration: number;
  playCount: number;
  completedCount: number;
  skipCount: number;
  firstPlayedAt: number;
  lastPlayedAt: number;
}

export type TimeOfDayBucket = 'morning' | 'afternoon' | 'evening' | 'night';

export interface PulseTrackStat {
  id: string;
  title: string;
  artist: string;
  coverUrl?: string;
  source?: 'audius' | 'youtube' | 'soundcloud' | 'local';
  streamUrl?: string;
  duration?: number;
  plays: number;
  listenSeconds: number;
  lastPlayedAt: number;
}

export interface PulseArtistStat {
  name: string;
  seconds: number;
  plays: number;
}

export interface PulseStats {
  totalListenSeconds: number;
  tracksPlayedCount: number;
  streakDays: number;
  lastActiveDate: string;
  timeBuckets: Record<TimeOfDayBucket, number>;
  topTrackStats: Record<string, PulseTrackStat>;
  topArtistSeconds: Record<string, PulseArtistStat>;
}

export interface PulseSnapshot {
  totalListenSeconds: number;
  tracksPlayedCount: number;
  streakDays: number;
  lastActiveDate: string;
  timeBuckets: Record<TimeOfDayBucket, number>;
  dominantBucket: TimeOfDayBucket;
  topArtists: (PulseArtistStat & { key: string })[];
  topTracks: PulseTrackStat[];
  topMixTracks: PulseTrackStat[];
}

export interface TasteProfile {
  artistWeights: Record<string, number>;
  artistUpdatedAt: Record<string, number>;
  genreWeights: Record<string, number>;
  recentPlays: RecentPlay[];
  listeningHistory: ListeningHistoryEntry[];
  recentSeeds: TasteSeed[];
  dislikedIds: string[];
  dislikedArtists: string[];
  dislikeArtistCounts: Record<string, number>;
  recentlySkipped: Record<string, number>;
  selectedGenres: string[];
  pulseStats: PulseStats;
}

export interface TasteTrackSource {
  id: string;
  title?: string;
  artist?: string;
  source?: string;
}

export interface RecommendationSourceContext {
  playlists?: Array<{ tracks?: TasteTrackSource[] }>;
  history?: TasteTrackSource[];
  currentTrack?: TasteTrackSource | null;
  library?: TasteTrackSource[];
  followedArtists?: Array<{ name: string }>;
}

export interface RecommendationPayload {
  seeds: { id: string; weight: number; title?: string; artist?: string }[];
  excludeIds: string[];
  excludeKeys: string[];
  dislikedIds: string[];
  dislikedArtists: string[];
  favoriteArtists: string[];
}

const TASTE_KEY = 'monolith_taste_profile';
const MAX_RECENT_PLAYS = 50;
const MAX_LISTENING_HISTORY = 200;
const MAX_DISLIKED_IDS = 200;
const MAX_DISLIKED_ARTISTS = 100;
const MAX_RECENT_SEEDS = 30;
const MAX_PULSE_TRACK_STATS = 60;
const MAX_PULSE_ARTIST_STATS = 50;
const ARTIST_HALF_LIFE_DAYS = 14;
const RECENTLY_SKIPPED_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_RECENTLY_SKIPPED = 500;
const YT_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

export function createDefaultPulseStats(): PulseStats {
  return {
    totalListenSeconds: 0,
    tracksPlayedCount: 0,
    streakDays: 0,
    lastActiveDate: '',
    timeBuckets: {
      morning: 0,
      afternoon: 0,
      evening: 0,
      night: 0,
    },
    topTrackStats: {},
    topArtistSeconds: {},
  };
}

function createDefaultProfile(): TasteProfile {
  return {
    artistWeights: {},
    artistUpdatedAt: {},
    genreWeights: {},
    recentPlays: [],
    listeningHistory: [],
    recentSeeds: [],
    dislikedIds: [],
    dislikedArtists: [],
    dislikeArtistCounts: {},
    recentlySkipped: {},
    selectedGenres: ['Phonk', 'Dark Synthwave'],
    pulseStats: createDefaultPulseStats(),
  };
}

export function inferHistorySource(
  rawId?: string | null,
  rawSource?: string | null
): ListeningHistorySource {
  if (
    rawSource === 'youtube' ||
    rawSource === 'soundcloud' ||
    rawSource === 'audius' ||
    rawSource === 'spotify' ||
    rawSource === 'local'
  ) {
    return rawSource;
  }
  const id = (rawId || '').trim();
  if (id.startsWith('sc-')) return 'soundcloud';
  if (id.startsWith('audius-')) return 'audius';
  if (id.startsWith('sp-') || id.startsWith('dz-') || id.startsWith('it-')) return 'spotify';
  if (id.startsWith('local-')) return 'local';
  return 'youtube';
}

function defaultStreamUrlForHistory(id: string, source: ListeningHistorySource): string | undefined {
  if (source === 'youtube') {
    const vid = extractYtVideoId(id, 'youtube');
    return vid ? `/api/music/stream?provider=youtube&id=${vid}` : undefined;
  }
  if (source === 'soundcloud') {
    const clean = id.replace(/^sc-/, '');
    if (/^\d{4,16}$/.test(clean)) {
      return `/api/music/stream?provider=soundcloud&id=${clean}`;
    }
    return undefined;
  }
  if (source === 'audius') {
    const clean = id.replace(/^audius-/, '');
    return clean ? `/api/music/stream?provider=audius&id=${clean}` : undefined;
  }
  return undefined;
}

function defaultCoverUrlForHistory(id: string, source: ListeningHistorySource): string | undefined {
  if (source === 'youtube') {
    const vid = extractYtVideoId(id, 'youtube');
    return vid ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : undefined;
  }
  return undefined;
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function extractYtVideoId(
  rawId?: string | null,
  source?: string | null
): string | null {
  if (!rawId || typeof rawId !== 'string') return null;
  if (source && source !== 'youtube' && !rawId.startsWith('yt-')) return null;
  const clean = rawId.trim().replace(/^yt-/, '');
  return YT_VIDEO_ID_RE.test(clean) ? clean : null;
}

export function normalizeArtistName(artist?: string | null): string {
  return (artist || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function decayWeight(weight: number, updatedAt: number | undefined, now = Date.now()): number {
  if (!Number.isFinite(weight) || weight === 0) return 0;
  if (!updatedAt || !Number.isFinite(updatedAt) || updatedAt <= 0) return weight;
  const ageDays = Math.max(0, (now - updatedAt) / (24 * 60 * 60 * 1000));
  return weight * Math.pow(0.5, ageDays / ARTIST_HALF_LIFE_DAYS);
}

/**
 * Normalize legacy or cloud taste objects cleanly into the latest multi-user schema.
 */
export function normalizeTasteProfile(raw: unknown): TasteProfile {
  const base = createDefaultProfile();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;

  if (obj.artistWeights && typeof obj.artistWeights === 'object') {
    for (const [k, v] of Object.entries(obj.artistWeights as Record<string, unknown>)) {
      const norm = normalizeArtistName(k);
      if (norm && typeof v === 'number' && Number.isFinite(v)) {
        base.artistWeights[norm] = v;
      }
    }
  }

  if (obj.artistUpdatedAt && typeof obj.artistUpdatedAt === 'object') {
    for (const [k, v] of Object.entries(obj.artistUpdatedAt as Record<string, unknown>)) {
      const norm = normalizeArtistName(k);
      if (norm && typeof v === 'number' && Number.isFinite(v)) {
        base.artistUpdatedAt[norm] = v;
      }
    }
  }

  if (obj.genreWeights && typeof obj.genreWeights === 'object') {
    for (const [k, v] of Object.entries(obj.genreWeights as Record<string, unknown>)) {
      const norm = k.trim().toLowerCase();
      if (norm && typeof v === 'number' && Number.isFinite(v)) {
        base.genreWeights[norm] = v;
      }
    }
  }

  if (Array.isArray(obj.recentPlays)) {
    const playMap = new Map<string, RecentPlay>();
    for (const entry of obj.recentPlays) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      const vid = extractYtVideoId(typeof e.videoId === 'string' ? e.videoId : null);
      if (!vid) continue;
      const item: RecentPlay = {
        videoId: vid,
        title: typeof e.title === 'string' ? e.title.trim() : 'YouTube Track',
        artist: typeof e.artist === 'string' ? e.artist.trim() : 'YouTube Artist',
        playCount: Math.max(0, Math.round(Number(e.playCount) || 0)),
        completedCount: Math.max(0, Math.round(Number(e.completedCount) || 0)),
        skipCount: Math.max(0, Math.round(Number(e.skipCount) || 0)),
        lastPlayedAt: Math.max(0, Number(e.lastPlayedAt) || 0),
      };
      const prev = playMap.get(vid);
      if (!prev || item.lastPlayedAt >= prev.lastPlayedAt) {
        playMap.set(vid, item);
      }
    }
    base.recentPlays = Array.from(playMap.values())
      .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt)
      .slice(0, MAX_RECENT_PLAYS);
  }

  // Normalize unified multi-provider listeningHistory (YT + SC + Audius, up to 200 entries)
  const historyMap = new Map<string, ListeningHistoryEntry>();
  if (Array.isArray(obj.listeningHistory)) {
    for (const rawEntry of obj.listeningHistory) {
      if (!rawEntry || typeof rawEntry !== 'object') continue;
      const e = rawEntry as Record<string, unknown>;
      const rawId = typeof e.id === 'string' ? e.id.trim() : '';
      if (!rawId) continue;
      const source = inferHistorySource(
        rawId,
        typeof e.source === 'string' ? e.source : undefined
      );
      const lastPlayedAt = Math.max(0, Number(e.lastPlayedAt) || 0);
      const firstPlayedAt = Math.max(
        0,
        Number(e.firstPlayedAt) || lastPlayedAt
      );
      const item: ListeningHistoryEntry = {
        id: rawId,
        source,
        title: typeof e.title === 'string' && e.title.trim() ? e.title.trim() : 'Untitled Track',
        artist: typeof e.artist === 'string' && e.artist.trim() ? e.artist.trim() : 'Unknown Artist',
        ...(typeof e.artistId === 'string' && e.artistId.trim()
          ? { artistId: e.artistId.trim() }
          : {}),
        ...(typeof e.artistUrl === 'string' && e.artistUrl.trim()
          ? { artistUrl: e.artistUrl.trim() }
          : {}),
        ...(typeof e.coverUrl === 'string' && e.coverUrl.trim()
          ? { coverUrl: e.coverUrl.trim() }
          : defaultCoverUrlForHistory(rawId, source)
          ? { coverUrl: defaultCoverUrlForHistory(rawId, source) }
          : {}),
        ...(typeof e.streamUrl === 'string' && e.streamUrl.trim()
          ? { streamUrl: e.streamUrl.trim() }
          : defaultStreamUrlForHistory(rawId, source)
          ? { streamUrl: defaultStreamUrlForHistory(rawId, source) }
          : {}),
        duration:
          typeof e.duration === 'number' && Number.isFinite(e.duration) && e.duration > 0
            ? Math.round(e.duration)
            : 0,
        playCount: Math.max(0, Math.round(Number(e.playCount) || 0)),
        completedCount: Math.max(0, Math.round(Number(e.completedCount) || 0)),
        skipCount: Math.max(0, Math.round(Number(e.skipCount) || 0)),
        firstPlayedAt,
        lastPlayedAt,
      };
      const prev = historyMap.get(rawId);
      if (!prev) {
        historyMap.set(rawId, item);
      } else {
        const newer = item.lastPlayedAt >= prev.lastPlayedAt ? item : prev;
        historyMap.set(rawId, {
          ...newer,
          coverUrl: newer.coverUrl || prev.coverUrl || item.coverUrl,
          artistId: newer.artistId || prev.artistId || item.artistId,
          artistUrl: newer.artistUrl || prev.artistUrl || item.artistUrl,
          streamUrl: newer.streamUrl || prev.streamUrl || item.streamUrl,
          duration: newer.duration || prev.duration || item.duration,
          playCount: Math.max(prev.playCount, item.playCount),
          completedCount: Math.max(prev.completedCount, item.completedCount),
          skipCount: Math.max(prev.skipCount, item.skipCount),
          firstPlayedAt:
            prev.firstPlayedAt > 0 && item.firstPlayedAt > 0
              ? Math.min(prev.firstPlayedAt, item.firstPlayedAt)
              : prev.firstPlayedAt || item.firstPlayedAt,
          lastPlayedAt: Math.max(prev.lastPlayedAt, item.lastPlayedAt),
        });
      }
    }
  }
  // Backfill legacy recentPlays so existing users get shelves immediately without waiting
  if (historyMap.size === 0 && base.recentPlays.length > 0) {
    for (const rp of base.recentPlays) {
      const id = `yt-${rp.videoId}`;
      historyMap.set(id, {
        id,
        source: 'youtube',
        title: rp.title,
        artist: rp.artist,
        coverUrl: `https://i.ytimg.com/vi/${rp.videoId}/hqdefault.jpg`,
        streamUrl: `/api/music/stream?provider=youtube&id=${rp.videoId}`,
        duration: 0,
        playCount: rp.playCount,
        completedCount: rp.completedCount,
        skipCount: rp.skipCount,
        firstPlayedAt: rp.lastPlayedAt,
        lastPlayedAt: rp.lastPlayedAt,
      });
    }
  }
  base.listeningHistory = Array.from(historyMap.values())
    .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt)
    .slice(0, MAX_LISTENING_HISTORY);

  if (Array.isArray(obj.recentSeeds)) {
    base.recentSeeds = obj.recentSeeds
      .filter((s): s is TasteSeed => Boolean(s && typeof s === 'object' && (s as TasteSeed).id))
      .slice(0, MAX_RECENT_SEEDS);
  }

  // Migrate both array and legacy Record<string, boolean> formats
  const dislikedSet = new Set<string>();
  if (Array.isArray(obj.dislikedIds)) {
    for (const rawId of obj.dislikedIds) {
      if (typeof rawId !== 'string') continue;
      const clean = extractYtVideoId(rawId);
      if (clean) dislikedSet.add(clean);
    }
  } else if (obj.dislikedIds && typeof obj.dislikedIds === 'object') {
    for (const [rawId, val] of Object.entries(obj.dislikedIds as Record<string, unknown>)) {
      if (!val) continue;
      const clean = extractYtVideoId(rawId);
      if (clean) dislikedSet.add(clean);
    }
  }
  base.dislikedIds = Array.from(dislikedSet).slice(0, MAX_DISLIKED_IDS);

  if (Array.isArray(obj.dislikedArtists)) {
    const daSet = new Set<string>();
    for (const artist of obj.dislikedArtists) {
      if (typeof artist !== 'string') continue;
      const norm = normalizeArtistName(artist);
      if (norm) daSet.add(norm);
    }
    base.dislikedArtists = Array.from(daSet).slice(0, MAX_DISLIKED_ARTISTS);
  }

  if (obj.dislikeArtistCounts && typeof obj.dislikeArtistCounts === 'object') {
    for (const [k, v] of Object.entries(obj.dislikeArtistCounts as Record<string, unknown>)) {
      const norm = normalizeArtistName(k);
      if (norm && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        base.dislikeArtistCounts[norm] = Math.round(v);
      }
    }
  }

  if (obj.recentlySkipped && typeof obj.recentlySkipped === 'object') {
    const now = Date.now();
    const freshEntries: [string, number][] = [];
    for (const [k, v] of Object.entries(obj.recentlySkipped as Record<string, unknown>)) {
      if (
        typeof v === 'number' &&
        Number.isFinite(v) &&
        v > 0 &&
        now - v <= RECENTLY_SKIPPED_TTL_MS
      ) {
        freshEntries.push([k, v]);
      }
    }
    if (freshEntries.length > MAX_RECENTLY_SKIPPED) {
      freshEntries.sort((a, b) => b[1] - a[1]);
      freshEntries.length = MAX_RECENTLY_SKIPPED;
    }
    for (const [k, v] of freshEntries) {
      base.recentlySkipped[k] = v;
    }
  }

  if (Array.isArray(obj.selectedGenres) && obj.selectedGenres.length > 0) {
    base.selectedGenres = obj.selectedGenres
      .filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
      .slice(0, 8);
  }

  if (obj.pulseStats && typeof obj.pulseStats === 'object') {
    const ps = obj.pulseStats as Record<string, unknown>;
    const defaultPulse = createDefaultPulseStats();
    defaultPulse.totalListenSeconds = Math.max(0, Number(ps.totalListenSeconds) || 0);
    defaultPulse.tracksPlayedCount = Math.max(0, Math.round(Number(ps.tracksPlayedCount) || 0));
    defaultPulse.streakDays = Math.max(0, Math.round(Number(ps.streakDays) || 0));
    defaultPulse.lastActiveDate =
      typeof ps.lastActiveDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ps.lastActiveDate)
        ? ps.lastActiveDate
        : '';

    if (ps.timeBuckets && typeof ps.timeBuckets === 'object') {
      const tb = ps.timeBuckets as Record<string, unknown>;
      for (const bucket of ['morning', 'afternoon', 'evening', 'night'] as const) {
        defaultPulse.timeBuckets[bucket] = Math.max(0, Number(tb[bucket]) || 0);
      }
    }

    if (ps.topTrackStats && typeof ps.topTrackStats === 'object') {
      const entries: PulseTrackStat[] = [];
      for (const [id, rawEntry] of Object.entries(ps.topTrackStats as Record<string, unknown>)) {
        if (!id || !rawEntry || typeof rawEntry !== 'object') continue;
        const e = rawEntry as Record<string, unknown>;
        entries.push({
          id,
          title: typeof e.title === 'string' ? e.title : 'Untitled Track',
          artist: typeof e.artist === 'string' ? e.artist : 'Unknown Artist',
          coverUrl: typeof e.coverUrl === 'string' ? e.coverUrl : undefined,
          source:
            e.source === 'youtube' ||
            e.source === 'soundcloud' ||
            e.source === 'audius' ||
            e.source === 'local'
              ? e.source
              : undefined,
          streamUrl: typeof e.streamUrl === 'string' ? e.streamUrl : undefined,
          duration: Number.isFinite(Number(e.duration)) ? Number(e.duration) : undefined,
          plays: Math.max(0, Math.round(Number(e.plays) || 0)),
          listenSeconds: Math.max(0, Number(e.listenSeconds) || 0),
          lastPlayedAt: Math.max(0, Number(e.lastPlayedAt) || 0),
        });
      }
      entries
        .sort((a, b) => b.listenSeconds * 2 + b.plays * 30 - (a.listenSeconds * 2 + a.plays * 30))
        .slice(0, MAX_PULSE_TRACK_STATS)
        .forEach((item) => {
          defaultPulse.topTrackStats[item.id] = item;
        });
    }

    if (ps.topArtistSeconds && typeof ps.topArtistSeconds === 'object') {
      const artists: [string, PulseArtistStat][] = [];
      for (const [k, rawA] of Object.entries(ps.topArtistSeconds as Record<string, unknown>)) {
        const norm = normalizeArtistName(k);
        if (!norm || !rawA || typeof rawA !== 'object') continue;
        const a = rawA as Record<string, unknown>;
        artists.push([
          norm,
          {
            name: typeof a.name === 'string' && a.name.trim() ? a.name.trim() : k,
            seconds: Math.max(0, Number(a.seconds) || 0),
            plays: Math.max(0, Math.round(Number(a.plays) || 0)),
          },
        ]);
      }
      artists
        .sort((a, b) => b[1].seconds + b[1].plays * 20 - (a[1].seconds + a[1].plays * 20))
        .slice(0, MAX_PULSE_ARTIST_STATS)
        .forEach(([k, val]) => {
          defaultPulse.topArtistSeconds[k] = val;
        });
    }

    base.pulseStats = defaultPulse;
  }

  return base;
}

let cachedTasteProfile: TasteProfile | null = null;
let tasteProfileDirty = false;
let lastTastePersistAt = 0;
let unloadFlushHookRegistered = false;
const LISTEN_CHUNK_PERSIST_INTERVAL_MS = 35_000;

function ensureUnloadFlushHook(): void {
  if (unloadFlushHookRegistered || !isBrowser()) return;
  unloadFlushHookRegistered = true;
  const onUnload = () => {
    flushTasteProfileNow(true);
  };
  window.addEventListener('pagehide', onUnload);
  window.addEventListener('beforeunload', onUnload);
}

export function loadTasteProfile(): TasteProfile {
  if (!isBrowser()) return createDefaultProfile();
  if (cachedTasteProfile) {
    if (!tasteProfileDirty) {
      try {
        if (!localStorage.getItem(TASTE_KEY)) {
          cachedTasteProfile = null;
        }
      } catch {}
    }
    if (cachedTasteProfile) return cachedTasteProfile;
  }
  try {
    const raw = localStorage.getItem(TASTE_KEY);
    const parsed = raw ? normalizeTasteProfile(JSON.parse(raw)) : createDefaultProfile();
    cachedTasteProfile = parsed;
    if (lastTastePersistAt === 0) {
      lastTastePersistAt = Date.now();
    }
    return cachedTasteProfile;
  } catch (err) {
    console.warn('[TASTE ENGINE] Failed to parse profile from localStorage:', err);
    cachedTasteProfile = createDefaultProfile();
    if (lastTastePersistAt === 0) {
      lastTastePersistAt = Date.now();
    }
    return cachedTasteProfile;
  }
}

export function flushTasteProfileNow(skipSyncEvent = false): void {
  if (!isBrowser() || !cachedTasteProfile || !tasteProfileDirty) return;
  try {
    const normalized = normalizeTasteProfile(cachedTasteProfile);
    cachedTasteProfile = normalized;
    localStorage.setItem(TASTE_KEY, JSON.stringify(normalized));
    tasteProfileDirty = false;
    lastTastePersistAt = Date.now();
    if (!skipSyncEvent) {
      window.dispatchEvent(new CustomEvent('monolith-taste-updated'));
    }
  } catch (err) {
    console.error('[TASTE ENGINE] Failed to flush profile to localStorage:', err);
  }
}

export function saveTasteProfile(profile: TasteProfile, skipSyncEvent = false): void {
  if (!isBrowser()) return;
  try {
    const normalized = normalizeTasteProfile(profile);
    cachedTasteProfile = normalized;
    localStorage.setItem(TASTE_KEY, JSON.stringify(normalized));
    tasteProfileDirty = false;
    lastTastePersistAt = Date.now();
    if (!skipSyncEvent) {
      window.dispatchEvent(new CustomEvent('monolith-taste-updated'));
    }
  } catch (err) {
    console.error('[TASTE ENGINE] Failed to save profile to localStorage:', err);
  }
}

export function resetTasteProfile(skipSyncEvent = true): void {
  cachedTasteProfile = null;
  tasteProfileDirty = false;
  lastTastePersistAt = 0;
  if (!isBrowser()) return;
  try {
    localStorage.removeItem(TASTE_KEY);
    if (!skipSyncEvent) {
      window.dispatchEvent(new CustomEvent('monolith-taste-updated'));
    }
  } catch {}
}

function updateArtistWeight(
  profile: TasteProfile,
  rawArtist: string | undefined,
  delta: number,
  now: number
): void {
  const artist = normalizeArtistName(rawArtist);
  if (!artist || artist === 'youtube artist' || artist === 'unknown artist') return;
  const decayedPrev = decayWeight(profile.artistWeights[artist] || 0, profile.artistUpdatedAt[artist], now);
  profile.artistWeights[artist] = Number((decayedPrev + delta).toFixed(3));
  profile.artistUpdatedAt[artist] = now;
}

function upsertRecentPlay(
  profile: TasteProfile,
  videoId: string,
  title: string,
  artist: string,
  updater: (entry: RecentPlay) => RecentPlay
): RecentPlay {
  const now = Date.now();
  const idx = profile.recentPlays.findIndex((p) => p.videoId === videoId);
  const existing: RecentPlay =
    idx >= 0
      ? profile.recentPlays[idx]
      : {
          videoId,
          title: title || 'YouTube Track',
          artist: artist || 'YouTube Artist',
          playCount: 0,
          completedCount: 0,
          skipCount: 0,
          lastPlayedAt: now,
        };

  const next = updater({
    ...existing,
    title: title || existing.title,
    artist: artist || existing.artist,
    lastPlayedAt: now,
  });

  profile.recentPlays = [
    next,
    ...profile.recentPlays.filter((p) => p.videoId !== videoId),
  ].slice(0, MAX_RECENT_PLAYS);

  return next;
}

function upsertListeningHistoryEntry(
  profile: TasteProfile,
  track: {
    id: string;
    title?: string;
    artist?: string;
    artistId?: string;
    artistUrl?: string;
    coverUrl?: string;
    streamUrl?: string;
    duration?: number;
    source?: string;
  },
  updater: (entry: ListeningHistoryEntry) => ListeningHistoryEntry
): ListeningHistoryEntry | null {
  const rawId = (track?.id || '').trim();
  if (!rawId) return null;
  const now = Date.now();
  const source = inferHistorySource(rawId, track.source);
  const idx = profile.listeningHistory.findIndex((p) => p.id === rawId);
  const existing: ListeningHistoryEntry =
    idx >= 0
      ? profile.listeningHistory[idx]
      : {
          id: rawId,
          source,
          title: (track.title || '').trim() || 'Untitled Track',
          artist: (track.artist || '').trim() || 'Unknown Artist',
          ...(track.artistId ? { artistId: track.artistId } : {}),
          ...(track.artistUrl ? { artistUrl: track.artistUrl } : {}),
          ...(track.coverUrl
            ? { coverUrl: track.coverUrl }
            : defaultCoverUrlForHistory(rawId, source)
            ? { coverUrl: defaultCoverUrlForHistory(rawId, source) }
            : {}),
          ...(track.streamUrl
            ? { streamUrl: track.streamUrl }
            : defaultStreamUrlForHistory(rawId, source)
            ? { streamUrl: defaultStreamUrlForHistory(rawId, source) }
            : {}),
          duration:
            typeof track.duration === 'number' && Number.isFinite(track.duration) && track.duration > 0
              ? Math.round(track.duration)
              : 0,
          playCount: 0,
          completedCount: 0,
          skipCount: 0,
          firstPlayedAt: now,
          lastPlayedAt: now,
        };

  const next = updater({
    ...existing,
    source,
    title: (track.title || '').trim() || existing.title,
    artist: (track.artist || '').trim() || existing.artist,
    ...(track.artistId ? { artistId: track.artistId } : existing.artistId ? { artistId: existing.artistId } : {}),
    ...(track.artistUrl ? { artistUrl: track.artistUrl } : existing.artistUrl ? { artistUrl: existing.artistUrl } : {}),
    ...(track.coverUrl ? { coverUrl: track.coverUrl } : existing.coverUrl ? { coverUrl: existing.coverUrl } : {}),
    ...(track.streamUrl ? { streamUrl: track.streamUrl } : existing.streamUrl ? { streamUrl: existing.streamUrl } : {}),
    duration:
      typeof track.duration === 'number' && Number.isFinite(track.duration) && track.duration > 0
        ? Math.round(track.duration)
        : existing.duration,
    firstPlayedAt: existing.firstPlayedAt || now,
    lastPlayedAt: now,
  });

  profile.listeningHistory = [
    next,
    ...profile.listeningHistory.filter((p) => p.id !== rawId),
  ].slice(0, MAX_LISTENING_HISTORY);

  return next;
}

/**
 * Record when any track (YouTube, SoundCloud, Audius, etc.) starts playing.
 * Reinforces repeat plays automatically across providers.
 */
export function recordPlayStart(track: {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
  coverUrl?: string;
  streamUrl?: string;
  duration?: number;
  source?: string;
}): void {
  if (!track?.id) return;
  const profile = loadTasteProfile();
  const now = Date.now();

  const histEntry = upsertListeningHistoryEntry(profile, track, (entry) => ({
    ...entry,
    playCount: entry.playCount + 1,
  }));

  const videoId = extractYtVideoId(track.id, track.source);
  if (videoId) {
    upsertRecentPlay(profile, videoId, track.title, track.artist, (entry) => ({
      ...entry,
      playCount: entry.playCount + 1,
    }));
  }

  // Repeat listen boosts affinity gently
  if (histEntry && histEntry.playCount >= 2) {
    updateArtistWeight(profile, track.artist, 1.5, now);
  }

  saveTasteProfile(profile);
}

/**
 * Record a completed listen (>= 30s or >= 50% of duration): completedCount++ and +3 weight.
 */
export function recordCompletedListen(track: {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
  coverUrl?: string;
  streamUrl?: string;
  duration?: number;
  genre?: string;
  source?: string;
}): void {
  if (!track?.id) return;
  const profile = loadTasteProfile();
  const now = Date.now();

  updateArtistWeight(profile, track.artist, 3, now);
  if (track.genre) {
    const genreKey = track.genre.trim().toLowerCase();
    profile.genreWeights[genreKey] = (profile.genreWeights[genreKey] || 0) + 2;
  }

  upsertListeningHistoryEntry(profile, track, (entry) => ({
    ...entry,
    playCount: Math.max(1, entry.playCount),
    completedCount: entry.completedCount + 1,
  }));

  const videoId = extractYtVideoId(track.id, track.source);
  if (videoId) {
    upsertRecentPlay(profile, videoId, track.title, track.artist, (entry) => ({
      ...entry,
      playCount: Math.max(1, entry.playCount),
      completedCount: entry.completedCount + 1,
    }));
    delete profile.recentlySkipped[videoId];
  }
  delete profile.recentlySkipped[track.id];

  profile.recentSeeds = [
    {
      id: track.id,
      title: track.title,
      artist: track.artist,
      genre: track.genre || 'Stream Audio',
      timestamp: now,
    },
    ...profile.recentSeeds.filter((s) => s.id !== track.id),
  ].slice(0, MAX_RECENT_SEEDS);

  saveTasteProfile(profile);
}

/**
 * Record a premature quick skip (< 15s of playback, not pause): skipCount++ and -2 penalty.
 */
export function recordQuickSkip(track: {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
  coverUrl?: string;
  streamUrl?: string;
  duration?: number;
  source?: string;
}): void {
  if (!track?.id) return;
  const profile = loadTasteProfile();
  const now = Date.now();

  updateArtistWeight(profile, track.artist, -2, now);

  upsertListeningHistoryEntry(profile, track, (entry) => ({
    ...entry,
    playCount: Math.max(1, entry.playCount),
    skipCount: entry.skipCount + 1,
  }));

  const videoId = extractYtVideoId(track.id, track.source);
  if (videoId) {
    upsertRecentPlay(profile, videoId, track.title, track.artist, (entry) => ({
      ...entry,
      playCount: Math.max(1, entry.playCount),
      skipCount: entry.skipCount + 1,
    }));
    profile.recentlySkipped[videoId] = now;
  }
  profile.recentlySkipped[track.id] = now;

  saveTasteProfile(profile);
}

/**
 * Legacy helper maintained for compatibility.
 */
export function recordListen(
  track: { id: string; title: string; artist: string; genre?: string; source?: string },
  listenedSeconds: number,
  totalDuration: number
): void {
  if (!track?.id) return;
  const isCompleted =
    listenedSeconds >= 20 || (totalDuration > 0 && listenedSeconds >= totalDuration * 0.5);
  if (isCompleted) {
    recordCompletedListen(track);
  } else if (listenedSeconds >= 1 && listenedSeconds < 15) {
    recordQuickSkip(track);
  }
}

/**
 * Record a strong positive Like / Favorite signal (+5 weight).
 */
export function recordLike(track: {
  id: string;
  title: string;
  artist: string;
  genre?: string;
  source?: string;
}): void {
  if (!track?.id) return;
  const profile = loadTasteProfile();
  const now = Date.now();

  updateArtistWeight(profile, track.artist, 5, now);
  if (track.genre) {
    const genreKey = track.genre.trim().toLowerCase();
    profile.genreWeights[genreKey] = (profile.genreWeights[genreKey] || 0) + 5;
  }

  profile.recentSeeds = [
    {
      id: track.id,
      title: track.title,
      artist: track.artist,
      genre: track.genre || 'Stream Audio',
      timestamp: now,
    },
    ...profile.recentSeeds.filter((s) => s.id !== track.id),
  ].slice(0, MAX_RECENT_SEEDS);

  const videoId = extractYtVideoId(track.id, track.source);
  if (videoId) {
    profile.dislikedIds = profile.dislikedIds.filter((id) => id !== videoId);
    delete profile.recentlySkipped[videoId];
  }
  const artistNorm = normalizeArtistName(track.artist);
  if (artistNorm) {
    delete profile.dislikeArtistCounts[artistNorm];
    profile.dislikedArtists = profile.dislikedArtists.filter((a) => a !== artistNorm);
  }
  delete profile.recentlySkipped[track.id];

  saveTasteProfile(profile);
}

/**
 * Record a Thumbs-Down Dislike signal (-10 penalty, exclude videoId, ban artist after repeated dislikes).
 */
export function recordDislike(track: {
  id: string;
  title?: string;
  artist?: string;
  genre?: string;
  source?: string;
}): void {
  if (!track?.id) return;
  const profile = loadTasteProfile();
  const now = Date.now();

  if (track.artist) {
    updateArtistWeight(profile, track.artist, -10, now);
    const artistNorm = normalizeArtistName(track.artist);
    if (artistNorm && artistNorm !== 'youtube artist') {
      const nextCount = (profile.dislikeArtistCounts[artistNorm] || 0) + 1;
      profile.dislikeArtistCounts[artistNorm] = nextCount;
      if (nextCount >= 2 && !profile.dislikedArtists.includes(artistNorm)) {
        profile.dislikedArtists = [artistNorm, ...profile.dislikedArtists].slice(
          0,
          MAX_DISLIKED_ARTISTS
        );
      }
    }
  }

  if (track.genre) {
    const genreKey = track.genre.trim().toLowerCase();
    profile.genreWeights[genreKey] = (profile.genreWeights[genreKey] || 0) - 5;
  }

  const videoId = extractYtVideoId(track.id, track.source);
  if (videoId) {
    profile.dislikedIds = [
      videoId,
      ...profile.dislikedIds.filter((id) => id !== videoId),
    ].slice(0, MAX_DISLIKED_IDS);
    profile.recentPlays = profile.recentPlays.filter((p) => p.videoId !== videoId);
  }
  profile.recentSeeds = profile.recentSeeds.filter((s) => s.id !== track.id);

  saveTasteProfile(profile);
}

/**
 * Ingest migrated taste signals (top artists + resolved YouTube/SoundCloud seed tracks)
 * from external platforms (Spotify / YouTube / SoundCloud / CSV) or user playlists.
 * Immediately boosts artistWeights, recentPlays, listeningHistory & recentSeeds so
 * "For You" and "My Wave" personalize without waiting for manual listens.
 */
export function ingestMigratedTaste(params: {
  topArtists: Array<{ name: string; weight: number }>;
  seedTracks?: Array<{
    id: string;
    title: string;
    artist: string;
    genre?: string;
    source?: string;
    coverUrl?: string;
    streamUrl?: string;
    duration?: number;
  }>;
}): TasteProfile {
  const profile = loadTasteProfile();
  const now = Date.now();

  for (const artistEntry of params.topArtists || []) {
    const norm = normalizeArtistName(artistEntry?.name);
    if (!norm) continue;
    const boost = Math.max(4, Math.min(20, Number(artistEntry.weight) || 8));
    updateArtistWeight(profile, artistEntry.name, boost, now);
    delete profile.dislikeArtistCounts[norm];
    profile.dislikedArtists = profile.dislikedArtists.filter((a) => a !== norm);
  }

  const seeds = Array.isArray(params.seedTracks) ? params.seedTracks : [];
  for (let i = 0; i < seeds.length; i++) {
    const tr = seeds[i];
    if (!tr?.id) continue;
    const ts = now - i * 1500;
    updateArtistWeight(profile, tr.artist, 4.5, ts);

    upsertListeningHistoryEntry(profile, tr, (entry) => ({
      ...entry,
      playCount: Math.max(2, entry.playCount + 1),
      completedCount: Math.max(1, entry.completedCount + 1),
      lastPlayedAt: ts,
    }));

    const videoId = extractYtVideoId(tr.id, tr.source);
    if (videoId) {
      upsertRecentPlay(profile, videoId, tr.title, tr.artist, (entry) => ({
        ...entry,
        playCount: Math.max(2, entry.playCount + 1),
        completedCount: Math.max(1, entry.completedCount + 1),
        lastPlayedAt: ts,
      }));
      profile.dislikedIds = profile.dislikedIds.filter((id) => id !== videoId);
      delete profile.recentlySkipped[videoId];
    }
    delete profile.recentlySkipped[tr.id];

    profile.recentSeeds = [
      {
        id: tr.id,
        title: tr.title,
        artist: tr.artist,
        genre: tr.genre || 'Migrated Taste',
        timestamp: ts,
      },
      ...profile.recentSeeds.filter((s) => s.id !== tr.id),
    ].slice(0, MAX_RECENT_SEEDS);
  }

  saveTasteProfile(profile);
  return profile;
}

/**
 * Returns true if the user already has calibrated listening signals (migrated taste,
 * likes, followed artists, plays, or populated playlists).
 */
export function hasCalibratedTasteProfile(context?: {
  likedIds?: Record<string, boolean>;
  followedArtistsCount?: number;
  playlistsTrackCount?: number;
}): boolean {
  const profile = loadTasteProfile();
  const weightedArtists = Object.values(profile.artistWeights || {}).filter((w) => w >= 2).length;
  if (weightedArtists >= 2) return true;
  if (profile.recentPlays.length >= 2 || profile.recentSeeds.length >= 2) return true;
  if (context?.likedIds && Object.values(context.likedIds).filter(Boolean).length >= 2) return true;
  if ((context?.followedArtistsCount || 0) >= 2) return true;
  if ((context?.playlistsTrackCount || 0) >= 3) return true;
  return false;
}

/**
 * Update selected genres for cold-start calibration fallback.
 */
export function setSelectedGenres(genres: string[]): void {
  const profile = loadTasteProfile();
  profile.selectedGenres = genres.slice(0, 8);
  for (const g of genres) {
    const key = g.trim().toLowerCase();
    profile.genreWeights[key] = (profile.genreWeights[key] || 0) + 3;
  }
  saveTasteProfile(profile);
}

/**
 * Build POST /api/music/for-you payload automatically from ALL user taste sources:
 * 1) Liked tracks / favorites (weight 5)
 * 2) User playlists including Spotify/YouTube imports (weight 4)
 * 3) Recent plays, history & currently playing track (weight 3-4)
 * 4) Saved YouTube tracks in library (weight 2)
 * Picks up to 8 diverse YouTube seeds (max 2 per artist), excluding disliked tracks & artists.
 */
export function getRecommendationPayload(
  likedIds: Record<string, boolean> = {},
  context: RecommendationSourceContext = {}
): RecommendationPayload {
  const profile = loadTasteProfile();
  const now = Date.now();
  const MAX_SEEDS = 8;
  const MAX_PER_ARTIST = 2;

  const dislikedSet = new Set(profile.dislikedIds);
  const dislikedArtistSet = new Set(profile.dislikedArtists);

  const isGenericArtist = (norm: string) =>
    !norm ||
    norm === 'youtube artist' ||
    norm === 'youtube audio' ||
    norm === 'unknown artist' ||
    norm === 'shared track';

  // Compute time-decayed artist affinity
  const decayedArtistScores = new Map<string, number>();
  for (const [artist, rawWeight] of Object.entries(profile.artistWeights)) {
    const norm = normalizeArtistName(artist);
    if (isGenericArtist(norm) || dislikedArtistSet.has(norm)) continue;
    const decayed = decayWeight(rawWeight, profile.artistUpdatedAt[norm], now);
    if (decayed > 0) {
      decayedArtistScores.set(norm, decayed);
    }
  }

  // Boost explicitly followed artists as a priority taste source
  if (Array.isArray(context.followedArtists)) {
    for (const fa of context.followedArtists) {
      const norm = normalizeArtistName(fa?.name || '');
      if (!norm || isGenericArtist(norm) || dislikedArtistSet.has(norm)) continue;
      decayedArtistScores.set(norm, (decayedArtistScores.get(norm) || 0) + 8);
    }
  }

  interface SeedCandidate {
    id: string;
    title: string;
    artist: string;
    artistNorm: string;
    weight: number;
    score: number;
    lastAt: number;
    isPositive: boolean;
  }

  const candidateMap = new Map<string, SeedCandidate>();

  const isLikedYt = (vid: string) => Boolean(likedIds[`yt-${vid}`] || likedIds[vid]);

  const upsertCandidate = (params: {
    videoId: string;
    title?: string;
    artist?: string;
    weight: number;
    score: number;
    lastAt?: number;
    isPositive?: boolean;
    artistAffinityBoost?: number;
  }) => {
    const vid = params.videoId;
    if (!vid || dislikedSet.has(vid)) return;

    const cleanArtist = (params.artist || '').trim();
    const artistNorm = normalizeArtistName(cleanArtist);
    if (artistNorm && dislikedArtistSet.has(artistNorm)) return;

    if (!isGenericArtist(artistNorm) && params.artistAffinityBoost && params.artistAffinityBoost > 0) {
      const prevAff = decayedArtistScores.get(artistNorm) || 0;
      decayedArtistScores.set(artistNorm, prevAff + params.artistAffinityBoost);
    }

    const cleanTitle = (params.title || '').trim();
    const existing = candidateMap.get(vid);
    if (existing) {
      existing.weight = Number(Math.max(existing.weight, params.weight).toFixed(3));
      existing.score = Math.max(existing.score, params.score) + Math.min(2, params.weight * 0.25);
      if (cleanTitle && (!existing.title || existing.title === 'YouTube Track')) {
        existing.title = cleanTitle;
      }
      if (cleanArtist && isGenericArtist(existing.artistNorm)) {
        existing.artist = cleanArtist;
        existing.artistNorm = artistNorm;
      }
      if (params.lastAt && params.lastAt > existing.lastAt) {
        existing.lastAt = params.lastAt;
      }
      if (params.isPositive) existing.isPositive = true;
    } else {
      candidateMap.set(vid, {
        id: vid,
        title: cleanTitle || 'YouTube Track',
        artist: cleanArtist || 'YouTube Artist',
        artistNorm,
        weight: Number(params.weight.toFixed(3)),
        score: params.score,
        lastAt: params.lastAt || now,
        isPositive: Boolean(params.isPositive),
      });
    }
  };

  // Build quick lookup of known metadata across all available store collections
  const trackMetaLookup = new Map<string, { title: string; artist: string }>();
  const registerMeta = (tr?: TasteTrackSource | null) => {
    if (!tr?.id) return;
    const vid = extractYtVideoId(tr.id, tr.source);
    if (!vid || trackMetaLookup.has(vid)) return;
    trackMetaLookup.set(vid, {
      title: (tr.title || '').trim(),
      artist: (tr.artist || '').trim(),
    });
  };
  registerMeta(context.currentTrack);
  (context.history || []).forEach(registerMeta);
  (context.playlists || []).forEach((pl) => (pl.tracks || []).forEach(registerMeta));
  (context.library || []).forEach(registerMeta);
  profile.recentPlays.forEach((p) => {
    if (!trackMetaLookup.has(p.videoId)) {
      trackMetaLookup.set(p.videoId, { title: p.title, artist: p.artist });
    }
  });
  profile.recentSeeds.forEach((s) => {
    const vid = extractYtVideoId(s.id);
    if (vid && !trackMetaLookup.has(vid)) {
      trackMetaLookup.set(vid, { title: s.title, artist: s.artist });
    }
  });

  // 1) Liked / Favorite tracks (highest priority: weight 5)
  for (const [rawId, isLiked] of Object.entries(likedIds)) {
    if (!isLiked) continue;
    const vid = extractYtVideoId(rawId);
    if (!vid) continue;
    const meta = trackMetaLookup.get(vid);
    upsertCandidate({
      videoId: vid,
      title: meta?.title,
      artist: meta?.artist,
      weight: 5,
      score: 50,
      lastAt: now,
      isPositive: true,
      artistAffinityBoost: 3.5,
    });
  }

  // 2) User playlists including Spotify / YouTube imports (weight 4)
  if (Array.isArray(context.playlists)) {
    for (const pl of context.playlists) {
      const tracks = Array.isArray(pl?.tracks) ? pl.tracks : [];
      for (let i = 0; i < tracks.length; i++) {
        const tr = tracks[i];
        const vid = extractYtVideoId(tr?.id, tr?.source);
        if (!vid) continue;
        const liked = isLikedYt(vid);
        upsertCandidate({
          videoId: vid,
          title: tr.title,
          artist: tr.artist,
          weight: liked ? 5 : 4,
          score: (liked ? 50 : 38) - Math.min(6, i * 0.05),
          lastAt: now - i * 1000,
          isPositive: true,
          artistAffinityBoost: 2,
        });
      }
    }
  }

  // 3a) Currently playing track (weight 4)
  if (context.currentTrack?.id) {
    const vid = extractYtVideoId(context.currentTrack.id, context.currentTrack.source);
    if (vid) {
      const liked = isLikedYt(vid);
      upsertCandidate({
        videoId: vid,
        title: context.currentTrack.title,
        artist: context.currentTrack.artist,
        weight: liked ? 5 : 4,
        score: liked ? 52 : 40,
        lastAt: now,
        isPositive: true,
        artistAffinityBoost: 2,
      });
    }
  }

  // 3b) Session history (weight 3.5)
  if (Array.isArray(context.history)) {
    for (let i = 0; i < context.history.length; i++) {
      const tr = context.history[i];
      const vid = extractYtVideoId(tr?.id, tr?.source);
      if (!vid) continue;
      const liked = isLikedYt(vid);
      upsertCandidate({
        videoId: vid,
        title: tr.title,
        artist: tr.artist,
        weight: liked ? 5 : 3.5,
        score: (liked ? 48 : 34) - Math.min(8, i * 0.4),
        lastAt: now - (i + 1) * 60_000,
        isPositive: true,
        artistAffinityBoost: 1.5,
      });
    }
  }

  // 3c) Persistent recentPlays & recentSeeds (weight 3-4, boosted to 5 if liked)
  for (const play of profile.recentPlays) {
    if (dislikedSet.has(play.videoId)) continue;
    const artistNorm = normalizeArtistName(play.artist);
    if (artistNorm && dislikedArtistSet.has(artistNorm)) continue;

    const liked = isLikedYt(play.videoId);
    const skipOnly = play.skipCount > 0 && play.completedCount === 0 && !liked;
    if (skipOnly) continue;

    const ageHours = Math.max(0, (now - play.lastPlayedAt) / (60 * 60 * 1000));
    const recency = Math.exp(-ageHours / (24 * 10));
    const baseWeight = liked ? 5 : play.completedCount > 0 ? 4 : 3;
    const engagementBonus = Math.min(1, play.completedCount * 0.25 + Math.max(0, play.playCount - 1) * 0.15);
    const weight = Math.max(3, Math.min(5, baseWeight * (0.85 + 0.15 * recency) + (liked ? 0 : engagementBonus * 0.3)));

    upsertCandidate({
      videoId: play.videoId,
      title: play.title,
      artist: play.artist,
      weight,
      score: (liked ? 50 : play.completedCount > 0 ? 36 : 28) * (0.65 + 0.35 * recency),
      lastAt: play.lastPlayedAt,
      isPositive: liked || play.completedCount > 0,
      artistAffinityBoost: liked ? 3 : 1.5,
    });
  }

  for (const seed of profile.recentSeeds) {
    const vid = extractYtVideoId(seed.id);
    if (!vid) continue;
    const liked = isLikedYt(vid);
    const ageHours = Math.max(0, (now - (seed.timestamp || now)) / (60 * 60 * 1000));
    const recency = Math.exp(-ageHours / (24 * 10));
    upsertCandidate({
      videoId: vid,
      title: seed.title,
      artist: seed.artist,
      weight: liked ? 5 : 3.5,
      score: (liked ? 48 : 32) * (0.65 + 0.35 * recency),
      lastAt: seed.timestamp || now,
      isPositive: true,
      artistAffinityBoost: 1.5,
    });
  }

  // 4) Saved YouTube tracks in library (weight 2)
  if (Array.isArray(context.library)) {
    for (let i = 0; i < context.library.length; i++) {
      const tr = context.library[i];
      const vid = extractYtVideoId(tr?.id, tr?.source);
      if (!vid) continue;
      const liked = isLikedYt(vid);
      upsertCandidate({
        videoId: vid,
        title: tr.title,
        artist: tr.artist,
        weight: liked ? 5 : 2,
        score: (liked ? 48 : 20) - Math.min(6, i * 0.05),
        lastAt: now - (i + 1) * 5000,
        isPositive: liked,
        artistAffinityBoost: 1,
      });
    }
  }

  const allCandidates = Array.from(candidateMap.values()).sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    return b.score - a.score;
  });

  const picked: SeedCandidate[] = [];
  const usedIds = new Set<string>();
  const artistCounts = new Map<string, number>();

  const canPickArtist = (artistNorm: string, maxPerArtist: number) => {
    if (!artistNorm || isGenericArtist(artistNorm)) return true;
    return (artistCounts.get(artistNorm) || 0) < maxPerArtist;
  };

  const addPicked = (cand: SeedCandidate) => {
    picked.push(cand);
    usedIds.add(cand.id);
    if (cand.artistNorm && !isGenericArtist(cand.artistNorm)) {
      artistCounts.set(cand.artistNorm, (artistCounts.get(cand.artistNorm) || 0) + 1);
    }
  };

  // Pass 1: maximize artist diversity (1 seed per artist first)
  for (const cand of allCandidates) {
    if (picked.length >= MAX_SEEDS) break;
    if (usedIds.has(cand.id)) continue;
    if (!canPickArtist(cand.artistNorm, 1)) continue;
    addPicked(cand);
  }

  // Pass 2: fill remaining slots up to 8 while never repeating an artist more than 2 times
  for (const cand of allCandidates) {
    if (picked.length >= MAX_SEEDS) break;
    if (usedIds.has(cand.id)) continue;
    if (!canPickArtist(cand.artistNorm, MAX_PER_ARTIST)) continue;
    addPicked(cand);
  }

  const favoriteArtists = Array.from(decayedArtistScores.entries())
    .filter(([artist, score]) => !isGenericArtist(artist) && !dislikedArtistSet.has(artist) && score > 0.5)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([artist]) => artist);

  const excludeIds = profile.recentPlays
    .slice(0, 20)
    .map((p) => p.videoId);

  const excludeKeySet = new Set<string>();
  for (const p of profile.recentPlays.slice(0, 30)) {
    const key = normalizeTrackDedupeKey(p.artist, p.title);
    if (key) excludeKeySet.add(key);
  }
  for (const tr of (context.history || []).slice(0, 20)) {
    const key = normalizeTrackDedupeKey(tr.artist, tr.title);
    if (key) excludeKeySet.add(key);
  }
  if (context.currentTrack) {
    const curKey = normalizeTrackDedupeKey(context.currentTrack.artist, context.currentTrack.title);
    if (curKey) excludeKeySet.add(curKey);
  }
  const excludeKeys = Array.from(excludeKeySet).slice(0, 40);

  return {
    seeds: picked.map((s) => ({
      id: s.id,
      weight: s.weight,
      title: s.title,
      artist: s.artist,
    })),
    excludeIds,
    excludeKeys,
    dislikedIds: profile.dislikedIds.slice(0, MAX_DISLIKED_IDS),
    dislikedArtists: profile.dislikedArtists.slice(0, MAX_DISLIKED_ARTISTS),
    favoriteArtists,
  };
}

/**
 * Legacy helper used when Home Stream Node is offline (Audius Direct fallback).
 */
export function getTopSeeds(): {
  seeds: { id?: string; title: string; artist: string; genre: string }[];
  excludeIds: string[];
} {
  const profile = loadTasteProfile();
  const payload = getRecommendationPayload();
  const excludeIds = [
    ...payload.dislikedIds.map((id) => `yt-${id}`),
    ...Object.keys(profile.recentlySkipped),
  ];

  const seeds: { id?: string; title: string; artist: string; genre: string }[] = payload.seeds
    .slice(0, 3)
    .map((s) => ({
      id: `yt-${s.id}`,
      title: s.title || s.id,
      artist: s.artist || 'YouTube Artist',
      genre: profile.selectedGenres[0] || 'Electronic',
    }));

  if (seeds.length < 3) {
    const fallbackMap: Record<string, { artist: string; title: string }> = {
      pop: { artist: 'The Weeknd', title: 'Blinding Lights' },
      electronic: { artist: 'Daft Punk', title: 'Instant Crush' },
      indie: { artist: 'Tame Impala', title: 'The Less I Know The Better' },
      'drum & bass': { artist: 'Pendulum', title: 'Propane Nightmares' },
      techno: { artist: 'Gesaffelstein', title: 'Opr' },
      'lo-fi': { artist: 'Nujabes', title: 'Feather' },
      ambient: { artist: 'Brian Eno', title: 'An Ending' },
      'alt rock': { artist: 'Deftones', title: 'Be Quiet and Drive' },
    };

    const chosenGenres =
      profile.selectedGenres.length > 0
        ? profile.selectedGenres
        : ['Pop', 'Electronic', 'Indie'];

    for (const g of chosenGenres) {
      if (seeds.length >= 3) break;
      const lower = g.toLowerCase();
      const meta = fallbackMap[lower] || { artist: g, title: `${g} Wave` };
      seeds.push({
        title: meta.title,
        artist: meta.artist,
        genre: g,
      });
    }
  }

  return { seeds, excludeIds };
}

/* ========================================================================= */
/*                  MONOLITH Pulse — Listening Analytics & Streak            */
/* ========================================================================= */

function getLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getTimeOfDayBucket(date = new Date()): TimeOfDayBucket {
  const h = date.getHours();
  if (h >= 5 && h < 12) return 'morning';
  if (h >= 12 && h < 18) return 'afternoon';
  if (h >= 18 && h < 23) return 'evening';
  return 'night';
}

function updateDailyStreak(stats: PulseStats, nowDate = new Date()): void {
  const today = getLocalDateKey(nowDate);
  if (!stats.lastActiveDate) {
    stats.streakDays = 1;
    stats.lastActiveDate = today;
    return;
  }
  if (stats.lastActiveDate === today) {
    if (stats.streakDays < 1) stats.streakDays = 1;
    return;
  }

  const prevMs = new Date(`${stats.lastActiveDate}T00:00:00`).getTime();
  const todayMs = new Date(`${today}T00:00:00`).getTime();
  const diffDays = Math.round((todayMs - prevMs) / (24 * 60 * 60 * 1000));
  stats.streakDays = diffDays === 1 ? Math.max(1, stats.streakDays) + 1 : 1;
  stats.lastActiveDate = today;
}

function isTrackPlayableInPulse(artist: string): boolean {
  const norm = normalizeArtistName(artist);
  return Boolean(norm && norm !== 'unknown artist' && norm !== 'youtube artist');
}

/**
 * Record a track play session start for MONOLITH Pulse (works across YouTube, Audius, and Local Vault).
 */
export function recordPulsePlayStart(track: {
  id: string;
  title: string;
  artist: string;
  coverUrl?: string;
  source?: string;
  streamUrl?: string;
  duration?: number;
}): void {
  if (!track?.id) return;
  const profile = loadTasteProfile();
  const nowDate = new Date();
  const now = nowDate.getTime();
  const ps = profile.pulseStats;

  ps.tracksPlayedCount += 1;
  updateDailyStreak(ps, nowDate);

  const validSource =
    track.source === 'youtube' ||
    track.source === 'soundcloud' ||
    track.source === 'audius' ||
    track.source === 'local'
      ? track.source
      : track.id.startsWith('yt-')
      ? 'youtube'
      : track.id.startsWith('sc-')
      ? 'soundcloud'
      : track.id.startsWith('audius-')
      ? 'audius'
      : undefined;

  const prevTrack = ps.topTrackStats[track.id];
  ps.topTrackStats[track.id] = {
    id: track.id,
    title: track.title || prevTrack?.title || 'Untitled Track',
    artist: track.artist || prevTrack?.artist || 'Unknown Artist',
    coverUrl: track.coverUrl || prevTrack?.coverUrl,
    source: validSource || prevTrack?.source,
    streamUrl: track.streamUrl || prevTrack?.streamUrl,
    duration: track.duration || prevTrack?.duration,
    plays: (prevTrack?.plays || 0) + 1,
    listenSeconds: prevTrack?.listenSeconds || 0,
    lastPlayedAt: now,
  };

  if (isTrackPlayableInPulse(track.artist)) {
    const artistKey = normalizeArtistName(track.artist);
    const prevArtist = ps.topArtistSeconds[artistKey];
    ps.topArtistSeconds[artistKey] = {
      name: track.artist.replace(/\s*-\s*Topic$/i, '').trim() || prevArtist?.name || artistKey,
      seconds: prevArtist?.seconds || 0,
      plays: (prevArtist?.plays || 0) + 1,
    };
  }

  saveTasteProfile(profile);
}

/**
 * Flush accumulated real playback seconds into MONOLITH Pulse analytics.
 */
export function recordListenTimeChunk(
  track: {
    id: string;
    title: string;
    artist: string;
    coverUrl?: string;
    source?: string;
    streamUrl?: string;
    duration?: number;
  } | null,
  secondsDelta: number,
  persistImmediately = false
): void {
  if (!track?.id || !Number.isFinite(secondsDelta) || secondsDelta <= 0) return;
  const clamped = Math.min(60, Math.max(0, Number(secondsDelta.toFixed(1))));
  if (clamped < 0.5) return;

  const profile = loadTasteProfile();
  const nowDate = new Date();
  const bucket = getTimeOfDayBucket(nowDate);
  const ps = profile.pulseStats;

  ps.totalListenSeconds = Number((ps.totalListenSeconds + clamped).toFixed(1));
  ps.timeBuckets[bucket] = Number(((ps.timeBuckets[bucket] || 0) + clamped).toFixed(1));
  updateDailyStreak(ps, nowDate);

  const validSource =
    track.source === 'youtube' ||
    track.source === 'soundcloud' ||
    track.source === 'audius' ||
    track.source === 'local'
      ? track.source
      : track.id.startsWith('yt-')
      ? 'youtube'
      : track.id.startsWith('sc-')
      ? 'soundcloud'
      : track.id.startsWith('audius-')
      ? 'audius'
      : undefined;

  const prevTrack = ps.topTrackStats[track.id];
  ps.topTrackStats[track.id] = {
    id: track.id,
    title: track.title || prevTrack?.title || 'Untitled Track',
    artist: track.artist || prevTrack?.artist || 'Unknown Artist',
    coverUrl: track.coverUrl || prevTrack?.coverUrl,
    source: validSource || prevTrack?.source,
    streamUrl: track.streamUrl || prevTrack?.streamUrl,
    duration: track.duration || prevTrack?.duration,
    plays: prevTrack?.plays || 1,
    listenSeconds: Number(((prevTrack?.listenSeconds || 0) + clamped).toFixed(1)),
    lastPlayedAt: nowDate.getTime(),
  };

  if (isTrackPlayableInPulse(track.artist)) {
    const artistKey = normalizeArtistName(track.artist);
    const prevArtist = ps.topArtistSeconds[artistKey];
    ps.topArtistSeconds[artistKey] = {
      name: track.artist.replace(/\s*-\s*Topic$/i, '').trim() || prevArtist?.name || artistKey,
      seconds: Number(((prevArtist?.seconds || 0) + clamped).toFixed(1)),
      plays: prevArtist?.plays || 1,
    };
  }

  tasteProfileDirty = true;
  ensureUnloadFlushHook();
  if (persistImmediately || Date.now() - lastTastePersistAt >= LISTEN_CHUNK_PERSIST_INTERVAL_MS) {
    flushTasteProfileNow();
  }
}

/**
 * Compute read-only snapshot of personal MONOLITH Pulse metrics for the current account.
 */
export function getPulseSnapshot(): PulseSnapshot {
  const profile = loadTasteProfile();
  const ps = profile.pulseStats || createDefaultPulseStats();

  const bucketEntries = (
    ['morning', 'afternoon', 'evening', 'night'] as TimeOfDayBucket[]
  ).map((b) => [b, ps.timeBuckets[b] || 0] as const);
  const dominantBucket = bucketEntries.sort((a, b) => b[1] - a[1])[0]?.[0] || 'night';

  // Build top tracks (merging pulse track stats with legacy recentPlays fallback if empty)
  let trackStatsList = Object.values(ps.topTrackStats);
  if (trackStatsList.length === 0 && profile.recentPlays.length > 0) {
    trackStatsList = profile.recentPlays.map((rp) => ({
      id: `yt-${rp.videoId}`,
      title: rp.title,
      artist: rp.artist,
      coverUrl: `https://i.ytimg.com/vi/${rp.videoId}/hqdefault.jpg`,
      source: 'youtube' as const,
      streamUrl: `/api/music/youtube/stream?v=${rp.videoId}`,
      plays: Math.max(1, rp.playCount),
      listenSeconds: rp.completedCount * 120 + rp.playCount * 25,
      lastPlayedAt: rp.lastPlayedAt,
    }));
  }

  const rankedTracks = [...trackStatsList].sort(
    (a, b) =>
      b.listenSeconds + b.plays * 45 - (a.listenSeconds + a.plays * 45) ||
      b.lastPlayedAt - a.lastPlayedAt
  );

  // Build top artists (combining pulse topArtistSeconds with decayed artistWeights)
  const artistMap = new Map<string, PulseArtistStat & { key: string; score: number }>();
  for (const [key, stat] of Object.entries(ps.topArtistSeconds)) {
    artistMap.set(key, {
      key,
      name: stat.name,
      seconds: stat.seconds,
      plays: stat.plays,
      score: stat.seconds + stat.plays * 30,
    });
  }
  if (artistMap.size < 5) {
    const now = Date.now();
    for (const [key, rawWeight] of Object.entries(profile.artistWeights)) {
      if (artistMap.has(key)) continue;
      const decayed = decayWeight(rawWeight, profile.artistUpdatedAt[key], now);
      if (decayed <= 0) continue;
      artistMap.set(key, {
        key,
        name: key.replace(/\b\w/g, (c) => c.toUpperCase()),
        seconds: 0,
        plays: Math.max(1, Math.round(decayed)),
        score: decayed * 20,
      });
    }
  }

  const topArtists = Array.from(artistMap.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((item) => ({
      key: item.key,
      name: item.name,
      seconds: item.seconds,
      plays: item.plays,
    }));

  return {
    totalListenSeconds: Math.round(ps.totalListenSeconds),
    tracksPlayedCount: ps.tracksPlayedCount,
    streakDays: ps.streakDays,
    lastActiveDate: ps.lastActiveDate,
    timeBuckets: { ...ps.timeBuckets },
    dominantBucket,
    topArtists,
    topTracks: rankedTracks.slice(0, 5),
    topMixTracks: rankedTracks.slice(0, 20),
  };
}

/* ========================================================================= */
/*          FOR YOU Local Auto-Shelves (Zero Extra Server Requests)          */
/* ========================================================================= */

export interface ShelfTrackItem {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
  album: string;
  genre: string;
  bpm: number;
  duration: number;
  mood: { x: number; y: number };
  tags: string[];
  coverSeed: number;
  coverUrl?: string;
  coverFallbacks?: string[];
  streamUrl?: string;
  source?: 'audius' | 'youtube' | 'soundcloud' | 'spotify' | 'demo' | 'local';
  externalUrl?: string;
  catalogMeta?: boolean;
  recommendReason?: string;
}

export interface AutoMixShelfCard {
  kind: 'replay' | 'archive';
  tracks: ShelfTrackItem[];
  collageCovers: string[];
}

export interface ShelfArtistItem {
  name: string;
  artistId?: string;
  artistUrl?: string;
  avatarUrl?: string;
  source: 'youtube' | 'soundcloud' | 'auto';
  playCount: number;
}

export interface ListenAgainShelfData {
  mix: AutoMixShelfCard;
  tracks: ShelfTrackItem[];
  artists: ShelfArtistItem[];
}

export interface ForgottenFavoritesShelfData {
  mix: AutoMixShelfCard;
  tracks: ShelfTrackItem[];
}

export interface BecauseYouListenedShelfData {
  anchorName: string;
  anchorKind: 'artist' | 'track';
  anchorCoverUrl?: string;
  tracks: ShelfTrackItem[];
}

export interface LocalShelfInput {
  profile?: TasteProfile;
  likedIds?: Record<string, boolean>;
  library?: ShelfTrackItem[];
  history?: ShelfTrackItem[];
  playlists?: Array<{ tracks?: ShelfTrackItem[] }>;
  now?: number;
}

const REPLAY_WINDOW_DAYS = 14;
const REPLAY_WINDOW_MS = REPLAY_WINDOW_DAYS * 24 * 60 * 60 * 1000;
const FORGOTTEN_MIN_AGE_MS = REPLAY_WINDOW_MS;

function hashShelfSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0) || 41;
}

function buildShelfTrackLookup(input: LocalShelfInput): Map<string, ShelfTrackItem> {
  const map = new Map<string, ShelfTrackItem>();
  const register = (tr?: ShelfTrackItem | null) => {
    if (!tr?.id) return;
    if (!map.has(tr.id)) {
      map.set(tr.id, tr);
    }
    const vid = extractYtVideoId(tr.id, tr.source);
    if (vid && !map.has(`yt-${vid}`)) {
      map.set(`yt-${vid}`, tr);
    }
  };
  for (const tr of input.library || []) register(tr);
  for (const tr of input.history || []) register(tr);
  for (const pl of input.playlists || []) {
    for (const tr of pl?.tracks || []) register(tr);
  }
  return map;
}

function historyEntryToShelfTrack(
  entry: ListeningHistoryEntry,
  lookup: Map<string, ShelfTrackItem>,
  albumLabel: string
): ShelfTrackItem | null {
  const rich = lookup.get(entry.id);
  if (rich) {
    return {
      ...rich,
      coverUrl: rich.coverUrl || entry.coverUrl,
      artistId: rich.artistId || entry.artistId,
      artistUrl: rich.artistUrl || entry.artistUrl,
      duration: rich.duration > 0 ? rich.duration : entry.duration,
    };
  }
  const streamUrl = entry.streamUrl || defaultStreamUrlForHistory(entry.id, entry.source);
  if (!streamUrl && entry.source !== 'local') return null;

  return {
    id: entry.id,
    title: entry.title,
    artist: entry.artist,
    ...(entry.artistId ? { artistId: entry.artistId } : {}),
    ...(entry.artistUrl ? { artistUrl: entry.artistUrl } : {}),
    album: albumLabel,
    genre: entry.source === 'soundcloud' ? 'SoundCloud' : 'YouTube Music',
    bpm: 0,
    duration: entry.duration || 0,
    mood: { x: 0.1, y: 0.1 },
    tags: [entry.source === 'soundcloud' ? 'soundcloud' : 'youtube'],
    coverSeed: hashShelfSeed(entry.id),
    ...(entry.coverUrl ? { coverUrl: entry.coverUrl } : {}),
    ...(streamUrl ? { streamUrl } : {}),
    source: entry.source,
  };
}

function buildDislikeSets(profile: TasteProfile): {
  dislikedIds: Set<string>;
  dislikedArtists: Set<string>;
} {
  const dislikedIds = new Set<string>();
  for (const id of profile.dislikedIds || []) {
    dislikedIds.add(id);
    dislikedIds.add(`yt-${id}`);
  }
  const dislikedArtists = new Set<string>();
  for (const a of profile.dislikedArtists || []) {
    const norm = normalizeArtistName(a);
    if (norm) dislikedArtists.add(norm);
  }
  return { dislikedIds, dislikedArtists };
}

function isHistoryEntryLiked(
  entry: ListeningHistoryEntry,
  likedIds: Record<string, boolean>
): boolean {
  if (likedIds[entry.id]) return true;
  const vid = extractYtVideoId(entry.id, entry.source);
  if (vid && (likedIds[vid] || likedIds[`yt-${vid}`])) return true;
  return false;
}

function collectCollageCovers(tracks: ShelfTrackItem[], maxCount = 4): string[] {
  const covers: string[] = [];
  const seen = new Set<string>();
  for (const tr of tracks) {
    if (!tr.coverUrl || seen.has(tr.coverUrl)) continue;
    seen.add(tr.coverUrl);
    covers.push(tr.coverUrl);
    if (covers.length >= maxCount) break;
  }
  return covers;
}

/**
 * Pure selector for the "Listen Again / Replay Radar" shelf (last 14 days, YT + SC).
 * Returns a Replay Mix auto-card (up to 25 tracks, 4 collage covers), 8-10 tracks, and 2-3 top artists.
 */
export function getListenAgainShelf(input: LocalShelfInput): ListenAgainShelfData | null {
  const profile = input.profile ?? loadTasteProfile();
  const likedIds = input.likedIds || {};
  const now = input.now ?? Date.now();
  const lookup = buildShelfTrackLookup(input);
  const { dislikedIds, dislikedArtists } = buildDislikeSets(profile);

  const recentEntries = (profile.listeningHistory || []).filter((entry) => {
    if (!entry?.id || !entry.lastPlayedAt) return false;
    if (now - entry.lastPlayedAt > REPLAY_WINDOW_MS) return false;
    const vid = extractYtVideoId(entry.id, entry.source);
    if (dislikedIds.has(entry.id) || (vid && dislikedIds.has(vid))) return false;
    const artistNorm = normalizeArtistName(entry.artist);
    if (artistNorm && dislikedArtists.has(artistNorm)) return false;
    const liked = isHistoryEntryLiked(entry, likedIds);
    const skipOnly = entry.skipCount > 0 && entry.completedCount === 0 && !liked;
    if (skipOnly) return false;
    return entry.playCount > 0 || entry.completedCount > 0 || liked;
  });

  if (recentEntries.length === 0) return null;

  const ranked = recentEntries
    .map((entry) => {
      const liked = isHistoryEntryLiked(entry, likedIds);
      const ageDays = Math.max(0, (now - entry.lastPlayedAt) / (24 * 60 * 60 * 1000));
      const recency = Math.exp(-ageDays / 7);
      const score =
        (entry.completedCount * 2.8 + entry.playCount * 1.4 + (liked ? 2.5 : 0)) *
        (0.55 + 0.45 * recency);
      return { entry, score };
    })
    .sort((a, b) => b.score - a.score || b.entry.lastPlayedAt - a.entry.lastPlayedAt);

  const mixTracks: ShelfTrackItem[] = [];
  const seenKeys = new Set<string>();
  for (const { entry } of ranked) {
    const track = historyEntryToShelfTrack(entry, lookup, 'Replay Mix');
    if (!track) continue;
    const key = normalizeTrackDedupeKey(track.artist, track.title) || track.id;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    mixTracks.push(track);
    if (mixTracks.length >= 25) break;
  }

  if (mixTracks.length === 0) return null;

  // Top 2-3 artists from last 14 days
  const artistBuckets = new Map<
    string,
    { name: string; artistId?: string; artistUrl?: string; avatarUrl?: string; source: 'youtube' | 'soundcloud' | 'auto'; score: number; playCount: number }
  >();
  for (const { entry, score } of ranked) {
    const cleanArtist = (entry.artist || '')
      .split(/,|&|\b(?:feat|ft|featuring)\b|\s\/\s/i)[0]
      ?.replace(/\s*-\s*Topic$/i, '')
      .trim();
    const norm = normalizeArtistName(cleanArtist);
    if (!norm || norm === 'unknown artist' || norm === 'youtube artist' || norm === 'soundcloud artist') {
      continue;
    }
    const prev = artistBuckets.get(norm);
    const src: 'youtube' | 'soundcloud' | 'auto' =
      entry.source === 'soundcloud' ? 'soundcloud' : 'auto';
    if (!prev) {
      artistBuckets.set(norm, {
        name: cleanArtist,
        artistId: entry.artistId,
        artistUrl: entry.artistUrl,
        avatarUrl: entry.coverUrl,
        source: src,
        score,
        playCount: Math.max(1, entry.playCount),
      });
    } else {
      prev.score += score;
      prev.playCount += Math.max(1, entry.playCount);
      if (!prev.avatarUrl && entry.coverUrl) prev.avatarUrl = entry.coverUrl;
      if (!prev.artistId && entry.artistId) prev.artistId = entry.artistId;
      if (!prev.artistUrl && entry.artistUrl) prev.artistUrl = entry.artistUrl;
    }
  }

  const artists: ShelfArtistItem[] = Array.from(artistBuckets.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((item) => {
      const copy: Partial<typeof item> = { ...item };
      delete copy.score;
      return copy as ShelfArtistItem;
    });

  return {
    mix: {
      kind: 'replay',
      tracks: mixTracks,
      collageCovers: collectCollageCovers(mixTracks, 4),
    },
    tracks: mixTracks.slice(0, 10),
    artists,
  };
}

/**
 * Pure selector for the "Forgotten Favorites / Time Capsule" shelf.
 * Includes tracks with (playCount >= 2 || isLiked) AND lastPlayedAt older than 14 days.
 * Strictly returns null if fewer than 3 tracks qualify so the shelf stays hidden.
 */
export function getForgottenFavoritesShelf(
  input: LocalShelfInput
): ForgottenFavoritesShelfData | null {
  const profile = input.profile ?? loadTasteProfile();
  const likedIds = input.likedIds || {};
  const now = input.now ?? Date.now();
  const lookup = buildShelfTrackLookup(input);
  const { dislikedIds, dislikedArtists } = buildDislikeSets(profile);

  const forgottenEntries = (profile.listeningHistory || []).filter((entry) => {
    if (!entry?.id || !entry.lastPlayedAt) return false;
    if (now - entry.lastPlayedAt <= FORGOTTEN_MIN_AGE_MS) return false;
    const vid = extractYtVideoId(entry.id, entry.source);
    if (dislikedIds.has(entry.id) || (vid && dislikedIds.has(vid))) return false;
    const artistNorm = normalizeArtistName(entry.artist);
    if (artistNorm && dislikedArtists.has(artistNorm)) return false;
    const liked = isHistoryEntryLiked(entry, likedIds);
    if (!liked && entry.playCount < 2) return false;
    const skipOnly = entry.skipCount > 0 && entry.completedCount === 0 && !liked;
    return !skipOnly;
  });

  if (forgottenEntries.length < 3) return null;

  const ranked = forgottenEntries
    .map((entry) => {
      const liked = isHistoryEntryLiked(entry, likedIds);
      const ageDays = Math.min(180, (now - entry.lastPlayedAt) / (24 * 60 * 60 * 1000));
      const score =
        entry.completedCount * 2.5 +
        entry.playCount * 1.6 +
        (liked ? 3.5 : 0) +
        Math.min(3, ageDays / 30);
      return { entry, score };
    })
    .sort((a, b) => b.score - a.score || a.entry.lastPlayedAt - b.entry.lastPlayedAt);

  const mixTracks: ShelfTrackItem[] = [];
  const seenKeys = new Set<string>();
  for (const { entry } of ranked) {
    const track = historyEntryToShelfTrack(entry, lookup, 'Archive Mix');
    if (!track) continue;
    const key = normalizeTrackDedupeKey(track.artist, track.title) || track.id;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    mixTracks.push(track);
    if (mixTracks.length >= 25) break;
  }

  if (mixTracks.length < 3) return null;

  return {
    mix: {
      kind: 'archive',
      tracks: mixTracks,
      collageCovers: collectCollageCovers(mixTracks, 4),
    },
    tracks: mixTracks.slice(0, 10),
  };
}

/**
 * Pure selector for the "Quick Picks" compact grid (8-12 deduped tracks blending fresh likes + For You).
 */
export function getQuickPicksGrid(
  input: LocalShelfInput,
  forYouTracks: ShelfTrackItem[]
): ShelfTrackItem[] {
  const profile = input.profile ?? loadTasteProfile();
  const likedIds = input.likedIds || {};
  const lookup = buildShelfTrackLookup(input);
  const { dislikedIds, dislikedArtists } = buildDislikeSets(profile);

  const out: ShelfTrackItem[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();

  const pushUnique = (tr?: ShelfTrackItem | null): boolean => {
    if (!tr?.id) return false;
    const vid = extractYtVideoId(tr.id, tr.source);
    if (dislikedIds.has(tr.id) || (vid && dislikedIds.has(vid))) return false;
    const artistNorm = normalizeArtistName(tr.artist);
    if (artistNorm && dislikedArtists.has(artistNorm)) return false;
    if (seenIds.has(tr.id) || (vid && seenIds.has(vid))) return false;
    const key = normalizeTrackDedupeKey(tr.artist, tr.title);
    if (key && seenKeys.has(key)) return false;
    seenIds.add(tr.id);
    if (vid) seenIds.add(vid);
    if (key) seenKeys.add(key);
    out.push(tr);
    return true;
  };

  // Up to 4 fresh likes first (interleaved with fresh For You below)
  const freshLikes: ShelfTrackItem[] = [];
  for (const [id, liked] of Object.entries(likedIds)) {
    if (!liked) continue;
    const found = lookup.get(id);
    if (found) {
      freshLikes.push(found);
      if (freshLikes.length >= 4) break;
    }
  }

  const freshRecs = Array.isArray(forYouTracks) ? forYouTracks : [];
  let li = 0;
  let ri = 0;
  while (out.length < 12 && (li < freshLikes.length || ri < freshRecs.length)) {
    if (ri < freshRecs.length) pushUnique(freshRecs[ri++]);
    if (out.length < 12 && ri < freshRecs.length) pushUnique(freshRecs[ri++]);
    if (out.length < 12 && li < freshLikes.length) pushUnique(freshLikes[li++]);
  }

  return out.slice(0, 12);
}

/**
 * Pure selector for 1-2 "Because you listened to <Artist/Track>" shelves built from overlapping For You tracks.
 */
export function getBecauseYouListenedShelf(
  input: LocalShelfInput,
  forYouTracks: ShelfTrackItem[]
): BecauseYouListenedShelfData[] {
  if (!Array.isArray(forYouTracks) || forYouTracks.length < 4) return [];
  const profile = input.profile ?? loadTasteProfile();
  const now = input.now ?? Date.now();

  // Rank candidate anchor artists from recent listeningHistory + recentSeeds
  const artistScores = new Map<string, { name: string; coverUrl?: string; score: number }>();
  for (const entry of profile.listeningHistory || []) {
    if (!entry?.artist) continue;
    const cleanArtist = entry.artist
      .split(/,|&|\b(?:feat|ft|featuring)\b|\s\/\s/i)[0]
      ?.replace(/\s*-\s*Topic$/i, '')
      .trim();
    const norm = normalizeArtistName(cleanArtist);
    if (!norm || norm === 'unknown artist' || norm === 'youtube artist') continue;
    const ageDays = Math.max(0, (now - (entry.lastPlayedAt || now)) / (24 * 60 * 60 * 1000));
    const recency = Math.exp(-ageDays / 14);
    const weight = (entry.completedCount * 2 + entry.playCount) * recency;
    const prev = artistScores.get(norm);
    if (!prev) {
      artistScores.set(norm, { name: cleanArtist, coverUrl: entry.coverUrl, score: weight });
    } else {
      prev.score += weight;
      if (!prev.coverUrl && entry.coverUrl) prev.coverUrl = entry.coverUrl;
    }
  }

  const anchors = Array.from(artistScores.entries())
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, 6);

  const shelves: BecauseYouListenedShelfData[] = [];
  const usedTrackIds = new Set<string>();

  for (const [normAnchor, info] of anchors) {
    if (shelves.length >= 2) break;
    const matched = forYouTracks.filter((tr) => {
      if (!tr?.id || usedTrackIds.has(tr.id)) return false;
      const trArtistNorm = normalizeArtistName(tr.artist);
      const reasonLow = (tr.recommendReason || '').toLowerCase();
      return (
        trArtistNorm.includes(normAnchor) ||
        normAnchor.includes(trArtistNorm) ||
        (normAnchor.length >= 3 && reasonLow.includes(normAnchor))
      );
    });
    if (matched.length < 2) continue;

    const shelfTracks = matched.slice(0, 8);
    for (const tr of shelfTracks) usedTrackIds.add(tr.id);
    shelves.push({
      anchorName: info.name,
      anchorKind: 'artist',
      anchorCoverUrl: info.coverUrl || shelfTracks[0]?.coverUrl,
      tracks: shelfTracks,
    });
  }

  return shelves;
}
