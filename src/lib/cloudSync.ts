// MONOLITH — Real-Time Firestore Cloud Sync & Smart Conflict Merging
'use client';

import {
  doc,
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
  loadFollowedArtistsFromStorage,
  saveFollowedArtistsToStorage,
  loadFriendUidsFromStorage,
  saveFriendUidsToStorage,
  isLegacyDemoTrack,
  isLegacyDemoTrackId,
} from './storage';
import {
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

export interface CloudPlaylistRef {
  id: string;
  name: string;
  description?: string;
  coverUrl?: string;
  collabPlaylistId?: string;
  trackIds: string[];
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
  source?: 'audius' | 'youtube' | 'demo' | 'local';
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
  return tracks.map(({ waveform, ...rest }) => rest);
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

function mergeLocalAndCloud(
  cloud: Partial<CloudProfileData> | undefined,
  local: CloudProfileData
): CloudProfileData {
  if (!cloud) return local;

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

  // 3. Merge Playlists by ID cleanly preserving custom metadata (description, coverUrl) and order
  const playlistMap = new Map<string, CloudPlaylistRef>();
  for (const pl of cloud.playlists || []) {
    if (pl?.id) {
      playlistMap.set(pl.id, {
        id: pl.id,
        name: pl.name,
        ...(pl.description ? { description: pl.description } : {}),
        ...(pl.coverUrl ? { coverUrl: pl.coverUrl } : {}),
        ...(pl.collabPlaylistId ? { collabPlaylistId: pl.collabPlaylistId } : {}),
        trackIds: (pl.trackIds || []).filter((id) => !isLegacyDemoTrackId(id)),
      });
    }
  }
  for (const pl of local.playlists || []) {
    if (pl?.id) {
      const cleanLocalIds = (pl.trackIds || []).filter((id) => !isLegacyDemoTrackId(id));
      const existing = playlistMap.get(pl.id);
      if (existing) {
        const mergedIds = [...existing.trackIds];
        cleanLocalIds.forEach((id) => {
          if (!mergedIds.includes(id)) mergedIds.push(id);
        });
        existing.trackIds = mergedIds;
        if (pl.name) existing.name = pl.name;
        if (pl.description !== undefined) existing.description = pl.description;
        if (pl.coverUrl !== undefined) existing.coverUrl = pl.coverUrl;
        if (pl.collabPlaylistId !== undefined) existing.collabPlaylistId = pl.collabPlaylistId;
      } else {
        playlistMap.set(pl.id, {
          id: pl.id,
          name: pl.name,
          ...(pl.description ? { description: pl.description } : {}),
          ...(pl.coverUrl ? { coverUrl: pl.coverUrl } : {}),
          ...(pl.collabPlaylistId ? { collabPlaylistId: pl.collabPlaylistId } : {}),
          trackIds: cleanLocalIds,
        });
      }
    }
  }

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

  // 5b. Merge Followed Artists (deduped by normalized name)
  const followedMap = new Map<string, FollowedArtist>();
  const upsertFollowed = (a?: FollowedArtist) => {
    if (!a?.name) return;
    const key = a.name.trim().toLowerCase();
    if (!key) return;
    const prev = followedMap.get(key);
    if (!prev) {
      followedMap.set(key, {
        ...(a.id ? { id: a.id } : {}),
        name: a.name.trim(),
        ...(a.thumbnail ? { thumbnail: a.thumbnail } : {}),
        followedAt: Number.isFinite(Number(a.followedAt)) ? Number(a.followedAt) : Date.now(),
      });
    } else {
      followedMap.set(key, {
        id: prev.id || a.id,
        name: prev.name,
        thumbnail: prev.thumbnail || a.thumbnail,
        followedAt: Math.max(prev.followedAt || 0, Number(a.followedAt) || 0),
      });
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
    playlists: Array.from(playlistMap.values()),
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
    playlists: rawPlaylists.map((p) => ({
      id: p.id,
      name: p.name,
      ...(p.description ? { description: p.description } : {}),
      ...(p.coverUrl ? { coverUrl: p.coverUrl } : {}),
      ...(p.collabPlaylistId ? { collabPlaylistId: p.collabPlaylistId } : {}),
      trackIds: p.trackIds || [],
    })),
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
  return sanitizeForFirestore({
    likedIds: payload.likedIds,
    playlists: payload.playlists,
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
): Promise<void> {
  if (!db) return;
  const canonical = buildCanonicalProfileSnapshot(payload);
  const fingerprint = JSON.stringify(canonical);

  if (!forceWrite && lastSyncedUid === uid && lastSyncedProfileFingerprint === fingerprint) {
    emitStatus('synced');
    return;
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
  } catch (err) {
    console.warn('[CLOUD SYNC] Firestore write error:', err);
    emitStatus('error');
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
    await setDoc(
      profileRef,
      sanitizeForFirestore({
        playbackState,
        clientId: CLIENT_ID,
        updatedAt: serverTimestamp(),
      }),
      { merge: true }
    );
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

export function startCloudSync(uid: string): void {
  if (!isFirebaseConfigured || !db) return;
  bindFirestoreNetworkListeners();
  if (activeUid === uid && unsubscribeSnapshot) return;

  stopCloudSync();
  activeUid = uid;
  hasCompletedInitialMerge = false;
  emitStatus('syncing');

  const profileRef = doc(db, 'users', uid, 'profile', 'main');

  unsubscribeSnapshot = onSnapshot(
    profileRef,
    async (snapshot) => {
      const localState = stateCollectorCallback?.() || collectFallbackFromStorage();

      if (!snapshot.exists()) {
        hasCompletedInitialMerge = true;
        await writeProfileToFirestore(uid, localState);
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
          return;
        }
        await writeProfileToFirestore(uid, merged, true);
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

      const cleanLiked: Record<string, boolean> = {};
      for (const [id, liked] of Object.entries(cloudData.likedIds || {})) {
        if (liked && !isLegacyDemoTrackId(id)) cleanLiked[id] = true;
      }
      const normalized: CloudProfileData = {
        likedIds: cleanLiked,
        playlists: (cloudData.playlists || []).map((pl) => ({
          ...pl,
          trackIds: (pl.trackIds || []).filter((id) => !isLegacyDemoTrackId(id)),
        })),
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

export function stopCloudSync(): void {
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
  if (unsubscribeSnapshot) {
    unsubscribeSnapshot();
    unsubscribeSnapshot = null;
  }
  activeUid = null;
  hasCompletedInitialMerge = false;
  lastSyncedUid = null;
  lastSyncedProfileFingerprint = null;
  lastSyncedPlaybackFingerprint = null;
  emitStatus('idle');
}
