// MONOLITH — Real-Time Firestore Cloud Sync & Smart Conflict Merging
'use client';

import {
  doc,
  getDoc,
  setDoc,
  onSnapshot,
  serverTimestamp,
  disableNetwork,
  enableNetwork,
  Unsubscribe,
} from 'firebase/firestore';
import { db, isFirebaseConfigured } from './firebase';
import {
  AudioQualityMode,
  CustomDSPPreset,
  FollowedArtist,
  StoredOnlineTrack,
  loadLikedFromStorage,
  saveLikedToStorage,
  loadOnlineTracksFromStorage,
  saveOnlineTracksToStorage,
  loadCustomDSPPresetsFromStorage,
  saveCustomDSPPresetsToStorage,
  loadSettingsFromStorage,
  saveSettingsToStorage,
  loadPlaylistsFromStorage,
  loadDeletedPlaylistIdsFromStorage,
  saveDeletedPlaylistIdsToStorage,
  loadFollowedArtistsFromStorage,
  saveFollowedArtistsToStorage,
  loadFriendUidsFromStorage,
  saveFriendUidsToStorage,
  clearGuestMigrationPending,
  isLegacyDemoTrack,
  isLegacyDemoTrackId,
} from './storage';
import {
  ListeningHistoryEntry,
  RecentPlay,
  TasteProfile,
  PulseStats,
  createDefaultPulseStats,
  loadTasteProfile,
  normalizeTasteProfile,
  saveTasteProfile,
} from './tasteEngine';
import {
  UserThemeConfig,
  DEFAULT_THEME_CONFIG,
  THEME_STORAGE_KEY,
  loadThemeFromStorage,
  normalizeThemeConfig,
  saveThemeToStorage,
} from './themeEngine';
import { Locale, normalizeLocale } from './i18n/core';
import {
  normalizePlaylistImportSource,
  type PlaylistImportSource,
} from './playlistSync';
import {
  isPlaylistTombstoned,
  mergeDeletedPlaylistIds,
  mergeSyncedPlaylists,
  normalizeDeletedPlaylistIds,
} from './playlistTombstones';

export interface CloudPlaylistRef {
  id: string;
  name: string;
  description?: string;
  coverUrl?: string;
  collabPlaylistId?: string;
  importSource?: PlaylistImportSource;
  trackIds: string[];
  createdAt?: number;
  updatedAt?: number;
}

export interface HandoffTrackSnapshot {
  id: string;
  title: string;
  artist: string;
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
  bitrate?: string;
  sampleRate?: string;
}

export interface CloudPlaybackState {
  track: HandoffTrackSnapshot;
  positionSec: number;
  queueSnapshot: HandoffTrackSnapshot[];
  queueIndex: number;
  updatedAt: number;
  deviceLabel: string;
  deviceId: string;
}

export interface CloudProfileData {
  likedIds: Record<string, boolean>;
  playlists: CloudPlaylistRef[];
  deletedPlaylistIds?: Record<string, number>;
  savedOnlineTracks: Omit<StoredOnlineTrack, 'waveform'>[];
  customDspPresets: CustomDSPPreset[];
  followedArtists?: FollowedArtist[];
  friendUids?: string[];
  tasteProfile: TasteProfile;
  dspPreset: string;
  eqGains: number[];
  crossfadeDuration: number;
  autoRadio: boolean;
  autoGain?: boolean;
  preservesPitch?: boolean;
  audioQuality?: AudioQualityMode;
  autoCacheLikesWifi?: boolean;
  tasteOnboardingDone?: boolean;
  shareActivityPublicly?: boolean;
  locale?: Locale;
  hiddenSystemPlaylistIds?: string[];
  themeConfig?: UserThemeConfig;
  playbackState?: CloudPlaybackState | null;
  clientUpdatedAt?: number;
  clientId?: string;
}

export type CloudSyncStatus = 'idle' | 'syncing' | 'synced' | 'error';

const CLIENT_ID =
  typeof window !== 'undefined'
    ? `client-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`
    : 'server';

let activeUid: string | null = null;
let unsubscribeSnapshot: Unsubscribe | null = null;
let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let statusListener: ((status: CloudSyncStatus) => void) | null = null;
let handoffListener: ((state: CloudPlaybackState | null) => void) | null = null;
let remoteApplyCallback: ((data: CloudProfileData) => void) | null = null;
let stateCollectorCallback: (() => CloudProfileData | null) | null = null;
let hasCompletedInitialMerge = false;
let isApplyingRemote = false;
let lastSyncedProfileFingerprint: string | null = null;
let lastSyncedUid: string | null = null;
let lastSyncedPlaybackFingerprint: string | null = null;
let pendingGuestMigration = false;
let guestMigrationSyncedCallback: (() => void) | null = null;

export function setCloudSyncStatusListener(cb: (status: CloudSyncStatus) => void) {
  statusListener = cb;
}

export function setHandoffCandidateListener(cb: (state: CloudPlaybackState | null) => void) {
  handoffListener = cb;
}

function sanitizeForFirestore<T>(input: T): T {
  if (Array.isArray(input)) {
    return input.map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = sanitizeForFirestore(v);
      }
    }
    return out as T;
  }
  return input;
}

function emitStatus(status: CloudSyncStatus) {
  statusListener?.(status);
}

export function registerCloudSyncHooks(hooks: {
  collectLocalState: () => CloudProfileData;
  applyCloudState: (data: CloudProfileData) => void;
}) {
  stateCollectorCallback = hooks.collectLocalState;
  remoteApplyCallback = hooks.applyCloudState;
}

function stripWaveforms(
  tracks?: StoredOnlineTrack[] | null
): Omit<StoredOnlineTrack, 'waveform'>[] {
  if (!Array.isArray(tracks)) return [];
  return tracks.map((tr) => {
    const copy = { ...tr };
    delete copy.waveform;
    return copy;
  });
}

function normalizeIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );
}

function mergeNumberMaps(
  cloudMap: Record<string, number> = {},
  localMap: Record<string, number> = {}
): Record<string, number> {
  const merged: Record<string, number> = { ...cloudMap };
  for (const [k, v] of Object.entries(localMap)) {
    if (merged[k] === undefined || Math.abs(v) > Math.abs(merged[k])) {
      merged[k] = v;
    }
  }
  return merged;
}

function mergeArtistWeightsWithTimestamps(
  cloudWeights: Record<string, number> = {},
  cloudUpdated: Record<string, number> = {},
  localWeights: Record<string, number> = {},
  localUpdated: Record<string, number> = {}
): { artistWeights: Record<string, number>; artistUpdatedAt: Record<string, number> } {
  const artistWeights: Record<string, number> = { ...cloudWeights };
  const artistUpdatedAt: Record<string, number> = { ...cloudUpdated };

  for (const [k, v] of Object.entries(localWeights)) {
    const localTs = localUpdated[k] || 0;
    const cloudTs = artistUpdatedAt[k] || 0;
    if (
      artistWeights[k] === undefined ||
      localTs > cloudTs ||
      (localTs === cloudTs && Math.abs(v) > Math.abs(artistWeights[k]))
    ) {
      artistWeights[k] = v;
      if (localTs > 0) artistUpdatedAt[k] = localTs;
    }
  }

  return { artistWeights, artistUpdatedAt };
}

function mergeTasteProfiles(
  rawCloud: Partial<TasteProfile> | undefined,
  rawLocal: TasteProfile
): TasteProfile {
  const local = normalizeTasteProfile(rawLocal);
  if (!rawCloud) return local;
  const cloud = normalizeTasteProfile(rawCloud);

  // Merge recentPlays by videoId keeping cumulative max metrics & freshest timestamp
  const playMap = new Map<string, RecentPlay>();
  for (const p of [...cloud.recentPlays, ...local.recentPlays]) {
    const prev = playMap.get(p.videoId);
    if (!prev) {
      playMap.set(p.videoId, { ...p });
    } else {
      const newer = p.lastPlayedAt >= prev.lastPlayedAt ? p : prev;
      playMap.set(p.videoId, {
        videoId: p.videoId,
        title: newer.title,
        artist: newer.artist,
        playCount: Math.max(prev.playCount, p.playCount),
        completedCount: Math.max(prev.completedCount, p.completedCount),
        skipCount: Math.max(prev.skipCount, p.skipCount),
        lastPlayedAt: Math.max(prev.lastPlayedAt, p.lastPlayedAt),
      });
    }
  }
  const recentPlays = Array.from(playMap.values())
    .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt)
    .slice(0, 50);

  // Merge multi-provider listeningHistory (YT + SC, capped at 200 entries)
  const historyMap = new Map<string, ListeningHistoryEntry>();
  for (const h of [...(cloud.listeningHistory || []), ...(local.listeningHistory || [])]) {
    if (!h?.id) continue;
    const prev = historyMap.get(h.id);
    if (!prev) {
      historyMap.set(h.id, { ...h });
    } else {
      const newer = h.lastPlayedAt >= prev.lastPlayedAt ? h : prev;
      historyMap.set(h.id, {
        ...newer,
        coverUrl: newer.coverUrl || prev.coverUrl || h.coverUrl,
        artistId: newer.artistId || prev.artistId || h.artistId,
        artistUrl: newer.artistUrl || prev.artistUrl || h.artistUrl,
        streamUrl: newer.streamUrl || prev.streamUrl || h.streamUrl,
        duration: newer.duration || prev.duration || h.duration,
        playCount: Math.max(prev.playCount, h.playCount),
        completedCount: Math.max(prev.completedCount, h.completedCount),
        skipCount: Math.max(prev.skipCount, h.skipCount),
        firstPlayedAt:
          prev.firstPlayedAt > 0 && h.firstPlayedAt > 0
            ? Math.min(prev.firstPlayedAt, h.firstPlayedAt)
            : prev.firstPlayedAt || h.firstPlayedAt,
        lastPlayedAt: Math.max(prev.lastPlayedAt, h.lastPlayedAt),
      });
    }
  }
  const listeningHistory = Array.from(historyMap.values())
    .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt)
    .slice(0, 200);

  // Merge recentSeeds
  const seedMap = new Map<string, TasteProfile['recentSeeds'][number]>();
  for (const s of [...cloud.recentSeeds, ...local.recentSeeds]) {
    if (!s?.id) continue;
    const prev = seedMap.get(s.id);
    if (!prev || s.timestamp > prev.timestamp) {
      seedMap.set(s.id, s);
    }
  }
  const mergedSeeds = Array.from(seedMap.values())
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
    .slice(0, 30);

  const dislikedIds = Array.from(
    new Set([...local.dislikedIds, ...cloud.dislikedIds])
  ).slice(0, 200);

  const dislikedArtists = Array.from(
    new Set([...local.dislikedArtists, ...cloud.dislikedArtists])
  ).slice(0, 100);

  const dislikeArtistCounts: Record<string, number> = { ...cloud.dislikeArtistCounts };
  for (const [k, v] of Object.entries(local.dislikeArtistCounts)) {
    dislikeArtistCounts[k] = Math.max(dislikeArtistCounts[k] || 0, v);
  }

  const { artistWeights, artistUpdatedAt } = mergeArtistWeightsWithTimestamps(
    cloud.artistWeights,
    cloud.artistUpdatedAt,
    local.artistWeights,
    local.artistUpdatedAt
  );

  const genreSet = new Set<string>([
    ...(cloud.selectedGenres || []),
    ...(local.selectedGenres || []),
  ]);

  // Merge Pulse analytics keeping cumulative peaks cleanly across devices
  const cp = cloud.pulseStats || createDefaultPulseStats();
  const lp = local.pulseStats || createDefaultPulseStats();
  const mergedTrackStats = { ...cp.topTrackStats };
  for (const [id, lStat] of Object.entries(lp.topTrackStats || {})) {
    const cStat = mergedTrackStats[id];
    if (!cStat) {
      mergedTrackStats[id] = lStat;
    } else {
      const newer = (lStat.lastPlayedAt || 0) >= (cStat.lastPlayedAt || 0) ? lStat : cStat;
      mergedTrackStats[id] = {
        ...newer,
        plays: Math.max(cStat.plays || 0, lStat.plays || 0),
        listenSeconds: Math.max(cStat.listenSeconds || 0, lStat.listenSeconds || 0),
        lastPlayedAt: Math.max(cStat.lastPlayedAt || 0, lStat.lastPlayedAt || 0),
      };
    }
  }

  const mergedArtistSeconds = { ...cp.topArtistSeconds };
  for (const [k, lArt] of Object.entries(lp.topArtistSeconds || {})) {
    const cArt = mergedArtistSeconds[k];
    if (!cArt) {
      mergedArtistSeconds[k] = lArt;
    } else {
      mergedArtistSeconds[k] = {
        name: lArt.name || cArt.name,
        seconds: Math.max(cArt.seconds || 0, lArt.seconds || 0),
        plays: Math.max(cArt.plays || 0, lArt.plays || 0),
      };
    }
  }

  const latestActiveDate =
    (lp.lastActiveDate || '') >= (cp.lastActiveDate || '') ? lp.lastActiveDate : cp.lastActiveDate;
  const mergedStreak =
    lp.lastActiveDate === cp.lastActiveDate
      ? Math.max(lp.streakDays || 0, cp.streakDays || 0)
      : (lp.lastActiveDate || '') > (cp.lastActiveDate || '')
      ? Math.max(lp.streakDays || 0, cp.streakDays || 0)
      : cp.streakDays || lp.streakDays || 0;

  const mergedPulse: PulseStats = {
    totalListenSeconds: Math.max(cp.totalListenSeconds || 0, lp.totalListenSeconds || 0),
    tracksPlayedCount: Math.max(cp.tracksPlayedCount || 0, lp.tracksPlayedCount || 0),
    streakDays: mergedStreak,
    lastActiveDate: latestActiveDate || '',
    timeBuckets: {
      morning: Math.max(cp.timeBuckets?.morning || 0, lp.timeBuckets?.morning || 0),
      afternoon: Math.max(cp.timeBuckets?.afternoon || 0, lp.timeBuckets?.afternoon || 0),
      evening: Math.max(cp.timeBuckets?.evening || 0, lp.timeBuckets?.evening || 0),
      night: Math.max(cp.timeBuckets?.night || 0, lp.timeBuckets?.night || 0),
    },
    topTrackStats: mergedTrackStats,
    topArtistSeconds: mergedArtistSeconds,
  };

  return normalizeTasteProfile({
    artistWeights,
    artistUpdatedAt,
    genreWeights: mergeNumberMaps(cloud.genreWeights, local.genreWeights),
    recentPlays,
    listeningHistory,
    recentSeeds: mergedSeeds,
    dislikedIds,
    dislikedArtists,
    dislikeArtistCounts,
    recentlySkipped: {
      ...cloud.recentlySkipped,
      ...local.recentlySkipped,
    },
    selectedGenres: Array.from(genreSet).slice(0, 8),
    pulseStats: mergedPulse,
  });
}

export function mergeLocalAndCloud(
  cloud: Partial<CloudProfileData> | undefined,
  local: CloudProfileData
): CloudProfileData {
  if (!cloud) {
    const cleanDeleted = normalizeDeletedPlaylistIds(local.deletedPlaylistIds);
    return {
      ...local,
      playlists: (local.playlists || []).filter((pl) => !isPlaylistTombstoned(pl, cleanDeleted)),
      deletedPlaylistIds: cleanDeleted,
    };
  }

  // 1. Merge Liked IDs (union of positive likes, excluding legacy demo IDs)
  const mergedLiked: Record<string, boolean> = {};
  for (const [id, liked] of Object.entries(cloud.likedIds || {})) {
    if (liked && !isLegacyDemoTrackId(id)) mergedLiked[id] = true;
  }
  for (const [id, liked] of Object.entries(local.likedIds || {})) {
    if (liked && !isLegacyDemoTrackId(id)) mergedLiked[id] = true;
  }

  // 2. Merge Saved Online Tracks (deduplicated, without waveform; guard against ~2x iOS Safari duration corruption)
  const tracksMap = new Map<string, Omit<StoredOnlineTrack, 'waveform'>>();
  for (const t of cloud.savedOnlineTracks || []) {
    if (t?.id && !isLegacyDemoTrack(t)) tracksMap.set(t.id, t);
  }
  for (const t of local.savedOnlineTracks || []) {
    if (!t?.id || isLegacyDemoTrack(t)) continue;
    const prev = tracksMap.get(t.id);
    if (prev) {
      const prevDur = typeof prev.duration === 'number' && Number.isFinite(prev.duration) ? prev.duration : 0;
      const localDur = typeof t.duration === 'number' && Number.isFinite(t.duration) ? t.duration : 0;
      let mergedDuration = localDur > 0 ? localDur : prevDur;
      if (prevDur >= 20 && localDur > prevDur * 1.35) {
        // Local iOS device carries an inflated (~2x) duration; preserve clean cloud duration
        mergedDuration = prevDur;
      } else if (localDur >= 20 && prevDur > localDur * 1.35) {
        // Cloud was previously poisoned with ~2x duration; heal using clean shorter local duration
        mergedDuration = localDur;
      }
      tracksMap.set(t.id, { ...t, duration: mergedDuration });
    } else {
      tracksMap.set(t.id, t);
    }
  }
  const mergedTracks = stripWaveforms(Array.from(tracksMap.values()));

  // 3. Merge Playlists with tombstones (deleted playlists stay deleted; newer updatedAt wins)
  const { playlists: mergedPlaylists, deletedPlaylistIds: mergedDeletedPlaylistIds } =
    mergeSyncedPlaylists({
      cloudPlaylists: cloud.playlists || [],
      localPlaylists: local.playlists || [],
      cloudDeleted: cloud.deletedPlaylistIds,
      localDeleted: local.deletedPlaylistIds,
      filterTrackId: (id) => !isLegacyDemoTrackId(id),
    });

  // 4. Merge Custom DSP Presets by ID
  const presetMap = new Map<string, CustomDSPPreset>();
  for (const p of cloud.customDspPresets || []) {
    if (p?.id) presetMap.set(p.id, p);
  }
  for (const p of local.customDspPresets || []) {
    if (p?.id) presetMap.set(p.id, p);
  }

  // 5. Merge Taste Profile
  const mergedTaste = mergeTasteProfiles(cloud.tasteProfile, local.tasteProfile);

  // 5b. Merge Followed Artists (deduped by artist ID or normalized name)
  const followedMap = new Map<string, FollowedArtist>();
  const followedKeyById = new Map<string, string>();
  const upsertFollowed = (a?: FollowedArtist) => {
    if (!a?.name) return;
    const cleanName = a.name.trim();
    const nameKey = cleanName.toLowerCase();
    if (!nameKey) return;
    const cleanId = typeof a.id === 'string' && a.id.trim() ? a.id.trim() : undefined;
    const targetKey = (cleanId && followedKeyById.get(cleanId)) || nameKey;
    const prev = followedMap.get(targetKey);
    if (!prev) {
      const nextEntry: FollowedArtist = {
        ...(cleanId ? { id: cleanId } : {}),
        name: cleanName,
        ...(a.thumbnail ? { thumbnail: a.thumbnail } : {}),
        followedAt: Number.isFinite(Number(a.followedAt)) ? Number(a.followedAt) : Date.now(),
      };
      followedMap.set(targetKey, nextEntry);
      if (cleanId) followedKeyById.set(cleanId, targetKey);
    } else {
      const mergedId = prev.id || cleanId;
      followedMap.set(targetKey, {
        ...(mergedId ? { id: mergedId } : {}),
        name: prev.name,
        ...(prev.thumbnail || a.thumbnail ? { thumbnail: prev.thumbnail || a.thumbnail } : {}),
        followedAt: Math.max(prev.followedAt || 0, Number(a.followedAt) || 0),
      });
      if (mergedId) followedKeyById.set(mergedId, targetKey);
    }
  };
  (cloud.followedArtists || []).forEach(upsertFollowed);
  (local.followedArtists || []).forEach(upsertFollowed);
  const mergedFollowedArtists = Array.from(followedMap.values())
    .sort((a, b) => (b.followedAt || 0) - (a.followedAt || 0))
    .slice(0, 120);

  // 5c. Merge Friend UIDs
  const mergedFriendUids = Array.from(
    new Set([...normalizeIdList(cloud.friendUids), ...normalizeIdList(local.friendUids)])
  ).slice(0, 100);

  // 6. Settings: Prefer cloud on fresh device if local is unset/default, otherwise respect cloud if present
  const localRawSettings = loadSettingsFromStorage();
  const hasLocalSettings = Object.keys(localRawSettings).length > 0;
  const hasSavedLocalTheme =
    typeof window !== 'undefined' && Boolean(localStorage.getItem(THEME_STORAGE_KEY));
  const localTheme = normalizeThemeConfig(local.themeConfig || DEFAULT_THEME_CONFIG);
  const isLocalDefaultTheme =
    JSON.stringify(localTheme) === JSON.stringify(DEFAULT_THEME_CONFIG);
  const mergedTheme = normalizeThemeConfig(
    cloud.themeConfig && (!hasSavedLocalTheme || isLocalDefaultTheme)
      ? cloud.themeConfig
      : local.themeConfig || cloud.themeConfig || DEFAULT_THEME_CONFIG
  );

  return {
    likedIds: mergedLiked,
    playlists: mergedPlaylists,
    deletedPlaylistIds: mergedDeletedPlaylistIds,
    savedOnlineTracks: mergedTracks,
    customDspPresets: Array.from(presetMap.values()),
    followedArtists: mergedFollowedArtists,
    friendUids: mergedFriendUids,
    tasteProfile: mergedTaste,
    dspPreset:
      hasLocalSettings && local.dspPreset !== 'original'
        ? local.dspPreset
        : cloud.dspPreset || local.dspPreset || 'original',
    eqGains:
      hasLocalSettings && local.eqGains.some((g) => g !== 0)
        ? local.eqGains
        : cloud.eqGains && cloud.eqGains.length === 10
        ? cloud.eqGains
        : local.eqGains,
    crossfadeDuration:
      hasLocalSettings && localRawSettings.crossfadeDuration !== undefined
        ? local.crossfadeDuration
        : cloud.crossfadeDuration ?? local.crossfadeDuration ?? 0,
    autoRadio:
      hasLocalSettings && localRawSettings.autoRadio !== undefined
        ? local.autoRadio
        : cloud.autoRadio ?? local.autoRadio ?? true,
    autoGain:
      hasLocalSettings && localRawSettings.autoGain !== undefined
        ? local.autoGain
        : cloud.autoGain ?? local.autoGain ?? false,
    preservesPitch:
      hasLocalSettings && localRawSettings.preservesPitch !== undefined
        ? local.preservesPitch
        : cloud.preservesPitch ?? local.preservesPitch ?? true,
    audioQuality:
      hasLocalSettings && localRawSettings.audioQuality
        ? localRawSettings.audioQuality
        : cloud.audioQuality === 'saver'
        ? 'saver'
        : local.audioQuality || 'high',
    autoCacheLikesWifi:
      hasLocalSettings && localRawSettings.autoCacheLikesWifi !== undefined
        ? local.autoCacheLikesWifi
        : cloud.autoCacheLikesWifi ?? local.autoCacheLikesWifi ?? false,
    tasteOnboardingDone: Boolean(cloud.tasteOnboardingDone || local.tasteOnboardingDone),
    shareActivityPublicly:
      hasLocalSettings && localRawSettings.shareActivityPublicly !== undefined
        ? local.shareActivityPublicly
        : cloud.shareActivityPublicly ?? local.shareActivityPublicly ?? true,
    locale: cloud.locale
      ? normalizeLocale(cloud.locale)
      : hasLocalSettings && localRawSettings.locale
      ? normalizeLocale(localRawSettings.locale)
      : local.locale,
    hiddenSystemPlaylistIds: Array.from(
      new Set([
        ...normalizeIdList(cloud.hiddenSystemPlaylistIds),
        ...normalizeIdList(local.hiddenSystemPlaylistIds),
      ])
    ),
    themeConfig: mergedTheme,
  };
}

function collectFallbackFromStorage(): CloudProfileData {
  const settings = loadSettingsFromStorage();
  const rawPlaylists = loadPlaylistsFromStorage();
  return {
    likedIds: loadLikedFromStorage(),
    playlists: rawPlaylists.map((p) => {
      const cleanSource = normalizePlaylistImportSource(p.importSource);
      return {
        id: p.id,
        name: p.name,
        ...(p.description ? { description: p.description } : {}),
        ...(p.coverUrl ? { coverUrl: p.coverUrl } : {}),
        ...(p.collabPlaylistId ? { collabPlaylistId: p.collabPlaylistId } : {}),
        ...(cleanSource ? { importSource: cleanSource } : {}),
        ...(p.createdAt ? { createdAt: p.createdAt } : {}),
        ...(p.updatedAt ? { updatedAt: p.updatedAt } : p.createdAt ? { updatedAt: p.createdAt } : {}),
        trackIds: p.trackIds || [],
      };
    }),
    deletedPlaylistIds: loadDeletedPlaylistIdsFromStorage(),
    savedOnlineTracks: stripWaveforms(loadOnlineTracksFromStorage()),
    customDspPresets: loadCustomDSPPresetsFromStorage(),
    followedArtists: loadFollowedArtistsFromStorage(),
    friendUids: loadFriendUidsFromStorage(),
    tasteProfile: loadTasteProfile(),
    dspPreset: settings.dspPreset || 'original',
    eqGains: settings.eqGains || [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    crossfadeDuration: settings.crossfadeDuration ?? 0,
    autoRadio: settings.autoRadio ?? true,
    autoGain: settings.autoGain ?? false,
    preservesPitch: settings.preservesPitch ?? true,
    audioQuality: settings.audioQuality === 'saver' ? 'saver' : 'high',
    autoCacheLikesWifi: settings.autoCacheLikesWifi ?? false,
    tasteOnboardingDone: Boolean(settings.tasteOnboardingDone),
    shareActivityPublicly: settings.shareActivityPublicly ?? true,
    ...(settings.locale ? { locale: normalizeLocale(settings.locale) } : {}),
    hiddenSystemPlaylistIds: normalizeIdList(settings.hiddenSystemPlaylistIds),
    themeConfig: loadThemeFromStorage(),
  };
}

function buildCanonicalProfileSnapshot(payload: CloudProfileData) {
  const cleanDeleted = normalizeDeletedPlaylistIds(payload.deletedPlaylistIds);
  const cleanPlaylists = (payload.playlists || []).filter(
    (pl) => !isPlaylistTombstoned(pl, cleanDeleted)
  );
  return sanitizeForFirestore({
    likedIds: payload.likedIds,
    playlists: cleanPlaylists,
    deletedPlaylistIds: cleanDeleted,
    savedOnlineTracks: stripWaveforms(payload.savedOnlineTracks as StoredOnlineTrack[]),
    customDspPresets: payload.customDspPresets,
    followedArtists: Array.isArray(payload.followedArtists) ? payload.followedArtists.slice(0, 120) : [],
    friendUids: normalizeIdList(payload.friendUids),
    tasteProfile: payload.tasteProfile,
    dspPreset: payload.dspPreset,
    eqGains: payload.eqGains,
    crossfadeDuration: payload.crossfadeDuration,
    autoRadio: payload.autoRadio,
    autoGain: Boolean(payload.autoGain),
    preservesPitch: payload.preservesPitch ?? true,
    audioQuality: payload.audioQuality === 'saver' ? 'saver' : 'high',
    autoCacheLikesWifi: Boolean(payload.autoCacheLikesWifi),
    tasteOnboardingDone: Boolean(payload.tasteOnboardingDone),
    shareActivityPublicly: payload.shareActivityPublicly ?? true,
    ...(payload.locale ? { locale: normalizeLocale(payload.locale) } : {}),
    hiddenSystemPlaylistIds: normalizeIdList(payload.hiddenSystemPlaylistIds),
    themeConfig: normalizeThemeConfig(payload.themeConfig || DEFAULT_THEME_CONFIG),
  });
}

function computeProfileFingerprint(payload: CloudProfileData): string {
  return JSON.stringify(buildCanonicalProfileSnapshot(payload));
}

async function writeProfileToFirestore(
  uid: string,
  payload: CloudProfileData,
  forceWrite = false
): Promise<boolean> {
  if (!db) return false;
  const canonical = buildCanonicalProfileSnapshot(payload);
  const fingerprint = JSON.stringify(canonical);

  if (!forceWrite && lastSyncedUid === uid && lastSyncedProfileFingerprint === fingerprint) {
    emitStatus('synced');
    return true;
  }

  emitStatus('syncing');
  const profileRef = doc(db, 'users', uid, 'profile', 'main');
  try {
    const payloadToWrite = {
      ...canonical,
      clientId: CLIENT_ID,
      clientUpdatedAt: Date.now(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(profileRef, payloadToWrite, {
      mergeFields: Object.keys(payloadToWrite),
    });
    lastSyncedUid = uid;
    lastSyncedProfileFingerprint = fingerprint;
    emitStatus('synced');
    return true;
  } catch (err) {
    console.warn('[CLOUD SYNC] Firestore write error:', err);
    emitStatus('error');
    return false;
  }
}

export async function writePlaybackStateNow(playbackState: CloudPlaybackState): Promise<void> {
  if (!activeUid || !db || !isFirebaseConfigured || !hasCompletedInitialMerge) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  const playbackFingerprint = `${activeUid}:${playbackState.track.id}:${Math.round(playbackState.positionSec || 0)}:${playbackState.queueIndex}`;
  if (lastSyncedPlaybackFingerprint === playbackFingerprint) {
    return;
  }

  const profileRef = doc(db, 'users', activeUid, 'profile', 'main');
  try {
    const playbackWrite = sanitizeForFirestore({
      playbackState,
      clientId: CLIENT_ID,
      updatedAt: serverTimestamp(),
    });
    await setDoc(profileRef, playbackWrite, {
      mergeFields: ['playbackState', 'clientId', 'updatedAt'],
    });
    lastSyncedPlaybackFingerprint = playbackFingerprint;
  } catch (err) {
    console.warn('[CLOUD SYNC] Playback handoff write error:', err);
  }
}

let isNetworkListenersBound = false;

function bindFirestoreNetworkListeners() {
  if (typeof window === 'undefined' || !db || isNetworkListenersBound) return;
  isNetworkListenersBound = true;

  if (!navigator.onLine) {
    disableNetwork(db).catch(() => {});
  }

  window.addEventListener('offline', () => {
    if (db) {
      disableNetwork(db).catch(() => {});
    }
  });

  window.addEventListener('online', () => {
    if (db) {
      enableNetwork(db).catch(() => {});
    }
  });
}

function hasMeaningfulLocalLibraryData(data: CloudProfileData): boolean {
  return (
    Object.values(data.likedIds || {}).some(Boolean) ||
    (data.playlists?.length || 0) > 0 ||
    (data.followedArtists?.length || 0) > 0 ||
    (data.savedOnlineTracks?.length || 0) > 0 ||
    (data.customDspPresets?.length || 0) > 0
  );
}

const RESUME_PULL_THROTTLE_MS = 15_000;
let lastResumePullAt = 0;
let resumePullInFlight = false;
let resumePullCleanup: (() => void) | null = null;

function buildNormalizedRemoteProfile(
  cloudData: CloudProfileData,
  localState: CloudProfileData
): CloudProfileData {
  const cleanLiked: Record<string, boolean> = {};
  for (const [id, liked] of Object.entries(cloudData.likedIds || {})) {
    if (liked && !isLegacyDemoTrackId(id)) cleanLiked[id] = true;
  }
  const mergedDeleted = mergeDeletedPlaylistIds(
    cloudData.deletedPlaylistIds,
    localState.deletedPlaylistIds
  );
  const filteredPlaylists = (cloudData.playlists || [])
    .filter((pl) => pl?.id && !isPlaylistTombstoned(pl, mergedDeleted))
    .map((pl) => {
      const cleanSource = normalizePlaylistImportSource(pl.importSource);
      const restPl = { ...pl };
      delete restPl.importSource;
      return {
        ...restPl,
        ...(cleanSource ? { importSource: cleanSource } : {}),
        trackIds: (pl.trackIds || []).filter((id) => !isLegacyDemoTrackId(id)),
      };
    });

  return {
    likedIds: cleanLiked,
    playlists: filteredPlaylists,
    deletedPlaylistIds: mergedDeleted,
    savedOnlineTracks: (cloudData.savedOnlineTracks || []).filter((t) => !isLegacyDemoTrack(t)),
    customDspPresets: cloudData.customDspPresets || [],
    followedArtists: Array.isArray(cloudData.followedArtists) ? cloudData.followedArtists : [],
    friendUids: normalizeIdList(cloudData.friendUids),
    tasteProfile: normalizeTasteProfile(cloudData.tasteProfile || loadTasteProfile()),
    dspPreset: cloudData.dspPreset || 'original',
    eqGains: cloudData.eqGains || [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    crossfadeDuration: cloudData.crossfadeDuration ?? 0,
    autoRadio: cloudData.autoRadio ?? true,
    autoGain: cloudData.autoGain ?? false,
    preservesPitch: cloudData.preservesPitch ?? true,
    audioQuality: cloudData.audioQuality === 'saver' ? 'saver' : 'high',
    autoCacheLikesWifi: Boolean(cloudData.autoCacheLikesWifi),
    tasteOnboardingDone: Boolean(cloudData.tasteOnboardingDone),
    shareActivityPublicly: cloudData.shareActivityPublicly ?? true,
    ...(cloudData.locale ? { locale: normalizeLocale(cloudData.locale) } : {}),
    hiddenSystemPlaylistIds: normalizeIdList(cloudData.hiddenSystemPlaylistIds),
    themeConfig: normalizeThemeConfig(cloudData.themeConfig || loadThemeFromStorage()),
  };
}

function attachResumePullListeners(uid: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !db) return;
  if (resumePullCleanup) {
    resumePullCleanup();
    resumePullCleanup = null;
  }

  const triggerPull = () => {
    if (
      activeUid !== uid ||
      !db ||
      !hasCompletedInitialMerge ||
      isApplyingRemote ||
      syncDebounceTimer !== null ||
      resumePullInFlight
    ) {
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (now - lastResumePullAt < RESUME_PULL_THROTTLE_MS) return;

    lastResumePullAt = now;
    resumePullInFlight = true;
    const profileRef = doc(db, 'users', uid, 'profile', 'main');
    void getDoc(profileRef)
      .then((snap) => {
        if (activeUid !== uid || !snap.exists() || syncDebounceTimer !== null) return;
        const cloudData = snap.data() as CloudProfileData | undefined;
        if (!cloudData || cloudData.clientId === CLIENT_ID) return;

        if (cloudData.playbackState?.track?.id) {
          handoffListener?.(cloudData.playbackState);
        }

        const localState = stateCollectorCallback?.() || collectFallbackFromStorage();
        const normalized = buildNormalizedRemoteProfile(cloudData, localState);
        const incomingFingerprint = computeProfileFingerprint(normalized);
        if (lastSyncedUid === uid && lastSyncedProfileFingerprint === incomingFingerprint) {
          return;
        }

        isApplyingRemote = true;
        try {
          persistMergedLocally(normalized);
          lastSyncedUid = uid;
          lastSyncedProfileFingerprint = incomingFingerprint;
          remoteApplyCallback?.(normalized);
          emitStatus('synced');
        } finally {
          isApplyingRemote = false;
        }
      })
      .catch(() => {})
      .finally(() => {
        resumePullInFlight = false;
      });
  };

  const onVisibility = () => {
    if (document.visibilityState === 'visible') {
      triggerPull();
    }
  };
  const onFocus = () => {
    triggerPull();
  };

  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('focus', onFocus);
  resumePullCleanup = () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('focus', onFocus);
  };
}

export function startCloudSync(
  uid: string,
  options?: {
    expectGuestMigration?: boolean;
    onGuestMigrationSynced?: () => void;
  }
): void {
  if (!isFirebaseConfigured || !db) return;
  bindFirestoreNetworkListeners();
  if (activeUid === uid && unsubscribeSnapshot) return;

  stopCloudSync();
  activeUid = uid;
  hasCompletedInitialMerge = false;
  pendingGuestMigration = Boolean(options?.expectGuestMigration);
  guestMigrationSyncedCallback = options?.onGuestMigrationSynced || null;
  emitStatus('syncing');

  const finishGuestMigrationIfNeeded = (localState: CloudProfileData) => {
    const shouldNotify = pendingGuestMigration && hasMeaningfulLocalLibraryData(localState);
    const cb = guestMigrationSyncedCallback;
    pendingGuestMigration = false;
    guestMigrationSyncedCallback = null;
    clearGuestMigrationPending();
    if (shouldNotify) {
      cb?.();
    }
  };

  const profileRef = doc(db, 'users', uid, 'profile', 'main');
  attachResumePullListeners(uid);

  unsubscribeSnapshot = onSnapshot(
    profileRef,
    async (snapshot) => {
      const localState = stateCollectorCallback?.() || collectFallbackFromStorage();

      if (!snapshot.exists()) {
        hasCompletedInitialMerge = true;
        const wrote = await writeProfileToFirestore(uid, localState);
        if (wrote) finishGuestMigrationIfNeeded(localState);
        return;
      }

      const cloudData = snapshot.data() as CloudProfileData | undefined;
      if (!cloudData) return;

      // Skip echoes from our own local writes after initial merge
      if (hasCompletedInitialMerge && cloudData.clientId === CLIENT_ID) {
        return;
      }

      if (!hasCompletedInitialMerge) {
        hasCompletedInitialMerge = true;
        const merged = mergeLocalAndCloud(cloudData, localState);

        // Apply merged profile locally without re-triggering sync loop
        isApplyingRemote = true;
        try {
          persistMergedLocally(merged);
          remoteApplyCallback?.(merged);
          if (cloudData.playbackState?.track?.id) {
            handoffListener?.(cloudData.playbackState);
          }
        } finally {
          isApplyingRemote = false;
        }

        // Write merged snapshot up only if it differs from what Firestore already stores
        const cloudFingerprint = computeProfileFingerprint(cloudData as CloudProfileData);
        const mergedFingerprint = computeProfileFingerprint(merged);
        if (cloudFingerprint === mergedFingerprint) {
          lastSyncedUid = uid;
          lastSyncedProfileFingerprint = mergedFingerprint;
          emitStatus('synced');
          finishGuestMigrationIfNeeded(localState);
          return;
        }
        const wrote = await writeProfileToFirestore(uid, merged, true);
        if (wrote) finishGuestMigrationIfNeeded(localState);
        return;
      }

      // Real-time update received from another device!
      if (snapshot.metadata.hasPendingWrites) return;

      // Always deliver playback handoff updates even when profile data is unchanged or local edits are queued
      if (cloudData.playbackState?.track?.id) {
        handoffListener?.(cloudData.playbackState);
      }

      // Do not overwrite unsaved local edits while a debounced profile write is pending
      if (syncDebounceTimer !== null) {
        return;
      }

      const normalized = buildNormalizedRemoteProfile(cloudData, localState);

      // Skip profile overwrite if only playbackState / metadata changed on another device
      const incomingFingerprint = computeProfileFingerprint(normalized);
      if (lastSyncedUid === uid && lastSyncedProfileFingerprint === incomingFingerprint) {
        return;
      }

      isApplyingRemote = true;
      try {
        persistMergedLocally(normalized);
        lastSyncedUid = uid;
        lastSyncedProfileFingerprint = incomingFingerprint;
        remoteApplyCallback?.(normalized);
        emitStatus('synced');
      } finally {
        isApplyingRemote = false;
      }
    },
    (error) => {
      console.warn('[CLOUD SYNC] Snapshot listener error:', error);
      emitStatus('error');
    }
  );
}

function persistMergedLocally(data: CloudProfileData) {
  saveLikedToStorage(data.likedIds);
  saveDeletedPlaylistIdsToStorage(data.deletedPlaylistIds || {});
  saveOnlineTracksToStorage(data.savedOnlineTracks as StoredOnlineTrack[]);
  saveCustomDSPPresetsToStorage(data.customDspPresets);
  if (Array.isArray(data.followedArtists)) {
    saveFollowedArtistsToStorage(data.followedArtists);
  }
  if (Array.isArray(data.friendUids)) {
    saveFriendUidsToStorage(data.friendUids);
  }
  saveTasteProfile(data.tasteProfile, true);
  if (data.themeConfig) {
    saveThemeToStorage(data.themeConfig);
  }
  saveSettingsToStorage({
    dspPreset: data.dspPreset,
    eqGains: data.eqGains,
    crossfadeDuration: data.crossfadeDuration,
    autoRadio: data.autoRadio,
    autoGain: data.autoGain,
    preservesPitch: data.preservesPitch,
    audioQuality: data.audioQuality === 'saver' ? 'saver' : 'high',
    autoCacheLikesWifi: Boolean(data.autoCacheLikesWifi),
    tasteOnboardingDone: Boolean(data.tasteOnboardingDone),
    shareActivityPublicly: data.shareActivityPublicly ?? true,
    ...(data.locale ? { locale: normalizeLocale(data.locale) } : {}),
    hiddenSystemPlaylistIds: normalizeIdList(data.hiddenSystemPlaylistIds),
  });
}

export function scheduleCloudSync(): void {
  if (!activeUid || !db || !isFirebaseConfigured || isApplyingRemote || !hasCompletedInitialMerge) {
    return;
  }

  if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
  emitStatus('syncing');

  syncDebounceTimer = setTimeout(() => {
    syncDebounceTimer = null;
    if (!activeUid) return;
    const payload = stateCollectorCallback?.() || collectFallbackFromStorage();
    void writeProfileToFirestore(activeUid, payload);
  }, 4500);
}

/**
 * Immediately flush profile state to Firestore bypassing the 4.5s debounce.
 * Used for destructive actions like deleting a playlist so closing the tab/PWA right after never drops the deletion.
 */
export async function flushCloudSyncNow(): Promise<boolean> {
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
  if (!activeUid || !db || !isFirebaseConfigured || isApplyingRemote || !hasCompletedInitialMerge) {
    return false;
  }
  const payload = stateCollectorCallback?.() || collectFallbackFromStorage();
  return await writeProfileToFirestore(activeUid, payload, true);
}

export function stopCloudSync(): void {
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
  if (resumePullCleanup) {
    resumePullCleanup();
    resumePullCleanup = null;
  }
  if (unsubscribeSnapshot) {
    unsubscribeSnapshot();
    unsubscribeSnapshot = null;
  }
  activeUid = null;
  hasCompletedInitialMerge = false;
  pendingGuestMigration = false;
  guestMigrationSyncedCallback = null;
  lastSyncedUid = null;
  lastSyncedProfileFingerprint = null;
  lastSyncedPlaybackFingerprint = null;
  lastResumePullAt = 0;
  resumePullInFlight = false;
  emitStatus('idle');
}
