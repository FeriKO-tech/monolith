// MONOLITH — Master Application State & Store
'use client';

import { create } from 'zustand';
import { upgradeSafeBaseCoverUrl } from './coverArt';
import { AdaptiveTrackSwitchDebouncer } from './playbackGuard';
import {
  processPlaybackForScrobble,
  resetScrobbleSession,
  clearScrobbleConfig,
} from './scrobbler';
import {
  RemoteDeviceDoc,
  resetConnectPermissionState,
} from './remoteConnect';
import type { FriendRequestDoc } from './socialProfiles';
import {
  saveLikedToStorage,
  loadLikedFromStorage,
  savePlaylistsToStorage,
  loadPlaylistsFromStorage,
  loadDeletedPlaylistIdsFromStorage,
  saveDeletedPlaylistIdsToStorage,
  saveSettingsToStorage,
  loadSettingsFromStorage,
  type EdgeColorMode,
  type EdgeVisualizerStyle,
  deleteLocalTrack,
  getLocalTrackBlob,
  getOfflineAudio,
  patchLocalTrackMetadata,
  saveOnlineTracksToStorage,
  loadOnlineTracksFromStorage,
  StoredOnlineTrack,
  CustomDSPPreset,
  FollowedArtist,
  AudioQualityMode,
  saveCustomDSPPresetsToStorage,
  loadCustomDSPPresetsFromStorage,
  saveFollowedArtistsToStorage,
  loadFollowedArtistsFromStorage,
  saveFriendUidsToStorage,
  loadFriendUidsFromStorage,
  cleanupLegacyDemoStorage,
  isLegacyDemoTrack,
  isLegacyDemoTrackId,
  clearAccountSessionStorage,
  flushPendingStorageNow,
  getLastSignedInUid,
  setLastSignedInUid,
  markGuestMigrationPending,
  hasGuestMigrationPending,
  getOrCreateDeviceId,
  getDeviceLabel,
  PersistedPlaybackSession,
  saveSessionSnapshotToStorage,
  loadSessionSnapshotFromStorage,
} from './storage';
import {
  downloadTrackOffline as cacheTrackOfflineBinary,
  getOfflineAudioUrl,
  getOfflineAudioDetails,
  revokeActiveOfflineAudioUrl,
  removeOfflineTrack as removeOfflineTrackFromVault,
  getDetailedOfflineStats,
  promoteAutoCachedTrackToPinned,
  touchOfflineTrackPlayback,
  clearAutoOfflineCache,
  clearOfflineCache as wipeOfflineCacheVault,
  patchOfflineTrackMeta,
} from './offlineCache';
import {
  cacheTrackMetaEntriesBatch,
  detectBpmFromAudioBuffer,
  detectBpmFromBlob,
  getCachedBpm,
  getCachedDuration,
  getTrackMetaFromMap,
  getTrackMetaKeyCandidates,
  loadInitialTrackMetaMap,
  normalizeMusicalBpm,
  resolveVerifiedTrackBpm,
  setCachedBpm,
  setCachedDuration,
  shouldDetectTrackBpm,
} from './bpmDetector';
import {
  SharedPlaylistSnapshot,
  hydrateSnapshotTracks,
  loadSharedPlaylistFromParams,
} from './shareUtils';
import audioEngine, { VisualizerMode, DSPPreset, StreamSourceType } from './audioEngine';
export type { VisualizerMode, DSPPreset, EdgeColorMode, EdgeVisualizerStyle };
import ambienceEngine from './ambienceEngine';
import { isIOS } from './platform';
import {
  resolveAutoVibeDspTransition,
  type AutoVibeProfileId,
  type RadarDspSnapshot,
} from './sonicRadarEngine';
import { generateSyntheticWaveform } from '@/lib/waveformUtils';
import {
  recordPlayStart,
  recordPulsePlayStart,
  recordListenTimeChunk,
  flushTasteProfileNow,
  recordCompletedListen,
  recordQuickSkip,
  recordLike,
  recordDislike,
  ingestMigratedTaste,
  loadTasteProfile,
  resetTasteProfile,
  getRecommendationPayload,
  getTopSeeds,
  extractYtVideoId,
  getListenAgainShelf,
  getForgottenFavoritesShelf,
  ShelfTrackItem,
} from './tasteEngine';
import { extractTasteProfileFromTracks } from './tasteMigration';
import type { RadioFilter } from './radioRanker';
export type { RadioFilter };
import {
  DEFAULT_MIN_ARTIST_GAP,
  isHardNonMusicTrack,
  isJunkRecommendationTrack,
  normalizePrimaryArtistKey,
  normalizeTrackDedupeKey,
  spaceTracksByArtist,
} from './trackFilterUtils';
import {
  UserThemeConfig,
  ThemePresetId,
  DynamicColorOverride,
  DEFAULT_THEME_CONFIG,
  getPresetById,
  normalizeThemeConfig,
  applyThemeToDocument,
  loadThemeFromStorage,
  saveThemeToStorage,
  clearThemeFromStorage,
  decodeThemeCode,
} from './themeEngine';
export type { UserThemeConfig, ThemePresetId };
import {
  subscribeToAuthChanges,
  consumeGoogleRedirectResult,
  isFirebaseConfigured,
} from './firebase';
import {
  getPendingInviteCode,
  redeemInviteWithNode,
  setPendingInviteCode,
} from './accessClient';
import {
  startCloudSync,
  stopCloudSync,
  scheduleCloudSync,
  flushCloudSyncNow,
  registerCloudSyncHooks,
  setCloudSyncStatusListener,
  setHandoffCandidateListener,
  writePlaybackStateNow,
  CloudSyncStatus,
  CloudProfileData,
  CloudPlaybackState,
  HandoffTrackSnapshot,
} from './cloudSync';
import {
  isPlaylistTombstoned,
  normalizeDeletedPlaylistIds,
} from './playlistTombstones';
import {
  StreamNodeStatus,
  initStreamNodeRouter,
  subscribeStreamNode,
  awaitStreamNodeResolution,
  maybeRecheckStreamNodeOnResume,
  notifyBrowserOffline,
  resolveApiUrl,
  resolveStreamUrl,
  isLocalOrigin,
  hasReachableStreamNodeCandidate,
  markStreamNodeOnline,
  cancelPendingYoutubePrefetch,
  prefetchTrackNow,
  isDataSaverActive,
  shouldSkipBackgroundPrefetch,
  resolveCatalogTrackOnNode,
  fetchYoutubePlaylist,
  fetchSpotifyPlaylist,
  fetchSoundCloudPlaylist,
} from './streamNode';
import { matchImportedTrack, type SpotifyTrackPreviewItem } from './spotifyMatch';
import {
  AUTO_SYNC_COOLDOWN_MS,
  AUTO_SYNC_SPOTIFY_BATCH_LIMIT,
  SYNC_MATCH_CONCURRENCY,
  buildExistingTrackSourceKeys,
  computePlaylistSyncDelta,
  isPlaylistAutoSyncDue,
  mergeKnownSourceKeys,
  normalizePlaylistImportSource,
  type PlaylistImportProvider,
  type PlaylistImportSource,
} from './playlistSync';
export type { PlaylistImportProvider, PlaylistImportSource };
import { buildVersionAwareDedupeKey, pickBestTrackMatch } from './trackMatchScore';
import {
  PublicSupportConfig,
  SupporterTier,
  normalizeSupporterTier,
} from './supportTypes';
export type { PublicSupportConfig, SupporterTier };
export function hasSupporterPerks(tier?: SupporterTier | null): boolean {
  return tier === 'supporter' || tier === 'founder';
}
import {
  fetchAudiusRelatedDirect,
  fetchAudiusForYouDirect,
  searchAudiusDirect,
  getHealthyAudiusHost,
} from './directProviders';
import {
  formatFirestoreSocialError,
  getDisplayNameForUser,
  hydrateSocialTrack,
} from './firestoreSocialUtils';
import {
  JamRoomDoc,
  JamTrackItem,
  JamReactionEmoji,
  RejoinableJamRoomInfo,
  JAM_CLIENT_ID,
  appendTrackToJamRoom,
  checkJamRoomStillActive,
  clearLastActiveJamRoomId,
  createJamRoomSession,
  endJamRoomSession,
  getLastActiveJamRoomId,
  joinJamRoomSession,
  leaveJamRoomSession,
  normalizeJamRoomCode,
  pushJamPlaybackState,
  saveLastActiveJamRoomId,
  scheduleJamSeekBroadcast,
  removeTrackFromJamRoom,
  sendJamChatMessage,
  sendJamReaction,
  voteSkipInJamRoom,
  stopJamRoomListeners,
  toJamTrackItem,
} from './jamEngine';
import {
  CollabPlaylistDoc,
  addTrackToCollabPlaylist,
  addTracksToCollabPlaylist,
  buildCollabInviteUrl,
  closeCollaborativePlaylist,
  createCollaborativePlaylist,
  fetchCollabPlaylistPreview,
  joinCollaborativePlaylist,
  leaveCollaborativePlaylist,
  removeTrackAtCollabPlaylist,
  reorderCollabPlaylistTracks,
  replaceCollabPlaylistTracks,
  stopCollabPlaylistsSubscription,
  subscribeUserCollabPlaylists,
  updateCollabPlaylistMeta,
} from './collabPlaylists';
import {
  Locale,
  detectBrowserLocale,
  normalizeLocale,
  applyLocaleToDocument,
  t,
} from './i18n/core';
export type { Locale };
export type { StreamNodeStatus };

export type MoodTag =
  | 'dark'
  | 'aggressive'
  | 'melancholic'
  | 'euphoric'
  | 'ambient'
  | 'energetic'
  | 'chill'
  | 'intense'
  | 'atmospheric';
export type Page =
  | 'discover'
  | 'sonic-radar'
  | 'library'
  | 'playlists'
  | 'local-drop'
  | 'artist'
  | 'album';

export interface ArtistNavTarget {
  id?: string;
  name?: string;
  source?: 'auto' | 'youtube' | 'soundcloud';
  artistUrl?: string;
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

interface EntityHistorySnapshot {
  page: Page;
  artistTarget: ArtistNavTarget | null;
  albumTargetId: string | null;
}
export type RightPanel = 'queue' | 'lyrics' | 'dsp' | null;
export type SleepTimerMode = 'off' | '15m' | '30m' | '45m' | '60m' | 'end-of-track';

export interface AuthUserInfo {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}

export interface TrackItem {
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
  tags: MoodTag[];
  coverSeed: number;
  coverUrl?: string;
  coverFallbacks?: string[];
  waveform?: number[];
  buffer?: AudioBuffer;
  streamUrl?: string;
  source?: 'audius' | 'youtube' | 'soundcloud' | 'spotify' | 'demo' | 'local';
  externalUrl?: string;
  catalogMeta?: boolean;
  bitrate?: string;
  sampleRate?: string;
  hasStoredAudio?: boolean;
  isLocal?: boolean;
  localFile?: File;
  syncedLyrics?: { time: number; text: string }[];
  plainLyrics?: string;
  recommendReason?: string;
}

export interface Playlist {
  id: string;
  name: string;
  description?: string;
  coverUrl?: string;
  collabPlaylistId?: string;
  importSource?: PlaylistImportSource;
  createdAt?: number;
  updatedAt?: number;
  tracks: TrackItem[];
}

export interface ActiveAudioMeta {
  mimeType?: string;
  sizeBytes?: number;
  fileExt?: string;
  sampleRateHz?: number;
}

export interface PlaylistDownloadState {
  completed: number;
  total: number;
  failed: number;
}

export interface PlaylistDownloadNotice {
  message: string;
  isError?: boolean;
}

export interface RadioArtistSummary {
  id: string;
  name: string;
  subscribers?: string;
  avatarUrl?: string;
  source?: 'youtube' | 'soundcloud' | 'merged';
  artistUrl?: string;
}

export interface RadioContextState {
  seedTrack: TrackItem;
  title: string;
  filter: RadioFilter;
  isActive: boolean;
  isLoading: boolean;
  similarArtists: RadioArtistSummary[];
  sourceMix?: { youtube: number; soundcloud: number };
}

export interface SessionSkipEntry {
  trackId: string;
  artist: string;
  ts: number;
}

interface MonolithState {
  // Player
  currentTrack: TrackItem | null;
  isPlaying: boolean;
  isBuffering: boolean;
  playbackError: string | null;
  sleepTimerNotice: string | null;
  playlistToast: string | null;
  standbyReady: boolean;
  audioSampleRate: number;
  currentTime: number;
  volume: number;
  isMuted: boolean;
  isShuffled: boolean;
  repeatMode: 'off' | 'all' | 'one';
  isTheaterMode: boolean;

  // Queue
  queue: TrackItem[];
  queueIndex: number;
  history: TrackItem[];
  autoRadio: boolean;
  radioContext: RadioContextState | null;
  radioFilter: RadioFilter;
  sessionSkips: SessionSkipEntry[];
  relatedTabTracks: TrackItem[];
  relatedTabArtists: RadioArtistSummary[];
  relatedTabLoading: boolean;
  relatedTabTrackId: string | null;

  // Library & Playlists
  library: TrackItem[];
  playlists: Playlist[];
  deletedPlaylistIds: Record<string, number>;
  syncingPlaylistIds: string[];
  hiddenSystemPlaylistIds: string[];
  likedIds: Record<string, boolean>;
  followedArtists: FollowedArtist[];

  // Audio Quality, Onboarding, Support & Social Layer
  audioQuality: AudioQualityMode;
  autoCacheLikesWifi: boolean;
  tasteOnboardingDone: boolean;
  shareActivityPublicly: boolean;
  friendUids: string[];
  incomingFriendRequests: FriendRequestDoc[];
  pendingFriendCode: string | null;
  isFriendsModalOpen: boolean;
  activeFriendUid: string | null;
  supporterTier: SupporterTier;
  supportConfig: PublicSupportConfig | null;
  isSupportModalOpen: boolean;

  // Offline Vault State (Pinned Manual Vault + Smart Auto-Cache)
  isOnline: boolean;
  offlineTrackIds: string[];
  pinnedOfflineIds: string[];
  autoOfflineIds: string[];
  downloadingTrackIds: string[];
  downloadProgress: Record<string, number>;
  offlineStorageBytes: number;
  pinnedStorageBytes: number;
  autoStorageBytes: number;
  autoCacheEnabled: boolean;
  playlistDownloadProgress: Record<string, PlaylistDownloadState>;
  playlistDownloadNotice: Record<string, PlaylistDownloadNotice>;
  activeAudioMeta: ActiveAudioMeta | null;

  // Cross-Device Handoff
  handoffCandidate: CloudPlaybackState | null;
  handoffDismissedAt: number;

  // Cloud Auth & Sync State
  authUser: AuthUserInfo | null;
  cloudSyncStatus: CloudSyncStatus;
  authRestrictedError: string | null;
  authPromptReason: string | null;
  isAuthModalOpen: boolean;
  isFeedbackModalOpen: boolean;
  isScrobbleModalOpen: boolean;
  connectDevices: RemoteDeviceDoc[];
  remoteTargetDeviceId: string | null;
  pendingInviteCode: string | null;
  setPendingInviteCodeState: (code: string | null) => void;

  // Stream Node Router State
  streamNodeStatus: StreamNodeStatus;
  streamNodeUrl: string;
  firestoreNodeUrl: string;
  customNodeUrl: string;
  isNodeModalOpen: boolean;

  // DSP & Effects
  dspPreset: DSPPreset;
  eqGains: number[];
  playbackRate: number;
  reverbWet: number;
  is8D: boolean;
  autoGain: boolean;
  preservesPitch: boolean;
  crossfadeDuration: number;
  autoDjEnabled: boolean;
  vocalCutEnabled: boolean;
  loopA: number | null;
  loopB: number | null;
  isAbLoopActive: boolean;
  customDSPPresets: CustomDSPPreset[];
  radarCoords: { x: number; y: number };
  radarAutoVibeEnabled: boolean;
  radarAutoVibeBaseline: RadarDspSnapshot | null;
  radarAutoVibeActiveProfile: AutoVibeProfileId | null;

  // Sleep Timer
  sleepTimerMode: SleepTimerMode;
  sleepTimerEndsAt: number | null;
  sleepTimerRemainingSec: number | null;

  // Visualizer
  visualizerMode: VisualizerMode;

  // Navigation & UI
  activePage: Page;
  artistTarget: ArtistNavTarget | null;
  albumTargetId: string | null;
  entityHistory: EntityHistorySnapshot[];
  libraryFilterTab: 'all' | 'liked' | 'offline' | 'artists';
  rightPanel: RightPanel;
  sidebarCollapsed: boolean;
  commandPaletteOpen: boolean;
  isMonochromeCover: boolean;
  tracksLoaded: boolean;
  isPulseModalOpen: boolean;
  isShortcutsModalOpen: boolean;
  isGuideModalOpen: boolean;
  isTasteMigrationOpen: boolean;
  isLaunchingMyWave: boolean;
  guideTopicId: string | null;
  isAdminModalOpen: boolean;
  isShareCardModalOpen: boolean;
  isCarModeOpen: boolean;
  edgeModeOpen: boolean;
  edgeColorMode: EdgeColorMode;
  edgeCustomColor: string;
  edgeStyle: EdgeVisualizerStyle;
  edgeThickness: number;
  edgeAndroidLockscreen: boolean;
  shareCardLinesSnapshot: string[] | null;
  incomingSharedPlaylist: SharedPlaylistSnapshot | null;

  // MONOLITH Jam (Listen Together) & Collaborative Playlists
  isJamModalOpen: boolean;
  jamRoom: JamRoomDoc | null;
  jamError: string | null;
  jamAutoplayBlocked: boolean;
  pendingJamRoomId: string | null;
  rejoinableJamRoom: RejoinableJamRoomInfo | null;
  collabPlaylists: CollabPlaylistDoc[];
  collabError: string | null;
  incomingCollabPlaylist: CollabPlaylistDoc | null;
  pendingCollabId: string | null;

  // Multi-User Theme Studio & i18n
  locale: Locale;
  setLocale: (locale: Locale) => void;
  themeConfig: UserThemeConfig;
  dynamicCoverColors: DynamicColorOverride | null;
  isThemeStudioOpen: boolean;
  setThemeStudioOpen: (open: boolean) => void;
  setThemeConfig: (patch: Partial<UserThemeConfig>) => void;
  applyThemePreset: (presetId: Exclude<ThemePresetId, 'custom'>) => void;
  resetThemeToDefault: () => void;
  importThemeFromCode: (code: string) => boolean;
  setDynamicCoverColors: (colors: DynamicColorOverride | null) => void;

  // Personalized FOR YOU & Live Discover Feed
  forYouTracks: TrackItem[];
  forYouBasedOn: string[];
  forYouColdStart: boolean;
  forYouStale: boolean;
  forYouSignalsSinceFetch: number;
  discoverFeedTracks: TrackItem[];
  trackMetaById: Record<string, { bpm?: number; duration?: number }>;
  trackMetaRevision: number;
  setDiscoverFeedTracks: (tracks: TrackItem[]) => void;
  setForYouFeed: (payload: {
    tracks: TrackItem[];
    basedOn: string[];
    coldStart: boolean;
    preserveStale?: boolean;
  }) => void;
  markForYouStale: () => void;
  removeFromForYou: (trackId: string) => void;
  mergeTrackMetaBatch: (
    items: Record<string, { bpm?: number; duration?: number }>
  ) => void;
  applyServerTrackMetadataBatch: (
    items: Record<string, { bpm?: number; duration?: number }>
  ) => void;

  // Playback Actions
  playTrack: (
    track: TrackItem,
    index?: number,
    contextQueue?: TrackItem[],
    options?: { startAtSec?: number; preserveRadioContext?: boolean }
  ) => Promise<void>;
  restoreLastSession: () => boolean;
  showPlaylistToast: (msg: string) => void;
  crossfadeToTrack: (
    track: TrackItem,
    index?: number,
    transitionMode?: 'crossfade' | 'gapless',
    contextQueue?: TrackItem[]
  ) => Promise<void>;
  togglePlay: () => Promise<void>;
  setCurrentTrack: (track: TrackItem | null) => void;
  setIsPlaying: (playing: boolean) => void;
  setIsBuffering: (buffering: boolean) => void;
  setPlaybackError: (error: string | null) => void;
  setCurrentTime: (time: number) => void;
  updateCurrentTrackDuration: (durationSec: number) => void;
  updateCurrentTrackBpm: (bpm: number, targetTrackId?: string) => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  setTheaterMode: (open: boolean) => void;

  // Queue Actions
  setQueue: (queue: TrackItem[]) => void;
  addToQueue: (track: TrackItem) => void;
  playNextInQueue: (track: TrackItem) => void;
  clearQueue: () => void;
  removeFromQueue: (index: number) => void;
  moveInQueue: (from: number, to: number) => void;
  arrangeQueueByBpmFlow: () => number;
  setQueueIndex: (index: number) => void;
  playNext: (fromNaturalEnd?: boolean) => void;
  playPrevious: () => void;
  addToHistory: (track: TrackItem) => void;
  toggleAutoRadio: () => void;
  setAutoRadio: (enabled: boolean) => void;
  startRadioForTrack: (track: TrackItem, filter?: RadioFilter) => Promise<void>;
  setRadioFilter: (filter: RadioFilter) => Promise<void>;
  saveCurrentRadioAsPlaylist: () => string | null;
  playAutoMix: (kind: 'replay' | 'archive') => Promise<void>;
  launchMyWave: (options?: { forceRefresh?: boolean }) => Promise<void>;
  toggleMyWave: () => Promise<void>;
  setTasteMigrationOpen: (open: boolean) => void;
  fetchRelatedForCurrentTrack: (force?: boolean) => Promise<void>;
  dislikeTrack: (track: TrackItem) => void;
  autoFillRadioQueue: (track: TrackItem) => Promise<void>;

  // Offline Cache & Connectivity Actions
  setIsOnline: (online: boolean) => void;
  setAutoCacheEnabled: (enabled: boolean) => void;
  setLibraryFilterTab: (tab: 'all' | 'liked' | 'offline' | 'artists') => void;
  setAudioQuality: (quality: AudioQualityMode) => void;
  setAutoCacheLikesWifi: (enabled: boolean) => void;
  setTasteOnboardingDone: (done: boolean) => void;
  setShareActivityPublicly: (enabled: boolean) => void;
  toggleFollowArtist: (artist: {
    id?: string;
    name: string;
    thumbnail?: string;
    source?: 'youtube' | 'soundcloud' | 'merged';
    artistUrl?: string;
  }) => boolean;
  addFriendUid: (uid: string) => void;
  removeFriendUid: (uid: string) => void;
  setIncomingFriendRequests: (requests: FriendRequestDoc[]) => void;
  setPendingFriendCode: (code: string | null) => void;
  setFriendsModalOpen: (open: boolean) => void;
  openFriendProfile: (uid: string | null) => void;
  setSupportModalOpen: (open: boolean) => void;
  setSupporterTier: (tier: SupporterTier) => void;
  loadSupportConfig: () => Promise<void>;
  refreshOfflineStatus: () => Promise<void>;
  downloadTrackOffline: (track: TrackItem, externalSignal?: AbortSignal) => Promise<boolean>;
  downloadPlaylistOffline: (playlistId: string, overrideTracks?: TrackItem[]) => Promise<void>;
  cancelPlaylistDownload: (playlistId: string) => void;
  removePlaylistOffline: (playlistId: string, overrideTracks?: TrackItem[]) => Promise<void>;
  removeOfflineTrack: (trackId: string) => Promise<void>;
  clearAutoCache: () => Promise<void>;
  clearAllOfflineCache: () => Promise<void>;

  // Handoff Actions
  resumeFromHandoff: () => Promise<void>;
  dismissHandoff: () => void;

  // Auth & Cloud Actions
  setAuthModalOpen: (open: boolean) => void;
  promptAuthForAction: (reason?: string | null) => void;
  setFeedbackModalOpen: (open: boolean) => void;
  setScrobbleModalOpen: (open: boolean) => void;
  setConnectDevices: (devices: RemoteDeviceDoc[]) => void;
  setRemoteTargetDeviceId: (deviceId: string | null) => void;
  setAuthRestrictedError: (err: string | null) => void;
  setNodeModalOpen: (open: boolean) => void;

  // Playlists & Sharing
  createPlaylist: (name: string, fromLiked?: boolean) => string;
  addImportedPlaylist: (
    name: string,
    tracks: TrackItem[],
    meta?: {
      description?: string;
      coverUrl?: string;
      importSource?: PlaylistImportSource;
      trainTaste?: boolean;
    }
  ) => string;
  syncPlaylistFromSource: (
    playlistId: string,
    options?: { force?: boolean }
  ) => Promise<{
    status: 'synced' | 'up_to_date' | 'skipped' | 'deferred' | 'error';
    addedCount: number;
    remainingDelta?: number;
    error?: string;
  }>;
  setPlaylistAutoSync: (playlistId: string, enabled: boolean) => void;
  unlinkPlaylistImportSource: (playlistId: string) => void;
  updatePlaylistMeta: (
    playlistId: string,
    patch: { name?: string; description?: string; coverUrl?: string }
  ) => void;
  deletePlaylist: (id: string) => void;
  hideSystemPlaylist: (id: string) => void;
  restoreSystemPlaylists: () => void;
  addTrackToPlaylist: (playlistId: string, track: TrackItem, forceDuplicate?: boolean) => boolean;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => void;
  removeTrackAtIndexFromPlaylist: (playlistId: string, index: number) => void;
  moveTrackInPlaylist: (playlistId: string, fromIndex: number, toIndex: number) => void;
  reorderPlaylistTracks: (playlistId: string, fromIndex: number, toIndex: number) => void;
  removePlaylistDuplicates: (playlistId: string) => number;
  saveQueueAsPlaylist: (name: string) => void;
  rebuildPlaylistsFromLibrary: () => void;
  setIncomingSharedPlaylist: (snapshot: SharedPlaylistSnapshot | null) => void;
  handleUrlShareParams: () => Promise<void>;

  // Library & Storage
  setLibrary: (tracks: TrackItem[]) => void;
  addToLibrary: (track: TrackItem) => void;
  saveOnlineTrackToLibrary: (track: TrackItem) => void;
  isOnlineTrackSaved: (id: string) => boolean;
  removeTrackFromVault: (trackId: string) => Promise<void>;
  deleteTrack: (trackId: string) => Promise<void>;
  toggleLike: (id: string, trackMeta?: TrackItem) => void;
  hydrateStorage: () => Promise<void>;

  // DSP & Preset Actions
  setDSPPreset: (preset: DSPPreset) => void;
  setEQGains: (gains: number[]) => void;
  setPlaybackRate: (rate: number) => void;
  setReverbWet: (wet: number) => void;
  setIs8D: (enabled: boolean) => void;
  setAutoGain: (enabled: boolean) => void;
  setPreservesPitch: (enabled: boolean) => void;
  setCrossfadeDuration: (seconds: number) => void;
  setAutoDjEnabled: (enabled: boolean) => void;
  setVocalCutEnabled: (enabled: boolean) => void;
  setLoopA: (sec: number | null) => void;
  setLoopB: (sec: number | null) => void;
  setAbLoopActive: (active: boolean) => void;
  resetAbLoop: () => void;
  saveCustomDSPPreset: (name: string) => void;
  deleteCustomDSPPreset: (id: string) => void;
  applyCustomDSPPreset: (preset: CustomDSPPreset) => void;
  setRadarCoords: (coords: { x: number; y: number }) => void;
  setRadarAutoVibeEnabled: (enabled: boolean, coords?: { x: number; y: number }) => void;
  syncRadarAutoVibeCoords: (coords: { x: number; y: number }) => void;
  launchRadarStream: (
    tracks: TrackItem[],
    startIndex?: number,
    options?: { title?: string; radioFilter?: RadioFilter }
  ) => Promise<void>;
  setVisualizerMode: (mode: VisualizerMode) => void;

  // Sleep Timer Actions
  setSleepTimer: (mode: SleepTimerMode) => void;
  cancelSleepTimer: () => void;

  // Navigation & UI
  setActivePage: (page: Page) => void;
  openArtistPage: (target: ArtistNavTarget) => void;
  openAlbumPage: (albumId: string) => void;
  goBackFromEntityPage: () => void;
  setAdminModalOpen: (open: boolean) => void;
  setRightPanel: (panel: RightPanel) => void;
  toggleRightPanel: (panel: RightPanel) => void;
  toggleSidebar: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setMonochromeCover: (mono: boolean) => void;
  setTracksLoaded: (loaded: boolean) => void;
  setPulseModalOpen: (open: boolean) => void;
  setShortcutsModalOpen: (open: boolean) => void;
  setGuideModalOpen: (open: boolean) => void;
  openGuideTopic: (topicId: string) => void;
  setShareCardModalOpen: (open: boolean, presetLines?: string[]) => void;
  setCarModeOpen: (open: boolean) => void;
  setEdgeModeOpen: (open: boolean) => void;
  setEdgeColorMode: (mode: EdgeColorMode) => void;
  setEdgeCustomColor: (color: string) => void;
  setEdgeStyle: (style: EdgeVisualizerStyle) => void;
  setEdgeThickness: (thickness: number) => void;
  setEdgeAndroidLockscreen: (enabled: boolean) => void;

  // MONOLITH Jam & Collaborative Playlists Actions
  setJamModalOpen: (open: boolean) => void;
  clearJamError: () => void;
  clearPendingJamRoom: () => void;
  rejoinLastJamRoom: () => Promise<void>;
  dismissRejoinJam: () => void;
  startJamSession: () => Promise<void>;
  joinJamRoom: (roomCode: string) => Promise<void>;
  leaveJamRoom: () => Promise<void>;
  endJamSession: () => Promise<void>;
  toggleJamAllowGuestControl: () => Promise<void>;
  addTrackToJam: (track: TrackItem) => Promise<boolean>;
  removeTrackFromJam: (index: number) => Promise<void>;
  sendJamChat: (text: string) => Promise<boolean>;
  sendJamEmojiReaction: (emoji: JamReactionEmoji) => Promise<boolean>;
  voteSkipJamTrack: () => Promise<{ voted: boolean; skipped: boolean }>;
  tapToSyncJamAudio: () => Promise<void>;

  makePlaylistCollaborative: (playlistId: string) => Promise<string | null>;
  joinIncomingCollabPlaylist: () => Promise<void>;
  dismissIncomingCollabPlaylist: () => void;
  addTrackToCollab: (collabId: string, track: TrackItem) => Promise<boolean>;
  removeTrackFromCollab: (collabId: string, index: number) => Promise<void>;
  closeCollabSharing: (collabId: string) => Promise<void>;
  leaveCollabPlaylist: (collabId: string) => Promise<void>;
  clearCollabError: () => void;

  // Derived filter
  filteredLibrary: (filters: {
    bpmRange?: [number, number];
    durationRange?: [number, number];
    moods?: MoodTag[];
    genre?: string;
    search?: string;
  }) => TrackItem[];
}

let playbackErrorTimer: NodeJS.Timeout | null = null;
let autoSkipTimer: ReturnType<typeof setTimeout> | null = null;
let consecutiveErrors = 0;
let lastHandledErrorToken = -1;
let isAutoAdvancingOnError = false;
let isAutoRadioFetching = false;
let consecutiveQuickSkips = 0;
let relatedTabRequestToken = 0;
let singleTrackRadioTimer: ReturnType<typeof setTimeout> | null = null;
let skipRebuildTimer: ReturnType<typeof setTimeout> | null = null;
let activeListenSeconds = 0;
let pendingPulseListenSeconds = 0;
let lastListenTickAt = 0;
let lastTrackAudioTime = 0;
let startedPlayingCurrentSession = false;
let hasRecordedPlayStart = false;
let hasRecordedCompletionForSession = false;
let hasTriggeredAutoCacheForSession = false;
let isStreamNodeLifecycleWired = false;
let isHydratedSubscriptionsWired = false;
let sleepTimerInterval: ReturnType<typeof setInterval> | null = null;
let sleepTimerFadeTriggered = false;
let sleepTimerNoticeTimer: ReturnType<typeof setTimeout> | null = null;
let playlistToastTimer: ReturnType<typeof setTimeout> | null = null;
let lastSessionSaveAt = 0;
let hasDirectShareLaunchParam = false;
let lastHandoffSyncAt = 0;
let lastLocalPlaybackStartedAt = 0;
const playlistDownloadAbortMap = new Map<string, AbortController>();
const backgroundAutoCacheInflight = new Set<string>();
const failedMirrorAttempts = new Set<string>();
let activePlaylistSyncId: string | null = null;
let activePlaylistSyncAbort: AbortController | null = null;
const deferredAutoSyncIds = new Set<string>();
let accountSessionGeneration = 0;

function inferStreamSourceType(track: TrackItem, isOffline: boolean): StreamSourceType {
  if (isOffline) return 'OFFLINE VAULT';
  if (track.isLocal || track.source === 'local') return 'LOCAL FILE';
  if (track.source === 'audius') return 'AUDIUS';
  if (track.source === 'soundcloud' || track.id.startsWith('sc-')) return 'SOUNDCLOUD';
  return 'YT STREAM';
}

function isNodeBackedStreamTrack(track: TrackItem): boolean {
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

function isCatalogTrackRequiringResolve(track: TrackItem): boolean {
  return (
    track.source === 'spotify' ||
    Boolean(track.catalogMeta) ||
    Boolean(track.streamUrl?.includes('/api/music/resolve-track'))
  );
}

const inflightMetadataIds = new Set<string>();
const recentMetadataSyncAt = new Map<string, number>();
const BATCH_POLL_DELAYS_MS = [
  1500, 2500, 2500, 2500, 2500, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000,
];
const MAX_BATCH_IDS_PER_REQUEST = 30;

function resolveMetadataBatchUrl(): string | null {
  if (typeof window === 'undefined') return null;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;
  const s = useMonolithStore.getState();
  const baseUrl = (s.streamNodeUrl || '').trim().replace(/\/+$/, '');
  if (!isLocalOrigin() && (s.streamNodeStatus !== 'online' || !baseUrl)) {
    return null;
  }
  return baseUrl
    ? `${baseUrl}/api/music/metadata/batch`
    : resolveApiUrl('/api/music/metadata/batch');
}

const PLAYBACK_START_PRIORITY_WINDOW_MS = 3_000;
const PLAYBACK_BUFFERING_PRIORITY_MAX_MS = 35_000;
const PLAYBACK_BUFFERING_RECHECK_MS = 1_500;

export function getPlaybackStartPriorityRemainingMs(): number {
  if (lastLocalPlaybackStartedAt <= 0) return 0;
  const elapsed = Date.now() - lastLocalPlaybackStartedAt;
  if (elapsed < 0) return 0;
  if (elapsed < PLAYBACK_START_PRIORITY_WINDOW_MS) {
    return PLAYBACK_START_PRIORITY_WINDOW_MS - elapsed;
  }
  if (elapsed < PLAYBACK_BUFFERING_PRIORITY_MAX_MS && useMonolithStore.getState().isBuffering) {
    return Math.min(PLAYBACK_BUFFERING_RECHECK_MS, PLAYBACK_BUFFERING_PRIORITY_MAX_MS - elapsed);
  }
  return 0;
}

export function isPlaybackStartingOrRecent(): boolean {
  return getPlaybackStartPriorityRemainingMs() > 0;
}

function scheduleAfterPlaybackPriority(task: () => void, isStillValid?: () => boolean): void {
  const attempt = () => {
    if (isStillValid && !isStillValid()) return;
    const deferMs = getPlaybackStartPriorityRemainingMs();
    if (deferMs > 0) {
      setTimeout(attempt, deferMs + 120);
      return;
    }
    task();
  };
  const initialDefer = getPlaybackStartPriorityRemainingMs();
  if (initialDefer > 0) {
    setTimeout(attempt, initialDefer + 120);
    return;
  }
  task();
}

function postTrackMetaUpdatesToNode(
  updates: Array<{ id: string; bpm?: number; duration?: number; verified?: boolean }>
): void {
  if (!updates.length) return;
  scheduleAfterPlaybackPriority(() => {
    const batchUrl = resolveMetadataBatchUrl();
    if (!batchUrl) return;
    fetch(batchUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updates }),
      keepalive: true,
    }).catch(() => {});
  });
}

export function startTracksMetadataSync(tracks: TrackItem[]): () => void {
  const batchUrl = resolveMetadataBatchUrl();
  if (!batchUrl || !Array.isArray(tracks) || tracks.length === 0) {
    return () => {};
  }

  const now = Date.now();
  const metaById = useMonolithStore.getState().trackMetaById;
  const missingDurationIds: string[] = [];
  const missingBpmOnlyIds: string[] = [];
  const seen = new Set<string>();

  for (const tr of tracks) {
    if (!tr?.id || tr.isLocal || tr.source === 'local') continue;
    if (seen.has(tr.id)) continue;
    seen.add(tr.id);

    const reactiveMeta = getTrackMetaFromMap(metaById, tr.id);
    const verifiedBpm =
      (reactiveMeta?.bpm && reactiveMeta.bpm > 0 ? reactiveMeta.bpm : 0) ||
      resolveVerifiedTrackBpm(tr);
    const cachedDuration =
      (reactiveMeta?.duration && reactiveMeta.duration > 0 ? reactiveMeta.duration : 0) ||
      getCachedDuration(tr.id) ||
      0;
    const verifiedDuration =
      typeof tr.duration === 'number' && Number.isFinite(tr.duration) && tr.duration > 0
        ? Math.round(tr.duration)
        : cachedDuration;

    if (verifiedBpm > 0 && verifiedDuration > 0) continue;
    if (inflightMetadataIds.has(tr.id)) continue;
    const lastChecked = recentMetadataSyncAt.get(tr.id) || 0;
    if (now - lastChecked < 15_000) continue;

    if (verifiedDuration <= 0) {
      missingDurationIds.push(tr.id);
      if (missingDurationIds.length >= MAX_BATCH_IDS_PER_REQUEST) break;
    } else if (missingBpmOnlyIds.length < MAX_BATCH_IDS_PER_REQUEST) {
      missingBpmOnlyIds.push(tr.id);
    }
  }

  const missingIds = [
    ...missingDurationIds,
    ...missingBpmOnlyIds.slice(
      0,
      Math.max(0, MAX_BATCH_IDS_PER_REQUEST - missingDurationIds.length)
    ),
  ];

  if (missingIds.length === 0) {
    return () => {};
  }

  const claimedIds = new Set<string>(missingIds);
  for (const id of missingIds) {
    inflightMetadataIds.add(id);
  }

  let cancelled = false;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;

  const releaseIds = (ids: Iterable<string>, stampCooldown: boolean) => {
    const doneAt = Date.now();
    for (const id of ids) {
      inflightMetadataIds.delete(id);
      claimedIds.delete(id);
      if (stampCooldown) {
        recentMetadataSyncAt.set(id, doneAt);
      }
    }
  };

  const runBatchAttempt = async (idsToQuery: string[], pollIdx: number) => {
    if (cancelled || idsToQuery.length === 0) {
      releaseIds(idsToQuery, false);
      return;
    }

    // Never compete for VPS CPU with track startup during the first 3000ms after clicking play
    const priorityDeferMs = getPlaybackStartPriorityRemainingMs();
    if (priorityDeferMs > 0) {
      pollTimer = setTimeout(() => {
        pollTimer = null;
        void runBatchAttempt(idsToQuery, pollIdx);
      }, priorityDeferMs + 150);
      return;
    }

    const activeUrl = resolveMetadataBatchUrl();
    if (!activeUrl) {
      releaseIds(claimedIds, false);
      return;
    }

    const controller = new AbortController();
    activeController = controller;

    try {
      const res = await fetch(activeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: idsToQuery.slice(0, MAX_BATCH_IDS_PER_REQUEST) }),
        signal: controller.signal,
      });

      if (!res.ok) {
        releaseIds(claimedIds, true);
        return;
      }

      const data = (await res.json().catch(() => null)) as {
        items?: Record<string, { bpm?: number; duration?: number }>;
        pending?: unknown;
      } | null;

      if (cancelled) {
        releaseIds(claimedIds, false);
        return;
      }

      if (data?.items && typeof data.items === 'object' && Object.keys(data.items).length > 0) {
        useMonolithStore.getState().mergeTrackMetaBatch(data.items);
      }

      const pendingSet = new Set<string>(
        Array.isArray(data?.pending)
          ? data.pending.filter((id): id is string => typeof id === 'string')
          : []
      );

      const completedNow: string[] = [];
      const remainingPending: string[] = [];
      for (const id of idsToQuery) {
        if (!claimedIds.has(id)) continue;
        if (pendingSet.has(id)) {
          remainingPending.push(id);
        } else {
          completedNow.push(id);
        }
      }
      if (completedNow.length > 0) {
        releaseIds(completedNow, true);
      }

      if (remainingPending.length === 0 || pollIdx >= BATCH_POLL_DELAYS_MS.length) {
        releaseIds(claimedIds, true);
        return;
      }

      const delayMs = BATCH_POLL_DELAYS_MS[pollIdx];
      pollTimer = setTimeout(() => {
        pollTimer = null;
        void runBatchAttempt(remainingPending, pollIdx + 1);
      }, delayMs);
    } catch {
      releaseIds(claimedIds, !cancelled);
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
    }
  };

  void runBatchAttempt(missingIds, 0);

  return () => {
    cancelled = true;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (activeController) {
      try {
        activeController.abort();
      } catch {}
      activeController = null;
    }
    releaseIds(claimedIds, false);
  };
}

function hydrateTrackWithCachedBpm<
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

function scheduleOfflineBpmAnalysis(
  track: TrackItem,
  reqId: number,
  get: () => MonolithState
): void {
  if (!shouldDetectTrackBpm(track)) {
    audioEngine.setBpmDetectionActive(false, false);
    return;
  }
  audioEngine.setBpmDetectionActive(true, true);
  void getOfflineAudio(track.id)
    .then((rec) => (rec?.blob ? detectBpmFromBlob(rec.blob) : null))
    .then((bpm) => {
      if (
        bpm &&
        reqId === playbackRequestToken &&
        get().currentTrack?.id === track.id
      ) {
        audioEngine.setBpmDetectionActive(false, false);
        get().updateCurrentTrackBpm(bpm, track.id);
      }
    })
    .catch(() => {});
}

function stripTrackForSession(track: TrackItem): PersistedPlaybackSession['track'] {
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

function persistCurrentPlaybackSessionNow(): void {
  if (typeof window === 'undefined') return;
  const s = useMonolithStore.getState();
  const track = s.currentTrack;
  if (!track || isLegacyDemoTrack(track)) return;

  const cleanQueue = s.queue.filter((t) => !isLegacyDemoTrack(t));
  let idx = cleanQueue.findIndex((t) => t.id === track.id);
  if (idx === -1 && s.queueIndex >= 0 && s.queueIndex < cleanQueue.length) {
    idx = s.queueIndex;
  }

  let sliceStart = 0;
  if (cleanQueue.length > 40 && idx >= 0) {
    sliceStart = Math.max(0, Math.min(cleanQueue.length - 40, idx - 10));
  }
  const sliced = cleanQueue.slice(sliceStart, sliceStart + 40);
  const slicedIdx =
    idx >= 0 ? Math.max(0, Math.min(sliced.length - 1, idx - sliceStart)) : 0;

  const livePos =
    s.isPlaying && audioEngine.isPlaying
      ? Math.max(0, audioEngine.getCurrentTime())
      : Math.max(0, s.currentTime || 0);

  saveSessionSnapshotToStorage(s.authUser?.uid, {
    track: stripTrackForSession(track),
    queue: (sliced.length > 0 ? sliced : [track]).map(stripTrackForSession),
    queueIds: (sliced.length > 0 ? sliced : [track]).map((t) => t.id),
    queueIndex: sliced.length > 0 ? slicedIdx : 0,
    currentTime: Number(livePos.toFixed(2)),
    savedAt: Date.now(),
  });
}

function showSleepTimerPausedToast(locale: Locale): void {
  if (sleepTimerNoticeTimer) {
    clearTimeout(sleepTimerNoticeTimer);
    sleepTimerNoticeTimer = null;
  }
  useMonolithStore.setState({
    sleepTimerNotice: t(locale, 'player.sleepTimerTriggeredToast'),
  });
  sleepTimerNoticeTimer = setTimeout(() => {
    sleepTimerNoticeTimer = null;
    useMonolithStore.setState({ sleepTimerNotice: null });
  }, 4500);
}

function toHandoffSnapshot(track: TrackItem): HandoffTrackSnapshot {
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

function buildHandoffPayload(): CloudPlaybackState | null {
  const s = useMonolithStore.getState();
  const track = s.currentTrack;
  if (!track || track.isLocal || track.source === 'local' || !track.streamUrl) {
    return null;
  }

  const cleanQueue = s.queue.filter((t) => !t.isLocal && t.source !== 'local' && Boolean(t.streamUrl));
  let idx = cleanQueue.findIndex((t) => t.id === track.id);
  let sliceStart = 0;
  if (cleanQueue.length > 20 && idx >= 0) {
    sliceStart = Math.max(0, Math.min(cleanQueue.length - 20, idx - 5));
  }
  const sliced = cleanQueue.slice(sliceStart, sliceStart + 20);
  const slicedIdx = Math.max(0, sliced.findIndex((t) => t.id === track.id));

  return {
    track: toHandoffSnapshot(track),
    positionSec: Math.max(0, Math.round(s.currentTime || 0)),
    queueSnapshot: (sliced.length > 0 ? sliced : [track]).map(toHandoffSnapshot),
    queueIndex: sliced.length > 0 ? slicedIdx : 0,
    updatedAt: Date.now(),
    deviceLabel: getDeviceLabel(),
    deviceId: getOrCreateDeviceId(),
  };
}

function flushHandoffPlaybackNow(): void {
  const s = useMonolithStore.getState();
  if (!s.authUser?.uid) return;
  const payload = buildHandoffPayload();
  if (!payload) return;
  lastHandoffSyncAt = Date.now();
  writePlaybackStateNow(payload);
}

function checkSleepTimer(): void {
  const state = useMonolithStore.getState();
  if (state.sleepTimerMode === 'off') {
    return;
  }

  if (state.sleepTimerMode === 'end-of-track') {
    if (state.isPlaying && state.currentTrack && !sleepTimerFadeTriggered) {
      const dur = audioEngine.duration || state.currentTrack.duration || 0;
      const cur = audioEngine.isPlaying ? audioEngine.getCurrentTime() : state.currentTime || 0;
      const rate = Math.max(0.25, state.playbackRate || 1);
      const remainingTrackMs = ((dur - cur) / rate) * 1000;
      if (dur > 15 && remainingTrackMs <= 10000 && remainingTrackMs > 0) {
        sleepTimerFadeTriggered = true;
        audioEngine.rampMasterGain(0, remainingTrackMs / 1000);
      }
    }
    return;
  }

  if (!state.sleepTimerEndsAt) {
    return;
  }

  const remainingMs = state.sleepTimerEndsAt - Date.now();
  if (remainingMs <= 10000 && remainingMs > 0 && !sleepTimerFadeTriggered && state.isPlaying) {
    sleepTimerFadeTriggered = true;
    audioEngine.rampMasterGain(0, remainingMs / 1000);
  }

  if (remainingMs <= 0) {
    if (sleepTimerInterval) {
      clearInterval(sleepTimerInterval);
      sleepTimerInterval = null;
    }
    sleepTimerFadeTriggered = false;
    flushPulseListenBuffer(state.currentTrack);
    audioEngine.pause();
    useMonolithStore.setState({
      isPlaying: false,
      sleepTimerMode: 'off',
      sleepTimerEndsAt: null,
      sleepTimerRemainingSec: null,
    });
    persistCurrentPlaybackSessionNow();
    flushHandoffPlaybackNow();
    showSleepTimerPausedToast(state.locale);
    setTimeout(() => {
      audioEngine.rampMasterGain(1, 0.25);
    }, 180);
    return;
  }

  const nextSec = Math.max(1, Math.ceil(remainingMs / 1000));
  if (nextSec !== state.sleepTimerRemainingSec) {
    useMonolithStore.setState({ sleepTimerRemainingSec: nextSec });
  }
}

function flushPulseListenBuffer(track: TrackItem | null, persistToDisk = true): void {
  if (track && pendingPulseListenSeconds >= 0.5) {
    recordListenTimeChunk(track, pendingPulseListenSeconds, persistToDisk);
  }
  pendingPulseListenSeconds = 0;
  if (persistToDisk) {
    flushTasteProfileNow();
  }
}

let lastScrobbleCheckAt = 0;

function resetSessionListenTracking(startedPlaying = false): void {
  activeListenSeconds = 0;
  pendingPulseListenSeconds = 0;
  lastListenTickAt = 0;
  lastTrackAudioTime = 0;
  lastScrobbleCheckAt = 0;
  startedPlayingCurrentSession = startedPlaying;
  hasRecordedPlayStart = false;
  hasRecordedCompletionForSession = false;
  hasTriggeredAutoCacheForSession = false;
  resetScrobbleSession();
  audioEngine.clearAbLoop();
}

async function maybeAutoCacheCurrentTrack(track: TrackItem): Promise<void> {
  if (typeof window === 'undefined' || !track?.id || !track.streamUrl) return;
  if (track.isLocal || track.source === 'local') return;
  if (isCatalogTrackRequiringResolve(track)) return;

  const state = useMonolithStore.getState();
  if (!state.autoCacheEnabled) return;
  if (!state.isPlaying || state.isBuffering) return;
  if (state.audioQuality === 'saver' || isDataSaverActive()) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (shouldSkipBackgroundPrefetch()) return;

  // Strictly at most 1 background auto-cache download in flight at a time
  if (backgroundAutoCacheInflight.size > 0) {
    return;
  }

  if (
    state.offlineTrackIds.includes(track.id) ||
    state.downloadingTrackIds.includes(track.id)
  ) {
    return;
  }

  if (state.autoOfflineIds.includes(track.id)) {
    touchOfflineTrackPlayback(track.id);
    return;
  }

  const downloadUrl = resolveStreamUrl(track.streamUrl, {
    download: true,
    title: track.title,
    artist: track.artist,
  });
  const isNodeBacked = isNodeBackedStreamTrack(track);
  if (!downloadUrl || (isNodeBacked && !isLocalOrigin() && !hasReachableStreamNodeCandidate())) {
    return;
  }

  backgroundAutoCacheInflight.add(track.id);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 90_000);

  try {
    await cacheTrackOfflineBinary(track, downloadUrl, undefined, controller.signal, {
      sourceType: 'auto',
    });
    if (isNodeBacked && !isLocalOrigin()) {
      markStreamNodeOnline();
    }
    await useMonolithStore.getState().refreshOfflineStatus();
  } catch {
    // Background auto-cache fails silently without disturbing active playback UI
  } finally {
    clearTimeout(timeoutId);
    backgroundAutoCacheInflight.delete(track.id);
  }
}

const wifiLikeAutoCacheQueue: TrackItem[] = [];
let wifiLikeAutoCacheRunning = false;

function isWifiOrUnmeteredConnection(): boolean {
  if (typeof navigator === 'undefined') return true;
  if (!navigator.onLine) return false;
  const navConn = (
    navigator as Navigator & {
      connection?: { type?: string; effectiveType?: string; saveData?: boolean };
    }
  )?.connection;
  if (navConn?.saveData) return false;
  if (navConn?.type) {
    const t = navConn.type.toLowerCase();
    if (t === 'wifi' || t === 'ethernet') return true;
    if (t === 'cellular' || t === 'none') return false;
  }
  const ua = navigator.userAgent || '';
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  if (!isMobile) return true;
  // On mobile when Network Information API doesn't expose `type`, allow only non-2g/3g
  const eff = (navConn?.effectiveType || '').toLowerCase();
  if (eff === 'slow-2g' || eff === '2g' || eff === '3g') return false;
  return true;
}

async function processWifiLikeAutoCacheQueue(): Promise<void> {
  if (wifiLikeAutoCacheRunning) return;
  wifiLikeAutoCacheRunning = true;
  try {
    while (wifiLikeAutoCacheQueue.length > 0) {
      const nextTrack = wifiLikeAutoCacheQueue.shift();
      if (!nextTrack?.id || !nextTrack.streamUrl) continue;
      const state = useMonolithStore.getState();
      if (!state.autoCacheLikesWifi) break;
      if (!isWifiOrUnmeteredConnection()) break;
      if (state.offlineTrackIds.length >= 100) break;
      if (
        state.offlineTrackIds.includes(nextTrack.id) ||
        state.downloadingTrackIds.includes(nextTrack.id)
      ) {
        continue;
      }
      try {
        await state.downloadTrackOffline(nextTrack);
      } catch {
        // Silent background download
      }
    }
  } finally {
    wifiLikeAutoCacheRunning = false;
  }
}

function enqueueWifiLikeAutoCache(track: TrackItem): void {
  if (typeof window === 'undefined' || !track?.id || !track.streamUrl) return;
  if (track.isLocal || track.source === 'local') return;
  const state = useMonolithStore.getState();
  if (!state.autoCacheLikesWifi) return;
  if (!isWifiOrUnmeteredConnection()) return;
  if (state.offlineTrackIds.length >= 100) return;
  if (
    state.offlineTrackIds.includes(track.id) ||
    state.downloadingTrackIds.includes(track.id) ||
    wifiLikeAutoCacheQueue.some((q) => q.id === track.id)
  ) {
    return;
  }
  wifiLikeAutoCacheQueue.push(track);
  void processWifiLikeAutoCacheQueue();
}

export function buildForYouPayloadFromStore() {
  const s = useMonolithStore.getState();
  return getRecommendationPayload(s.likedIds, {
    playlists: s.playlists,
    history: s.history,
    currentTrack: s.currentTrack,
    library: s.library,
    followedArtists: s.followedArtists,
  });
}

function shelfTrackToTrackItem(tr: ShelfTrackItem): TrackItem {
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

interface DualGraphRadioResponse {
  tracks: TrackItem[];
  similarArtists: RadioArtistSummary[];
  radioTitle?: string;
  filter?: RadioFilter;
  sourceMix?: { youtube: number; soundcloud: number };
}

function collectRecentSkippedArtists(sessionSkips: SessionSkipEntry[]): string[] {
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

async function fetchDualGraphRecommendFromNode(
  seedTrack: TrackItem,
  options: {
    mode: 'radio' | 'related';
    filter?: RadioFilter;
    limit?: number;
    excludeQueue?: TrackItem[];
    skippedArtists?: string[];
  }
): Promise<DualGraphRadioResponse> {
  const s = useMonolithStore.getState();
  const filter = options.filter ?? s.radioFilter ?? 'all';
  const limit = options.limit ?? (options.mode === 'related' ? 12 : 20);

  if (s.streamNodeStatus === 'offline') {
    const direct = await fetchAudiusRelatedDirect(
      seedTrack.artist || seedTrack.genre,
      seedTrack.id,
      limit
    );
    return {
      tracks: direct,
      similarArtists: [],
      radioTitle:
        seedTrack.artist && seedTrack.title
          ? `${seedTrack.artist} - ${seedTrack.title}`
          : seedTrack.title,
      filter,
      sourceMix: { youtube: 0, soundcloud: 0 },
    };
  }

  const profile = loadTasteProfile();
  const taste = getRecommendationPayload(s.likedIds, {
    history: s.history,
    currentTrack: s.currentTrack,
    library: s.library,
    followedArtists: s.followedArtists,
  });

  const familiarIdSet = new Set<string>();
  for (const [id, liked] of Object.entries(s.likedIds)) {
    if (liked) familiarIdSet.add(id);
    if (familiarIdSet.size >= 25) break;
  }
  for (const h of profile.listeningHistory || []) {
    if (h.completedCount > 0 || h.playCount >= 2) {
      familiarIdSet.add(h.id);
    }
    if (familiarIdSet.size >= 40) break;
  }

  const familiarArtistSet = new Set<string>(taste.favoriteArtists.slice(0, 10));
  for (const fa of s.followedArtists || []) {
    if (fa?.name) familiarArtistSet.add(fa.name);
    if (familiarArtistSet.size >= 15) break;
  }

  const excludeIdSet = new Set<string>(taste.excludeIds.slice(0, 20));
  const excludeKeySet = new Set<string>(taste.excludeKeys.slice(0, 20));
  const baseExcludeQueue = options.excludeQueue ?? s.queue;
  for (const qt of baseExcludeQueue.slice(-25)) {
    if (qt?.id) excludeIdSet.add(qt.id);
    const key = normalizeTrackDedupeKey(qt.artist, qt.title);
    if (key) excludeKeySet.add(key);
  }

  const skippedArtists =
    options.skippedArtists ?? collectRecentSkippedArtists(s.sessionSkips);

  const provider =
    seedTrack.source ||
    (seedTrack.id.startsWith('sc-')
      ? 'soundcloud'
      : seedTrack.id.startsWith('yt-')
      ? 'youtube'
      : seedTrack.id.startsWith('audius-')
      ? 'audius'
      : 'auto');

  const res = await fetch(resolveApiUrl('/api/music/recommend'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: options.mode,
      seedId: seedTrack.id,
      provider,
      title: seedTrack.title,
      artist: seedTrack.artist,
      genre: seedTrack.genre,
      filter,
      limit,
      familiarIds: Array.from(familiarIdSet).slice(0, 40),
      familiarArtists: Array.from(familiarArtistSet).slice(0, 15),
      excludeIds: Array.from(excludeIdSet).slice(0, 50),
      excludeKeys: Array.from(excludeKeySet).slice(0, 40),
      dislikedIds: taste.dislikedIds.slice(0, 60),
      dislikedArtists: taste.dislikedArtists.slice(0, 35),
      skippedArtists: skippedArtists.slice(0, 15),
    }),
  });

  if (!res.ok) {
    throw new Error(`Recommend HTTP ${res.status}`);
  }
  const data = await res.json();
  return {
    tracks: Array.isArray(data?.tracks) ? (data.tracks as TrackItem[]) : [],
    similarArtists: Array.isArray(data?.similarArtists)
      ? (data.similarArtists as RadioArtistSummary[])
      : [],
    radioTitle: typeof data?.radioTitle === 'string' ? data.radioTitle : undefined,
    filter: data?.filter,
    sourceMix: data?.sourceMix,
  };
}

function filterAndSpaceRadioCandidates(
  incoming: TrackItem[],
  seedTrack: TrackItem | null,
  limit: number,
  options?: { baseQueue?: TrackItem[]; includeHistory?: boolean }
): TrackItem[] {
  if (!Array.isArray(incoming) || incoming.length === 0) return [];
  const s = useMonolithStore.getState();
  const profile = loadTasteProfile();
  const baseQueue = options?.baseQueue ?? s.queue;
  const includeHistory = options?.includeHistory ?? true;

  const excludedIds = new Set<string>();
  const excludedKeys = new Set<string>();
  const addExcludedTrack = (tr?: { id?: string; artist?: string; title?: string; source?: string } | null) => {
    if (!tr) return;
    if (tr.id) {
      excludedIds.add(tr.id);
      const vid = extractYtVideoId(tr.id, tr.source);
      if (vid) {
        excludedIds.add(vid);
        excludedIds.add(`yt-${vid}`);
      }
    }
    const key = buildVersionAwareDedupeKey(tr.artist || '', tr.title || '');
    if (key) excludedKeys.add(key);
  };

  for (const qt of baseQueue) addExcludedTrack(qt);
  if (includeHistory) {
    for (const ht of s.history.slice(0, 30)) addExcludedTrack(ht);
    for (const rp of profile.recentPlays.slice(0, 25)) {
      excludedIds.add(rp.videoId);
      excludedIds.add(`yt-${rp.videoId}`);
      const k = buildVersionAwareDedupeKey(rp.artist || '', rp.title || '');
      if (k) excludedKeys.add(k);
    }
  }
  addExcludedTrack(s.currentTrack);
  addExcludedTrack(seedTrack);

  const dislikedIdSet = new Set<string>();
  for (const id of profile.dislikedIds) {
    dislikedIdSet.add(id);
    dislikedIdSet.add(`yt-${id}`);
  }
  const dislikedArtistSet = new Set<string>();
  for (const a of profile.dislikedArtists) {
    const low = a.trim().toLowerCase();
    if (low) dislikedArtistSet.add(low);
    const prim = normalizePrimaryArtistKey(a);
    if (prim) dislikedArtistSet.add(prim);
  }

  const seedTitles = [seedTrack?.title, s.currentTrack?.title].filter((v): v is string => Boolean(v));

  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const cleanPool: TrackItem[] = [];

  for (const raw of incoming) {
    if (!raw?.id) continue;
    const vid = extractYtVideoId(raw.id, raw.source);
    if (
      dislikedIdSet.has(raw.id) ||
      (vid && dislikedIdSet.has(vid)) ||
      excludedIds.has(raw.id) ||
      (vid && excludedIds.has(vid)) ||
      seenIds.has(raw.id)
    ) {
      continue;
    }
    const aLower = (raw.artist || '').trim().toLowerCase();
    const aPrim = normalizePrimaryArtistKey(raw.artist);
    if ((aLower && dislikedArtistSet.has(aLower)) || (aPrim && dislikedArtistSet.has(aPrim))) {
      continue;
    }
    const isSc = raw.source === 'soundcloud' || raw.id.startsWith('sc-');
    const allowStyleEdits =
      isSc ||
      s.radioFilter === 'chill' ||
      s.radioFilter === 'energy' ||
      s.radioFilter === 'underground';
    if (
      allowStyleEdits
        ? isHardNonMusicTrack(raw.title, raw.duration)
        : isJunkRecommendationTrack(raw.title, raw.duration, seedTitles)
    ) {
      continue;
    }
    const dedupeKey = buildVersionAwareDedupeKey(raw.artist || '', raw.title || '');
    if (dedupeKey && (excludedKeys.has(dedupeKey) || seenKeys.has(dedupeKey))) {
      continue;
    }
    seenIds.add(raw.id);
    if (dedupeKey) seenKeys.add(dedupeKey);
    cleanPool.push(hydrateTrackWithCachedBpm(raw));
  }

  const recentTailArtists = baseQueue
    .slice(-DEFAULT_MIN_ARTIST_GAP)
    .map((t) => t.artist)
    .filter(Boolean);
  if (recentTailArtists.length === 0 && seedTrack?.artist) {
    recentTailArtists.push(seedTrack.artist);
  }

  return spaceTracksByArtist(cleanPool, {
    minGap: DEFAULT_MIN_ARTIST_GAP,
    maxPerArtist: 2,
    recentTailArtists,
    limit,
  });
}

const NEXT_TRACK_PREFETCH_STABLE_DELAY_MS = 2_000;
const IOS_NEXT_TRACK_PREFETCH_DELAY_MS = 1_000;
let nextTrackPrefetchTimer: ReturnType<typeof setTimeout> | null = null;
let lastPrefetchedForPlaybackToken = -1;

function cancelScheduledNextTrackPrefetch(): void {
  if (nextTrackPrefetchTimer) {
    clearTimeout(nextTrackPrefetchTimer);
    nextTrackPrefetchTimer = null;
  }
  cancelPendingYoutubePrefetch();
}

/**
 * Gently warm ONLY the single next track in the active queue after the current track is
 * stably playing (1.0s on iOS to keep the 512 KB head chunk hot across quick skips, 2.0s elsewhere).
 */
function prefetchNextInQueue(_queue?: TrackItem[], _queueIndex?: number): void {
  const activeToken = playbackRequestToken;
  if (lastPrefetchedForPlaybackToken === activeToken) {
    return;
  }
  if (nextTrackPrefetchTimer) {
    clearTimeout(nextTrackPrefetchTimer);
    nextTrackPrefetchTimer = null;
  }

  const delayMs = isIOS() ? IOS_NEXT_TRACK_PREFETCH_DELAY_MS : NEXT_TRACK_PREFETCH_STABLE_DELAY_MS;
  nextTrackPrefetchTimer = setTimeout(() => {
    nextTrackPrefetchTimer = null;
    if (activeToken !== playbackRequestToken) return;
    if (lastPrefetchedForPlaybackToken === activeToken) return;

    const s = useMonolithStore.getState();
    if (!s.isPlaying || s.isBuffering || !audioEngine.isPlaying) return;
    if (!Array.isArray(s.queue) || s.queue.length === 0) return;

    const upcoming = resolveUpcomingQueueTarget();
    const nextTrack = upcoming?.track;
    if (!nextTrack || nextTrack.id === s.currentTrack?.id) return;

    lastPrefetchedForPlaybackToken = activeToken;
    void prefetchTrackNow(nextTrack).then((warmed) => {
      if (!warmed && lastPrefetchedForPlaybackToken === activeToken) {
        lastPrefetchedForPlaybackToken = -1;
      }
    });
  }, delayMs);
}

let pendingShufflePick: { fromIndex: number; targetIndex: number; trackId: string } | null = null;
let isStandbyPreloading = false;
let isApplyingRemoteJamUpdate = false;
let playbackRequestToken = 0;
let autoRadioRequestToken = 0;
let standbyPreloadToken = 0;
let pendingJamBroadcastTrackId: string | null = null;
let pendingJamBroadcastAt = 0;
let offlineSkipVisitedIds = new Set<string>();
const trackSwitchDebouncer = new AdaptiveTrackSwitchDebouncer({
  rapidWindowMs: 350,
  burstDebounceMs: 260,
});

function isTrackLocallyAvailable(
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

function findNearestOfflineTrackInQueue(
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

function handleOfflineUncachedFallback(
  activeTrack: TrackItem | null,
  resolvedQueue: TrackItem[],
  targetIndex: number,
  allowAutoJump: boolean
): void {
  const s = useMonolithStore.getState();
  const locale = s.locale;
  useMonolithStore.setState({
    ...(activeTrack ? { currentTrack: activeTrack } : {}),
    ...(targetIndex >= 0 ? { queueIndex: targetIndex } : {}),
    isPlaying: false,
    isBuffering: false,
  });

  if (
    allowAutoJump &&
    activeTrack &&
    !isApplyingRemoteJamUpdate &&
    resolvedQueue.length > 1 &&
    offlineSkipVisitedIds.size < resolvedQueue.length
  ) {
    offlineSkipVisitedIds.add(activeTrack.id);
    const nextOffline = findNearestOfflineTrackInQueue(
      resolvedQueue,
      targetIndex,
      s.offlineTrackIds,
      offlineSkipVisitedIds,
      s.autoOfflineIds
    );
    if (nextOffline) {
      s.setPlaybackError(
        t(locale, 'player.offlineJumpingToSaved', { title: nextOffline.track.title })
      );
      isAutoAdvancingOnError = true;
      void s.playTrack(nextOffline.track, nextOffline.index);
      return;
    }
    offlineSkipVisitedIds.clear();
    s.setPlaybackError(t(locale, 'player.offlineNoSavedInQueue'));
    return;
  }

  offlineSkipVisitedIds.clear();
  s.setPlaybackError(t(locale, 'player.offlineNotCachedError'));
}

function cancelStandbyAndPendingRadio(): void {
  cancelScheduledNextTrackPrefetch();
  if (singleTrackRadioTimer) {
    clearTimeout(singleTrackRadioTimer);
    singleTrackRadioTimer = null;
  }
  if (skipRebuildTimer) {
    clearTimeout(skipRebuildTimer);
    skipRebuildTimer = null;
  }
  standbyPreloadToken++;
  isStandbyPreloading = false;
  autoRadioRequestToken++;
  isAutoRadioFetching = false;
}

function resolvePlaybackQueueUpdate(
  currentQueue: TrackItem[],
  track: TrackItem,
  index?: number,
  contextQueue?: TrackItem[]
): { queue: TrackItem[]; targetIndex: number; didReplaceQueue: boolean } {
  // 1. Explicit list context (For You, Search, Playlist, Album, Artist, Library, Radar, Local, Jam)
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

  // 2. Explicit valid index inside current queue (QueuePanel click, Next/Prev, Repeat, Handoff)
  if (
    index !== undefined &&
    index >= 0 &&
    index < currentQueue.length &&
    currentQueue[index]?.id === track.id
  ) {
    return { queue: currentQueue, targetIndex: index, didReplaceQueue: false };
  }

  // 3. Standalone single-track launch (CommandPalette, ?track=, History): preserve if already queued, else isolate [track]
  const existingIndex = currentQueue.findIndex((t) => t.id === track.id);
  if (existingIndex !== -1) {
    return { queue: currentQueue, targetIndex: existingIndex, didReplaceQueue: false };
  }

  return { queue: [track], targetIndex: 0, didReplaceQueue: true };
}

const PENDING_JAM_SESSION_KEY = 'monolith_pending_jam_room_id';
const PENDING_COLLAB_SESSION_KEY = 'monolith_pending_collab_id';

function readPendingSessionKey(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.sessionStorage.getItem(key)?.trim();
    return val || null;
  } catch {
    return null;
  }
}

function writePendingSessionKey(key: string, value: string | null): void {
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

function stripUrlQueryParams(keys: string[], stripShareHash = false): void {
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

function isAutoplayBlockedError(err: unknown): boolean {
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

function formatAutoplayBlockedToast(locale: Locale, trackTitle?: string): string {
  const suffix = trackTitle ? ` «${trackTitle}»` : '';
  if (locale === 'ru') {
    return `Трек${suffix} загружен, нажмите Play, чтобы начать воспроизведение`;
  }
  if (locale === 'uk') {
    return `Трек${suffix} завантажено, натисніть Play, щоб почати відтворення`;
  }
  return `Track${suffix} loaded, press Play to start playback`;
}

function buildPreservedJamQueue(
  tracks: TrackItem[],
  existingJamQueue: JamTrackItem[],
  actor: { uid: string; name: string }
): JamTrackItem[] {
  const existingMap = new Map<string, JamTrackItem>();
  existingJamQueue.forEach((jt) => existingMap.set(jt.id, jt));

  return tracks
    .map((t) => existingMap.get(t.id) || toJamTrackItem(t, actor))
    .filter((t): t is JamTrackItem => Boolean(t))
    .slice(0, 60);
}

function broadcastJamTrackChange(track: TrackItem, updatedQueue: TrackItem[]): void {
  if (isApplyingRemoteJamUpdate) return;
  const s = useMonolithStore.getState();
  if (!s.jamRoom || !s.authUser) return;
  const isHost = s.jamRoom.hostUid === s.authUser.uid;
  if (!isHost && !s.jamRoom.allowGuestControl) return;

  const actor = {
    uid: s.authUser.uid,
    name: getDisplayNameForUser(s.authUser),
  };
  const existingMatch = s.jamRoom.queue.find((jt) => jt.id === track.id);
  const jamTrack = existingMatch || toJamTrackItem(track, actor);
  if (!jamTrack) return;

  const nextQueue = buildPreservedJamQueue(updatedQueue, s.jamRoom.queue, actor);
  pushJamPlaybackState(s.jamRoom.roomId, {
    currentTrack: jamTrack,
    isPlaying: true,
    positionSec: 0,
    queue: nextQueue,
  }).catch((err) => {
    useMonolithStore.setState({
      jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam'),
    });
  });
}

const JAM_DRIFT_SEEK_THRESHOLD_SEC = 2.5;
const JAM_AUTO_SEEK_COOLDOWN_MS = 3000;
let lastJamAutoSeekAt = 0;

function computeJamTargetPositionSec(room: JamRoomDoc, fallbackDurationSec = 0): number {
  const basePos = Math.max(0, Number(room.positionSec) || 0);
  const rawTarget = room.isPlaying
    ? basePos + Math.max(0, Date.now() - (room.positionUpdatedAt || Date.now())) / 1000
    : basePos;
  const knownDuration =
    (room.currentTrack?.duration && Number.isFinite(room.currentTrack.duration) && room.currentTrack.duration > 0
      ? room.currentTrack.duration
      : 0) ||
    (Number.isFinite(fallbackDurationSec) && fallbackDurationSec > 0 ? fallbackDurationSec : 0) ||
    (Number.isFinite(audioEngine.duration) && audioEngine.duration > 0 ? audioEngine.duration : 0);

  if (knownDuration > 0) {
    return Math.max(0, Math.min(rawTarget, Math.max(0, knownDuration - 0.25)));
  }
  return Math.max(0, rawTarget);
}

function applyJamAutoSeekIfAllowed(
  targetSec: number,
  buffer?: AudioBuffer,
  force = false
): boolean {
  const now = Date.now();
  if (!force && now - lastJamAutoSeekAt < JAM_AUTO_SEEK_COOLDOWN_MS) {
    return false;
  }
  lastJamAutoSeekAt = now;
  audioEngine.seek(targetSec, buffer, true);
  useMonolithStore.setState({ currentTime: targetSec });
  return true;
}

function resyncActiveJamOnForeground(): void {
  const s = useMonolithStore.getState();
  const room = s.jamRoom;
  if (!room || !room.currentTrack || isApplyingRemoteJamUpdate) return;
  if (s.currentTrack?.id !== room.currentTrack.id) {
    void applyRemoteJamRoomUpdate(room);
    return;
  }
  const targetSec = computeJamTargetPositionSec(room, s.currentTrack?.duration || 0);
  const localPos = audioEngine.isPlaying
    ? audioEngine.getCurrentTime()
    : s.currentTime || 0;
  const drift = Math.abs(localPos - targetSec);
  if (drift > JAM_DRIFT_SEEK_THRESHOLD_SEC) {
    isApplyingRemoteJamUpdate = true;
    try {
      applyJamAutoSeekIfAllowed(targetSec, s.currentTrack?.buffer, true);
    } finally {
      isApplyingRemoteJamUpdate = false;
    }
  }
}

async function applyRemoteJamRoomUpdate(
  room: JamRoomDoc | null,
  closedMessage?: string
): Promise<void> {
  if (!room) {
    pendingJamBroadcastTrackId = null;
    lastJamAutoSeekAt = 0;
    clearLastActiveJamRoomId();
    useMonolithStore.setState({
      jamRoom: null,
      jamAutoplayBlocked: false,
      pendingJamRoomId: null,
      rejoinableJamRoom: null,
      ...(closedMessage ? { jamError: closedMessage } : {}),
    });
    return;
  }

  const stateBefore = useMonolithStore.getState();
  const prevRoom = stateBefore.jamRoom;
  useMonolithStore.setState({ jamRoom: room, jamError: null });

  const localTrackId = stateBefore.currentTrack?.id || null;
  const remoteTrackId = room.currentTrack?.id || null;

  // Skip audio resync when only social fields changed (chat messages, reactions, skip votes, heartbeat)
  const isSocialOnlyUpdate =
    Boolean(prevRoom) &&
    prevRoom!.roomId === room.roomId &&
    (prevRoom!.currentTrack?.id || null) === remoteTrackId &&
    Boolean(prevRoom!.isPlaying) === Boolean(room.isPlaying) &&
    (prevRoom!.positionUpdatedAt || 0) === (room.positionUpdatedAt || 0) &&
    (prevRoom!.queue?.map((q) => q.id).join(',') || '') ===
      (room.queue?.map((q) => q.id).join(',') || '');

  if (isSocialOnlyUpdate) {
    return;
  }

  // Avoid re-applying our own write echo unless track drifted
  if (room.updatedByClientId === JAM_CLIENT_ID && localTrackId === remoteTrackId) {
    if (pendingJamBroadcastTrackId === remoteTrackId) {
      pendingJamBroadcastTrackId = null;
    }
    return;
  }

  // Protect freshly initiated local context/track switches from stale echoes or older snapshots
  if (
    pendingJamBroadcastTrackId !== null &&
    Date.now() - pendingJamBroadcastAt < 8000 &&
    remoteTrackId !== pendingJamBroadcastTrackId &&
    (room.updatedByClientId === JAM_CLIENT_ID ||
      (room.positionUpdatedAt || 0) < pendingJamBroadcastAt)
  ) {
    return;
  }
  if (remoteTrackId && remoteTrackId === pendingJamBroadcastTrackId) {
    pendingJamBroadcastTrackId = null;
  }

  const hydratedQueue = (room.queue || []).map(hydrateSocialTrack);
  const targetSec = computeJamTargetPositionSec(room, stateBefore.currentTrack?.duration || 0);

  isApplyingRemoteJamUpdate = true;
  try {
    if (!room.currentTrack) {
      useMonolithStore.setState({
        queue: hydratedQueue,
        queueIndex: -1,
        isPlaying: false,
      });
      audioEngine.pause();
      return;
    }

    const remoteTrack = hydrateSocialTrack(room.currentTrack);
    const matchingIdx = hydratedQueue.findIndex((t) => t.id === remoteTrack.id);
    const queueWithTrack =
      matchingIdx >= 0 ? hydratedQueue : [remoteTrack, ...hydratedQueue];
    const resolvedIdx = matchingIdx >= 0 ? matchingIdx : 0;

    if (localTrackId !== remoteTrack.id) {
      pendingJamBroadcastTrackId = null;
      await useMonolithStore
        .getState()
        .playTrack(remoteTrack, resolvedIdx, queueWithTrack);

      const postStart = useMonolithStore.getState();
      if (!room.isPlaying) {
        audioEngine.pause();
        useMonolithStore.setState({ isPlaying: false });
      }

      if (targetSec > 1.2) {
        const el = audioEngine.activeAudioElement;
        if (el && el.readyState < 1) {
          el.addEventListener(
            'loadedmetadata',
            () => {
              const latestRoom = useMonolithStore.getState().jamRoom;
              if (!latestRoom || latestRoom.currentTrack?.id !== remoteTrack.id) return;
              const liveTarget = computeJamTargetPositionSec(
                latestRoom,
                el.duration || postStart.currentTrack?.duration || 0
              );
              isApplyingRemoteJamUpdate = true;
              try {
                applyJamAutoSeekIfAllowed(liveTarget, postStart.currentTrack?.buffer, true);
              } finally {
                isApplyingRemoteJamUpdate = false;
              }
            },
            { once: true }
          );
        } else {
          applyJamAutoSeekIfAllowed(targetSec, postStart.currentTrack?.buffer, true);
        }
      }
      return;
    }

    // Same track: update shared queue cleanly and synchronize play/pause & >2.5s drift with 3s cooldown
    useMonolithStore.setState({
      queue: queueWithTrack,
      queueIndex: resolvedIdx,
    });

    const curAudioTime = audioEngine.getCurrentTime() || stateBefore.currentTime || 0;
    const drift = Math.abs(curAudioTime - targetSec);

    if (room.isPlaying && !stateBefore.isPlaying) {
      if (drift > JAM_DRIFT_SEEK_THRESHOLD_SEC) {
        applyJamAutoSeekIfAllowed(targetSec, stateBefore.currentTrack?.buffer, true);
      }
      await audioEngine.resume(stateBefore.currentTrack?.buffer, targetSec);
      if (audioEngine.isPlaying) {
        useMonolithStore.setState({ isPlaying: true, jamAutoplayBlocked: false });
      }
    } else if (!room.isPlaying && stateBefore.isPlaying) {
      audioEngine.pause();
      useMonolithStore.setState({ isPlaying: false });
      if (drift > JAM_DRIFT_SEEK_THRESHOLD_SEC) {
        applyJamAutoSeekIfAllowed(targetSec, stateBefore.currentTrack?.buffer, false);
      }
    } else if (room.isPlaying && drift > JAM_DRIFT_SEEK_THRESHOLD_SEC) {
      applyJamAutoSeekIfAllowed(targetSec, stateBefore.currentTrack?.buffer, false);
    }
  } finally {
    isApplyingRemoteJamUpdate = false;
  }
}

function resolveUpcomingQueueTarget(): { track: TrackItem; index: number } | null {
  const s = useMonolithStore.getState();
  const { queue, queueIndex, repeatMode, isShuffled, sleepTimerMode } = s;
  if (!queue.length || repeatMode === 'one' || sleepTimerMode === 'end-of-track') {
    return null;
  }

  if (isShuffled) {
    if (
      pendingShufflePick &&
      pendingShufflePick.fromIndex === queueIndex &&
      queue[pendingShufflePick.targetIndex]?.id === pendingShufflePick.trackId
    ) {
      return {
        track: queue[pendingShufflePick.targetIndex],
        index: pendingShufflePick.targetIndex,
      };
    }

    let targetIndex = Math.floor(Math.random() * queue.length);
    if (queue.length > 1 && targetIndex === queueIndex) {
      targetIndex = (queueIndex + 1 + Math.floor(Math.random() * (queue.length - 1))) % queue.length;
    }
    const track = queue[targetIndex];
    if (!track) return null;
    pendingShufflePick = {
      fromIndex: queueIndex,
      targetIndex,
      trackId: track.id,
    };
    return { track, index: targetIndex };
  }

  const nextIdx = queueIndex + 1;
  if (nextIdx >= 0 && nextIdx < queue.length) {
    return { track: queue[nextIdx], index: nextIdx };
  }
  if (repeatMode === 'all' && queue.length > 0) {
    return { track: queue[0], index: 0 };
  }
  return null;
}

function cancelErrorAutoSkip(resetCounter = true): void {
  if (autoSkipTimer) {
    clearTimeout(autoSkipTimer);
    autoSkipTimer = null;
  }
  if (resetCounter) {
    consecutiveErrors = 0;
  }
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

function formatFriendlyPlaybackError(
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

function finalizeAudioPlaybackFailure(
  rawMessage: string,
  capturedToken: number,
  failedTrack: TrackItem | null,
  suppressAutoSkip = false
): void {
  if (capturedToken !== playbackRequestToken) {
    return;
  }

  if (autoSkipTimer) {
    clearTimeout(autoSkipTimer);
    autoSkipTimer = null;
  }

  const state = useMonolithStore.getState();
  const locale = state.locale;
  const atPlaybackStart = activeListenSeconds < 3 && (state.currentTime || 0) < 3;
  const nextTarget =
    !suppressAutoSkip && !isApplyingRemoteJamUpdate && atPlaybackStart
      ? resolveUpcomingQueueTarget()
      : null;
  const hasDistinctNext = Boolean(
    nextTarget && failedTrack && nextTarget.track.id !== failedTrack.id
  );

  useMonolithStore.setState({ isPlaying: false, isBuffering: false });

  if (hasDistinctNext) {
    consecutiveErrors += 1;
    if (consecutiveErrors >= 3) {
      state.setPlaybackError(
        formatFriendlyPlaybackError(rawMessage, failedTrack, locale, 'stopped_fuse')
      );
      return;
    }

    state.setPlaybackError(
      formatFriendlyPlaybackError(rawMessage, failedTrack, locale, 'skipping')
    );
    const failedTrackId = failedTrack!.id;

    autoSkipTimer = setTimeout(() => {
      autoSkipTimer = null;
      const latest = useMonolithStore.getState();
      if (playbackRequestToken !== capturedToken) return;
      if (latest.isPlaying || latest.currentTrack?.id !== failedTrackId) return;

      isAutoAdvancingOnError = true;
      void latest.playTrack(nextTarget!.track, nextTarget!.index);
    }, 1100);
    return;
  }

  state.setPlaybackError(
    formatFriendlyPlaybackError(rawMessage, failedTrack, locale, 'single')
  );
}

async function tryAutomaticYouTubeMirrorFallback(
  failedTrack: TrackItem,
  capturedToken: number
): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
  const state = useMonolithStore.getState();
  if (!isLocalOrigin() && state.streamNodeStatus === 'offline') return false;

  const query = `${failedTrack.artist || ''} - ${failedTrack.title || ''}`.trim();
  if (!query || query === '-') return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7500);

  const failedIsSoundcloud =
    failedTrack.source === 'soundcloud' || failedTrack.id.startsWith('sc-');
  const providerOrder: Array<'youtube' | 'soundcloud'> = failedIsSoundcloud
    ? ['youtube']
    : ['youtube', 'soundcloud'];

  try {
    let candidate: TrackItem | null = null;

    for (const targetProvider of providerOrder) {
      if (controller.signal.aborted) break;
      try {
        const searchUrl = resolveApiUrl(
          `/api/music/search?source=${targetProvider}&q=${encodeURIComponent(query)}`
        );
        const res = await fetch(searchUrl, { signal: controller.signal });
        if (!res.ok) continue;
        const data = await res.json().catch(() => null);
        const rawCandidates: TrackItem[] = Array.isArray(data?.tracks) ? data.tracks : [];
        const eligible = rawCandidates.filter(
          (c) =>
            c?.id &&
            typeof c.id === 'string' &&
            c.id !== failedTrack.id &&
            !failedMirrorAttempts.has(c.id) &&
            Boolean(c.streamUrl)
        );
        if (eligible.length === 0) continue;

        const bestMatch = pickBestTrackMatch(
          {
            title: failedTrack.title,
            artist: failedTrack.artist,
            durationSec: failedTrack.duration > 0 ? failedTrack.duration : undefined,
          },
          eligible,
          {
            provider: targetProvider,
            relaxed: true,
          }
        );
        if (bestMatch) {
          candidate = bestMatch;
          break;
        }
      } catch {
        continue;
      }
    }

    if (!candidate) return false;

    const latest = useMonolithStore.getState();
    if (playbackRequestToken !== capturedToken || latest.currentTrack?.id !== failedTrack.id) {
      return false;
    }

    failedMirrorAttempts.add(candidate.id);

    const mirrorTrack: TrackItem = hydrateTrackWithCachedBpm({
      ...candidate,
      title: failedTrack.title || candidate.title,
      artist: failedTrack.artist || candidate.artist,
      coverUrl: failedTrack.coverUrl || candidate.coverUrl,
      album: failedTrack.album || candidate.album,
    });

    const queueIdx = latest.queue.findIndex((qt) => qt.id === failedTrack.id);
    if (queueIdx >= 0) {
      const updatedQueue = [...latest.queue];
      updatedQueue[queueIdx] = mirrorTrack;
      useMonolithStore.setState({ queue: updatedQueue });
    }

    await useMonolithStore.getState().playTrack(mirrorTrack, queueIdx >= 0 ? queueIdx : undefined);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function handleAudioPlaybackFailure(rawMessage: string, sourceReqToken?: number): void {
  if (sourceReqToken !== undefined && sourceReqToken !== playbackRequestToken) {
    return;
  }

  const normalizedRaw = (rawMessage || '').trim().toLowerCase();
  if (normalizedRaw === 'media_err_aborted') {
    return;
  }

  if (trackSwitchDebouncer.isPending()) {
    return;
  }

  if (lastHandledErrorToken === playbackRequestToken) {
    useMonolithStore.setState({ isPlaying: false, isBuffering: false });
    return;
  }
  lastHandledErrorToken = playbackRequestToken;

  if (autoSkipTimer) {
    clearTimeout(autoSkipTimer);
    autoSkipTimer = null;
  }

  const state = useMonolithStore.getState();
  const failedTrack = state.currentTrack;
  const capturedToken = playbackRequestToken;
  const activeEl = audioEngine.activeAudioElement;
  const mediaErr = activeEl?.error;
  console.warn('[PLAYER ERROR] Audio playback failed:', {
    trackId: failedTrack?.id || null,
    source: failedTrack?.source || null,
    rawMessage,
    mediaErrorCode: mediaErr?.code ?? null,
    mediaErrorMessage: mediaErr?.message || '',
    readyState: activeEl?.readyState ?? null,
    networkState: activeEl?.networkState ?? null,
    directMode: audioEngine.isDirectElementMode,
  });

  const isOfflineNow =
    (typeof navigator !== 'undefined' && !navigator.onLine) ||
    !state.isOnline ||
    (rawMessage || '').toLowerCase().includes('network_offline');
  const lowerMsg = (rawMessage || '').toLowerCase();
  const isNetworkOrTimeoutFailure =
    isOfflineNow ||
    lowerMsg.includes('offline') ||
    lowerMsg.includes('timeout') ||
    lowerMsg.includes('timed out') ||
    lowerMsg.includes('http_429') ||
    lowerMsg.includes('rate_limit') ||
    lowerMsg.includes('rate limit') ||
    lowerMsg.includes('429') ||
    lowerMsg.includes('http_503') ||
    lowerMsg.includes('server_overloaded') ||
    lowerMsg.includes('503') ||
    lowerMsg.includes('504') ||
    lowerMsg.includes('server busy') ||
    lowerMsg.includes('service unavailable') ||
    lowerMsg.includes('recovery exhausted') ||
    lowerMsg.includes('reconnect') ||
    lowerMsg.includes('network');

  // Instant offline fallback: never hang spinner or attempt online mirror search when offline
  if (isOfflineNow) {
    handleOfflineUncachedFallback(failedTrack, state.queue, state.queueIndex, true);
    return;
  }

  // On network timeout or 503 busy, do NOT trigger /api/music/search mirror fallback
  // or cascade auto-skip onto an already busy single-worker yt-dlp queue.
  if (isNetworkOrTimeoutFailure) {
    finalizeAudioPlaybackFailure(rawMessage, capturedToken, failedTrack, true);
    return;
  }

  const isEligibleForMirror = Boolean(
    failedTrack &&
      !isOfflineNow &&
      !isNetworkOrTimeoutFailure &&
      !failedTrack.isLocal &&
      failedTrack.source !== 'local' &&
      !failedTrack.hasStoredAudio &&
      !isApplyingRemoteJamUpdate &&
      consecutiveErrors < 3 &&
      !failedMirrorAttempts.has(failedTrack.id) &&
      (failedTrack.artist || failedTrack.title)
  );

  if (isEligibleForMirror && failedTrack) {
    failedMirrorAttempts.add(failedTrack.id);
    useMonolithStore.setState({ isPlaying: false, isBuffering: true });
    void tryAutomaticYouTubeMirrorFallback(failedTrack, capturedToken).then((switched) => {
      if (!switched) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          const latest = useMonolithStore.getState();
          handleOfflineUncachedFallback(failedTrack, latest.queue, latest.queueIndex, true);
          return;
        }
        finalizeAudioPlaybackFailure(rawMessage, capturedToken, failedTrack, false);
      }
    });
    return;
  }

  finalizeAudioPlaybackFailure(rawMessage, capturedToken, failedTrack, false);
}

async function resolvePlayableUrlForPreload(track: TrackItem): Promise<string | null> {
  try {
    const offlineDetails = await getOfflineAudioDetails(track.id);
    if (offlineDetails?.url) {
      return offlineDetails.url;
    }
  } catch {}

  if (!track.streamUrl) return null;
  if (isCatalogTrackRequiringResolve(track)) return null;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;

  const isNodeBacked = isNodeBackedStreamTrack(track);
  const nodeStatus = useMonolithStore.getState().streamNodeStatus;
  if (isNodeBacked && !isLocalOrigin() && nodeStatus === 'offline') {
    return null;
  }

  const resolved = resolveStreamUrl(track.streamUrl, {
    title: track.title,
    artist: track.artist,
  });
  return resolved || null;
}

async function preloadStandbyDeckForNextTrack(): Promise<void> {
  if (isStandbyPreloading) return;
  if (shouldSkipBackgroundPrefetch()) return;
  isStandbyPreloading = true;
  const preloadGen = ++standbyPreloadToken;
  try {
    const s = useMonolithStore.getState();
    if (!s.isPlaying || s.repeatMode === 'one' || s.sleepTimerMode === 'end-of-track') {
      return;
    }

    let target = resolveUpcomingQueueTarget();
    if (
      !target &&
      s.autoRadio &&
      s.repeatMode === 'off' &&
      s.currentTrack &&
      s.queueIndex === s.queue.length - 1 &&
      !isAutoRadioFetching &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      await s.autoFillRadioQueue(s.currentTrack);
      if (preloadGen !== standbyPreloadToken) return;
      target = resolveUpcomingQueueTarget();
    }

    if (!target || preloadGen !== standbyPreloadToken) return;

    // On iOS Direct Playback (single <audio> element), standby deckB is disabled;
    // warm the upcoming track's YouTube stream URL on the server ~30s before track end
    // so TVHTML5 resolves and finishes its 3.5s edge activation before auto-advance.
    if (audioEngine.isDirectElementMode) {
      if (!isTrackLocallyAvailable(target.track, s.offlineTrackIds, s.autoOfflineIds)) {
        void prefetchTrackNow(target.track);
      }
      return;
    }

    const url = await resolvePlayableUrlForPreload(target.track);
    if (preloadGen !== standbyPreloadToken) return;
    if (url) {
      await audioEngine.preloadNextURL(url);
      if (preloadGen !== standbyPreloadToken) {
        audioEngine.clearStandbyDeck();
      }
    }
  } catch (err) {
    console.warn('[PRELOAD STANDBY ERROR]', err);
  } finally {
    if (preloadGen === standbyPreloadToken) {
      isStandbyPreloading = false;
    }
  }
}

function isAnomalousDurationInflation(knownDur: number, incomingDur: number): boolean {
  if (!Number.isFinite(knownDur) || !Number.isFinite(incomingDur)) return false;
  if (knownDur < 20 || incomingDur <= knownDur) return false;
  // Guard against iOS Safari ~2x MP4/HE-AAC duration inflation (>35% above known valid metadata)
  return incomingDur > knownDur * 1.35;
}

function isLikelyDoubledDurationPair(shorterDur: number, longerDur: number): boolean {
  if (!Number.isFinite(shorterDur) || !Number.isFinite(longerDur)) return false;
  if (shorterDur < 20 || longerDur <= shorterDur) return false;
  const ratio = longerDur / shorterDur;
  return ratio >= 1.65 && ratio <= 2.35;
}

function resolveAuthoritativeExpectedDuration(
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

export const useMonolithStore = create<MonolithState>((set, get) => ({
  // Player
  currentTrack: null,
  isPlaying: false,
  isBuffering: false,
  playbackError: null,
  sleepTimerNotice: null,
  playlistToast: null,
  standbyReady: false,
  audioSampleRate: 48000,
  currentTime: 0,
  volume: 0.8,
  isMuted: false,
  isShuffled: false,
  repeatMode: 'off',
  isTheaterMode: false,

  // Queue
  queue: [],
  queueIndex: -1,
  history: [],
  autoRadio: true,
  radioContext: null,
  radioFilter: 'all',
  sessionSkips: [],
  relatedTabTracks: [],
  relatedTabArtists: [],
  relatedTabLoading: false,
  relatedTabTrackId: null,

  // Library & Playlists
  library: [],
  playlists: [],
  deletedPlaylistIds: {},
  syncingPlaylistIds: [],
  hiddenSystemPlaylistIds: [],
  likedIds: {},
  followedArtists: [],

  // Audio Quality, Onboarding & Social Layer
  audioQuality: 'high',
  autoCacheLikesWifi: false,
  tasteOnboardingDone: true, // Will be computed cleanly in hydrateStorage so it doesn't flash before hydration
  shareActivityPublicly: true,
  friendUids: [],
  incomingFriendRequests: [],
  pendingFriendCode: null,
  isFriendsModalOpen: false,
  activeFriendUid: null,
  supporterTier: 'none',
  supportConfig: null,
  isSupportModalOpen: false,

  // Offline Cache (SSR-safe default; actual navigator.onLine synced post-mount in hydrateStorage)
  isOnline: true,
  offlineTrackIds: [],
  pinnedOfflineIds: [],
  autoOfflineIds: [],
  downloadingTrackIds: [],
  downloadProgress: {},
  offlineStorageBytes: 0,
  pinnedStorageBytes: 0,
  autoStorageBytes: 0,
  autoCacheEnabled: true,
  playlistDownloadProgress: {},
  playlistDownloadNotice: {},
  activeAudioMeta: null,

  // Cross-Device Handoff
  handoffCandidate: null,
  handoffDismissedAt: 0,

  // Cloud Auth & Sync
  authUser: null,
  cloudSyncStatus: 'idle',
  authRestrictedError: null,
  authPromptReason: null,
  isAuthModalOpen: false,
  isFeedbackModalOpen: false,
  isScrobbleModalOpen: false,
  connectDevices: [],
  remoteTargetDeviceId: null,
  pendingInviteCode: null,

  // Stream Node Router
  streamNodeStatus: 'local',
  streamNodeUrl: '',
  firestoreNodeUrl: '',
  customNodeUrl: '',
  isNodeModalOpen: false,

  // DSP & Effects
  dspPreset: 'original',
  eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  playbackRate: 1,
  reverbWet: 0,
  is8D: false,
  autoGain: false,
  preservesPitch: true,
  crossfadeDuration: 0,
  autoDjEnabled: false,
  vocalCutEnabled: false,
  loopA: null,
  loopB: null,
  isAbLoopActive: false,
  customDSPPresets: [],
  radarCoords: { x: 0, y: 0 },
  radarAutoVibeEnabled: false,
  radarAutoVibeBaseline: null,
  radarAutoVibeActiveProfile: null,

  // Sleep Timer
  sleepTimerMode: 'off',
  sleepTimerEndsAt: null,
  sleepTimerRemainingSec: null,

  // Visualizer
  visualizerMode: 'bars',

  // UI
  activePage: 'discover',
  artistTarget: null,
  albumTargetId: null,
  entityHistory: [],
  libraryFilterTab: 'all',
  rightPanel: null,
  sidebarCollapsed: false,
  commandPaletteOpen: false,
  isMonochromeCover: true,
  tracksLoaded: false,
  isPulseModalOpen: false,
  isShortcutsModalOpen: false,
  isGuideModalOpen: false,
  isTasteMigrationOpen: false,
  isLaunchingMyWave: false,
  guideTopicId: null,
  isAdminModalOpen: false,
  isShareCardModalOpen: false,
  isCarModeOpen: false,
  edgeModeOpen: false,
  edgeColorMode: 'accent',
  edgeCustomColor: '#a855f7',
  edgeStyle: 'aurora',
  edgeThickness: 2,
  edgeAndroidLockscreen: false,
  shareCardLinesSnapshot: null,
  incomingSharedPlaylist: null,

  // MONOLITH Jam & Collaborative Playlists
  isJamModalOpen: false,
  jamRoom: null,
  jamError: null,
  jamAutoplayBlocked: false,
  pendingJamRoomId: null,
  rejoinableJamRoom: null,
  collabPlaylists: [],
  collabError: null,
  incomingCollabPlaylist: null,
  pendingCollabId: null,

  // Theme Studio & i18n Default State
  locale: 'en',
  setLocale: (locale) => {
    const safeLocale = normalizeLocale(locale);
    set({ locale: safeLocale });
    applyLocaleToDocument(safeLocale);
    saveSettingsToStorage({ locale: safeLocale });
    scheduleCloudSync();
  },
  themeConfig: { ...DEFAULT_THEME_CONFIG },
  dynamicCoverColors: null,
  isThemeStudioOpen: false,
  setThemeStudioOpen: (open) => set({ isThemeStudioOpen: open }),
  setThemeConfig: (patch) => {
    const prev = get().themeConfig;
    const visualKeys: (keyof UserThemeConfig)[] = [
      'accent',
      'accentSecondary',
      'bgBase',
      'bgSurface',
      'borderGlow',
      'glassBlur',
      'glassOpacity',
      'radius',
      'ambientBg',
    ];
    const hasVisualPatch = visualKeys.some((k) => k in patch);
    const next = normalizeThemeConfig({
      ...prev,
      ...patch,
      presetId:
        patch.presetId ?? (hasVisualPatch ? 'custom' : prev.presetId),
    });
    const nextDynamic = next.adaptiveCover ? get().dynamicCoverColors : null;
    set({
      themeConfig: next,
      ...(next.adaptiveCover ? {} : { dynamicCoverColors: null }),
    });
    saveThemeToStorage(next);
    applyThemeToDocument(next, nextDynamic);
    scheduleCloudSync();
  },
  applyThemePreset: (presetId) => {
    const preset = getPresetById(presetId);
    if (!preset) return;
    const prev = get().themeConfig;
    const next = normalizeThemeConfig({
      ...preset.config,
      compactMode: prev.compactMode,
      adaptiveCover: false,
    });
    set({ themeConfig: next, dynamicCoverColors: null });
    saveThemeToStorage(next);
    applyThemeToDocument(next, null);
    scheduleCloudSync();
  },
  resetThemeToDefault: () => {
    const next = { ...DEFAULT_THEME_CONFIG };
    set({ themeConfig: next, dynamicCoverColors: null });
    saveThemeToStorage(next);
    applyThemeToDocument(next, null);
    scheduleCloudSync();
  },
  importThemeFromCode: (code) => {
    const decoded = decodeThemeCode(code);
    if (!decoded) return false;
    set({ themeConfig: decoded, dynamicCoverColors: null });
    saveThemeToStorage(decoded);
    applyThemeToDocument(decoded, null);
    scheduleCloudSync();
    return true;
  },
  setDynamicCoverColors: (colors) => {
    const prev = get().dynamicCoverColors;
    if (prev === null && colors === null) return;
    if (
      prev &&
      colors &&
      prev.accent === colors.accent &&
      prev.accentSecondary === colors.accentSecondary
    ) {
      return;
    }
    set({ dynamicCoverColors: colors });
    const cfg = get().themeConfig;
    applyThemeToDocument(cfg, cfg.adaptiveCover ? colors : null);
  },

  // FOR YOU & Live Discover Feed State
  forYouTracks: [],
  forYouBasedOn: [],
  forYouColdStart: true,
  forYouStale: true,
  forYouSignalsSinceFetch: 0,
  discoverFeedTracks: [],
  trackMetaById: loadInitialTrackMetaMap(),
  trackMetaRevision: 0,
  setDiscoverFeedTracks: (tracks) =>
    set({ discoverFeedTracks: tracks.map((t) => hydrateTrackWithCachedBpm(t)) }),
  setForYouFeed: ({ tracks, basedOn, coldStart, preserveStale }) =>
    set((s) => ({
      forYouTracks: tracks.map((t) => hydrateTrackWithCachedBpm(t)),
      forYouBasedOn: basedOn,
      forYouColdStart: coldStart,
      forYouStale: preserveStale ? s.forYouStale : false,
      forYouSignalsSinceFetch: preserveStale ? s.forYouSignalsSinceFetch : 0,
    })),
  markForYouStale: () => set({ forYouStale: true }),
  removeFromForYou: (trackId) =>
    set((s) => {
      const targetClean = extractYtVideoId(trackId) || trackId;
      return {
        forYouTracks: s.forYouTracks.filter((t) => {
          const tClean = extractYtVideoId(t.id) || t.id;
          return t.id !== trackId && tClean !== targetClean;
        }),
      };
    }),

  // Actions
  showPlaylistToast: (msg) => {
    if (playlistToastTimer) {
      clearTimeout(playlistToastTimer);
      playlistToastTimer = null;
    }
    set({ playlistToast: msg || null });
    if (msg) {
      playlistToastTimer = setTimeout(() => {
        playlistToastTimer = null;
        set({ playlistToast: null });
      }, 3200);
    }
  },

  restoreLastSession: () => {
    if (typeof window === 'undefined' || hasDirectShareLaunchParam) return false;
    const s = get();
    if (s.isPlaying || audioEngine.hasActiveSource()) return false;
    if (s.currentTrack) return false;

    const snap = loadSessionSnapshotFromStorage(s.authUser?.uid);
    if (!snap?.track?.id || isLegacyDemoTrack(snap.track)) return false;

    const hydrateSnap = (item: PersistedPlaybackSession['track']): TrackItem => {
      const existing =
        s.library.find((t) => t.id === item.id) ||
        s.playlists.flatMap((p) => p.tracks).find((t) => t.id === item.id);
      if (existing && !isLegacyDemoTrack(existing)) {
        return hydrateTrackWithCachedBpm(existing);
      }
      return hydrateTrackWithCachedBpm({
        ...item,
        tags: (item.tags || ['stream']) as MoodTag[],
        waveform: generateSyntheticWaveform(item.id, 100),
      });
    };

    const restoredQueue = (Array.isArray(snap.queue) ? snap.queue : [])
      .filter((t) => t?.id && !isLegacyDemoTrack(t))
      .map(hydrateSnap);

    const restoredTrack = hydrateSnap(snap.track);
    let targetIdx = restoredQueue.findIndex((t) => t.id === restoredTrack.id);
    const finalQueue = targetIdx >= 0 ? restoredQueue : [restoredTrack, ...restoredQueue];
    if (targetIdx < 0) targetIdx = 0;

    const maxDur = restoredTrack.duration > 0 ? restoredTrack.duration : Number.MAX_SAFE_INTEGER;
    const restoredSec = Math.max(0, Math.min(maxDur, snap.currentTime || 0));
    const isOffline = s.offlineTrackIds.includes(restoredTrack.id);
    const sourceType = inferStreamSourceType(restoredTrack, isOffline);
    audioEngine.setSourceType(sourceType);
    const tel = audioEngine.getStreamTelemetry();

    set({
      queue: finalQueue,
      queueIndex: targetIdx,
      currentTrack: restoredTrack,
      currentTime: restoredSec,
      isPlaying: false,
      isBuffering: false,
      playbackError: null,
      audioSampleRate: tel.sampleRate,
      standbyReady: tel.standbyReady,
    });
    return true;
  },

  playTrack: async (track, index, contextQueue, options) => {
    const reqId = ++playbackRequestToken;
    const isRapidBurst = trackSwitchDebouncer.wouldDebounce();
    const activeTrack = hydrateTrackWithCachedBpm(track);
    const startAtSec = Math.max(0, options?.startAtSec || 0);
    const autoAdvancing = isAutoAdvancingOnError;
    isAutoAdvancingOnError = false;
    // On iOS Safari/PWA, synchronously unlock the single deckA <audio> element inside the tap gesture
    // whenever an async step (catalog resolve, IndexedDB lookup, or burst debounce) precedes playURL().
    if (isIOS()) {
      const sNow = get();
      const willAwaitBeforePlay =
        isRapidBurst ||
        isCatalogTrackRequiringResolve(activeTrack) ||
        sNow.offlineTrackIds.includes(activeTrack.id) ||
        sNow.autoOfflineIds.includes(activeTrack.id);
      if (willAwaitBeforePlay) {
        audioEngine.unlockIosAudioElement();
      }
    }
    if (!autoAdvancing) {
      cancelErrorAutoSkip(true);
      offlineSkipVisitedIds.clear();
    }
    pendingShufflePick = null;
    cancelStandbyAndPendingRadio();

    if (isRapidBurst) {
      // Rapid skip burst (< 350ms): silently halt old audio immediately (0ms) with zero error events
      audioEngine.prepareForTrackSwitch();
    } else {
      const expectedStandbyUrl =
        activeTrack.streamUrl && !activeTrack.isLocal && activeTrack.source !== 'local'
          ? resolveStreamUrl(activeTrack.streamUrl, {
              title: activeTrack.title,
              artist: activeTrack.artist,
            })
          : '';
      const keepMatchingStandby = Boolean(
        expectedStandbyUrl && audioEngine.hasStandbyForUrl(expectedStandbyUrl)
      );
      audioEngine.cancelActiveTransition(!keepMatchingStandby);
      if (!keepMatchingStandby) {
        audioEngine.clearStandbyDeck();
      }
    }

    const { queue, currentTrack, jamRoom, authUser } = get();
    const { queue: resolvedQueue, targetIndex } = resolvePlaybackQueueUpdate(
      queue,
      activeTrack,
      index,
      contextQueue
    );

    if (
      !isApplyingRemoteJamUpdate &&
      jamRoom &&
      authUser &&
      (jamRoom.hostUid === authUser.uid || jamRoom.allowGuestControl)
    ) {
      pendingJamBroadcastTrackId = activeTrack.id;
      pendingJamBroadcastAt = Date.now();
    }

    if (currentTrack && currentTrack.id !== activeTrack.id) {
      audioEngine.clearAbLoop();
      set({ loopA: null, loopB: null, isAbLoopActive: false });
      flushPulseListenBuffer(currentTrack);
      if (
        !hasRecordedCompletionForSession &&
        startedPlayingCurrentSession &&
        activeListenSeconds >= 1 &&
        activeListenSeconds < 15 &&
        !get().playbackError
      ) {
        recordQuickSkip(currentTrack);
        const nowTs = Date.now();
        const nextSessionSkips = [
          ...get().sessionSkips.filter((e) => nowTs - e.ts < 30 * 60 * 1000),
          { trackId: currentTrack.id, artist: currentTrack.artist, ts: nowTs },
        ].slice(-20);
        set({ sessionSkips: nextSessionSkips });
        consecutiveQuickSkips += 1;
        scheduleCloudSync();
      } else if (activeListenSeconds >= 15 || hasRecordedCompletionForSession) {
        consecutiveQuickSkips = 0;
      }
      get().addToHistory(currentTrack);
    }
    resetSessionListenTracking(true);

    const isExplicitMultiTrackQueue =
      Array.isArray(contextQueue) && contextQueue.length > 1 && !options?.preserveRadioContext;
    const isSingleTrackAutoRadioTrigger =
      get().autoRadio &&
      (!Array.isArray(contextQueue) || contextQueue.length <= 1) &&
      resolvedQueue.length - (targetIndex + 1) <= 3 &&
      !options?.preserveRadioContext;

    // Update UI immediately (0ms) on every click, even during rapid skipping
    lastLocalPlaybackStartedAt = Date.now();
    set({
      queue: resolvedQueue,
      queueIndex: targetIndex,
      currentTrack: activeTrack,
      currentTime: startAtSec,
      ...(isExplicitMultiTrackQueue ? { radioContext: null } : {}),
      ...(isSingleTrackAutoRadioTrigger
        ? {
            radioContext: {
              seedTrack: activeTrack,
              title:
                activeTrack.artist && activeTrack.title
                  ? `${activeTrack.artist} - ${activeTrack.title}`
                  : activeTrack.title,
              filter: get().radioFilter,
              isActive: true,
              isLoading: true,
              similarArtists: [],
            },
          }
        : {}),
      ...(isRapidBurst ? { isPlaying: true, isBuffering: true } : {}),
      ...(autoAdvancing ? {} : { playbackError: null }),
      ...(get().handoffCandidate ? { handoffCandidate: null } : {}),
    });

    // If user quick-skipped 2+ tracks in a row during active Auto-Radio, softly rebuild ONLY
    // the upcoming radio tail passing skippedArtists without interrupting current playback.
    if (
      consecutiveQuickSkips >= 2 &&
      get().autoRadio &&
      get().radioContext?.isActive &&
      !isExplicitMultiTrackQueue &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      consecutiveQuickSkips = 0;
      const capturedSkipReqId = reqId;
      skipRebuildTimer = setTimeout(() => {
        skipRebuildTimer = null;
        if (capturedSkipReqId !== playbackRequestToken) return;
        const latest = get();
        if (!latest.autoRadio || !latest.radioContext?.isActive || !latest.currentTrack) return;
        void latest.setRadioFilter(latest.radioFilter);
      }, 750);
    }

    const applyStreamStartSeek = () => {
      if (startAtSec <= 0.5 || reqId !== playbackRequestToken) return;
      const el = audioEngine.activeAudioElement;
      const seekNow = () => {
        if (reqId !== playbackRequestToken) return;
        const maxDur =
          el && Number.isFinite(el.duration) && el.duration > 0
            ? Math.max(0, el.duration - 0.5)
            : startAtSec;
        const safeSeek = Math.min(startAtSec, maxDur);
        audioEngine.seek(safeSeek, undefined, true);
        set({ currentTime: safeSeek });
        lastSessionSaveAt = Date.now();
        persistCurrentPlaybackSessionNow();
      };
      if (el && el.readyState < 1) {
        el.addEventListener('loadedmetadata', seekNow, { once: true });
      } else {
        seekNow();
      }
    };

    const executeTrackLoad = async () => {
      if (reqId !== playbackRequestToken) return;

      let effectiveTrack = activeTrack;

      // Cross-provider catalog resolution (Spotify / Deezer / iTunes -> YT Music -> YouTube -> SoundCloud -> Audius)
      if (isCatalogTrackRequiringResolve(effectiveTrack)) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          if (pendingJamBroadcastTrackId === effectiveTrack.id) pendingJamBroadcastTrackId = null;
          handleOfflineUncachedFallback(effectiveTrack, resolvedQueue, targetIndex, autoAdvancing);
          return;
        }
        if (!isLocalOrigin() && !hasReachableStreamNodeCandidate()) {
          if (pendingJamBroadcastTrackId === effectiveTrack.id) pendingJamBroadcastTrackId = null;
          audioEngine.stop();
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            isPlaying: false,
            isBuffering: false,
          });
          get().setPlaybackError(t(get().locale, 'player.nodeOfflineError'));
          return;
        }

        set({
          currentTrack: effectiveTrack,
          queueIndex: targetIndex,
          isPlaying: true,
          isBuffering: true,
          ...(autoAdvancing ? {} : { playbackError: null }),
        });

        const resolvedCatalog = await resolveCatalogTrackOnNode(effectiveTrack);
        if (reqId !== playbackRequestToken) return;
        if (!resolvedCatalog || !resolvedCatalog.streamUrl) {
          if (pendingJamBroadcastTrackId === effectiveTrack.id) pendingJamBroadcastTrackId = null;
          audioEngine.stop();
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            isPlaying: false,
            isBuffering: false,
          });
          get().setPlaybackError(t(get().locale, 'player.trackUnavailableYt'));
          return;
        }

        const originalCatalogId = effectiveTrack.id;
        effectiveTrack = hydrateTrackWithCachedBpm({
          ...resolvedCatalog,
          title: effectiveTrack.title || resolvedCatalog.title,
          artist: effectiveTrack.artist || resolvedCatalog.artist,
          album: effectiveTrack.album || resolvedCatalog.album,
          coverUrl: effectiveTrack.coverUrl || resolvedCatalog.coverUrl,
          externalUrl: effectiveTrack.externalUrl || resolvedCatalog.externalUrl,
          catalogMeta: false,
        });

        const latestQueue = [...get().queue];
        const replaceIdx =
          latestQueue[targetIndex]?.id === originalCatalogId
            ? targetIndex
            : latestQueue.findIndex((qt) => qt.id === originalCatalogId);
        if (replaceIdx >= 0) {
          latestQueue[replaceIdx] = effectiveTrack;
        }
        set({
          queue: latestQueue,
          currentTrack: effectiveTrack,
        });
      }

      // Populate Auto-Radio Up Next (single-track click: fast 700ms defer; near tail of queue: <= 3 remaining)
      if (
        get().autoRadio &&
        resolvedQueue.length - (targetIndex + 1) <= 3 &&
        !isAutoRadioFetching &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        if (isSingleTrackAutoRadioTrigger) {
          singleTrackRadioTimer = setTimeout(() => {
            singleTrackRadioTimer = null;
            if (reqId !== playbackRequestToken) return;
            const latest = get();
            if (
              latest.autoRadio &&
              latest.queue.length - (latest.queueIndex + 1) <= 3 &&
              !isAutoRadioFetching
            ) {
              void latest.autoFillRadioQueue(effectiveTrack);
            }
          }, 700);
        } else {
          scheduleAfterPlaybackPriority(
            () => {
              const latest = get();
              if (
                latest.autoRadio &&
                latest.queue.length - (latest.queueIndex + 1) <= 3 &&
                !isAutoRadioFetching
              ) {
                void latest.autoFillRadioQueue(effectiveTrack);
              }
            },
            () => reqId === playbackRequestToken
          );
        }
      }

      // 0. PRIORITY CHECK: Play from IndexedDB Offline Cache first (zero network, low RAM streaming).
      // Check in-memory offlineTrackIds / autoOfflineIds first so online track taps on iOS never stall on IndexedDB.
      const { offlineTrackIds: cachedPinnedIds, autoOfflineIds: cachedAutoIds } = get();
      const shouldProbeOfflineVault =
        cachedPinnedIds.includes(effectiveTrack.id) ||
        cachedAutoIds.includes(effectiveTrack.id) ||
        (typeof navigator !== 'undefined' && !navigator.onLine);
      if (shouldProbeOfflineVault) {
        try {
          const offlineDetails = await getOfflineAudioDetails(effectiveTrack.id);
          if (reqId !== playbackRequestToken) return;
          if (offlineDetails?.url) {
            audioEngine.setSourceType('OFFLINE VAULT');
            set({
              currentTrack: effectiveTrack,
              queueIndex: targetIndex,
              currentTime: startAtSec,
              isPlaying: true,
              isBuffering: false,
              ...(autoAdvancing ? {} : { playbackError: null }),
              activeAudioMeta: {
                mimeType: offlineDetails.mimeType,
                sizeBytes: offlineDetails.sizeBytes,
                sampleRateHz: audioEngine.getStreamTelemetry().sampleRateHz,
              },
            });

            try {
              audioEngine.setExpectedDuration(
                resolveAuthoritativeExpectedDuration(effectiveTrack, get().trackMetaById)
              );
              scheduleOfflineBpmAnalysis(effectiveTrack, reqId, get);
              await audioEngine.playURL(offlineDetails.url, false);
              if (reqId !== playbackRequestToken || !audioEngine.isPlaying) return;
              offlineSkipVisitedIds.clear();
              applyStreamStartSeek();
              lastSessionSaveAt = Date.now();
              persistCurrentPlaybackSessionNow();
              flushHandoffPlaybackNow();
              broadcastJamTrackChange(effectiveTrack, get().queue);
              prefetchNextInQueue(get().queue, get().queueIndex);
              return;
            } catch (err) {
              if (reqId !== playbackRequestToken) return;
              if (isAutoplayBlockedError(err)) {
                set({
                  currentTrack: effectiveTrack,
                  queueIndex: targetIndex,
                  isPlaying: false,
                  isBuffering: false,
                  playbackError: null,
                });
                get().showPlaylistToast(formatAutoplayBlockedToast(get().locale, effectiveTrack.title));
                return;
              }
              console.warn('[OFFLINE PLAYBACK FALLBACK]', err);
              revokeActiveOfflineAudioUrl();
            }
          }
        } catch (err) {
          if (reqId !== playbackRequestToken) return;
          console.warn('[OFFLINE CACHE CHECK ERROR]', err);
        }
      }

      if (reqId !== playbackRequestToken) return;

      // 1. ONLINE STREAMING PLAYBACK
      if (effectiveTrack.streamUrl) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          if (pendingJamBroadcastTrackId === effectiveTrack.id) pendingJamBroadcastTrackId = null;
          handleOfflineUncachedFallback(effectiveTrack, resolvedQueue, targetIndex, autoAdvancing);
          return;
        }

        const resolvedUrl = resolveStreamUrl(effectiveTrack.streamUrl, {
          title: effectiveTrack.title,
          artist: effectiveTrack.artist,
        });
        const isYoutubeTrack =
          effectiveTrack.source === 'youtube' || effectiveTrack.id.startsWith('yt-');
        const isSoundcloudTrack =
          effectiveTrack.source === 'soundcloud' || effectiveTrack.id.startsWith('sc-');
        const isNodeBackedTrack = isNodeBackedStreamTrack(effectiveTrack);
        const streamMimeLabel = isYoutubeTrack
          ? 'OPUS / AAC'
          : isSoundcloudTrack
          ? 'MP3 • SC'
          : 'MP3';

        if (!resolvedUrl || (isNodeBackedTrack && !isLocalOrigin() && !hasReachableStreamNodeCandidate())) {
          if (pendingJamBroadcastTrackId === effectiveTrack.id) pendingJamBroadcastTrackId = null;
          audioEngine.stop();
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            isPlaying: false,
            isBuffering: false,
          });
          get().setPlaybackError(t(get().locale, 'player.nodeOfflineError'));
          return;
        }

        audioEngine.setSourceType(inferStreamSourceType(effectiveTrack, false));
        set({
          currentTrack: effectiveTrack,
          queueIndex: targetIndex,
          currentTime: startAtSec,
          isPlaying: true,
          isBuffering: true,
          ...(autoAdvancing ? {} : { playbackError: null }),
          activeAudioMeta: {
            mimeType: streamMimeLabel,
            sampleRateHz: audioEngine.getStreamTelemetry().sampleRateHz,
          },
        });

        try {
          audioEngine.setExpectedDuration(
            resolveAuthoritativeExpectedDuration(effectiveTrack, get().trackMetaById)
          );
          audioEngine.setBpmDetectionActive(shouldDetectTrackBpm(effectiveTrack), true);
          await audioEngine.playURL(resolvedUrl, false);
          if (reqId !== playbackRequestToken || !audioEngine.isPlaying) return;
          if (isNodeBackedTrack && !isLocalOrigin()) {
            markStreamNodeOnline();
          }
          applyStreamStartSeek();
          set({
            isBuffering: false,
            activeAudioMeta: {
              mimeType: streamMimeLabel,
              sampleRateHz: audioEngine.getStreamTelemetry().sampleRateHz,
            },
          });
          lastSessionSaveAt = Date.now();
          persistCurrentPlaybackSessionNow();
          flushHandoffPlaybackNow();
          broadcastJamTrackChange(effectiveTrack, get().queue);
          prefetchNextInQueue(get().queue, get().queueIndex);
        } catch (err: any) {
          if (reqId !== playbackRequestToken) return;
          if (pendingJamBroadcastTrackId === effectiveTrack.id) pendingJamBroadcastTrackId = null;
          if (isAutoplayBlockedError(err)) {
            set({
              currentTrack: effectiveTrack,
              queueIndex: targetIndex,
              isPlaying: false,
              isBuffering: false,
              playbackError: null,
            });
            get().showPlaylistToast(formatAutoplayBlockedToast(get().locale, effectiveTrack.title));
            return;
          }
          console.error('Streaming playback error:', err);
          handleAudioPlaybackFailure(err?.message || '', reqId);
        }
        return;
      }

      // 2. BUFFER / LOCAL FILE PLAYBACK
      let activeBuffer = activeTrack.buffer;
      let localMeta: ActiveAudioMeta = {
        mimeType: activeTrack.localFile?.type || 'AUDIO',
        sizeBytes: activeTrack.localFile?.size,
        fileExt: activeTrack.localFile?.name?.split('.').pop()?.toUpperCase(),
        sampleRateHz: activeBuffer?.sampleRate || audioEngine.getStreamTelemetry().sampleRateHz,
      };

      if (!activeBuffer && activeTrack.hasStoredAudio) {
        set({ isBuffering: true });
        try {
          const fileBlob = await getLocalTrackBlob(activeTrack.id);
          if (reqId !== playbackRequestToken) return;
          if (fileBlob) {
            localMeta.mimeType = fileBlob.type || localMeta.mimeType;
            localMeta.sizeBytes = fileBlob.size;
            activeBuffer = await audioEngine.decodeFile(fileBlob);
            if (reqId !== playbackRequestToken) return;
            localMeta.sampleRateHz = activeBuffer.sampleRate;
            activeTrack.buffer = activeBuffer;
          }
        } catch (err) {
          if (reqId !== playbackRequestToken) return;
          console.error('Error lazily decoding audio on demand:', err);
        } finally {
          if (reqId === playbackRequestToken) {
            set({ isBuffering: false });
          }
        }
      } else if (activeTrack.hasStoredAudio && (!localMeta.sizeBytes || !localMeta.mimeType)) {
        getLocalTrackBlob(activeTrack.id)
          .then((b) => {
            if (b && reqId === playbackRequestToken && get().currentTrack?.id === activeTrack.id) {
              set({
                activeAudioMeta: {
                  ...localMeta,
                  mimeType: b.type || localMeta.mimeType,
                  sizeBytes: b.size,
                },
              });
            }
          })
          .catch(() => {});
      }

      if (reqId !== playbackRequestToken) return;

      const safeStart =
        activeBuffer && startAtSec > 0
          ? Math.min(startAtSec, Math.max(0, activeBuffer.duration - 0.25))
          : 0;

      set({
        currentTrack: { ...activeTrack, buffer: activeBuffer },
        queueIndex: targetIndex,
        currentTime: safeStart,
        isPlaying: true,
        isBuffering: false,
        activeAudioMeta: localMeta,
      });

      if (activeBuffer) {
        cancelErrorAutoSkip(true);
        audioEngine.setSourceType('LOCAL FILE');
        audioEngine.setBpmDetectionActive(false, false);
        if (shouldDetectTrackBpm(activeTrack)) {
          void detectBpmFromAudioBuffer(activeBuffer)
            .then((bpm) => {
              if (bpm && reqId === playbackRequestToken && get().currentTrack?.id === activeTrack.id) {
                get().updateCurrentTrackBpm(bpm, activeTrack.id);
              }
            })
            .catch(() => {});
        }
        await audioEngine.playBuffer(activeBuffer, safeStart);
        lastSessionSaveAt = Date.now();
        persistCurrentPlaybackSessionNow();
        broadcastJamTrackChange(activeTrack, get().queue);
      } else {
        audioEngine.stop();
        handleAudioPlaybackFailure('NO_AUDIO_SOURCE', reqId);
      }
    };

    let immediatePromise: Promise<void> | null = null;
    trackSwitchDebouncer.schedule(() => {
      immediatePromise = executeTrackLoad();
    });
    if (immediatePromise) {
      await immediatePromise;
    }
  },

  // Seamless Dual-Deck Transition Action (Equal-Power Crossfade or 0ms Gapless; IndexedDB first)
  crossfadeToTrack: async (track, index, transitionMode = 'crossfade', contextQueue) => {
    const reqId = ++playbackRequestToken;
    trackSwitchDebouncer.markSwitch();
    let transitionCommitted = false;
    try {
      const activeTrack = hydrateTrackWithCachedBpm(track);
      const autoAdvancing = isAutoAdvancingOnError;
      isAutoAdvancingOnError = false;
      if (!autoAdvancing) {
        cancelErrorAutoSkip(true);
        offlineSkipVisitedIds.clear();
      }
      pendingShufflePick = null;
      standbyPreloadToken++;
      isStandbyPreloading = false;
      cancelScheduledNextTrackPrefetch();

      const { queue, currentTrack, jamRoom, authUser } = get();
      const {
        queue: resolvedQueue,
        targetIndex,
        didReplaceQueue,
      } = resolvePlaybackQueueUpdate(queue, activeTrack, index, contextQueue);

      if (didReplaceQueue) {
        autoRadioRequestToken++;
        isAutoRadioFetching = false;
      }

      if (
        !isApplyingRemoteJamUpdate &&
        jamRoom &&
        authUser &&
        (jamRoom.hostUid === authUser.uid || jamRoom.allowGuestControl)
      ) {
        pendingJamBroadcastTrackId = activeTrack.id;
        pendingJamBroadcastAt = Date.now();
      }

      if (currentTrack && currentTrack.id !== activeTrack.id) {
        audioEngine.clearAbLoop();
        set({ loopA: null, loopB: null, isAbLoopActive: false });
        flushPulseListenBuffer(currentTrack);
        if (
          !hasRecordedCompletionForSession &&
          startedPlayingCurrentSession &&
          activeListenSeconds >= 1 &&
          activeListenSeconds < 15 &&
          !get().playbackError
        ) {
          recordQuickSkip(currentTrack);
          const nowTs = Date.now();
          const nextSessionSkips = [
            ...get().sessionSkips.filter((e) => nowTs - e.ts < 30 * 60 * 1000),
            { trackId: currentTrack.id, artist: currentTrack.artist, ts: nowTs },
          ].slice(-20);
          set({ sessionSkips: nextSessionSkips });
          consecutiveQuickSkips += 1;
          scheduleCloudSync();
        } else if (activeListenSeconds >= 15 || hasRecordedCompletionForSession) {
          consecutiveQuickSkips = 0;
        }
        get().addToHistory(currentTrack);
      }
      resetSessionListenTracking(true);

      lastLocalPlaybackStartedAt = Date.now();
      set({
        queue: resolvedQueue,
        queueIndex: targetIndex,
        currentTrack: activeTrack,
        currentTime: 0,
        playbackError: null,
        ...(get().handoffCandidate ? { handoffCandidate: null } : {}),
      });

      let effectiveTrack = activeTrack;

      if (isCatalogTrackRequiringResolve(effectiveTrack)) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          if (pendingJamBroadcastTrackId === effectiveTrack.id) pendingJamBroadcastTrackId = null;
          handleOfflineUncachedFallback(effectiveTrack, resolvedQueue, targetIndex, true);
          return;
        }
        if (!isLocalOrigin() && !hasReachableStreamNodeCandidate()) {
          if (pendingJamBroadcastTrackId === effectiveTrack.id) pendingJamBroadcastTrackId = null;
          audioEngine.stop();
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            isPlaying: false,
            isBuffering: false,
          });
          get().setPlaybackError(t(get().locale, 'player.nodeOfflineError'));
          return;
        }
        set({
          currentTrack: effectiveTrack,
          queueIndex: targetIndex,
          isPlaying: true,
          isBuffering: true,
          playbackError: null,
        });
        const resolvedCatalog = await resolveCatalogTrackOnNode(effectiveTrack);
        if (reqId !== playbackRequestToken) return;
        if (!resolvedCatalog || !resolvedCatalog.streamUrl) {
          if (pendingJamBroadcastTrackId === effectiveTrack.id) pendingJamBroadcastTrackId = null;
          audioEngine.stop();
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            isPlaying: false,
            isBuffering: false,
          });
          get().setPlaybackError(t(get().locale, 'player.trackUnavailableYt'));
          return;
        }
        const originalCatalogId = effectiveTrack.id;
        effectiveTrack = hydrateTrackWithCachedBpm({
          ...resolvedCatalog,
          title: effectiveTrack.title || resolvedCatalog.title,
          artist: effectiveTrack.artist || resolvedCatalog.artist,
          album: effectiveTrack.album || resolvedCatalog.album,
          coverUrl: effectiveTrack.coverUrl || resolvedCatalog.coverUrl,
          externalUrl: effectiveTrack.externalUrl || resolvedCatalog.externalUrl,
          catalogMeta: false,
        });
        const latestQueue = [...get().queue];
        const replaceIdx =
          latestQueue[targetIndex]?.id === originalCatalogId
            ? targetIndex
            : latestQueue.findIndex((qt) => qt.id === originalCatalogId);
        if (replaceIdx >= 0) {
          latestQueue[replaceIdx] = effectiveTrack;
        }
        set({ queue: latestQueue, currentTrack: effectiveTrack });
      }

      // 0. Check Offline Cache first
      try {
        const offlineDetails = await getOfflineAudioDetails(effectiveTrack.id);
        if (reqId !== playbackRequestToken) return;
        if (offlineDetails?.url) {
          audioEngine.setSourceType('OFFLINE VAULT');
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            currentTime: 0,
            isPlaying: true,
            isBuffering: false,
            playbackError: null,
            activeAudioMeta: {
              mimeType: offlineDetails.mimeType,
              sizeBytes: offlineDetails.sizeBytes,
              sampleRateHz: audioEngine.getStreamTelemetry().sampleRateHz,
            },
          });
          audioEngine.setExpectedDuration(
            resolveAuthoritativeExpectedDuration(effectiveTrack, get().trackMetaById)
          );
          scheduleOfflineBpmAnalysis(effectiveTrack, reqId, get);
          transitionCommitted = true;
          await audioEngine.playURL(offlineDetails.url, transitionMode, {
            currentBpm: currentTrack?.bpm,
            nextBpm: effectiveTrack.bpm,
          });
          if (reqId !== playbackRequestToken) return;
          lastSessionSaveAt = Date.now();
          persistCurrentPlaybackSessionNow();
          flushHandoffPlaybackNow();
          broadcastJamTrackChange(effectiveTrack, get().queue);
          prefetchNextInQueue(get().queue, get().queueIndex);
          return;
        }
      } catch {
        if (reqId !== playbackRequestToken) return;
      }

      if (reqId !== playbackRequestToken) return;

      if (effectiveTrack.streamUrl) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          if (pendingJamBroadcastTrackId === effectiveTrack.id) pendingJamBroadcastTrackId = null;
          handleOfflineUncachedFallback(effectiveTrack, resolvedQueue, targetIndex, true);
          return;
        }

        const resolvedUrl = resolveStreamUrl(effectiveTrack.streamUrl, {
          title: effectiveTrack.title,
          artist: effectiveTrack.artist,
        });
        const isYoutubeTrack =
          effectiveTrack.source === 'youtube' || effectiveTrack.id.startsWith('yt-');
        const isSoundcloudTrack =
          effectiveTrack.source === 'soundcloud' || effectiveTrack.id.startsWith('sc-');
        const isNodeBackedTrack = isNodeBackedStreamTrack(effectiveTrack);
        const streamMimeLabel = isYoutubeTrack
          ? 'OPUS / AAC'
          : isSoundcloudTrack
          ? 'MP3 • SC'
          : 'MP3';
        if (!resolvedUrl || (isNodeBackedTrack && !isLocalOrigin() && !hasReachableStreamNodeCandidate())) {
          if (pendingJamBroadcastTrackId === effectiveTrack.id) pendingJamBroadcastTrackId = null;
          audioEngine.stop();
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            isPlaying: false,
            isBuffering: false,
          });
          get().setPlaybackError(t(get().locale, 'player.nodeOfflineError'));
          return;
        }

        audioEngine.setSourceType(inferStreamSourceType(effectiveTrack, false));
        set({
          currentTrack: effectiveTrack,
          queueIndex: targetIndex,
          currentTime: 0,
          isPlaying: true,
          isBuffering: !audioEngine.isStandbyReady(resolvedUrl),
          playbackError: null,
          activeAudioMeta: {
            mimeType: streamMimeLabel,
            sampleRateHz: audioEngine.getStreamTelemetry().sampleRateHz,
          },
        });

        try {
          audioEngine.setExpectedDuration(
            resolveAuthoritativeExpectedDuration(effectiveTrack, get().trackMetaById)
          );
          audioEngine.setBpmDetectionActive(shouldDetectTrackBpm(effectiveTrack), true);
          transitionCommitted = true;
          await audioEngine.playURL(resolvedUrl, transitionMode, {
            currentBpm: currentTrack?.bpm,
            nextBpm: effectiveTrack.bpm,
          });
          if (reqId !== playbackRequestToken || !audioEngine.isPlaying) return;
          if (isNodeBackedTrack && !isLocalOrigin()) {
            markStreamNodeOnline();
          }
          set({
            isBuffering: false,
            activeAudioMeta: {
              mimeType: streamMimeLabel,
              sampleRateHz: audioEngine.getStreamTelemetry().sampleRateHz,
            },
          });
          lastSessionSaveAt = Date.now();
          persistCurrentPlaybackSessionNow();
          flushHandoffPlaybackNow();
          broadcastJamTrackChange(effectiveTrack, get().queue);
          prefetchNextInQueue(get().queue, get().queueIndex);
        } catch (err: any) {
          if (reqId !== playbackRequestToken) return;
          if (pendingJamBroadcastTrackId === effectiveTrack.id) pendingJamBroadcastTrackId = null;
          console.error('Dual-Deck transition playback error:', err);
          handleAudioPlaybackFailure(err?.message || '', reqId);
        }
      } else if (activeTrack.buffer || activeTrack.hasStoredAudio) {
        let localBuffer = activeTrack.buffer;
        if (!localBuffer && activeTrack.hasStoredAudio) {
          set({ isBuffering: true });
          try {
            const fileBlob = await getLocalTrackBlob(activeTrack.id);
            if (reqId !== playbackRequestToken) return;
            if (fileBlob) {
              localBuffer = await audioEngine.decodeFile(fileBlob);
              if (reqId !== playbackRequestToken) return;
              activeTrack.buffer = localBuffer;
            }
          } catch (err) {
            if (reqId !== playbackRequestToken) return;
            console.error('Error lazily decoding local track on transition:', err);
          } finally {
            if (reqId === playbackRequestToken) {
              set({ isBuffering: false });
            }
          }
        }
        if (!localBuffer) {
          if (reqId === playbackRequestToken) {
            audioEngine.stop();
            handleAudioPlaybackFailure('Local audio source unavailable', reqId);
          }
          return;
        }
        audioEngine.setSourceType('LOCAL FILE');
        set({
          currentTrack: activeTrack,
          queueIndex: targetIndex,
          currentTime: 0,
          isPlaying: true,
          isBuffering: false,
        });
        audioEngine.setBpmDetectionActive(false, false);
        if (shouldDetectTrackBpm(activeTrack)) {
          void detectBpmFromAudioBuffer(localBuffer)
            .then((bpm) => {
              if (bpm && reqId === playbackRequestToken && get().currentTrack?.id === activeTrack.id) {
                get().updateCurrentTrackBpm(bpm, activeTrack.id);
              }
            })
            .catch(() => {});
        }
        transitionCommitted = true;
        await audioEngine.playBuffer(localBuffer, 0);
        if (reqId !== playbackRequestToken) return;
        offlineSkipVisitedIds.clear();
        lastSessionSaveAt = Date.now();
        persistCurrentPlaybackSessionNow();
        broadcastJamTrackChange(activeTrack, get().queue);
      } else {
        audioEngine.stop();
        handleAudioPlaybackFailure('NO_AUDIO_SOURCE', reqId);
        return;
      }

      if (reqId !== playbackRequestToken) return;

      // Proactive background expansion if approaching end of queue (<= 3 remaining)
      const { autoRadio, queue: latestQueue } = get();
      if (
        autoRadio &&
        latestQueue.length - (targetIndex + 1) <= 3 &&
        !isAutoRadioFetching &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        void get().autoFillRadioQueue(effectiveTrack);
      }
    } finally {
      if (!transitionCommitted && reqId === playbackRequestToken) {
        audioEngine.resetTransitionTriggers();
      }
    }
  },

  togglePlay: async () => {
    const {
      currentTrack,
      isPlaying,
      currentTime,
      queue,
      queueIndex,
      setIsPlaying,
      playTrack,
    } = get();
    if (!currentTrack) return;
    cancelErrorAutoSkip(true);
    if (isPlaying) {
      trackSwitchDebouncer.cancel();
      audioEngine.pause();
      set({ isBuffering: false });
      setIsPlaying(false);
    } else {
      if (!audioEngine.isInitialized) await audioEngine.init();
      if (!audioEngine.hasActiveSource()) {
        await playTrack(
          currentTrack,
          queueIndex >= 0 ? queueIndex : undefined,
          queue.length > 0 ? queue : undefined,
          { startAtSec: currentTime }
        );
        return;
      }
      await audioEngine.resume(currentTrack.buffer, currentTime);
      if (audioEngine.isPlaying) {
        setIsPlaying(true);
      }
    }
  },
  setCurrentTrack: (track) => {
    set({ currentTrack: track });
  },
  setIsPlaying: (playing) => {
    if (!playing) {
      trackSwitchDebouncer.cancel();
      cancelScheduledNextTrackPrefetch();
      flushPulseListenBuffer(get().currentTrack);
      lastListenTickAt = 0;
      set({ isPlaying: false });
      lastSessionSaveAt = Date.now();
      persistCurrentPlaybackSessionNow();
      flushHandoffPlaybackNow();
    } else {
      lastLocalPlaybackStartedAt = Date.now();
      set({ isPlaying: true, handoffCandidate: null, jamAutoplayBlocked: false });
    }

    if (!isApplyingRemoteJamUpdate) {
      const s = get();
      if (s.jamRoom && s.authUser) {
        const isHost = s.jamRoom.hostUid === s.authUser.uid;
        if (isHost || s.jamRoom.allowGuestControl) {
          pushJamPlaybackState(s.jamRoom.roomId, {
            isPlaying: playing,
            positionSec: Math.max(0, audioEngine.getCurrentTime() || s.currentTime || 0),
          }).catch((err) => {
            set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
          });
        }
      }
    }
  },
  setIsBuffering: (buffering) => set({ isBuffering: buffering }),
  setPlaybackError: (error) => {
    if (playbackErrorTimer) clearTimeout(playbackErrorTimer);
    set({ playbackError: error });
    if (error) {
      playbackErrorTimer = setTimeout(() => {
        set({ playbackError: null });
      }, 4500);
    }
  },
  setCurrentTime: (time) => {
    if (!Number.isFinite(time) || time < 0) return;
    checkSleepTimer();
    const { isPlaying, currentTrack, forYouSignalsSinceFetch, currentTime: prevTime } = get();
    if (isPlaying && currentTrack) {
      const now = Date.now();
      if (now - lastSessionSaveAt >= 30000) {
        lastSessionSaveAt = now;
        persistCurrentPlaybackSessionNow();
      }
      if (lastListenTickAt === 0) {
        lastListenTickAt = now;
        lastTrackAudioTime = time;
      } else {
        const wallDelta = Math.max(0, (now - lastListenTickAt) / 1000);
        const audioDelta = time - lastTrackAudioTime;
        lastListenTickAt = now;
        lastTrackAudioTime = time;

        // Count listen time when audio is actually advancing (ignore stalled 0:00 buffering & manual seeks),
        // while allowing throttled iOS background timeupdate ticks (up to 60s when audioDelta matches wallDelta).
        const rate = Math.max(0.25, Math.min(4, get().playbackRate || 1));
        const expectedAudioDelta = wallDelta * rate;
        const isNormalTick = audioDelta > 0.01 && audioDelta <= 10 && wallDelta > 0;
        const isBackgroundIosTick =
          audioDelta > 10 &&
          audioDelta <= 60 &&
          wallDelta > 5 &&
          Math.abs(audioDelta - expectedAudioDelta) <= Math.max(3.5, expectedAudioDelta * 0.25);
        if (isNormalTick || isBackgroundIosTick) {
          const delta = Math.min(wallDelta, 60);
          activeListenSeconds += delta;
          pendingPulseListenSeconds += delta;
        }
      }

      if (now - lastScrobbleCheckAt >= 2000) {
        lastScrobbleCheckAt = now;
        processPlaybackForScrobble({
          track: currentTrack,
          activeListenSec: activeListenSeconds,
          durationSec: currentTrack.duration || audioEngine.duration || 0,
        });
      }

      if (pendingPulseListenSeconds >= 15) {
        flushPulseListenBuffer(currentTrack, false);
      }

      if (!hasRecordedPlayStart && (time >= 0.25 || activeListenSeconds >= 0.25)) {
        hasRecordedPlayStart = true;
        consecutiveErrors = 0;
        recordPlayStart(currentTrack);
        recordPulsePlayStart(currentTrack);
        scheduleCloudSync();
      }

      // Quietly auto-cache the current track into bounded IndexedDB LRU (8 tracks / 60 MB)
      // ONLY after 18s of stable playback (playing, not buffering, online, Data Saver off),
      // strictly 1 background download at a time, guaranteeing 0ms replay on iOS/PWA.
      if (
        !hasTriggeredAutoCacheForSession &&
        activeListenSeconds >= 18 &&
        get().isPlaying &&
        !get().isBuffering &&
        get().autoCacheEnabled &&
        get().audioQuality !== 'saver' &&
        !isDataSaverActive() &&
        !shouldSkipBackgroundPrefetch() &&
        currentTrack.streamUrl &&
        !currentTrack.isLocal &&
        currentTrack.source !== 'local'
      ) {
        hasTriggeredAutoCacheForSession = true;
        void maybeAutoCacheCurrentTrack(currentTrack);
      }

      const dur = currentTrack.duration || 0;
      const reachedCompletion =
        activeListenSeconds >= 20 || (dur > 0 && activeListenSeconds >= dur * 0.5);
      if (!hasRecordedCompletionForSession && reachedCompletion) {
        hasRecordedCompletionForSession = true;
        consecutiveQuickSkips = 0;
        recordCompletedListen(currentTrack);
        const nextSignals = forYouSignalsSinceFetch + 1;
        set({
          forYouSignalsSinceFetch: nextSignals,
          ...(nextSignals >= 1 ? { forYouStale: true } : {}),
        });
        scheduleCloudSync();
      }
    } else {
      lastListenTickAt = 0;
    }
    if (Math.abs(time - prevTime) >= 0.04) {
      set({ currentTime: time });
    }
  },

  updateCurrentTrackDuration: (durationSec) => {
    if (!Number.isFinite(durationSec) || durationSec <= 0) return;
    const rounded = Math.round(durationSec);
    if (rounded <= 0) return;

    const s = get();
    const cur = s.currentTrack;
    if (!cur) return;

    const isRemoteTrack = !cur.isLocal && cur.source !== 'local';
    const knownDuration = resolveAuthoritativeExpectedDuration(cur, s.trackMetaById);
    if (isRemoteTrack && knownDuration >= 20 && isAnomalousDurationInflation(knownDuration, rounded)) {
      // Never overwrite valid YouTube track metadata or pollute library/playlists/cloud with iOS Safari ~2x MP4 duration
      return;
    }

    setCachedDuration(cur.id, rounded);

    const needsUpdate = !cur.duration || cur.duration <= 0 || Math.abs(cur.duration - rounded) >= 2;
    if (!needsUpdate) {
      if (isRemoteTrack) {
        postTrackMetaUpdatesToNode([{ id: cur.id, duration: rounded }]);
      }
      return;
    }

    const patchDuration = (tr: TrackItem): TrackItem => {
      if (tr.id !== cur.id) return tr;
      if (tr.duration > 0 && Math.abs(tr.duration - rounded) < 2) return tr;
      return { ...tr, duration: rounded };
    };

    const patchList = (list: TrackItem[]) => {
      let touched = false;
      const mapped = list.map((tr) => {
        const next = patchDuration(tr);
        if (next !== tr) touched = true;
        return next;
      });
      return touched ? mapped : list;
    };

    const nextQueue = patchList(s.queue);
    const nextLibrary = patchList(s.library);
    const nextHistory = patchList(s.history);
    const nextForYou = patchList(s.forYouTracks);
    const nextDiscoverFeed = patchList(s.discoverFeedTracks);

    let playlistsChanged = false;
    const nextPlaylists = s.playlists.map((pl) => {
      const patchedTracks = patchList(pl.tracks);
      if (patchedTracks === pl.tracks) return pl;
      playlistsChanged = true;
      return { ...pl, tracks: patchedTracks };
    });

    const prevMeta = s.trackMetaById[cur.id];
    const nextTrackMetaById =
      prevMeta?.duration === rounded
        ? s.trackMetaById
        : {
            ...s.trackMetaById,
            [cur.id]: { ...(prevMeta || {}), duration: rounded },
          };

    set({
      currentTrack: { ...cur, duration: rounded },
      trackMetaById: nextTrackMetaById,
      trackMetaRevision: s.trackMetaRevision + 1,
      ...(nextQueue !== s.queue ? { queue: nextQueue } : {}),
      ...(nextLibrary !== s.library ? { library: nextLibrary } : {}),
      ...(nextHistory !== s.history ? { history: nextHistory } : {}),
      ...(nextForYou !== s.forYouTracks ? { forYouTracks: nextForYou } : {}),
      ...(nextDiscoverFeed !== s.discoverFeedTracks ? { discoverFeedTracks: nextDiscoverFeed } : {}),
      ...(playlistsChanged ? { playlists: nextPlaylists } : {}),
    });

    if (nextLibrary !== s.library) {
      const savedOnline = loadOnlineTracksFromStorage();
      let onlineChanged = false;
      const nextSavedOnline = savedOnline.map((item) => {
        if (item.id !== cur.id) return item;
        if (item.duration > 0 && Math.abs(item.duration - rounded) < 2) return item;
        onlineChanged = true;
        return { ...item, duration: rounded };
      });
      if (onlineChanged) saveOnlineTracksToStorage(nextSavedOnline);
      if (cur.isLocal) void patchLocalTrackMetadata(cur.id, { duration: rounded });
    }

    patchOfflineTrackMeta(cur.id, { duration: rounded });
    if (!cur.isLocal && cur.source !== 'local') {
      postTrackMetaUpdatesToNode([{ id: cur.id, duration: rounded }]);
    }
    if (playlistsChanged) {
      savePlaylistsToStorage(nextPlaylists);
    }
    if (nextLibrary !== s.library || playlistsChanged) {
      scheduleCloudSync();
    }
    persistCurrentPlaybackSessionNow();
  },

  updateCurrentTrackBpm: (rawBpm, targetTrackId) => {
    const normalizedBpm = normalizeMusicalBpm(rawBpm);
    if (normalizedBpm === null) return;

    const s = get();
    const targetId = targetTrackId || s.currentTrack?.id;
    if (!targetId) return;

    setCachedBpm(targetId, normalizedBpm);

    const patchBpm = (tr: TrackItem): TrackItem =>
      tr.id === targetId && tr.bpm !== normalizedBpm ? { ...tr, bpm: normalizedBpm } : tr;

    const patchList = (list: TrackItem[]) => {
      let touched = false;
      const mapped = list.map((tr) => {
        const next = patchBpm(tr);
        if (next !== tr) touched = true;
        return next;
      });
      return touched ? mapped : list;
    };

    const nextCurrent = s.currentTrack ? patchBpm(s.currentTrack) : null;
    const nextQueue = patchList(s.queue);
    const nextLibrary = patchList(s.library);
    const nextHistory = patchList(s.history);
    const nextForYou = patchList(s.forYouTracks);
    const nextDiscoverFeed = patchList(s.discoverFeedTracks);

    let playlistsChanged = false;
    const nextPlaylists = s.playlists.map((pl) => {
      const patchedTracks = patchList(pl.tracks);
      if (patchedTracks === pl.tracks) return pl;
      playlistsChanged = true;
      return { ...pl, tracks: patchedTracks };
    });

    const prevMeta = s.trackMetaById[targetId];
    const nextTrackMetaById =
      prevMeta?.bpm === normalizedBpm
        ? s.trackMetaById
        : {
            ...s.trackMetaById,
            [targetId]: { ...(prevMeta || {}), bpm: normalizedBpm },
          };

    if (
      nextCurrent !== s.currentTrack ||
      nextQueue !== s.queue ||
      nextLibrary !== s.library ||
      nextHistory !== s.history ||
      nextForYou !== s.forYouTracks ||
      nextDiscoverFeed !== s.discoverFeedTracks ||
      playlistsChanged ||
      nextTrackMetaById !== s.trackMetaById
    ) {
      set({
        trackMetaById: nextTrackMetaById,
        trackMetaRevision: s.trackMetaRevision + 1,
        ...(nextCurrent !== s.currentTrack ? { currentTrack: nextCurrent } : {}),
        ...(nextQueue !== s.queue ? { queue: nextQueue } : {}),
        ...(nextLibrary !== s.library ? { library: nextLibrary } : {}),
        ...(nextHistory !== s.history ? { history: nextHistory } : {}),
        ...(nextForYou !== s.forYouTracks ? { forYouTracks: nextForYou } : {}),
        ...(nextDiscoverFeed !== s.discoverFeedTracks ? { discoverFeedTracks: nextDiscoverFeed } : {}),
        ...(playlistsChanged ? { playlists: nextPlaylists } : {}),
      });
    } else {
      set({ trackMetaRevision: s.trackMetaRevision + 1 });
    }

    const savedOnline = loadOnlineTracksFromStorage();
    let onlineChanged = false;
    const nextSavedOnline = savedOnline.map((item) => {
      if (item.id !== targetId || item.bpm === normalizedBpm) return item;
      onlineChanged = true;
      return { ...item, bpm: normalizedBpm };
    });
    if (onlineChanged) {
      saveOnlineTracksToStorage(nextSavedOnline);
    }

    patchOfflineTrackMeta(targetId, { bpm: normalizedBpm });
    const targetTrack =
      (s.currentTrack?.id === targetId ? s.currentTrack : undefined) ||
      s.library.find((t) => t.id === targetId) ||
      s.queue.find((t) => t.id === targetId);
    const isTargetLocal = targetTrack
      ? Boolean(targetTrack.isLocal || targetTrack.source === 'local')
      : targetId.startsWith('local-');
    if (s.library.some((t) => t.id === targetId && t.isLocal)) {
      void patchLocalTrackMetadata(targetId, { bpm: normalizedBpm });
    } else if (!isTargetLocal) {
      postTrackMetaUpdatesToNode([{ id: targetId, bpm: normalizedBpm, verified: true }]);
    }
    if (playlistsChanged) {
      savePlaylistsToStorage(nextPlaylists);
    }
    if (onlineChanged || playlistsChanged) {
      scheduleCloudSync();
    }
    if (s.currentTrack?.id === targetId) {
      persistCurrentPlaybackSessionNow();
    }
  },

  mergeTrackMetaBatch: (items) => {
    if (!items || typeof items !== 'object') return;
    cacheTrackMetaEntriesBatch(items);

    const metaMap = new Map<string, { bpm: number; duration: number }>();
    for (const [rawId, rawMeta] of Object.entries(items)) {
      const keys = getTrackMetaKeyCandidates(rawId);
      if (keys.length === 0 || !rawMeta || typeof rawMeta !== 'object') continue;
      const bpm =
        typeof rawMeta.bpm === 'number' && rawMeta.bpm > 0
          ? normalizeMusicalBpm(rawMeta.bpm) ?? 0
          : 0;
      const dur =
        typeof rawMeta.duration === 'number' &&
        Number.isFinite(rawMeta.duration) &&
        rawMeta.duration > 0 &&
        rawMeta.duration <= 36000
          ? Math.round(rawMeta.duration)
          : 0;
      if (bpm > 0 || dur > 0) {
        for (const k of keys) {
          const prev = metaMap.get(k);
          metaMap.set(k, {
            bpm: bpm > 0 ? bpm : prev?.bpm || 0,
            duration: dur > 0 ? dur : prev?.duration || 0,
          });
        }
      }
    }

    if (metaMap.size === 0) return;

    const s = get();
    let metaByIdChanged = false;
    const nextTrackMetaById: Record<string, { bpm?: number; duration?: number }> = {
      ...s.trackMetaById,
    };
    for (const [k, patch] of metaMap.entries()) {
      const prev = nextTrackMetaById[k];
      const nextBpm = patch.bpm > 0 ? patch.bpm : prev?.bpm;
      const prevDur = prev?.duration && prev.duration > 0 ? prev.duration : 0;
      const nextDur =
        patch.duration > 0 && !(prevDur >= 20 && isAnomalousDurationInflation(prevDur, patch.duration))
          ? patch.duration
          : prev?.duration;
      if (prev?.bpm !== nextBpm || prev?.duration !== nextDur) {
        nextTrackMetaById[k] = {
          ...(nextBpm && nextBpm > 0 ? { bpm: nextBpm } : {}),
          ...(nextDur && nextDur > 0 ? { duration: nextDur } : {}),
        };
        metaByIdChanged = true;
      }
    }

    const patchTrack = (tr: TrackItem): TrackItem => {
      const patch = metaMap.get(tr.id);
      if (!patch) return tr;
      const nextBpm = patch.bpm > 0 ? patch.bpm : tr.bpm;
      const shouldAcceptDuration =
        patch.duration > 0 &&
        (!tr.duration ||
          tr.duration <= 0 ||
          (Math.abs(tr.duration - patch.duration) >= 2 &&
            !isAnomalousDurationInflation(tr.duration, patch.duration)));
      const nextDuration = shouldAcceptDuration ? patch.duration : tr.duration;
      if (nextBpm === tr.bpm && nextDuration === tr.duration) return tr;
      return { ...tr, bpm: nextBpm, duration: nextDuration };
    };

    const patchList = (list: TrackItem[]) => {
      let touched = false;
      const mapped = list.map((tr) => {
        const next = patchTrack(tr);
        if (next !== tr) touched = true;
        return next;
      });
      return touched ? mapped : list;
    };

    const nextCurrent = s.currentTrack ? patchTrack(s.currentTrack) : null;
    const nextQueue = patchList(s.queue);
    const nextLibrary = patchList(s.library);
    const nextHistory = patchList(s.history);
    const nextForYou = patchList(s.forYouTracks);
    const nextDiscoverFeed = patchList(s.discoverFeedTracks);

    let playlistsChanged = false;
    const nextPlaylists = s.playlists.map((pl) => {
      const patchedTracks = patchList(pl.tracks);
      if (patchedTracks === pl.tracks) return pl;
      playlistsChanged = true;
      return { ...pl, tracks: patchedTracks };
    });

    set({
      ...(metaByIdChanged ? { trackMetaById: nextTrackMetaById } : {}),
      trackMetaRevision: s.trackMetaRevision + 1,
      ...(nextCurrent !== s.currentTrack ? { currentTrack: nextCurrent } : {}),
      ...(nextQueue !== s.queue ? { queue: nextQueue } : {}),
      ...(nextLibrary !== s.library ? { library: nextLibrary } : {}),
      ...(nextHistory !== s.history ? { history: nextHistory } : {}),
      ...(nextForYou !== s.forYouTracks ? { forYouTracks: nextForYou } : {}),
      ...(nextDiscoverFeed !== s.discoverFeedTracks ? { discoverFeedTracks: nextDiscoverFeed } : {}),
      ...(playlistsChanged ? { playlists: nextPlaylists } : {}),
    });

    if (nextLibrary !== s.library) {
      const savedOnline = loadOnlineTracksFromStorage();
      let onlineChanged = false;
      const nextSavedOnline = savedOnline.map((item) => {
        const patch = metaMap.get(item.id);
        if (!patch) return item;
        const nextBpm = patch.bpm > 0 ? patch.bpm : item.bpm;
        const shouldAcceptDuration =
          patch.duration > 0 &&
          (!item.duration ||
            item.duration <= 0 ||
            (Math.abs(item.duration - patch.duration) >= 2 &&
              !isAnomalousDurationInflation(item.duration, patch.duration)));
        const nextDuration = shouldAcceptDuration ? patch.duration : item.duration;
        if (nextBpm === item.bpm && nextDuration === item.duration) return item;
        onlineChanged = true;
        return { ...item, bpm: nextBpm, duration: nextDuration };
      });
      if (onlineChanged) {
        saveOnlineTracksToStorage(nextSavedOnline);
      }
    }

    const offlineSet = new Set(s.offlineTrackIds);
    for (const [id, patch] of metaMap.entries()) {
      if (offlineSet.has(id)) {
        patchOfflineTrackMeta(id, {
          ...(patch.bpm > 0 ? { bpm: patch.bpm } : {}),
          ...(patch.duration > 0 ? { duration: patch.duration } : {}),
        });
      }
    }

    if (playlistsChanged) {
      savePlaylistsToStorage(nextPlaylists);
    }
    if (nextCurrent !== s.currentTrack) {
      persistCurrentPlaybackSessionNow();
    }
  },

  applyServerTrackMetadataBatch: (items) => {
    get().mergeTrackMetaBatch(items);
  },

  setVolume: (volume) => {
    set({ volume });
    saveSettingsToStorage({ volume });
  },

  toggleMute: () => set((s) => ({ isMuted: !s.isMuted })),
  toggleShuffle: () => {
    pendingShufflePick = null;
    audioEngine.clearStandbyDeck();
    set((s) => ({ isShuffled: !s.isShuffled }));
  },
  cycleRepeat: () => {
    pendingShufflePick = null;
    set((s) => {
      const nextMode = s.repeatMode === 'off' ? 'all' : s.repeatMode === 'all' ? 'one' : 'off';
      if (nextMode === 'one') audioEngine.clearStandbyDeck();
      return { repeatMode: nextMode };
    });
  },
  setTheaterMode: (open) => set({ isTheaterMode: open }),

  setQueue: (queue) => {
    pendingShufflePick = null;
    cancelStandbyAndPendingRadio();
    audioEngine.clearStandbyDeck();
    set({ queue });
  },
  addToQueue: (track) => set((s) => ({ queue: [...s.queue, track] })),
  playNextInQueue: (track) => {
    pendingShufflePick = null;
    standbyPreloadToken++;
    isStandbyPreloading = false;
    cancelScheduledNextTrackPrefetch();
    audioEngine.clearStandbyDeck();
    set((s) => {
      const q = [...s.queue];
      let nextIdx = s.queueIndex;
      const existingIdx = q.findIndex((t, i) => t.id === track.id && i !== s.queueIndex);
      if (existingIdx !== -1) {
        q.splice(existingIdx, 1);
        if (existingIdx < nextIdx) nextIdx--;
      }
      const insertAt = nextIdx >= 0 ? Math.min(q.length, nextIdx + 1) : 0;
      q.splice(insertAt, 0, track);
      return { queue: q, queueIndex: nextIdx };
    });
  },
  clearQueue: () => {
    cancelErrorAutoSkip(true);
    playbackRequestToken++;
    pendingShufflePick = null;
    cancelStandbyAndPendingRadio();
    audioEngine.cancelActiveTransition(true);
    audioEngine.clearStandbyDeck();
    set((s) => {
      if (s.currentTrack) {
        return { queue: [s.currentTrack], queueIndex: 0, radioContext: null };
      }
      return { queue: [], queueIndex: -1, radioContext: null };
    });
  },
  removeFromQueue: (index) => {
    pendingShufflePick = null;
    standbyPreloadToken++;
    isStandbyPreloading = false;
    cancelScheduledNextTrackPrefetch();
    audioEngine.clearStandbyDeck();
    set((s) => {
      const nextQueue = s.queue.filter((_, i) => i !== index);
      let nextIndex = index <= s.queueIndex ? s.queueIndex - 1 : s.queueIndex;
      if (nextQueue.length === 0) {
        nextIndex = -1;
      } else if (nextIndex >= nextQueue.length) {
        nextIndex = nextQueue.length - 1;
      }
      return { queue: nextQueue, queueIndex: nextIndex };
    });
  },
  moveInQueue: (from, to) => {
    pendingShufflePick = null;
    standbyPreloadToken++;
    isStandbyPreloading = false;
    cancelScheduledNextTrackPrefetch();
    audioEngine.clearStandbyDeck();
    set((s) => {
      const q = [...s.queue];
      const [item] = q.splice(from, 1);
      q.splice(to, 0, item);
      let newIndex = s.queueIndex;
      if (s.queueIndex === from) newIndex = to;
      else if (from < s.queueIndex && to >= s.queueIndex) newIndex--;
      else if (from > s.queueIndex && to <= s.queueIndex) newIndex++;
      return { queue: q, queueIndex: newIndex };
    });
  },
  arrangeQueueByBpmFlow: () => {
    const s = get();
    if (s.queue.length === 0) return 0;

    const anchorIdx =
      s.queueIndex >= 0 && s.queueIndex < s.queue.length ? s.queueIndex : -1;
    const prefix = anchorIdx >= 0 ? s.queue.slice(0, anchorIdx + 1) : [];
    const upcoming = anchorIdx >= 0 ? s.queue.slice(anchorIdx + 1) : [...s.queue];

    if (upcoming.length < 2) return 0;

    const getEffectiveBpm = (tr: TrackItem | null | undefined): number => {
      if (!tr) return 0;
      const meta = getTrackMetaFromMap(s.trackMetaById, tr.id);
      if (meta?.bpm && Number.isFinite(meta.bpm) && meta.bpm > 0) return meta.bpm;
      const verified = resolveVerifiedTrackBpm(tr);
      if (verified > 0) return verified;
      return typeof tr.bpm === 'number' && Number.isFinite(tr.bpm) && tr.bpm > 0 ? tr.bpm : 0;
    };

    const withBpm: Array<{ track: TrackItem; bpm: number }> = [];
    const withoutBpm: TrackItem[] = [];

    for (const track of upcoming) {
      const bpm = getEffectiveBpm(track);
      if (bpm > 0) {
        withBpm.push({ track, bpm });
      } else {
        withoutBpm.push(track);
      }
    }

    if (withBpm.length < 2) {
      return 0;
    }

    const sorted = [...withBpm].sort((a, b) => a.bpm - b.bpm);
    const anchorTrack = anchorIdx >= 0 ? s.queue[anchorIdx] : s.currentTrack;
    const anchorBpm = getEffectiveBpm(anchorTrack);

    // Pick first track closest to current track's BPM (or calmest if anchor BPM unknown)
    let startIdx = 0;
    if (anchorBpm > 0) {
      let bestDiff = Infinity;
      for (let i = 0; i < sorted.length; i++) {
        const diff = Math.abs(sorted[i].bpm - anchorBpm);
        if (diff < bestDiff) {
          bestDiff = diff;
          startIdx = i;
        }
      }
    }

    const [startEntry] = sorted.splice(startIdx, 1);

    let arrangedWithBpm: TrackItem[];
    if (sorted.length === 1) {
      arrangedWithBpm = [startEntry.track, sorted[0].track];
    } else {
      // Highest BPM sits at the ~70% energy peak of the upcoming set
      const peakEntry = sorted.pop()!;
      const totalWithBpm = sorted.length + 2;
      const peakPos = Math.max(1, Math.min(totalWithBpm - 1, Math.round((totalWithBpm - 1) * 0.7)));
      const coolCount = Math.max(0, totalWithBpm - 1 - peakPos);

      const coolIndices = new Set<number>();
      if (coolCount > 0 && sorted.length > 0) {
        const step = sorted.length / coolCount;
        for (let k = 0; k < coolCount; k++) {
          const idx = Math.min(sorted.length - 1, Math.floor((k + 0.5) * step));
          coolIndices.add(idx);
        }
        // Guarantee exact coolCount picks even on small arrays
        for (let i = sorted.length - 1; i >= 0 && coolIndices.size < coolCount; i--) {
          coolIndices.add(i);
        }
      }

      const riseEntries: Array<{ track: TrackItem; bpm: number }> = [];
      const coolEntries: Array<{ track: TrackItem; bpm: number }> = [];
      for (let i = 0; i < sorted.length; i++) {
        if (coolIndices.has(i)) {
          coolEntries.push(sorted[i]);
        } else {
          riseEntries.push(sorted[i]);
        }
      }

      // Smooth climb from start -> peak, then smooth cool-down descending
      riseEntries.sort((a, b) => a.bpm - b.bpm);
      coolEntries.sort((a, b) => b.bpm - a.bpm);

      arrangedWithBpm = [
        startEntry.track,
        ...riseEntries.map((e) => e.track),
        peakEntry.track,
        ...coolEntries.map((e) => e.track),
      ];
    }

    const nextQueue = [...prefix, ...arrangedWithBpm, ...withoutBpm];

    pendingShufflePick = null;
    standbyPreloadToken++;
    isStandbyPreloading = false;
    cancelScheduledNextTrackPrefetch();
    audioEngine.clearStandbyDeck();

    set({ queue: nextQueue });
    return arrangedWithBpm.length;
  },
  setQueueIndex: (index) => set({ queueIndex: index }),

  playNext: (fromNaturalEnd = false) => {
    cancelErrorAutoSkip(true);
    const {
      queue,
      queueIndex,
      repeatMode,
      isShuffled,
      currentTrack,
      autoRadio,
      crossfadeDuration,
      sleepTimerMode,
    } = get();

    if (fromNaturalEnd === true && sleepTimerMode === 'end-of-track') {
      flushPulseListenBuffer(currentTrack);
      audioEngine.pause();
      set({
        isPlaying: false,
        sleepTimerMode: 'off',
        sleepTimerEndsAt: null,
        sleepTimerRemainingSec: null,
      });
      sleepTimerFadeTriggered = false;
      persistCurrentPlaybackSessionNow();
      showSleepTimerPausedToast(get().locale);
      setTimeout(() => {
        audioEngine.rampMasterGain(1, 0.25);
      }, 180);
      return;
    }

    if (queue.length === 0) return;
    if (repeatMode === 'one' && currentTrack) {
      set({ currentTime: 0 });
      get().playTrack(currentTrack, queueIndex);
      return;
    }
    let nextIndex: number;
    if (isShuffled) {
      const picked = resolveUpcomingQueueTarget();
      nextIndex = picked ? picked.index : Math.floor(Math.random() * queue.length);
      pendingShufflePick = null;
    } else {
      nextIndex = queueIndex + 1;
      if (nextIndex >= queue.length) {
        if (repeatMode === 'all') {
          nextIndex = 0;
        } else if (
          repeatMode === 'off' &&
          autoRadio &&
          !isAutoRadioFetching &&
          (typeof navigator === 'undefined' || navigator.onLine)
        ) {
          const radioGen = ++autoRadioRequestToken;
          isAutoRadioFetching = true;
          const radioPromise = currentTrack
            ? fetchDualGraphRecommendFromNode(currentTrack, {
                mode: 'radio',
                filter: get().radioFilter,
                limit: 16,
              })
            : fetch(
                resolveApiUrl(
                  `/api/music/search?q=${encodeURIComponent('phonk dark synthwave')}&provider=all`
                )
              )
                .then((r) => r.json())
                .then((d) => ({ tracks: d?.tracks || [], similarArtists: [] as RadioArtistSummary[] }));

          radioPromise
            .then((data) => {
              if (radioGen !== autoRadioRequestToken) return;
              if (data?.tracks && Array.isArray(data.tracks)) {
                const currentQ = get().queue;
                const newTracks = filterAndSpaceRadioCandidates(data.tracks, currentTrack, 12, {
                  baseQueue: currentQ,
                });

                if (newTracks.length > 0) {
                  const updatedQueue = [...currentQ, ...newTracks];
                  const newIdx = currentQ.length;
                  const nextTrack = newTracks[0];
                  const prevRadio = get().radioContext;
                  set({
                    queue: updatedQueue,
                    queueIndex: newIdx,
                    ...(currentTrack
                      ? {
                          radioContext: {
                            seedTrack: prevRadio?.seedTrack || currentTrack,
                            title:
                              prevRadio?.title ||
                              (currentTrack.artist && currentTrack.title
                                ? `${currentTrack.artist} - ${currentTrack.title}`
                                : currentTrack.title),
                            filter: get().radioFilter,
                            isActive: true,
                            isLoading: false,
                            similarArtists:
                              data.similarArtists?.length
                                ? data.similarArtists
                                : prevRadio?.similarArtists || [],
                            sourceMix: (data as DualGraphRadioResponse).sourceMix || prevRadio?.sourceMix,
                          },
                        }
                      : {}),
                  });
                  if (crossfadeDuration > 0) {
                    get().crossfadeToTrack(nextTrack, newIdx, 'crossfade');
                  } else if (fromNaturalEnd) {
                    get().crossfadeToTrack(nextTrack, newIdx, 'gapless');
                  } else {
                    get().playTrack(nextTrack, newIdx);
                  }
                  return;
                }
              }
              audioEngine.pause();
              set({ isPlaying: false });
            })
            .catch((err) => {
              if (radioGen !== autoRadioRequestToken) return;
              console.warn('[AUTO-RADIO] Failed to fetch next radio tracks:', err);
              audioEngine.pause();
              set({ isPlaying: false });
            })
            .finally(() => {
              if (radioGen === autoRadioRequestToken) {
                isAutoRadioFetching = false;
              }
            });
          return;
        } else {
          audioEngine.pause();
          set({ isPlaying: false });
          return;
        }
      }
    }
    const nextTrack = queue[nextIndex];
    if (
      typeof navigator !== 'undefined' &&
      !navigator.onLine &&
      nextTrack &&
      !isTrackLocallyAvailable(nextTrack, get().offlineTrackIds, get().autoOfflineIds)
    ) {
      const visited = new Set<string>([nextTrack.id]);
      if (currentTrack?.id) visited.add(currentTrack.id);
      const nearestOffline = findNearestOfflineTrackInQueue(
        queue,
        nextIndex,
        get().offlineTrackIds,
        visited,
        get().autoOfflineIds
      );
      if (nearestOffline) {
        get().setPlaybackError(
          t(get().locale, 'player.offlineJumpingToSaved', { title: nearestOffline.track.title })
        );
        get().playTrack(nearestOffline.track, nearestOffline.index);
      } else {
        audioEngine.pause();
        set({ isPlaying: false, isBuffering: false });
        get().setPlaybackError(t(get().locale, 'player.offlineNoSavedInQueue'));
      }
      return;
    }
    const nextResolvedUrl =
      nextTrack.streamUrl && !nextTrack.isLocal && nextTrack.source !== 'local'
        ? resolveStreamUrl(nextTrack.streamUrl, {
            title: nextTrack.title,
            artist: nextTrack.artist,
          })
        : '';
    if (crossfadeDuration > 0 && (fromNaturalEnd || !trackSwitchDebouncer.wouldDebounce())) {
      get().crossfadeToTrack(nextTrack, nextIndex, 'crossfade');
    } else if (
      fromNaturalEnd &&
      (audioEngine.isStandbyReady(nextResolvedUrl || undefined) ||
        Boolean(nextResolvedUrl && audioEngine.hasStandbyForUrl(nextResolvedUrl)))
    ) {
      get().crossfadeToTrack(nextTrack, nextIndex, 'gapless');
    } else {
      get().playTrack(nextTrack, nextIndex);
    }

    // Defer proactive background radio expansion until track startup buffering finishes (<= 3 remaining)
    if (
      autoRadio &&
      queue.length - (nextIndex + 1) <= 3 &&
      !isAutoRadioFetching &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      const capturedNextToken = playbackRequestToken;
      scheduleAfterPlaybackPriority(
        () => {
          const latest = get();
          if (
            latest.autoRadio &&
            latest.queue.length - (latest.queueIndex + 1) <= 3 &&
            !isAutoRadioFetching
          ) {
            void latest.autoFillRadioQueue(nextTrack);
          }
        },
        () => playbackRequestToken === capturedNextToken
      );
    }
  },

  playPrevious: () => {
    cancelErrorAutoSkip(true);
    const { queue, queueIndex, currentTime, currentTrack } = get();
    if (currentTime > 3 && currentTrack) {
      set({ currentTime: 0 });
      get().playTrack(currentTrack, queueIndex);
      return;
    }
    if (queue.length === 0) return;
    const prevIndex = queueIndex - 1 >= 0 ? queueIndex - 1 : queue.length - 1;
    const prevTrack = queue[prevIndex];
    get().playTrack(prevTrack, prevIndex);
  },

  addToHistory: (track) =>
    set((s) => ({
      history: [track, ...s.history.filter((t) => t.id !== track.id)].slice(0, 50),
    })),

  toggleAutoRadio: () =>
    set((s) => {
      const next = !s.autoRadio;
      saveSettingsToStorage({ autoRadio: next });
      scheduleCloudSync();
      return { autoRadio: next };
    }),

  setAutoRadio: (enabled) => {
    set({ autoRadio: enabled });
    saveSettingsToStorage({ autoRadio: enabled });
    scheduleCloudSync();
  },

  startRadioForTrack: async (track, filter) => {
    const activeFilter = filter ?? get().radioFilter ?? 'all';
    const radioTitle =
      track.artist && track.title ? `${track.artist} - ${track.title}` : track.title;

    set({
      autoRadio: true,
      radioFilter: activeFilter,
      radioContext: {
        seedTrack: track,
        title: radioTitle,
        filter: activeFilter,
        isActive: true,
        isLoading: true,
        similarArtists: [],
      },
    });

    // Start playing immediately (0ms delay), then populate Up Next with 15-20 YT+SC tracks
    await get().playTrack(track, 0, [track], { preserveRadioContext: true });
    const startReqToken = playbackRequestToken;
    const radioGen = ++autoRadioRequestToken;
    isAutoRadioFetching = true;

    try {
      const data = await fetchDualGraphRecommendFromNode(track, {
        mode: 'radio',
        filter: activeFilter,
        limit: 20,
        excludeQueue: [track],
      });
      if (playbackRequestToken !== startReqToken || radioGen !== autoRadioRequestToken) return;

      const cleanedRelated = filterAndSpaceRadioCandidates(data.tracks, track, 18, {
        baseQueue: [track],
        includeHistory: activeFilter !== 'familiar',
      });
      const latestQueue = get().queue;
      const latestIdx = Math.max(0, get().queueIndex);
      const prefix = latestQueue.slice(0, latestIdx + 1);
      const updatedQueue = [...prefix, ...cleanedRelated];

      set({
        queue: updatedQueue,
        radioContext: {
          seedTrack: track,
          title: data.radioTitle || radioTitle,
          filter: activeFilter,
          isActive: true,
          isLoading: false,
          similarArtists: data.similarArtists || [],
          sourceMix: data.sourceMix,
        },
      });
      prefetchNextInQueue(updatedQueue, latestIdx);
    } catch (err) {
      if (playbackRequestToken !== startReqToken) return;
      console.warn('[RADIO FOR TRACK ERROR]', err);
      const curRadio = get().radioContext;
      if (curRadio) {
        set({ radioContext: { ...curRadio, isLoading: false } });
      }
    } finally {
      if (radioGen === autoRadioRequestToken) {
        isAutoRadioFetching = false;
      }
    }
  },

  setRadioFilter: async (filter) => {
    const { currentTrack, radioContext, queue, queueIndex } = get();
    const seedTrack = radioContext?.seedTrack || currentTrack;
    set({
      radioFilter: filter,
      ...(seedTrack
        ? {
            radioContext: {
              seedTrack,
              title:
                radioContext?.title ||
                (seedTrack.artist && seedTrack.title
                  ? `${seedTrack.artist} - ${seedTrack.title}`
                  : seedTrack.title),
              filter,
              isActive: true,
              isLoading: true,
              similarArtists: radioContext?.similarArtists || [],
              sourceMix: radioContext?.sourceMix,
            },
          }
        : {}),
    });

    if (!seedTrack || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      const cur = get().radioContext;
      if (cur) set({ radioContext: { ...cur, isLoading: false } });
      return;
    }

    const radioGen = ++autoRadioRequestToken;
    isAutoRadioFetching = true;
    try {
      const playedPrefix = queue.slice(0, Math.max(0, queueIndex + 1));
      const data = await fetchDualGraphRecommendFromNode(seedTrack, {
        mode: 'radio',
        filter,
        limit: 20,
        excludeQueue: playedPrefix,
      });
      if (radioGen !== autoRadioRequestToken) return;

      const latest = get();
      const latestPrefix = latest.queue.slice(0, Math.max(0, latest.queueIndex + 1));
      const freshUpcoming = filterAndSpaceRadioCandidates(data.tracks, seedTrack, 18, {
        baseQueue: latestPrefix,
        includeHistory: filter !== 'familiar',
      });
      const rebuiltQueue = [...latestPrefix, ...freshUpcoming];

      set({
        queue: rebuiltQueue,
        radioContext: {
          seedTrack,
          title:
            data.radioTitle ||
            latest.radioContext?.title ||
            `${seedTrack.artist} - ${seedTrack.title}`,
          filter,
          isActive: true,
          isLoading: false,
          similarArtists:
            data.similarArtists?.length > 0
              ? data.similarArtists
              : latest.radioContext?.similarArtists || [],
          sourceMix: data.sourceMix,
        },
      });
      prefetchNextInQueue(rebuiltQueue, latest.queueIndex);
    } catch (err) {
      if (radioGen !== autoRadioRequestToken) return;
      console.warn('[RADIO FILTER ERROR]', err);
      const cur = get().radioContext;
      if (cur) set({ radioContext: { ...cur, isLoading: false } });
    } finally {
      if (radioGen === autoRadioRequestToken) {
        isAutoRadioFetching = false;
      }
    }
  },

  saveCurrentRadioAsPlaylist: () => {
    const { queue, queueIndex, currentTrack, radioContext, locale } = get();
    if (queue.length === 0) return null;
    const startIdx = Math.max(0, queueIndex);
    const radioTracks = queue.slice(startIdx);
    const finalTracks = radioTracks.length >= 2 ? radioTracks : [...queue];
    if (finalTracks.length === 0) return null;

    finalTracks.forEach((tr) => {
      if (tr.streamUrl && !get().isOnlineTrackSaved(tr.id)) {
        get().saveOnlineTrackToLibrary(tr);
      }
    });

    const seed = radioContext?.seedTrack || currentTrack || finalTracks[0];
    const baseLabel =
      radioContext?.title ||
      (seed?.artist && seed?.title ? `${seed.artist} - ${seed.title}` : seed?.title || 'ECHOLITH');
    const name = t(locale, 'queue.savedRadioPlaylistName', { title: baseLabel });
    const now = Date.now();
    const newId = `playlist-${now}`;
    const newPl: Playlist = {
      id: newId,
      name,
      ...(seed?.coverUrl ? { coverUrl: seed.coverUrl } : {}),
      createdAt: now,
      updatedAt: now,
      tracks: finalTracks,
    };

    const updated = [...get().playlists, newPl];
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
    get().showPlaylistToast(t(locale, 'queue.savedRadioToast', { name }));
    return newId;
  },

  playAutoMix: async (kind) => {
    const s = get();
    const input = {
      likedIds: s.likedIds,
      library: s.library as unknown as ShelfTrackItem[],
      history: s.history as unknown as ShelfTrackItem[],
      playlists: s.playlists as unknown as Array<{ tracks?: ShelfTrackItem[] }>,
    };
    const shelf =
      kind === 'replay' ? getListenAgainShelf(input) : getForgottenFavoritesShelf(input);
    const rawTracks = shelf?.mix?.tracks || [];
    if (rawTracks.length === 0) return;

    const mixQueue = rawTracks.map((tr) => hydrateTrackWithCachedBpm(shelfTrackToTrackItem(tr)));
    const mixTitle =
      kind === 'replay'
        ? t(s.locale, 'discover.replayMixCardTitle')
        : t(s.locale, 'discover.archiveMixCardTitle');

    set({
      autoRadio: true,
      radioContext: {
        seedTrack: mixQueue[0],
        title: mixTitle,
        filter: s.radioFilter,
        isActive: true,
        isLoading: false,
        similarArtists: [],
      },
    });
    await get().playTrack(mixQueue[0], 0, mixQueue, { preserveRadioContext: true });
  },

  setTasteMigrationOpen: (open) => set({ isTasteMigrationOpen: Boolean(open) }),

  launchMyWave: async (options) => {
    if (get().isLaunchingMyWave) return;
    const forceRefresh = Boolean(options?.forceRefresh);
    set({ autoRadio: true });

    const s = get();
    if (!forceRefresh && s.forYouTracks.length > 0) {
      const waveQueue = [...s.forYouTracks];
      set({
        radioContext: {
          seedTrack: waveQueue[0],
          title: t(s.locale, 'discover.mobileWaveTitle'),
          filter: s.radioFilter,
          isActive: true,
          isLoading: false,
          similarArtists: [],
        },
      });
      await get().playTrack(waveQueue[0], 0, waveQueue, { preserveRadioContext: true });
      return;
    }

    set({ isLaunchingMyWave: true });
    try {
      const payload = buildForYouPayloadFromStore();
      if (!isLocalOrigin() && get().streamNodeStatus === 'checking') {
        await awaitStreamNodeResolution(4500);
      }

      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        if (hasReachableStreamNodeCandidate()) {
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 7000);
            try {
              const res = await fetch(resolveApiUrl('/api/music/for-you'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  ...payload,
                  limit: 20,
                  refresh: forceRefresh,
                }),
                signal: controller.signal,
              });
              if (res.ok) {
                markStreamNodeOnline();
                const data = await res.json();
                if (Array.isArray(data?.tracks) && data.tracks.length > 0) {
                  const tracks = (data.tracks as TrackItem[]).map((tr) =>
                    hydrateTrackWithCachedBpm(tr)
                  );
                  const basedOn = Array.isArray(data.basedOn) ? data.basedOn : [];
                  const coldStart = Boolean(data.coldStart);
                  get().setForYouFeed({ tracks, basedOn, coldStart });
                  set({
                    radioContext: {
                      seedTrack: tracks[0],
                      title: t(get().locale, 'discover.mobileWaveTitle'),
                      filter: get().radioFilter,
                      isActive: true,
                      isLoading: false,
                      similarArtists: [],
                    },
                  });
                  await get().playTrack(tracks[0], 0, tracks, { preserveRadioContext: true });
                  return;
                }
              }
            } finally {
              clearTimeout(timer);
            }
          } catch {
            // Fall through to Audius direct wave
          }
        }

        try {
          const { seeds, excludeIds } = getTopSeeds();
          const directWave = await fetchAudiusForYouDirect(seeds, excludeIds);
          if (directWave.length > 0) {
            get().setForYouFeed({ tracks: directWave, basedOn: [], coldStart: true });
            set({
              radioContext: {
                seedTrack: directWave[0],
                title: t(get().locale, 'discover.mobileWaveTitle'),
                filter: get().radioFilter,
                isActive: true,
                isLoading: false,
                similarArtists: [],
              },
            });
            await get().playTrack(directWave[0], 0, directWave, { preserveRadioContext: true });
            return;
          }
        } catch {}
      }

      const fallback = get().forYouTracks.length > 0 ? get().forYouTracks : get().library;
      if (fallback.length > 0) {
        await get().playTrack(fallback[0], 0, fallback);
      }
    } catch (err) {
      console.warn('[MY WAVE LAUNCH ERROR]', err);
    } finally {
      set({ isLaunchingMyWave: false });
    }
  },

  toggleMyWave: async () => {
    const s = get();
    const isWavePlaying = Boolean(
      s.currentTrack &&
        (s.radioContext?.isActive ||
          s.forYouTracks.some((tr) => tr.id === s.currentTrack?.id))
    );
    if (isWavePlaying) {
      await get().togglePlay();
      return;
    }
    await get().launchMyWave();
  },

  fetchRelatedForCurrentTrack: async (force = false) => {
    const { currentTrack, relatedTabTrackId, relatedTabTracks, relatedTabLoading } = get();
    if (!currentTrack) {
      set({
        relatedTabTracks: [],
        relatedTabArtists: [],
        relatedTabLoading: false,
        relatedTabTrackId: null,
      });
      return;
    }
    if (
      !force &&
      relatedTabTrackId === currentTrack.id &&
      (relatedTabTracks.length > 0 || relatedTabLoading)
    ) {
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      set({ relatedTabLoading: false });
      return;
    }

    const reqToken = ++relatedTabRequestToken;
    set({
      relatedTabLoading: true,
      relatedTabTrackId: currentTrack.id,
    });

    try {
      const data = await fetchDualGraphRecommendFromNode(currentTrack, {
        mode: 'related',
        filter: 'all',
        limit: 12,
        excludeQueue: [currentTrack],
      });
      if (reqToken !== relatedTabRequestToken) return;
      const hydrated = data.tracks.map((tr) => hydrateTrackWithCachedBpm(tr));
      set({
        relatedTabTracks: hydrated,
        relatedTabArtists: data.similarArtists || [],
        relatedTabLoading: false,
        relatedTabTrackId: currentTrack.id,
      });
    } catch (err) {
      if (reqToken !== relatedTabRequestToken) return;
      console.warn('[RELATED TAB FETCH ERROR]', err);
      set({ relatedTabLoading: false });
    }
  },

  dislikeTrack: (track) => {
    recordDislike(track);
    const { queue, queueIndex, currentTrack, forYouTracks } = get();
    const isCurrent = currentTrack?.id === track.id;
    const targetClean = extractYtVideoId(track.id, track.source) || track.id;
    const removedIdx = queue.findIndex((t) => t.id === track.id);

    const newQueue = queue.filter((t) => {
      const tClean = extractYtVideoId(t.id, t.source) || t.id;
      return t.id !== track.id && tClean !== targetClean;
    });
    const nextForYou = forYouTracks.filter((t) => {
      const tClean = extractYtVideoId(t.id, t.source) || t.id;
      return t.id !== track.id && tClean !== targetClean;
    });

    let newIndex = queueIndex;
    if (newQueue.length === 0) {
      newIndex = -1;
    } else if (removedIdx !== -1 && removedIdx < queueIndex) {
      newIndex = queueIndex - 1;
    } else {
      newIndex = Math.min(queueIndex, newQueue.length - 1);
    }

    set({
      queue: newQueue,
      queueIndex: newIndex,
      forYouTracks: nextForYou,
    });
    scheduleCloudSync();

    if (isCurrent) {
      if (newQueue.length > 0) {
        const nextIdx =
          removedIdx !== -1 && removedIdx < newQueue.length ? removedIdx : 0;
        const candidate = newQueue[nextIdx];
        if (get().crossfadeDuration > 0) {
          get().crossfadeToTrack(candidate, nextIdx);
        } else {
          get().playTrack(candidate, nextIdx);
        }
      } else if (nextForYou.length > 0) {
        const fallbackTrack = nextForYou[0];
        get().playTrack(fallbackTrack, 0, [fallbackTrack]);
      } else {
        playbackRequestToken++;
        pendingShufflePick = null;
        cancelStandbyAndPendingRadio();
        audioEngine.cancelActiveTransition(true);
        audioEngine.clearStandbyDeck();
        audioEngine.stop();
        set({
          currentTrack: null,
          isPlaying: false,
          currentTime: 0,
          loopA: null,
          loopB: null,
          isAbLoopActive: false,
        });
      }
    }
  },

  autoFillRadioQueue: async (track) => {
    if (!get().autoRadio || isAutoRadioFetching) return;
    const radioGen = ++autoRadioRequestToken;
    isAutoRadioFetching = true;
    const activeFilter = get().radioFilter ?? 'all';
    const prevRadio = get().radioContext;
    if (prevRadio?.isActive) {
      set({ radioContext: { ...prevRadio, isLoading: true } });
    }
    try {
      const data = await fetchDualGraphRecommendFromNode(track, {
        mode: 'radio',
        filter: activeFilter,
        limit: 20,
      });
      if (radioGen !== autoRadioRequestToken) return;
      const candidateTracks = data.tracks || [];
      if (Array.isArray(candidateTracks) && candidateTracks.length > 0) {
        const { queue, queueIndex, currentTrack } = get();
        if (currentTrack && currentTrack.id !== track.id && !queue.some((t) => t.id === track.id)) {
          return;
        }
        const targetFill = queue.length <= 2 ? 16 : 12;
        const additional = filterAndSpaceRadioCandidates(candidateTracks, track, targetFill, {
          baseQueue: queue,
          includeHistory: activeFilter !== 'familiar',
        });
        const curRadio = get().radioContext;
        if (additional.length > 0) {
          const updatedQueue = [...queue, ...additional];
          const seedForHeader = curRadio?.seedTrack || track;
          set({
            queue: updatedQueue,
            radioContext: {
              seedTrack: seedForHeader,
              title:
                curRadio?.title ||
                data.radioTitle ||
                (seedForHeader.artist && seedForHeader.title
                  ? `${seedForHeader.artist} - ${seedForHeader.title}`
                  : seedForHeader.title),
              filter: activeFilter,
              isActive: true,
              isLoading: false,
              similarArtists:
                data.similarArtists?.length > 0
                  ? data.similarArtists
                  : curRadio?.similarArtists || [],
              sourceMix: data.sourceMix || curRadio?.sourceMix,
            },
          });
          prefetchNextInQueue(updatedQueue, queueIndex);
        } else if (curRadio) {
          set({ radioContext: { ...curRadio, isLoading: false } });
        }
      } else {
        const curRadio = get().radioContext;
        if (curRadio) {
          set({ radioContext: { ...curRadio, isLoading: false } });
        }
      }
    } catch (err) {
      console.warn('[AUTOFILL RADIO ERROR]', err);
      const curRadio = get().radioContext;
      if (curRadio && radioGen === autoRadioRequestToken) {
        set({ radioContext: { ...curRadio, isLoading: false } });
      }
    } finally {
      if (radioGen === autoRadioRequestToken) {
        isAutoRadioFetching = false;
      }
    }
  },

  /* ========================================================================= */
  /*                          Offline Vault Operations                         */
  /* ========================================================================= */

  refreshOfflineStatus: async () => {
    try {
      const stats = await getDetailedOfflineStats();
      set({
        offlineTrackIds: stats.pinnedIds,
        pinnedOfflineIds: stats.pinnedIds,
        autoOfflineIds: stats.autoIds,
        offlineStorageBytes: stats.totalBytes,
        pinnedStorageBytes: stats.pinnedBytes,
        autoStorageBytes: stats.autoBytes,
      });
    } catch (err) {
      console.warn('[OFFLINE STATUS REFRESH ERROR]', err);
    }
  },

  setIsOnline: (online) => set({ isOnline: online }),
  setAutoCacheEnabled: (enabled) => {
    set({ autoCacheEnabled: enabled });
    saveSettingsToStorage({ autoCacheEnabled: enabled });
  },
  setLibraryFilterTab: (tab) => set({ libraryFilterTab: tab }),

  downloadTrackOffline: async (track, externalSignal) => {
    const { offlineTrackIds, autoOfflineIds, downloadingTrackIds } = get();
    if (offlineTrackIds.includes(track.id)) return true;

    // Instant promote to 'pinned' when already cached by auto-cache (zero server download)
    if (autoOfflineIds.includes(track.id)) {
      const promoted = await promoteAutoCachedTrackToPinned(track);
      if (promoted) {
        get().saveOnlineTrackToLibrary(track);
        await get().refreshOfflineStatus();
        return true;
      }
    }

    if (downloadingTrackIds.includes(track.id)) return false;
    if (!track.streamUrl) return false;
    if (externalSignal?.aborted) return false;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      get().setPlaybackError('No internet connection');
      return false;
    }

    let targetTrack = track;
    if (isCatalogTrackRequiringResolve(targetTrack)) {
      const resolved = await resolveCatalogTrackOnNode(targetTrack, externalSignal);
      if (!resolved || !resolved.streamUrl) {
        get().setPlaybackError(t(get().locale, 'player.trackUnavailableYt'));
        return false;
      }
      targetTrack = {
        ...resolved,
        title: targetTrack.title || resolved.title,
        artist: targetTrack.artist || resolved.artist,
        album: targetTrack.album || resolved.album,
        coverUrl: targetTrack.coverUrl || resolved.coverUrl,
        catalogMeta: false,
      };
    }

    const downloadUrl = resolveStreamUrl(targetTrack.streamUrl || '', {
      download: true,
      title: targetTrack.title,
      artist: targetTrack.artist,
    });
    const isNodeBackedTrack = isNodeBackedStreamTrack(targetTrack);
    if (!downloadUrl || (isNodeBackedTrack && !isLocalOrigin() && !hasReachableStreamNodeCandidate())) {
      get().setPlaybackError(t(get().locale, 'player.nodeOfflineError'));
      return false;
    }

    set((s) => ({
      downloadingTrackIds: [...s.downloadingTrackIds, targetTrack.id],
      downloadProgress: { ...s.downloadProgress, [targetTrack.id]: 0 },
    }));

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timeoutId = setTimeout(() => controller.abort(), 90000);

    try {
      // Ensure metadata persists in Vault even offline
      get().saveOnlineTrackToLibrary(targetTrack);

      await cacheTrackOfflineBinary(
        targetTrack,
        downloadUrl,
        (ratio) => {
          const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
          set((s) => {
            if (s.downloadProgress[targetTrack.id] === pct) return s;
            return {
              downloadProgress: { ...s.downloadProgress, [targetTrack.id]: pct },
            };
          });
        },
        controller.signal,
        { sourceType: 'pinned' }
      );

      if (isNodeBackedTrack && !isLocalOrigin()) {
        markStreamNodeOnline();
      }
      await get().refreshOfflineStatus();
      return true;
    } catch (err: any) {
      if (!externalSignal?.aborted) {
        console.warn('[OFFLINE DOWNLOAD ERROR]', track.title, err);
        const msg =
          err?.name === 'AbortError'
            ? `Download timed out for "${track.title}"`
            : `Failed to cache "${track.title}" offline`;
        get().setPlaybackError(msg);
      }
      return false;
    } finally {
      clearTimeout(timeoutId);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      set((s) => {
        const nextProgress = { ...s.downloadProgress };
        delete nextProgress[track.id];
        delete nextProgress[targetTrack.id];
        return {
          downloadingTrackIds: s.downloadingTrackIds.filter(
            (id) => id !== track.id && id !== targetTrack.id
          ),
          downloadProgress: nextProgress,
        };
      });
    }
  },

  downloadPlaylistOffline: async (playlistId, overrideTracks) => {
    if (playlistDownloadAbortMap.has(playlistId)) return;

    const pl = get().playlists.find((p) => p.id === playlistId);
    const sourceTracks = overrideTracks || pl?.tracks || [];
    const { offlineTrackIds } = get();
    const candidates = sourceTracks.filter(
      (t) => Boolean(t.streamUrl) && !offlineTrackIds.includes(t.id)
    );

    if (candidates.length === 0) return;

    const controller = new AbortController();
    playlistDownloadAbortMap.set(playlistId, controller);

    set((s) => {
      const nextNotice = { ...s.playlistDownloadNotice };
      delete nextNotice[playlistId];
      return {
        playlistDownloadProgress: {
          ...s.playlistDownloadProgress,
          [playlistId]: { completed: 0, total: candidates.length, failed: 0 },
        },
        playlistDownloadNotice: nextNotice,
      };
    });

    let completedCount = 0;
    let failedCount = 0;
    let successCount = 0;
    const CONCURRENCY = 2;

    try {
      for (let i = 0; i < candidates.length; i += CONCURRENCY) {
        if (controller.signal.aborted) break;
        const batch = candidates.slice(i, i + CONCURRENCY);
        await Promise.all(
          batch.map(async (t) => {
            if (controller.signal.aborted) return;
            const ok = await get().downloadTrackOffline(t, controller.signal);
            completedCount++;
            if (ok) successCount++;
            else if (!controller.signal.aborted) failedCount++;
            set((s) => ({
              playlistDownloadProgress: {
                ...s.playlistDownloadProgress,
                [playlistId]: {
                  completed: completedCount,
                  total: candidates.length,
                  failed: failedCount,
                },
              },
            }));
          })
        );
      }
    } finally {
      playlistDownloadAbortMap.delete(playlistId);
      const wasCancelled = controller.signal.aborted;
      const loc = get().locale;
      const summary = wasCancelled
        ? t(loc, 'playlists.batchCancelled', { saved: successCount })
        : failedCount > 0
        ? t(loc, 'playlists.batchPartial', {
            saved: successCount,
            total: candidates.length,
            failed: failedCount,
          })
        : t(loc, 'playlists.batchDone', { saved: successCount });

      set((s) => {
        const nextProg = { ...s.playlistDownloadProgress };
        delete nextProg[playlistId];
        return {
          playlistDownloadProgress: nextProg,
          playlistDownloadNotice: {
            ...s.playlistDownloadNotice,
            [playlistId]: { message: summary, isError: failedCount > 0 },
          },
        };
      });

      setTimeout(() => {
        set((s) => {
          const next = { ...s.playlistDownloadNotice };
          delete next[playlistId];
          return { playlistDownloadNotice: next };
        });
      }, 5000);
    }
  },

  cancelPlaylistDownload: (playlistId) => {
    const controller = playlistDownloadAbortMap.get(playlistId);
    if (controller) {
      controller.abort();
      playlistDownloadAbortMap.delete(playlistId);
    }
    set((s) => {
      const nextProg = { ...s.playlistDownloadProgress };
      delete nextProg[playlistId];
      return { playlistDownloadProgress: nextProg };
    });
  },

  removePlaylistOffline: async (playlistId, overrideTracks) => {
    const pl = get().playlists.find((p) => p.id === playlistId);
    const tracks = overrideTracks || pl?.tracks || [];
    const { offlineTrackIds } = get();
    const targets = tracks.filter((t) => offlineTrackIds.includes(t.id));
    if (targets.length === 0) return;

    await Promise.all(targets.map((t) => removeOfflineTrackFromVault(t.id)));
    await get().refreshOfflineStatus();
    set((s) => ({
      playlistDownloadNotice: {
        ...s.playlistDownloadNotice,
        [playlistId]: {
          message: t(s.locale, 'playlists.batchRemovedOffline', { count: targets.length }),
        },
      },
    }));

    setTimeout(() => {
      set((s) => {
        const next = { ...s.playlistDownloadNotice };
        delete next[playlistId];
        return { playlistDownloadNotice: next };
      });
    }, 4000);
  },

  resumeFromHandoff: async () => {
    const candidate = get().handoffCandidate;
    if (!candidate?.track?.id) return;

    const hydrateSnap = (s: HandoffTrackSnapshot): TrackItem =>
      hydrateTrackWithCachedBpm({
        ...s,
        tags: (s.tags || ['stream']) as MoodTag[],
        waveform: generateSyntheticWaveform(s.id, 100),
      });

    const targetTrack = hydrateSnap(candidate.track);
    const hydratedQueue =
      candidate.queueSnapshot && candidate.queueSnapshot.length > 0
        ? candidate.queueSnapshot.map(hydrateSnap)
        : [targetTrack];
    const safeIdx = Math.max(
      0,
      Math.min(hydratedQueue.length - 1, candidate.queueIndex ?? 0)
    );

    set({
      handoffCandidate: null,
      handoffDismissedAt: candidate.updatedAt,
    });

    await get().playTrack(targetTrack, safeIdx, hydratedQueue);

    const seekPos = Number(candidate.positionSec || 0);
    if (seekPos > 1) {
      const el = audioEngine.activeAudioElement;
      if (el && el.readyState < 1) {
        const applyDelayedSeek = () => {
          audioEngine.seek(seekPos, targetTrack.buffer);
          get().setCurrentTime(seekPos);
        };
        el.addEventListener('loadedmetadata', applyDelayedSeek, { once: true });
      } else {
        audioEngine.seek(seekPos, targetTrack.buffer);
        get().setCurrentTime(seekPos);
      }
    }
  },

  dismissHandoff: () => {
    const candidate = get().handoffCandidate;
    set({
      handoffCandidate: null,
      handoffDismissedAt: candidate?.updatedAt || Date.now(),
    });
  },

  removeOfflineTrack: async (trackId) => {
    try {
      await removeOfflineTrackFromVault(trackId);
      await get().refreshOfflineStatus();
    } catch (err) {
      console.warn('[OFFLINE REMOVE ERROR]', err);
    }
  },

  clearAutoCache: async () => {
    try {
      await clearAutoOfflineCache();
      await get().refreshOfflineStatus();
    } catch (err) {
      console.warn('[OFFLINE CLEAR AUTO ERROR]', err);
    }
  },

  clearAllOfflineCache: async () => {
    try {
      await wipeOfflineCacheVault();
      set({
        offlineTrackIds: [],
        pinnedOfflineIds: [],
        autoOfflineIds: [],
        offlineStorageBytes: 0,
        pinnedStorageBytes: 0,
        autoStorageBytes: 0,
      });
    } catch (err) {
      console.warn('[OFFLINE CLEAR ALL ERROR]', err);
    }
  },

  /* ========================================================================= */
  /*                           Auth & Modal Control                            */
  /* ========================================================================= */

  setAuthModalOpen: (open) =>
    set({
      isAuthModalOpen: open,
      ...(!open ? { authPromptReason: null } : {}),
    }),
  promptAuthForAction: (reason) =>
    set({
      authPromptReason: reason || t(get().locale, 'auth.guestPromptDefault'),
      isAuthModalOpen: true,
    }),
  setFeedbackModalOpen: (open) => set({ isFeedbackModalOpen: open }),
  setScrobbleModalOpen: (open) => set({ isScrobbleModalOpen: open }),
  setConnectDevices: (devices) => set({ connectDevices: devices }),
  setRemoteTargetDeviceId: (deviceId) => set({ remoteTargetDeviceId: deviceId }),
  setAuthRestrictedError: (err) => set({ authRestrictedError: err }),
  setPendingInviteCodeState: (code) => {
    const clean = code ? code.trim().toUpperCase() : null;
    setPendingInviteCode(clean);
    set({ pendingInviteCode: clean || null });
  },
  setNodeModalOpen: (open) => set({ isNodeModalOpen: open }),
  setIncomingSharedPlaylist: (snapshot) => set({ incomingSharedPlaylist: snapshot }),

  handleUrlShareParams: async () => {
    if (typeof window === 'undefined') return;
    const search = window.location.search;
    const hash = window.location.hash;
    const params = new URLSearchParams(search);
    const sharedTrackParam = params.get('track')?.trim();
    const sharedPlaylistParam = params.get('playlist')?.trim();
    const jamParam = params.get('jam')?.trim();
    const collabParam = params.get('collab')?.trim();
    const inviteParam = params.get('invite')?.trim();
    const hasHashShare = hash.includes('share=');

    const sessionJamFallback = !jamParam ? readPendingSessionKey(PENDING_JAM_SESSION_KEY) : null;
    const sessionCollabFallback = !collabParam ? readPendingSessionKey(PENDING_COLLAB_SESSION_KEY) : null;

    if (
      !sharedTrackParam &&
      !sharedPlaylistParam &&
      !jamParam &&
      !collabParam &&
      !inviteParam &&
      !hasHashShare &&
      !sessionJamFallback &&
      !sessionCollabFallback
    ) {
      return;
    }

    if (
      sharedTrackParam ||
      sharedPlaylistParam ||
      jamParam ||
      collabParam ||
      hasHashShare ||
      sessionJamFallback ||
      sessionCollabFallback
    ) {
      hasDirectShareLaunchParam = true;
    }

    if (inviteParam) {
      const normalizedCode = inviteParam.toUpperCase();
      set({ pendingInviteCode: normalizedCode, authRestrictedError: null });
      const signedEmail = get().authUser?.email;
      if (signedEmail) {
        setPendingInviteCode(normalizedCode);
        const res = await redeemInviteWithNode(normalizedCode, signedEmail);
        if (res.ok) {
          setPendingInviteCode(null);
          set({ pendingInviteCode: null });
        }
      } else {
        set({ isAuthModalOpen: true });
        setPendingInviteCode(normalizedCode);
      }
      if (
        !jamParam &&
        !sessionJamFallback &&
        !collabParam &&
        !sessionCollabFallback &&
        !sharedPlaylistParam &&
        !sharedTrackParam &&
        !hasHashShare
      ) {
        return;
      }
    }

    const effectiveJamRaw = jamParam || sessionJamFallback;
    if (effectiveJamRaw) {
      const normalizedJam = normalizeJamRoomCode(effectiveJamRaw) || effectiveJamRaw;
      writePendingSessionKey(PENDING_JAM_SESSION_KEY, normalizedJam);
      set({
        pendingJamRoomId: normalizedJam,
        jamError: null,
        isJamModalOpen: true,
      });
      if (jamParam) {
        stripUrlQueryParams(['jam']);
      }
      if (get().authUser) {
        await get().joinJamRoom(normalizedJam);
      }
      return;
    }

    const effectiveCollabId = collabParam || sessionCollabFallback;
    if (effectiveCollabId) {
      writePendingSessionKey(PENDING_COLLAB_SESSION_KEY, effectiveCollabId);
      set({ activePage: 'playlists', pendingCollabId: effectiveCollabId, collabError: null });
      if (collabParam) {
        stripUrlQueryParams(['collab']);
      }
      try {
        const preview = await fetchCollabPlaylistPreview(effectiveCollabId);
        if (preview) {
          set({ incomingCollabPlaylist: preview });
          const signedUid = get().authUser?.uid;
          if (signedUid && preview.memberUids.includes(signedUid)) {
            const linkedPl = get().playlists.find((p) => p.collabPlaylistId === preview.id);
            const openId = linkedPl?.id || preview.id;
            try {
              window.sessionStorage.setItem('monolith_open_playlist_id', openId);
            } catch {}
            window.dispatchEvent(new CustomEvent('monolith-open-playlist', { detail: openId }));
          }
        } else if (get().authUser) {
          writePendingSessionKey(PENDING_COLLAB_SESSION_KEY, null);
          set({
            pendingCollabId: null,
            collabError: 'Collaborative playlist not found or sharing was closed.',
          });
        }
      } catch (err) {
        if (get().authUser) {
          set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
        }
      }
      return;
    }

    if (sharedPlaylistParam || hasHashShare) {
      const snapshot = await loadSharedPlaylistFromParams(search, hash);
      if (snapshot && snapshot.tracks.length > 0) {
        set({ incomingSharedPlaylist: snapshot, activePage: 'playlists' });
      }
      stripUrlQueryParams(['playlist'], hasHashShare);
      return;
    }

    if (sharedTrackParam) {
      const cleanParam = sharedTrackParam;
      const sharedTitle = params.get('title')?.trim();
      const sharedArtist = params.get('artist')?.trim();
      const ytVid = extractYtVideoId(cleanParam);
      const canonicalYtId = ytVid ? `yt-${ytVid}` : null;

      const inVault =
        get().library.find(
          (t) => t.id === cleanParam || (canonicalYtId ? t.id === canonicalYtId : false)
        ) ||
        get()
          .playlists.flatMap((p) => p.tracks)
          .find((t) => t.id === cleanParam || (canonicalYtId ? t.id === canonicalYtId : false));

      if (inVault) {
        if (
          !isLocalOrigin() &&
          isNodeBackedStreamTrack(inVault) &&
          typeof navigator !== 'undefined' &&
          navigator.onLine
        ) {
          await awaitStreamNodeResolution(3500);
        }
        stripUrlQueryParams(['track', 'title', 'artist']);
        await get().playTrack(inVault);
        return;
      }

      if (/^sc-\d{4,16}$/.test(cleanParam)) {
        const rawScId = cleanParam.slice(3);
        const scTrack: TrackItem = {
          id: cleanParam,
          title: sharedTitle || `SoundCloud Track (${rawScId})`,
          artist: sharedArtist || 'SoundCloud',
          album: 'SoundCloud',
          genre: 'SoundCloud',
          bpm: 0,
          duration: 0,
          mood: { x: 0.4, y: 0.4 },
          tags: ['chill'],
          coverSeed: rawScId.split('').reduce((a, c) => a + c.charCodeAt(0), 0),
          waveform: generateSyntheticWaveform(cleanParam, 100),
          streamUrl: `/api/music/stream?provider=soundcloud&id=${encodeURIComponent(rawScId)}`,
          source: 'soundcloud',
          bitrate: '128-256 kbps SC',
          sampleRate: '44.1 kHz',
        };
        set({ currentTrack: scTrack, queue: [scTrack], queueIndex: 0 });
        if (!isLocalOrigin() && typeof navigator !== 'undefined' && navigator.onLine) {
          await awaitStreamNodeResolution(3500);
        }
        stripUrlQueryParams(['track', 'title', 'artist']);
        void get().playTrack(scTrack);
        return;
      }

      if (ytVid) {
        const trackId = `yt-${ytVid}`;
        const resolvedTrack: TrackItem = {
          id: trackId,
          title: sharedTitle || `YouTube Stream (${ytVid})`,
          artist: sharedArtist || 'Shared Track',
          album: '',
          genre: 'YouTube',
          bpm: 0,
          duration: 0,
          mood: { x: 0.5, y: 0.5 },
          tags: ['energetic'],
          coverSeed: ytVid.split('').reduce((a, c) => a + c.charCodeAt(0), 0),
          coverUrl: `https://i.ytimg.com/vi/${ytVid}/hqdefault.jpg`,
          coverFallbacks: [`https://i.ytimg.com/vi/${ytVid}/mqdefault.jpg`],
          waveform: generateSyntheticWaveform(trackId, 100),
          streamUrl: `/api/music/stream?provider=youtube&id=${ytVid}`,
          source: 'youtube',
          bitrate: '160 kbps OPUS',
          sampleRate: '48.0 kHz',
        };

        // Ensure currentTrack is immediately visible in DockPlayer while stream node resolves
        set({ currentTrack: resolvedTrack, queue: [resolvedTrack], queueIndex: 0 });
        if (!isLocalOrigin() && typeof navigator !== 'undefined' && navigator.onLine) {
          await awaitStreamNodeResolution(3500);
        }
        stripUrlQueryParams(['track', 'title', 'artist']);
        void get().playTrack(resolvedTrack);

        // Enrich shared track metadata async if query didn't specify title
        if (!sharedTitle && (isLocalOrigin() || get().streamNodeStatus !== 'offline')) {
          fetch(resolveApiUrl(`/api/music/search?q=${encodeURIComponent(ytVid)}&provider=youtube`))
            .then((r) => r.json())
            .then((data) => {
              const hit = Array.isArray(data?.tracks)
                ? data.tracks.find((t: TrackItem) => t.id === trackId) || data.tracks[0]
                : null;
              if (hit && get().currentTrack?.id === trackId) {
                set({ currentTrack: { ...resolvedTrack, ...hit, id: trackId } });
              }
            })
            .catch(() => {});
        }
        return;
      }

      if (cleanParam.startsWith('audius-')) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          stripUrlQueryParams(['track', 'title', 'artist']);
          return;
        }
        const rawAudiusId = cleanParam.replace(/^audius-/, '');
        try {
          const host = await getHealthyAudiusHost();
          const res = await fetch(`${host}/v1/tracks/${encodeURIComponent(rawAudiusId)}`);
          const json = await res.json();
          const t = json?.data;
          if (t?.id) {
            const trackObj: TrackItem = {
              id: `audius-${t.id}`,
              title: t.title || sharedTitle || 'Audius Track',
              artist: t.user?.name || sharedArtist || 'Audius Artist',
              album: 'Audius Decentralized',
              genre: t.genre || 'Electronic',
              bpm: Number(t.bpm) > 0 ? Math.round(Number(t.bpm)) : 0,
              duration: Number(t.duration) > 0 ? Math.round(Number(t.duration)) : 0,
              mood: { x: 0.5, y: 0.5 },
              tags: ['energetic'],
              coverSeed: 42,
              coverUrl: t.artwork?.['480x480'] || t.artwork?.['150x150'],
              waveform: generateSyntheticWaveform(`audius-${t.id}`, 100),
              streamUrl: `${host}/v1/tracks/${t.id}/stream`,
              source: 'audius',
              bitrate: '320 kbps MP3',
              sampleRate: '48.0 kHz',
            };
            stripUrlQueryParams(['track', 'title', 'artist']);
            void get().playTrack(trackObj);
            return;
          }
        } catch {}
        stripUrlQueryParams(['track', 'title', 'artist']);
      }
    }
  },

  /* ========================================================================= */
  /*                            Playlist Management                            */
  /* ========================================================================= */

  createPlaylist: (name, fromLiked = false) => {
    const { library, likedIds, playlists, authUser } = get();
    const tracks = fromLiked ? library.filter((t) => likedIds[t.id]) : [];
    const now = Date.now();
    const newId = `playlist-${now}-${Math.random().toString(36).slice(2, 6)}`;
    const newPl: Playlist = {
      id: newId,
      name: name.trim() || 'Untitled Playlist',
      createdAt: now,
      updatedAt: now,
      tracks,
    };
    const updated = [...playlists, newPl];
    set({ playlists: updated });
    savePlaylistsToStorage(updated);

    if (!authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
    return newId;
  },

  addImportedPlaylist: (name, tracks, meta) => {
    const { playlists, library, authUser } = get();
    const now = Date.now();
    const newId = `playlist-${now}-${Math.random().toString(36).slice(2, 6)}`;
    const cleanImportSource = normalizePlaylistImportSource(meta?.importSource);
    const newPl: Playlist = {
      id: newId,
      name: name.trim() || 'Imported Playlist',
      ...(meta?.description ? { description: meta.description.trim() } : {}),
      ...(meta?.coverUrl ? { coverUrl: meta.coverUrl.trim() } : {}),
      ...(cleanImportSource ? { importSource: cleanImportSource } : {}),
      createdAt: now,
      updatedAt: now,
      tracks,
    };
    const updatedPlaylists = [...playlists, newPl];

    const existingIds = new Set(library.map((t) => t.id));
    const newToLibrary = tracks.filter((t) => !existingIds.has(t.id));
    const updatedLibrary = [...newToLibrary, ...library];

    set({
      playlists: updatedPlaylists,
      library: updatedLibrary,
      forYouStale: true,
      forYouSignalsSinceFetch: get().forYouSignalsSinceFetch + 1,
    });
    savePlaylistsToStorage(updatedPlaylists);

    const currentSaved = loadOnlineTracksFromStorage();
    const toSave: StoredOnlineTrack[] = newToLibrary.map((t) => ({
      id: t.id,
      title: t.title,
      artist: t.artist,
      album: t.album,
      genre: t.genre,
      bpm: t.bpm,
      duration: t.duration,
      mood: t.mood,
      tags: t.tags as string[],
      coverSeed: t.coverSeed,
      coverUrl: t.coverUrl,
      coverFallbacks: t.coverFallbacks,
      streamUrl: t.streamUrl,
      source: t.source,
      ...(t.catalogMeta ? { catalogMeta: true } : {}),
      ...(t.externalUrl ? { externalUrl: t.externalUrl } : {}),
      bitrate: t.bitrate || '320 kbps',
      sampleRate: t.sampleRate || '48.0 kHz',
      savedAt: now,
    }));
    saveOnlineTracksToStorage([...toSave, ...currentSaved]);
    if (meta?.trainTaste && tracks.length > 0) {
      const extracted = extractTasteProfileFromTracks(
        tracks.map((tr) => ({
          id: tr.id,
          title: tr.title,
          artist: tr.artist,
          durationSec: tr.duration,
          source: tr.source,
          coverUrl: tr.coverUrl,
          streamUrl: tr.streamUrl,
        })),
        { maxArtists: 20, maxTracks: 12 }
      );
      const seedTracks = extracted.representativeTracks
        .filter((tr): tr is typeof tr & { id: string } => Boolean(tr.id))
        .slice(0, 8)
        .map((tr) => ({
          id: tr.id,
          title: tr.title,
          artist: tr.artist,
          source: tr.source,
          coverUrl: tr.coverUrl,
          streamUrl: tr.streamUrl,
          duration: tr.durationSec,
        }));
      ingestMigratedTaste({
        topArtists: extracted.topArtists.map((a) => ({ name: a.name, weight: a.weight })),
        seedTracks,
      });
    }

    if (!authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
    return newId;
  },

  setPlaylistAutoSync: (playlistId, enabled) => {
    const now = Date.now();
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId || !pl.importSource) return pl;
      return {
        ...pl,
        updatedAt: now,
        importSource: {
          ...pl.importSource,
          autoSync: Boolean(enabled),
        },
      };
    });
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
  },

  unlinkPlaylistImportSource: (playlistId) => {
    const target = get().playlists.find((pl) => pl.id === playlistId);
    if (!target?.importSource) return;
    const now = Date.now();
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const { importSource: _omit, ...rest } = pl;
      return {
        ...rest,
        updatedAt: now,
      };
    });
    deferredAutoSyncIds.delete(playlistId);
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
    get().showPlaylistToast(t(get().locale, 'playlists.syncUnlinkedToast'));
  },

  syncPlaylistFromSource: async (playlistId, options) => {
    const force = Boolean(options?.force);
    const stateAtStart = get();
    const locale = stateAtStart.locale;
    const playlist = stateAtStart.playlists.find((pl) => pl.id === playlistId);

    if (!playlist?.importSource?.url) {
      return { status: 'skipped', addedCount: 0 };
    }
    const source = playlist.importSource;

    if (!force && !source.autoSync) {
      return { status: 'skipped', addedCount: 0 };
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      if (force) {
        get().showPlaylistToast(t(locale, 'playlists.syncOfflineError'));
        return { status: 'error', addedCount: 0, error: 'offline' };
      }
      return { status: 'skipped', addedCount: 0 };
    }

    if (!isLocalOrigin() && stateAtStart.streamNodeStatus === 'offline') {
      if (force) {
        get().showPlaylistToast(t(locale, 'playlists.syncNodeOfflineError'));
        return { status: 'error', addedCount: 0, error: 'node_offline' };
      }
      return { status: 'skipped', addedCount: 0 };
    }

    if (!force && !isPlaylistAutoSyncDue(source, Date.now(), AUTO_SYNC_COOLDOWN_MS)) {
      return { status: 'skipped', addedCount: 0 };
    }

    const sessionGenAtStart = accountSessionGeneration;

    // Defer quiet background auto-sync while audio playback is starting / buffering
    if (!force && isPlaybackStartingOrRecent()) {
      if (!deferredAutoSyncIds.has(playlistId)) {
        deferredAutoSyncIds.add(playlistId);
        scheduleAfterPlaybackPriority(
          () => {
            deferredAutoSyncIds.delete(playlistId);
            if (accountSessionGeneration !== sessionGenAtStart) return;
            void get().syncPlaylistFromSource(playlistId, { force: false });
          },
          () => accountSessionGeneration === sessionGenAtStart
        );
      }
      return { status: 'deferred', addedCount: 0 };
    }

    // Strict global singleflight lock: max 1 playlist sync running at any time
    if (activePlaylistSyncId !== null) {
      if (force && activePlaylistSyncId !== playlistId) {
        get().showPlaylistToast(t(locale, 'playlists.syncAlreadyRunningToast'));
      }
      return { status: 'skipped', addedCount: 0 };
    }

    const controller = new AbortController();
    activePlaylistSyncId = playlistId;
    activePlaylistSyncAbort = controller;
    deferredAutoSyncIds.delete(playlistId);
    set((s) => ({
      syncingPlaylistIds: s.syncingPlaylistIds.includes(playlistId)
        ? s.syncingPlaylistIds
        : [...s.syncingPlaylistIds, playlistId],
    }));

    try {
      const collabAtStart = playlist.collabPlaylistId
        ? get().collabPlaylists.find((c) => c.id === playlist.collabPlaylistId)
        : undefined;
      const existingTracksForDelta: TrackItem[] = collabAtStart
        ? [...playlist.tracks, ...collabAtStart.tracks.map(hydrateSocialTrack)]
        : playlist.tracks;

      let resolvedNewTracks: TrackItem[] = [];
      let nextKnownKeys: string[] = source.knownSourceKeys || [];
      let remainingDelta = 0;

      if (source.provider === 'youtube') {
        const ytData = await fetchYoutubePlaylist(source.url, controller.signal);
        const delta = computePlaylistSyncDelta({
          provider: 'youtube',
          existingTracks: existingTracksForDelta,
          knownSourceKeys: source.knownSourceKeys,
          incomingItems: ytData.tracks,
        });
        resolvedNewTracks = delta.newItems;
        nextKnownKeys = delta.allSourceKeys;
      } else if (source.provider === 'soundcloud') {
        const scData = await fetchSoundCloudPlaylist(source.url, controller.signal);
        const delta = computePlaylistSyncDelta({
          provider: 'soundcloud',
          existingTracks: existingTracksForDelta,
          knownSourceKeys: source.knownSourceKeys,
          incomingItems: scData.tracks,
        });

        const processedKeys: string[] = [];
        const snipItemsToMatch: Array<{ item: SpotifyTrackPreviewItem; key: string }> = [];

        for (let i = 0; i < delta.newItems.length; i++) {
          const item = delta.newItems[i];
          const itemKey = delta.newItemPrimaryKeys[i];
          if (item.nativeTrack) {
            resolvedNewTracks.push(item.nativeTrack);
            if (itemKey) processedKeys.push(itemKey);
          } else {
            snipItemsToMatch.push({ item, key: itemKey });
          }
        }

        const snipLimit = force ? snipItemsToMatch.length : AUTO_SYNC_SPOTIFY_BATCH_LIMIT;
        const snipBatch = snipItemsToMatch.slice(0, snipLimit);
        remainingDelta = Math.max(0, snipItemsToMatch.length - snipBatch.length);

        for (let i = 0; i < snipBatch.length; i += SYNC_MATCH_CONCURRENCY) {
          if (controller.signal.aborted || accountSessionGeneration !== sessionGenAtStart) break;
          const chunk = snipBatch.slice(i, i + SYNC_MATCH_CONCURRENCY);
          const hits = await Promise.all(
            chunk.map(async (entry) => {
              const hit = await matchImportedTrack(entry.item, controller.signal);
              return { hit, key: entry.key };
            })
          );
          for (const { hit, key } of hits) {
            if (hit) resolvedNewTracks.push(hit);
            if (key) processedKeys.push(key);
          }
        }

        nextKnownKeys = mergeKnownSourceKeys(delta.baseKnownKeys, processedKeys);
      } else {
        // Spotify: fetch playlist metadata in 1 request, then match ONLY the delta in batches of 2
        const spData = await fetchSpotifyPlaylist(source.url, controller.signal);
        const delta = computePlaylistSyncDelta({
          provider: 'spotify',
          existingTracks: existingTracksForDelta,
          knownSourceKeys: source.knownSourceKeys,
          incomingItems: spData.tracks,
        });

        const targetLimit = force ? delta.newItems.length : AUTO_SYNC_SPOTIFY_BATCH_LIMIT;
        const itemsToProcess = delta.newItems.slice(0, targetLimit);
        const keysToProcess = delta.newItemPrimaryKeys.slice(0, targetLimit);
        remainingDelta = Math.max(0, delta.newItems.length - itemsToProcess.length);

        const processedKeys: string[] = [];

        for (let i = 0; i < itemsToProcess.length; i += SYNC_MATCH_CONCURRENCY) {
          if (controller.signal.aborted || accountSessionGeneration !== sessionGenAtStart) break;
          const chunkItems = itemsToProcess.slice(i, i + SYNC_MATCH_CONCURRENCY);
          const chunkKeys = keysToProcess.slice(i, i + SYNC_MATCH_CONCURRENCY);
          const hits = await Promise.all(
            chunkItems.map(async (item, idx) => {
              const hit = await matchImportedTrack(item, controller.signal);
              return { hit, key: chunkKeys[idx] };
            })
          );
          for (const { hit, key } of hits) {
            if (hit) resolvedNewTracks.push(hit);
            if (key) processedKeys.push(key);
          }
        }

        nextKnownKeys = mergeKnownSourceKeys(delta.baseKnownKeys, processedKeys);
      }

      // Abort safely if account switched or user logged out while syncing
      if (controller.signal.aborted || accountSessionGeneration !== sessionGenAtStart) {
        return { status: 'skipped', addedCount: 0 };
      }

      const freshState = get();
      const freshPl = freshState.playlists.find((pl) => pl.id === playlistId);
      if (!freshPl?.importSource || freshPl.importSource.url !== source.url) {
        return { status: 'skipped', addedCount: 0 };
      }

      const freshExistingIds = new Set(freshPl.tracks.map((tr) => tr.id));
      const uniqueNewTracks: TrackItem[] = [];
      for (const tr of resolvedNewTracks) {
        if (!tr?.id || freshExistingIds.has(tr.id)) continue;
        freshExistingIds.add(tr.id);
        uniqueNewTracks.push(tr);
      }

      const syncedAt = Date.now();
      const finalKnownKeys = mergeKnownSourceKeys(
        freshPl.importSource.knownSourceKeys,
        nextKnownKeys
      );

      const updatedPlaylists = freshState.playlists.map((pl) => {
        if (pl.id !== playlistId || !pl.importSource) return pl;
        return {
          ...pl,
          updatedAt: uniqueNewTracks.length > 0 ? syncedAt : pl.updatedAt || pl.createdAt || syncedAt,
          tracks: uniqueNewTracks.length > 0 ? [...pl.tracks, ...uniqueNewTracks] : pl.tracks,
          importSource: {
            ...pl.importSource,
            lastSyncedAt: syncedAt,
            knownSourceKeys: finalKnownKeys,
          },
        };
      });

      let updatedLibrary = freshState.library;
      let newToLibrary: TrackItem[] = [];
      if (uniqueNewTracks.length > 0) {
        const libIds = new Set(freshState.library.map((tr) => tr.id));
        newToLibrary = uniqueNewTracks.filter((tr) => !libIds.has(tr.id));
        if (newToLibrary.length > 0) {
          updatedLibrary = [...newToLibrary, ...freshState.library];
        }
      }

      set((s) => ({
        playlists: updatedPlaylists,
        ...(newToLibrary.length > 0
          ? {
              library: updatedLibrary,
              forYouStale: true,
              forYouSignalsSinceFetch: s.forYouSignalsSinceFetch + 1,
            }
          : {}),
      }));

      savePlaylistsToStorage(updatedPlaylists);

      if (newToLibrary.length > 0) {
        const currentSaved = loadOnlineTracksFromStorage();
        const savedIds = new Set(currentSaved.map((st) => st.id));
        const toSave: StoredOnlineTrack[] = newToLibrary
          .filter((tr) => !savedIds.has(tr.id))
          .map((tr) => ({
            id: tr.id,
            title: tr.title,
            artist: tr.artist,
            album: tr.album,
            genre: tr.genre,
            bpm: tr.bpm,
            duration: tr.duration,
            mood: tr.mood,
            tags: tr.tags as string[],
            coverSeed: tr.coverSeed,
            coverUrl: tr.coverUrl,
            coverFallbacks: tr.coverFallbacks,
            streamUrl: tr.streamUrl,
            source: tr.source,
            ...(tr.catalogMeta ? { catalogMeta: true } : {}),
            ...(tr.externalUrl ? { externalUrl: tr.externalUrl } : {}),
            bitrate: tr.bitrate || '320 kbps',
            sampleRate: tr.sampleRate || '48.0 kHz',
            savedAt: syncedAt,
          }));
        if (toSave.length > 0) {
          saveOnlineTracksToStorage([...toSave, ...currentSaved]);
        }
      }

      // If this is a collaborative playlist and the current user is a member, push new tracks to Firestore collab doc too
      if (uniqueNewTracks.length > 0 && freshPl.collabPlaylistId && freshState.authUser) {
        const collabDoc = freshState.collabPlaylists.find((c) => c.id === freshPl.collabPlaylistId);
        if (collabDoc && collabDoc.memberUids.includes(freshState.authUser.uid)) {
          await addTracksToCollabPlaylist(collabDoc, uniqueNewTracks, {
            uid: freshState.authUser.uid,
            name: getDisplayNameForUser(freshState.authUser),
          }).catch(() => {});
        }
      }

      if (!freshState.authUser && uniqueNewTracks.length > 0) {
        markGuestMigrationPending();
      }
      scheduleCloudSync();

      const addedCount = uniqueNewTracks.length;
      if (addedCount > 0) {
        get().showPlaylistToast(
          t(
            get().locale,
            force ? 'playlists.manualSyncAddedToast' : 'playlists.autoSyncAddedToast',
            { count: addedCount }
          )
        );
        return {
          status: 'synced',
          addedCount,
          ...(remainingDelta > 0 ? { remainingDelta } : {}),
        };
      }

      if (force) {
        get().showPlaylistToast(t(get().locale, 'playlists.manualSyncUpToDateToast'));
      }
      return {
        status: 'up_to_date',
        addedCount: 0,
        ...(remainingDelta > 0 ? { remainingDelta } : {}),
      };
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        return { status: 'skipped', addedCount: 0 };
      }
      const message = err instanceof Error ? err.message : '';
      if (force) {
        get().showPlaylistToast(
          t(get().locale, 'playlists.syncFailedToast', {
            reason: message || t(get().locale, 'playlists.syncUnavailableFallback'),
          })
        );
      }
      return { status: 'error', addedCount: 0, error: message || 'sync_failed' };
    } finally {
      if (activePlaylistSyncId === playlistId) {
        activePlaylistSyncId = null;
      }
      if (activePlaylistSyncAbort === controller) {
        activePlaylistSyncAbort = null;
      }
      set((s) => ({
        syncingPlaylistIds: s.syncingPlaylistIds.filter((id) => id !== playlistId),
      }));
    }
  },

  updatePlaylistMeta: (playlistId, patch) => {
    const now = Date.now();
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      return {
        ...pl,
        ...(patch.name !== undefined ? { name: patch.name.trim() || pl.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
        ...(patch.coverUrl !== undefined ? { coverUrl: patch.coverUrl.trim() || undefined } : {}),
        updatedAt: now,
      };
    });
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
  },

  deletePlaylist: (id) => {
    const { playlists, deletedPlaylistIds, collabPlaylists, authUser } = get();
    const target = playlists.find((p) => p.id === id);
    if (target?.collabPlaylistId && authUser) {
      const collabDoc = collabPlaylists.find((c) => c.id === target.collabPlaylistId);
      if (collabDoc && collabDoc.ownerUid === authUser.uid) {
        void closeCollaborativePlaylist(target.collabPlaylistId).catch(() => {});
      } else {
        void leaveCollaborativePlaylist(target.collabPlaylistId, authUser.uid).catch(() => {});
      }
    }
    const deletedAt = Date.now();
    const updated = playlists.filter((p) => p.id !== id);
    const nextDeleted = normalizeDeletedPlaylistIds(
      { ...deletedPlaylistIds, [id]: deletedAt },
      deletedAt
    );
    set({ playlists: updated, deletedPlaylistIds: nextDeleted });
    savePlaylistsToStorage(updated, { immediate: true });
    saveDeletedPlaylistIdsToStorage(nextDeleted);
    flushPendingStorageNow();
    void flushCloudSyncNow();
  },

  hideSystemPlaylist: (id) => {
    const cleanId = id.trim();
    if (!cleanId) return;
    const current = get().hiddenSystemPlaylistIds;
    if (current.includes(cleanId)) return;
    const next = [...current, cleanId];
    set({ hiddenSystemPlaylistIds: next });
    saveSettingsToStorage({ hiddenSystemPlaylistIds: next });
    scheduleCloudSync();
  },

  restoreSystemPlaylists: () => {
    set({ hiddenSystemPlaylistIds: [] });
    saveSettingsToStorage({ hiddenSystemPlaylistIds: [] });
    scheduleCloudSync();
  },

  addTrackToPlaylist: (playlistId, track, forceDuplicate = false) => {
    const targetPlaylist = get().playlists.find((pl) => pl.id === playlistId);
    if (!targetPlaylist) return false;
    if (!forceDuplicate && targetPlaylist.tracks.some((t) => t.id === track.id)) {
      get().showPlaylistToast(t(get().locale, 'playlists.alreadyInPlaylistToast'));
      return false;
    }

    // Ensure online track is preserved in Saved Online Tracks for local persistence and cloud sync
    if (track.streamUrl && !get().isOnlineTrackSaved(track.id)) {
      get().saveOnlineTrackToLibrary(track);
    }

    const now = Date.now();
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      return { ...pl, updatedAt: now, tracks: [...pl.tracks, track] };
    });
    set({
      playlists: updated,
      forYouStale: true,
      forYouSignalsSinceFetch: get().forYouSignalsSinceFetch + 1,
    });
    savePlaylistsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
    return true;
  },

  removeTrackFromPlaylist: (playlistId, trackId) => {
    const now = Date.now();
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const removedTrack = pl.tracks.find((tr) => tr.id === trackId);
      let nextImportSource = pl.importSource;
      if (nextImportSource && removedTrack) {
        const tombstones = buildExistingTrackSourceKeys(nextImportSource.provider, removedTrack);
        nextImportSource = {
          ...nextImportSource,
          knownSourceKeys: mergeKnownSourceKeys(nextImportSource.knownSourceKeys, tombstones),
        };
      }
      return {
        ...pl,
        updatedAt: now,
        ...(nextImportSource ? { importSource: nextImportSource } : {}),
        tracks: pl.tracks.filter((t) => t.id !== trackId),
      };
    });
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    scheduleCloudSync();
  },

  removeTrackAtIndexFromPlaylist: (playlistId, index) => {
    const now = Date.now();
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const removedTrack = pl.tracks[index];
      let nextImportSource = pl.importSource;
      if (nextImportSource && removedTrack) {
        const tombstones = buildExistingTrackSourceKeys(nextImportSource.provider, removedTrack);
        nextImportSource = {
          ...nextImportSource,
          knownSourceKeys: mergeKnownSourceKeys(nextImportSource.knownSourceKeys, tombstones),
        };
      }
      return {
        ...pl,
        updatedAt: now,
        ...(nextImportSource ? { importSource: nextImportSource } : {}),
        tracks: pl.tracks.filter((_, i) => i !== index),
      };
    });
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    scheduleCloudSync();
  },

  moveTrackInPlaylist: (playlistId, fromIndex, toIndex) => {
    get().reorderPlaylistTracks(playlistId, fromIndex, toIndex);
  },

  reorderPlaylistTracks: (playlistId, fromIndex, toIndex) => {
    if (fromIndex === toIndex) return;
    const collabDoc = get().collabPlaylists.find(
      (c) => `collab:${c.id}` === playlistId || c.id === playlistId
    );
    if (collabDoc) {
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= collabDoc.tracks.length ||
        toIndex >= collabDoc.tracks.length
      ) {
        return;
      }
      void reorderCollabPlaylistTracks(collabDoc, fromIndex, toIndex).catch((err) => {
        set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
      });
      return;
    }

    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= pl.tracks.length ||
        toIndex >= pl.tracks.length
      ) {
        return pl;
      }
      const next = [...pl.tracks];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return { ...pl, updatedAt: Date.now(), tracks: next };
    });
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    scheduleCloudSync();
  },

  removePlaylistDuplicates: (playlistId) => {
    const normalizeKey = (artist?: string, title?: string) => {
      const a = (artist || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const ti = (title || '').trim().toLowerCase().replace(/\s+/g, ' ');
      return a && ti ? `${a}::${ti}` : '';
    };

    const collabDoc = get().collabPlaylists.find(
      (c) => `collab:${c.id}` === playlistId || c.id === playlistId
    );
    if (collabDoc) {
      const seenIds = new Set<string>();
      const seenMeta = new Set<string>();
      const deduped = collabDoc.tracks.filter((tr) => {
        if (seenIds.has(tr.id)) return false;
        const metaKey = normalizeKey(tr.artist, tr.title);
        if (metaKey && seenMeta.has(metaKey)) return false;
        seenIds.add(tr.id);
        if (metaKey) seenMeta.add(metaKey);
        return true;
      });
      const removed = collabDoc.tracks.length - deduped.length;
      if (removed > 0) {
        void replaceCollabPlaylistTracks(collabDoc.id, deduped).catch((err) => {
          set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
        });
      }
      return removed;
    }

    let removedCount = 0;
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const seenIds = new Set<string>();
      const seenMeta = new Set<string>();
      const deduped = pl.tracks.filter((tr) => {
        if (seenIds.has(tr.id)) return false;
        const metaKey = normalizeKey(tr.artist, tr.title);
        if (metaKey && seenMeta.has(metaKey)) return false;
        seenIds.add(tr.id);
        if (metaKey) seenMeta.add(metaKey);
        return true;
      });
      removedCount = pl.tracks.length - deduped.length;
      return removedCount > 0 ? { ...pl, updatedAt: Date.now(), tracks: deduped } : pl;
    });

    if (removedCount > 0) {
      set({ playlists: updated });
      savePlaylistsToStorage(updated);
      scheduleCloudSync();
    }
    return removedCount;
  },

  setAudioQuality: (quality) => {
    const safe: AudioQualityMode = quality === 'saver' ? 'saver' : 'high';
    set({ audioQuality: safe });
    saveSettingsToStorage({ audioQuality: safe });
    scheduleCloudSync();
  },

  setAutoCacheLikesWifi: (enabled) => {
    set({ autoCacheLikesWifi: Boolean(enabled) });
    saveSettingsToStorage({ autoCacheLikesWifi: Boolean(enabled) });
    scheduleCloudSync();
  },

  setTasteOnboardingDone: (done) => {
    set({ tasteOnboardingDone: Boolean(done) });
    saveSettingsToStorage({ tasteOnboardingDone: Boolean(done) });
    scheduleCloudSync();
  },

  setShareActivityPublicly: (enabled) => {
    set({ shareActivityPublicly: Boolean(enabled) });
    saveSettingsToStorage({ shareActivityPublicly: Boolean(enabled) });
    scheduleCloudSync();
  },

  toggleFollowArtist: (artist) => {
    const cleanName = (artist?.name || '').trim();
    if (!cleanName) return false;
    const key = cleanName.toLowerCase();
    const current = get().followedArtists;
    const exists = current.some((a) => a.name.trim().toLowerCase() === key);
    let next: FollowedArtist[];
    if (exists) {
      next = current.filter((a) => a.name.trim().toLowerCase() !== key);
    } else {
      next = [
        {
          ...(artist.id ? { id: artist.id } : {}),
          name: cleanName,
          ...(artist.thumbnail ? { thumbnail: artist.thumbnail } : {}),
          ...(artist.source ? { source: artist.source } : {}),
          ...(artist.artistUrl ? { artistUrl: artist.artistUrl } : {}),
          followedAt: Date.now(),
        },
        ...current,
      ].slice(0, 120);
    }
    set({ followedArtists: next });
    saveFollowedArtistsToStorage(next);
    if (!get().authUser && !exists) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
    return !exists;
  },

  addFriendUid: (uid) => {
    const clean = uid.trim();
    if (!clean || clean === get().authUser?.uid) return;
    const current = get().friendUids;
    if (current.includes(clean)) return;
    const next = [clean, ...current].slice(0, 100);
    set({ friendUids: next });
    saveFriendUidsToStorage(next);
    scheduleCloudSync();
  },

  removeFriendUid: (uid) => {
    const clean = uid.trim();
    const next = get().friendUids.filter((id) => id !== clean);
    set({
      friendUids: next,
      ...(get().activeFriendUid === clean ? { activeFriendUid: null } : {}),
    });
    saveFriendUidsToStorage(next);
    scheduleCloudSync();
  },

  setIncomingFriendRequests: (requests) => set({ incomingFriendRequests: requests }),

  setPendingFriendCode: (code) => set({ pendingFriendCode: code }),

  setFriendsModalOpen: (open) => {
    if (open && !get().authUser) {
      get().promptAuthForAction(t(get().locale, 'auth.guestPromptSocial'));
      return;
    }
    set({
      isFriendsModalOpen: open,
      ...(!open ? { activeFriendUid: null } : {}),
    });
  },

  openFriendProfile: (uid) => {
    if (!get().authUser) {
      get().promptAuthForAction(t(get().locale, 'auth.guestPromptSocial'));
      return;
    }
    set({
      activeFriendUid: uid,
      isFriendsModalOpen: true,
    });
  },

  setSupportModalOpen: (open) => {
    set({ isSupportModalOpen: open });
    if (open) {
      void get().loadSupportConfig();
    }
  },

  setSupporterTier: (tier) => {
    set({ supporterTier: normalizeSupporterTier(tier) });
  },

  loadSupportConfig: async () => {
    if (typeof window === 'undefined') return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    try {
      const node = await awaitStreamNodeResolution(4500);
      const canCallNode = isLocalOrigin() || (node.status === 'online' && Boolean(node.activeUrl));
      if (!canCallNode) return;

      const email = get().authUser?.email?.trim().toLowerCase() || '';
      const qs = email ? `?email=${encodeURIComponent(email)}` : '';
      const res = await fetch(resolveApiUrl(`/api/support/config${qs}`), {
        method: 'GET',
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = (await res.json()) as PublicSupportConfig;
      if (data && typeof data === 'object') {
        set({
          supportConfig: data,
          ...(email && data.myTier ? { supporterTier: normalizeSupporterTier(data.myTier) } : {}),
        });
      }
    } catch {
      // Non-fatal when offline or node unreachable
    }
  },

  saveQueueAsPlaylist: (name) => {
    const queue = get().queue;
    queue.forEach((t) => {
      if (t.streamUrl && !get().isOnlineTrackSaved(t.id)) {
        get().saveOnlineTrackToLibrary(t);
      }
    });
    const now = Date.now();
    const newPl: Playlist = {
      id: `playlist-${now}`,
      name,
      createdAt: now,
      updatedAt: now,
      tracks: [...queue],
    };
    const updated = [...get().playlists, newPl];
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
  },

  rebuildPlaylistsFromLibrary: () => {
    const serialized = loadPlaylistsFromStorage();
    const deletedIds = normalizeDeletedPlaylistIds({
      ...loadDeletedPlaylistIdsFromStorage(),
      ...get().deletedPlaylistIds,
    });
    const { library } = get();
    if (serialized.length === 0) {
      set({ deletedPlaylistIds: deletedIds });
      return;
    }

    const rebuilt: Playlist[] = serialized
      .filter((sp) => !isPlaylistTombstoned(sp, deletedIds))
      .map((sp) => {
        const cleanImportSource = normalizePlaylistImportSource(sp.importSource);
        return {
          id: sp.id,
          name: sp.name,
          ...(sp.description ? { description: sp.description } : {}),
          ...(sp.coverUrl ? { coverUrl: sp.coverUrl } : {}),
          ...(sp.collabPlaylistId ? { collabPlaylistId: sp.collabPlaylistId } : {}),
          ...(cleanImportSource ? { importSource: cleanImportSource } : {}),
          ...(sp.createdAt ? { createdAt: sp.createdAt } : {}),
          ...(sp.updatedAt ? { updatedAt: sp.updatedAt } : sp.createdAt ? { updatedAt: sp.createdAt } : {}),
          tracks: (sp.trackIds || [])
            .filter((id) => !isLegacyDemoTrackId(id))
            .map((id) => {
              const inLib = library.find((t) => t.id === id && !isLegacyDemoTrack(t));
              if (inLib) return inLib;
              const cached = sp.cachedTracks?.find((ct) => ct.id === id && !isLegacyDemoTrack(ct));
              if (cached) {
                return hydrateTrackWithCachedBpm({
                  ...cached,
                  tags: cached.tags as any,
                  waveform: generateSyntheticWaveform(cached.id, 100),
                });
              }
              return null;
            })
            .filter((t): t is TrackItem => Boolean(t)),
        };
      });
    set({ playlists: rebuilt, deletedPlaylistIds: deletedIds });
  },

  /* ========================================================================= */
  /*                        Library & Storage Actions                          */
  /* ========================================================================= */

  setLibrary: (tracks) => set({ library: tracks }),
  addToLibrary: (track) => set((s) => ({ library: [...s.library, track] })),

  saveOnlineTrackToLibrary: (track) => {
    const { library } = get();
    const savedList = loadOnlineTracksFromStorage();

    if (!library.some((t) => t.id === track.id)) {
      const updated = [track, ...library];
      set({ library: updated });
    }

    if (!savedList.some((s) => s.id === track.id)) {
      const storedItem: StoredOnlineTrack = {
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
        genre: track.genre,
        bpm: track.bpm,
        duration: track.duration,
        mood: track.mood,
        tags: track.tags as string[],
        coverSeed: track.coverSeed,
        coverUrl: track.coverUrl,
        coverFallbacks: track.coverFallbacks,
        streamUrl: track.streamUrl,
        source: track.source,
        ...(track.externalUrl ? { externalUrl: track.externalUrl } : {}),
        bitrate: track.bitrate || '320 kbps',
        sampleRate: track.sampleRate || '48.0 kHz',
        savedAt: Date.now(),
      };
      saveOnlineTracksToStorage([storedItem, ...savedList.filter((s) => s.id !== track.id)]);
      if (!get().authUser) {
        markGuestMigrationPending();
      }
      scheduleCloudSync();
    }
  },

  isOnlineTrackSaved: (id) => {
    return get().library.some((t) => t.id === id);
  },

  removeTrackFromVault: async (trackId) => {
    try {
      await deleteLocalTrack(trackId);
      await removeOfflineTrackFromVault(trackId);
    } catch (err) {
      console.warn('Failed to delete track from IndexedDB:', err);
    }

    const currentOnlineSaved = loadOnlineTracksFromStorage();
    if (currentOnlineSaved.some((t) => t.id === trackId)) {
      saveOnlineTracksToStorage(currentOnlineSaved.filter((t) => t.id !== trackId));
    }

    const {
      library,
      queue,
      queueIndex,
      history,
      playlists,
      likedIds,
      currentTrack,
      forYouTracks,
    } = get();

    const removedIdx = queue.findIndex((t) => t.id === trackId);
    const newQueue = queue.filter((t) => t.id !== trackId);
    let newQueueIndex = queueIndex;
    if (newQueue.length === 0) {
      newQueueIndex = -1;
    } else if (removedIdx !== -1 && removedIdx < queueIndex) {
      newQueueIndex = queueIndex - 1;
    } else {
      newQueueIndex = Math.min(queueIndex, newQueue.length - 1);
    }

    const isRemovingCurrent = currentTrack?.id === trackId;
    if (isRemovingCurrent) {
      cancelErrorAutoSkip(true);
      playbackRequestToken++;
      pendingShufflePick = null;
      cancelStandbyAndPendingRadio();
      audioEngine.cancelActiveTransition(true);
      audioEngine.clearStandbyDeck();
      audioEngine.stop();
    }

    const newLib = library.filter((t) => t.id !== trackId);
    const newHistory = history.filter((t) => t.id !== trackId);
    const newForYou = forYouTracks.filter((t) => t.id !== trackId);
    const newPlaylists = playlists.map((pl) => {
      const nextTracks = pl.tracks.filter((t) => t.id !== trackId);
      return nextTracks.length !== pl.tracks.length
        ? { ...pl, updatedAt: Date.now(), tracks: nextTracks }
        : pl;
    });
    const hadLike = Boolean(likedIds[trackId]);
    const newLiked = { ...likedIds };
    if (hadLike) delete newLiked[trackId];

    set({
      library: newLib,
      queue: newQueue,
      queueIndex: newQueueIndex,
      history: newHistory,
      forYouTracks: newForYou,
      playlists: newPlaylists,
      likedIds: newLiked,
      ...(isRemovingCurrent
        ? {
            currentTrack: null,
            isPlaying: false,
            isBuffering: false,
            isTheaterMode: false,
            currentTime: 0,
            activeAudioMeta: null,
            loopA: null,
            loopB: null,
            isAbLoopActive: false,
          }
        : {}),
    });

    if (hadLike) {
      saveLikedToStorage(newLiked);
    }
    savePlaylistsToStorage(newPlaylists);
    await get().refreshOfflineStatus();
    scheduleCloudSync();
  },

  deleteTrack: async (trackId) => {
    await get().removeTrackFromVault(trackId);
  },

  toggleLike: (id, trackMeta) => {
    const state = get();
    const next = { ...state.likedIds, [id]: !state.likedIds[id] };

    if (next[id]) {
      const resolvedTrack =
        trackMeta ||
        (state.currentTrack?.id === id ? state.currentTrack : undefined) ||
        state.forYouTracks.find((t) => t.id === id) ||
        state.queue.find((t) => t.id === id) ||
        state.library.find((t) => t.id === id) ||
        state.playlists.flatMap((pl) => pl.tracks).find((t) => t.id === id);

      if (resolvedTrack) {
        if (resolvedTrack.streamUrl && !get().isOnlineTrackSaved(resolvedTrack.id)) {
          get().saveOnlineTrackToLibrary(resolvedTrack);
        }
        recordLike(resolvedTrack);
        if (state.autoCacheLikesWifi && resolvedTrack.streamUrl) {
          enqueueWifiLikeAutoCache(resolvedTrack);
        }
      }

      const nextSignals = state.forYouSignalsSinceFetch + 1;
      set({
        likedIds: next,
        forYouSignalsSinceFetch: nextSignals,
        ...(nextSignals >= 1 ? { forYouStale: true } : {}),
      });
      if (!state.authUser) {
        markGuestMigrationPending();
      }
    } else {
      set({ likedIds: next });
    }

    saveLikedToStorage(next);
    scheduleCloudSync();
  },

  hydrateStorage: async () => {
    if (typeof window === 'undefined') return;

    // 0a. Wire Stream Node Router & self-recovery listeners synchronously at boot (t = 0ms)
    // before any async IndexedDB hydration, so UI boot timeouts never delay or cancel /api/health checks.
    const isOnlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
    set({ isOnline: isOnlineNow });

    if (!isStreamNodeLifecycleWired) {
      isStreamNodeLifecycleWired = true;

      subscribeStreamNode((nodeState) => {
        const prevStatus = get().streamNodeStatus;
        const recoveredOnline = prevStatus === 'offline' && nodeState.status === 'online';
        const staleOfflineErr =
          recoveredOnline &&
          get().playbackError === t(get().locale, 'player.nodeOfflineError');

        set({
          streamNodeStatus: nodeState.status,
          streamNodeUrl: nodeState.activeUrl,
          firestoreNodeUrl: nodeState.firestoreUrl,
          customNodeUrl: nodeState.customUrl,
          ...(staleOfflineErr ? { playbackError: null } : {}),
        });

        if (recoveredOnline && !get().supportConfig) {
          void get().loadSupportConfig();
        }
      });

      initStreamNodeRouter();

      window.addEventListener('online', () => {
        set({ isOnline: true });
        void maybeRecheckStreamNodeOnResume('online');
      });

      window.addEventListener('offline', () => {
        set({ isOnline: false });
        notifyBrowserOffline();
      });

      window.addEventListener('focus', () => {
        if (typeof navigator === 'undefined' || navigator.onLine) {
          void maybeRecheckStreamNodeOnResume('focus');
        }
      });

      document.addEventListener('visibilitychange', () => {
        if (
          document.visibilityState === 'visible' &&
          (typeof navigator === 'undefined' || navigator.onLine)
        ) {
          void maybeRecheckStreamNodeOnResume('visible');
        }
      });
    }

    // Wire AudioEngine Error, Autoplay Blocked, Telemetry, Buffering, User Seek, Pre-buffering, Gapless & Equal-Power Crossfade Triggers
    const initialTelemetry = audioEngine.getStreamTelemetry();
    set({
      audioSampleRate: initialTelemetry.sampleRate,
      standbyReady: initialTelemetry.standbyReady,
    });

    audioEngine.setOnTelemetryChange(() => {
      const tel = audioEngine.getStreamTelemetry();
      set({
        audioSampleRate: tel.sampleRate,
        standbyReady: tel.standbyReady,
      });
    });

    audioEngine.setOnBufferingChange((buffering) => {
      set({ isBuffering: buffering });
    });

    audioEngine.setOnDurationChange((durationSec) => {
      get().updateCurrentTrackDuration(durationSec);
    });

    audioEngine.setOnBpmDetected((bpm) => {
      get().updateCurrentTrackBpm(bpm);
    });

    audioEngine.setOnError((msg) => {
      handleAudioPlaybackFailure(msg);
    });

    audioEngine.setOnAutoplayBlocked(() => {
      const s = get();
      set({
        isPlaying: false,
        isBuffering: false,
        ...(s.jamRoom ? { jamAutoplayBlocked: true } : {}),
      });
      if (!s.jamRoom && s.currentTrack?.title) {
        s.showPlaylistToast(formatAutoplayBlockedToast(s.locale, s.currentTrack.title));
      }
    });

    audioEngine.setOnUserSeek((timeSec) => {
      lastSessionSaveAt = Date.now();
      persistCurrentPlaybackSessionNow();
      if (isApplyingRemoteJamUpdate) return;
      const s = get();
      if (!s.jamRoom || !s.authUser) return;
      const isHost = s.jamRoom.hostUid === s.authUser.uid;
      if (!isHost && !s.jamRoom.allowGuestControl) return;
      scheduleJamSeekBroadcast(
        s.jamRoom.roomId,
        Math.max(0, timeSec),
        s.isPlaying,
        (err) => {
          set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
        }
      );
    });

    audioEngine.setOnPreloadTrigger(() => {
      preloadStandbyDeckForNextTrack();
    });

    audioEngine.setOnGaplessTrigger(() => {
      const s = useMonolithStore.getState();
      if (
        !s.isPlaying ||
        s.crossfadeDuration !== 0 ||
        s.repeatMode === 'one' ||
        s.sleepTimerMode === 'end-of-track'
      ) {
        audioEngine.resetTransitionTriggers();
        return;
      }
      const target = resolveUpcomingQueueTarget();
      if (target) {
        pendingShufflePick = null;
        s.crossfadeToTrack(target.track, target.index, 'gapless');
      } else {
        audioEngine.resetTransitionTriggers();
      }
    });

    audioEngine.setOnCrossfadeTrigger(() => {
      const s = useMonolithStore.getState();
      if (
        !s.isPlaying ||
        s.crossfadeDuration <= 0 ||
        s.repeatMode === 'one' ||
        s.sleepTimerMode === 'end-of-track'
      ) {
        audioEngine.resetTransitionTriggers();
        return;
      }
      const target = resolveUpcomingQueueTarget();
      if (target) {
        pendingShufflePick = null;
        s.crossfadeToTrack(target.track, target.index, 'crossfade');
      } else {
        audioEngine.resetTransitionTriggers();
      }
    });

    // One-time purge of legacy synthetic demo tracks across localStorage, IndexedDB, and store
    await cleanupLegacyDemoStorage();
    {
      const state = get();
      const cleanedQueue = state.queue.filter((t) => !isLegacyDemoTrack(t));
      const cleanedHistory = state.history.filter((t) => !isLegacyDemoTrack(t));
      const cleanedLibrary = state.library.filter((t) => !isLegacyDemoTrack(t));
      const cleanedPlaylists = state.playlists.map((pl) => ({
        ...pl,
        tracks: pl.tracks.filter((t) => !isLegacyDemoTrack(t)),
      }));
      const cleanedLiked: Record<string, boolean> = {};
      for (const [id, val] of Object.entries(state.likedIds)) {
        if (val && !isLegacyDemoTrackId(id)) cleanedLiked[id] = true;
      }
      const isCurrentLegacy = isLegacyDemoTrack(state.currentTrack);
      if (isCurrentLegacy) {
        audioEngine.stop();
      }
      set({
        library: cleanedLibrary,
        queue: cleanedQueue,
        history: cleanedHistory,
        playlists: cleanedPlaylists,
        likedIds: cleanedLiked,
        ...(isCurrentLegacy
          ? {
              currentTrack: null,
              isPlaying: false,
              currentTime: 0,
              queueIndex: -1,
              loopA: null,
              loopB: null,
              isAbLoopActive: false,
            }
          : {}),
      });
    }

    // Hydrate initial connectivity immediately before any async IndexedDB / network tasks
    set({ isOnline: typeof navigator === 'undefined' || navigator.onLine !== false });

    // Hydrate Offline Audio Cache status with protective 2000ms timeout so boot never hangs
    await Promise.race([
      get().refreshOfflineStatus(),
      new Promise<void>((resolve) => setTimeout(resolve, 2000)),
    ]);

    // 0. Hydrate saved online tracks into library
    const savedOnline = loadOnlineTracksFromStorage().filter((so) => !isLegacyDemoTrack(so));
    if (savedOnline.length > 0) {
      const { library } = get();
      const existingIds = new Set(library.map((t) => t.id));
      const newItems: TrackItem[] = savedOnline
        .filter((so) => !existingIds.has(so.id))
        .map((so) =>
          hydrateTrackWithCachedBpm({
            ...so,
            tags: so.tags as any,
            waveform: so.waveform || generateSyntheticWaveform(so.id, 100),
          })
        );
      if (newItems.length > 0) {
        set({ library: [...newItems, ...library] });
      }
    }

    // Hydrate local playlists synchronously before auth listeners so guest/redirect merges never see empty playlists
    get().rebuildPlaylistsFromLibrary();

    // 1. Hydrate liked IDs, followed artists & friends
    const liked = loadLikedFromStorage();
    if (Object.keys(liked).length > 0) {
      set({ likedIds: liked });
    }
    const storedFollowedArtists = loadFollowedArtistsFromStorage();
    if (storedFollowedArtists.length > 0) {
      set({ followedArtists: storedFollowedArtists });
    }
    const storedFriendUids = loadFriendUidsFromStorage();
    if (storedFriendUids.length > 0) {
      set({ friendUids: storedFriendUids });
    }

    // 2. Hydrate custom DSP presets
    const customPresets = loadCustomDSPPresetsFromStorage();
    if (customPresets.length > 0) {
      set({ customDSPPresets: customPresets });
    }

    // 3. Hydrate DSP, Theme and UI settings
    const savedTheme = loadThemeFromStorage();
    set({ themeConfig: savedTheme });
    applyThemeToDocument(savedTheme, null);

    const settings = loadSettingsFromStorage();
    const initialLocale = settings.locale
      ? normalizeLocale(settings.locale)
      : detectBrowserLocale();
    const initialHiddenSystem = Array.isArray(settings.hiddenSystemPlaylistIds)
      ? Array.from(
          new Set(
            settings.hiddenSystemPlaylistIds.filter(
              (id): id is string => typeof id === 'string' && id.trim().length > 0
            )
          )
        )
      : [];
    set({ locale: initialLocale, hiddenSystemPlaylistIds: initialHiddenSystem });
    applyLocaleToDocument(initialLocale);

    if (settings.volume !== undefined) {
      set({ volume: settings.volume });
      audioEngine.setVolume(settings.volume);
    }
    if (settings.autoCacheEnabled !== undefined) {
      set({ autoCacheEnabled: settings.autoCacheEnabled });
    }
    const resolvedMono =
      settings.isMonochromeCover !== undefined ? settings.isMonochromeCover : true;
    if (settings.isMonochromeCover !== undefined) {
      set({ isMonochromeCover: settings.isMonochromeCover });
    }
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('monochrome-covers', resolvedMono);
    }
    if (settings.visualizerMode) {
      set({ visualizerMode: settings.visualizerMode as VisualizerMode });
    }
    if (
      settings.edgeColorMode === 'accent' ||
      settings.edgeColorMode === 'cover' ||
      settings.edgeColorMode === 'custom'
    ) {
      set({ edgeColorMode: settings.edgeColorMode });
    }
    if (
      typeof settings.edgeCustomColor === 'string' &&
      /^#[0-9a-fA-F]{6}$/.test(settings.edgeCustomColor.trim())
    ) {
      set({ edgeCustomColor: settings.edgeCustomColor.trim().toLowerCase() });
    }
    if (
      settings.edgeStyle === 'aurora' ||
      settings.edgeStyle === 'bars' ||
      settings.edgeStyle === 'wave'
    ) {
      set({ edgeStyle: settings.edgeStyle });
    } else if ((settings.edgeStyle as string | undefined) === 'pulse') {
      set({ edgeStyle: 'aurora' });
      saveSettingsToStorage({ edgeStyle: 'aurora' });
    }
    if (typeof settings.edgeThickness === 'number' && Number.isFinite(settings.edgeThickness)) {
      const clamped = Math.round(Math.max(1, Math.min(3, settings.edgeThickness)) * 10) / 10;
      set({ edgeThickness: clamped });
    }
    if (typeof settings.edgeAndroidLockscreen === 'boolean') {
      set({ edgeAndroidLockscreen: settings.edgeAndroidLockscreen });
    }
    if (settings.playbackRate !== undefined) {
      set({ playbackRate: settings.playbackRate });
      audioEngine.setPlaybackRate(settings.playbackRate);
    }
    if (settings.reverbWet !== undefined) {
      set({ reverbWet: settings.reverbWet });
      audioEngine.setReverbWet(settings.reverbWet);
    }
    if (settings.is8D !== undefined) {
      set({ is8D: settings.is8D });
      audioEngine.toggle8D(settings.is8D);
    }
    if (settings.dspPreset) {
      set({ dspPreset: settings.dspPreset as DSPPreset });
      audioEngine.applyDSPPreset(settings.dspPreset as DSPPreset);
    }
    if (settings.eqGains && settings.eqGains.length === 10) {
      set({ eqGains: settings.eqGains });
      settings.eqGains.forEach((g, i) => audioEngine.setEQBand(i, g));
    }
    if (settings.autoRadio !== undefined) {
      set({ autoRadio: settings.autoRadio });
    }
    if (settings.autoGain !== undefined) {
      set({ autoGain: settings.autoGain });
      audioEngine.setAutoGain(settings.autoGain);
    }
    if (settings.preservesPitch !== undefined) {
      set({ preservesPitch: settings.preservesPitch });
      audioEngine.setPreservesPitch(settings.preservesPitch);
    }
    if (settings.crossfadeDuration !== undefined) {
      const clampedXfade = Math.max(0, Math.min(8, settings.crossfadeDuration));
      set({ crossfadeDuration: clampedXfade });
      audioEngine.setCrossfadeDuration(clampedXfade);
    }
    if (settings.autoDjEnabled !== undefined) {
      const enabled = Boolean(settings.autoDjEnabled);
      set({ autoDjEnabled: enabled });
      audioEngine.setAutoDjEnabled(enabled);
    }
    if (settings.vocalCutEnabled !== undefined) {
      const enabled = Boolean(settings.vocalCutEnabled);
      set({ vocalCutEnabled: enabled });
      audioEngine.setVocalCut(enabled);
    }
    if (settings.audioQuality === 'saver' || settings.audioQuality === 'high') {
      set({ audioQuality: settings.audioQuality });
    }
    if (settings.autoCacheLikesWifi !== undefined) {
      set({ autoCacheLikesWifi: Boolean(settings.autoCacheLikesWifi) });
    }
    if (settings.shareActivityPublicly !== undefined) {
      set({ shareActivityPublicly: Boolean(settings.shareActivityPublicly) });
    }

    // Compute onboarding eligibility: auto-complete for existing users with any likes/playlists/history/followedArtists
    const existingTaste = loadTasteProfile();
    const existingPlaylists = loadPlaylistsFromStorage();
    const hasExistingUserActivity =
      Object.values(liked).some(Boolean) ||
      existingPlaylists.length > 0 ||
      storedFollowedArtists.length > 0 ||
      existingTaste.recentPlays.length > 0 ||
      existingTaste.pulseStats.tracksPlayedCount > 0;

    if (settings.tasteOnboardingDone || hasExistingUserActivity) {
      set({ tasteOnboardingDone: true });
      if (!settings.tasteOnboardingDone && hasExistingUserActivity) {
        saveSettingsToStorage({ tasteOnboardingDone: true });
      }
    } else {
      set({ tasteOnboardingDone: false });
    }

    // 4. Wire Firebase Auth & Firestore Cloud Sync Subscriptions (once)
    if (!isHydratedSubscriptionsWired) {
      isHydratedSubscriptionsWired = true;

      const isOnlineAtBoot = typeof navigator === 'undefined' || navigator.onLine !== false;
      set({ isOnline: isOnlineAtBoot });

      // Defer online-only background probes when starting offline
      if (isOnlineAtBoot) {
        void get().loadSupportConfig();
        getHealthyAudiusHost().catch(() => {});
      }

      window.addEventListener('monolith-taste-updated', () => {
        scheduleCloudSync();
      });

      window.addEventListener('online', () => {
        set({ isOnline: true });
        void get().loadSupportConfig();
        getHealthyAudiusHost().catch(() => {});
        const signedUid = get().authUser?.uid;
        if (signedUid) {
          startCloudSync(signedUid, {
            expectGuestMigration: hasGuestMigrationPending(),
            onGuestMigrationSynced: () => {
              get().showPlaylistToast(t(get().locale, 'auth.guestMergedToast'));
            },
          });
          subscribeUserCollabPlaylists(
            signedUid,
            (docs) => set({ collabPlaylists: docs, collabError: null }),
            (errMsg) => set({ collabError: errMsg })
          );
        }
      });

      window.addEventListener('beforeunload', () => {
        flushPulseListenBuffer(get().currentTrack);
        persistCurrentPlaybackSessionNow();
        flushHandoffPlaybackNow();
      });

      window.addEventListener('pagehide', () => {
        flushPulseListenBuffer(get().currentTrack);
        persistCurrentPlaybackSessionNow();
        flushHandoffPlaybackNow();
      });

      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          flushPulseListenBuffer(get().currentTrack);
          persistCurrentPlaybackSessionNow();
          flushHandoffPlaybackNow();
        } else if (document.visibilityState === 'visible') {
          checkSleepTimer();
        }
      });

      setHandoffCandidateListener((remotePlayback) => {
        if (!remotePlayback?.track?.id) return;
        if (isLegacyDemoTrack(remotePlayback.track)) return;
        if (remotePlayback.deviceId === getOrCreateDeviceId()) return;
        const s = get();
        if (s.isPlaying) return;
        if (Date.now() - remotePlayback.updatedAt > 24 * 60 * 60 * 1000) return;
        if (remotePlayback.updatedAt <= s.handoffDismissedAt) return;
        if (remotePlayback.updatedAt <= lastLocalPlaybackStartedAt) return;
        set({ handoffCandidate: remotePlayback });
      });

      setCloudSyncStatusListener((status) => {
        set({ cloudSyncStatus: status });
      });

      registerCloudSyncHooks({
        collectLocalState: (): CloudProfileData => {
          const s = get();
          const mergedDeleted = normalizeDeletedPlaylistIds({
            ...loadDeletedPlaylistIdsFromStorage(),
            ...s.deletedPlaylistIds,
          });
          const sourcePlaylists = (
            s.playlists.length > 0
              ? s.playlists.map((pl) => {
                  const cleanSource = normalizePlaylistImportSource(pl.importSource);
                  return {
                    id: pl.id,
                    name: pl.name,
                    ...(pl.description ? { description: pl.description } : {}),
                    ...(pl.coverUrl ? { coverUrl: pl.coverUrl } : {}),
                    ...(pl.collabPlaylistId ? { collabPlaylistId: pl.collabPlaylistId } : {}),
                    ...(cleanSource ? { importSource: cleanSource } : {}),
                    ...(pl.createdAt ? { createdAt: pl.createdAt } : {}),
                    ...(pl.updatedAt ? { updatedAt: pl.updatedAt } : pl.createdAt ? { updatedAt: pl.createdAt } : {}),
                    trackIds: pl.tracks.map((t) => t.id),
                  };
                })
              : loadPlaylistsFromStorage().map((pl) => {
                  const cleanSource = normalizePlaylistImportSource(pl.importSource);
                  return {
                    id: pl.id,
                    name: pl.name,
                    ...(pl.description ? { description: pl.description } : {}),
                    ...(pl.coverUrl ? { coverUrl: pl.coverUrl } : {}),
                    ...(pl.collabPlaylistId ? { collabPlaylistId: pl.collabPlaylistId } : {}),
                    ...(cleanSource ? { importSource: cleanSource } : {}),
                    ...(pl.createdAt ? { createdAt: pl.createdAt } : {}),
                    ...(pl.updatedAt ? { updatedAt: pl.updatedAt } : pl.createdAt ? { updatedAt: pl.createdAt } : {}),
                    trackIds: pl.trackIds || [],
                  };
                })
          ).filter((pl) => !isPlaylistTombstoned(pl, mergedDeleted));
          return {
            likedIds: s.likedIds,
            playlists: sourcePlaylists,
            deletedPlaylistIds: mergedDeleted,
            savedOnlineTracks: loadOnlineTracksFromStorage().map(({ waveform, ...rest }) => rest),
            customDspPresets: s.customDSPPresets,
            followedArtists: s.followedArtists,
            friendUids: s.friendUids,
            tasteProfile: loadTasteProfile(),
            dspPreset: s.dspPreset,
            eqGains: s.eqGains,
            crossfadeDuration: s.crossfadeDuration,
            autoRadio: s.autoRadio,
            autoGain: s.autoGain,
            preservesPitch: s.preservesPitch,
            audioQuality: s.audioQuality,
            autoCacheLikesWifi: s.autoCacheLikesWifi,
            tasteOnboardingDone: s.tasteOnboardingDone,
            shareActivityPublicly: s.shareActivityPublicly,
            themeConfig: s.themeConfig,
            locale: s.locale,
            hiddenSystemPlaylistIds: s.hiddenSystemPlaylistIds,
          };
        },
        applyCloudState: (cloudData: CloudProfileData) => {
          const currentLib = get().library.filter((t) => !isLegacyDemoTrack(t));
          const libMap = new Map<string, TrackItem>();
          currentLib.forEach((t) => libMap.set(t.id, t));

          for (const so of cloudData.savedOnlineTracks || []) {
            if (so?.id && !isLegacyDemoTrack(so) && !libMap.has(so.id)) {
              libMap.set(
                so.id,
                hydrateTrackWithCachedBpm({
                  ...so,
                  tags: (so.tags || ['online']) as MoodTag[],
                  waveform: generateSyntheticWaveform(so.id, 100),
                })
              );
            }
          }

          const updatedLibrary = Array.from(libMap.values());
          const existingPlaylistsMap = new Map<string, Playlist>();
          get().playlists.forEach((p) => existingPlaylistsMap.set(p.id, p));
          const mergedDeleted = normalizeDeletedPlaylistIds(cloudData.deletedPlaylistIds);

          const rebuiltPlaylists: Playlist[] = (cloudData.playlists || [])
            .filter((cp) => cp?.id && !isPlaylistTombstoned(cp, mergedDeleted))
            .map((cp) => {
              const oldPl = existingPlaylistsMap.get(cp.id);
              const resolvedTracks = (cp.trackIds || [])
                .filter((tid) => !isLegacyDemoTrackId(tid))
                .map(
                  (tid) =>
                    libMap.get(tid) || oldPl?.tracks.find((ot) => ot.id === tid) || null
                )
                .filter((t): t is TrackItem => Boolean(t));
              const cleanImportSource = normalizePlaylistImportSource(cp.importSource);
              return {
                id: cp.id,
                name: cp.name,
                ...(cp.description !== undefined ? { description: cp.description } : oldPl?.description ? { description: oldPl.description } : {}),
                ...(cp.coverUrl !== undefined ? { coverUrl: cp.coverUrl } : oldPl?.coverUrl ? { coverUrl: oldPl.coverUrl } : {}),
                ...(cp.collabPlaylistId !== undefined
                  ? { collabPlaylistId: cp.collabPlaylistId }
                  : oldPl?.collabPlaylistId
                  ? { collabPlaylistId: oldPl.collabPlaylistId }
                  : {}),
                ...(cleanImportSource ? { importSource: cleanImportSource } : {}),
                ...(cp.createdAt ? { createdAt: cp.createdAt } : oldPl?.createdAt ? { createdAt: oldPl.createdAt } : {}),
                ...(cp.updatedAt ? { updatedAt: cp.updatedAt } : cp.createdAt ? { updatedAt: cp.createdAt } : oldPl?.updatedAt ? { updatedAt: oldPl.updatedAt } : {}),
                tracks: resolvedTracks,
              };
            });

          const cleanLikedIds: Record<string, boolean> = {};
          for (const [id, liked] of Object.entries(cloudData.likedIds || {})) {
            if (liked && !isLegacyDemoTrackId(id)) cleanLikedIds[id] = true;
          }

          savePlaylistsToStorage(rebuiltPlaylists, { immediate: true });
          saveDeletedPlaylistIdsToStorage(mergedDeleted);
          flushPendingStorageNow();

          const cloudDislikedSet = new Set(
            Array.isArray(cloudData.tasteProfile?.dislikedIds)
              ? cloudData.tasteProfile.dislikedIds
              : Object.keys(cloudData.tasteProfile?.dislikedIds || {})
          );

          const resolvedTheme = normalizeThemeConfig(
            cloudData.themeConfig || loadThemeFromStorage()
          );
          const resolvedLocale = normalizeLocale(
            cloudData.locale || get().locale || detectBrowserLocale()
          );
          const resolvedHiddenSystem = Array.isArray(cloudData.hiddenSystemPlaylistIds)
            ? Array.from(
                new Set(
                  cloudData.hiddenSystemPlaylistIds.filter(
                    (id): id is string => typeof id === 'string' && id.trim().length > 0
                  )
                )
              )
            : [];

          set((s) => ({
            likedIds: cleanLikedIds,
            library: updatedLibrary,
            playlists: rebuiltPlaylists,
            deletedPlaylistIds: mergedDeleted,
            followedArtists: Array.isArray(cloudData.followedArtists)
              ? cloudData.followedArtists
              : s.followedArtists,
            friendUids: Array.isArray(cloudData.friendUids)
              ? cloudData.friendUids
              : s.friendUids,
            hiddenSystemPlaylistIds: resolvedHiddenSystem,
            customDSPPresets: cloudData.customDspPresets || [],
            dspPreset: (cloudData.dspPreset as DSPPreset) || 'original',
            eqGains: cloudData.eqGains || [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            crossfadeDuration: Math.max(0, Math.min(8, cloudData.crossfadeDuration ?? 0)),
            autoRadio: cloudData.autoRadio ?? true,
            autoGain: cloudData.autoGain ?? false,
            preservesPitch: cloudData.preservesPitch ?? true,
            audioQuality: cloudData.audioQuality === 'saver' ? 'saver' : 'high',
            autoCacheLikesWifi: Boolean(cloudData.autoCacheLikesWifi),
            tasteOnboardingDone: Boolean(
              cloudData.tasteOnboardingDone ||
                Object.values(cleanLikedIds).some(Boolean) ||
                rebuiltPlaylists.length > 0 ||
                (cloudData.followedArtists?.length || 0) > 0 ||
                s.tasteOnboardingDone
            ),
            shareActivityPublicly: cloudData.shareActivityPublicly ?? true,
            themeConfig: resolvedTheme,
            locale: resolvedLocale,
            forYouStale: true,
            forYouTracks: s.forYouTracks.filter((t) => {
              const cid = extractYtVideoId(t.id, t.source) || t.id;
              return !cloudDislikedSet.has(cid) && !cloudDislikedSet.has(t.id);
            }),
          }));

          applyThemeToDocument(
            resolvedTheme,
            resolvedTheme.adaptiveCover ? get().dynamicCoverColors : null
          );
          applyLocaleToDocument(resolvedLocale);

          audioEngine.setCrossfadeDuration(Math.max(0, Math.min(8, cloudData.crossfadeDuration ?? 0)));
          audioEngine.setAutoGain(cloudData.autoGain ?? false);
          audioEngine.setPreservesPitch(cloudData.preservesPitch ?? true);
          if (cloudData.dspPreset) {
            audioEngine.applyDSPPreset(cloudData.dspPreset as DSPPreset);
          }
          if (cloudData.eqGains && cloudData.eqGains.length === 10) {
            cloudData.eqGains.forEach((g, i) => audioEngine.setEQBand(i, g));
          }
        },
      });

      const resetAccountSessionInStore = () => {
        accountSessionGeneration += 1;
        activePlaylistSyncAbort?.abort();
        activePlaylistSyncAbort = null;
        activePlaylistSyncId = null;
        deferredAutoSyncIds.clear();
        cancelErrorAutoSkip(true);
        const activeJam = get().jamRoom;
        const activeUid = get().authUser?.uid;
        if (activeJam && activeUid) {
          leaveJamRoomSession(activeJam.roomId, activeUid).catch(() => {});
        } else {
          stopJamRoomListeners();
        }
        stopCollabPlaylistsSubscription();
        get().cancelSleepTimer();
        clearAccountSessionStorage();
        clearScrobbleConfig();
        resetConnectPermissionState();
        clearThemeFromStorage();
        resetTasteProfile(true);
        const defaultTheme = { ...DEFAULT_THEME_CONFIG };
        applyThemeToDocument(defaultTheme, null);
        audioEngine.applyDSPPreset('original');
        audioEngine.setAutoGain(false);
        audioEngine.setPreservesPitch(true);
        audioEngine.setCrossfadeDuration(0);
        audioEngine.setAutoDjEnabled(false);
        audioEngine.setVocalCut(false);
        audioEngine.clearAbLoop();
        set((s) => ({
          likedIds: {},
          playlists: [],
          deletedPlaylistIds: {},
          syncingPlaylistIds: [],
          followedArtists: [],
          friendUids: [],
          incomingFriendRequests: [],
          pendingFriendCode: null,
          audioQuality: 'high',
          autoCacheLikesWifi: false,
          tasteOnboardingDone: true,
          shareActivityPublicly: true,
          isFriendsModalOpen: false,
          activeFriendUid: null,
          supporterTier: 'none',
          isSupportModalOpen: false,
          isScrobbleModalOpen: false,
          connectDevices: [],
          remoteTargetDeviceId: null,
          hiddenSystemPlaylistIds: [],
          library: s.library.filter((t) => t.isLocal || t.source === 'local'),
          history: [],
          customDSPPresets: [],
          dspPreset: 'original',
          eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
          playbackRate: 1,
          reverbWet: 0,
          is8D: false,
          autoGain: false,
          preservesPitch: true,
          crossfadeDuration: 0,
          autoDjEnabled: false,
  vocalCutEnabled: false,
          loopA: null,
          loopB: null,
          isAbLoopActive: false,
          isCarModeOpen: false,
          edgeModeOpen: false,
          themeConfig: defaultTheme,
          dynamicCoverColors: null,
          isThemeStudioOpen: false,
          isPulseModalOpen: false,
          isShortcutsModalOpen: false,
          isGuideModalOpen: false,
          guideTopicId: null,
          isAdminModalOpen: false,
          isShareCardModalOpen: false,
          shareCardLinesSnapshot: null,
          incomingSharedPlaylist: null,
          isJamModalOpen: Boolean(readPendingSessionKey(PENDING_JAM_SESSION_KEY)),
          jamRoom: null,
          jamError: null,
          jamAutoplayBlocked: false,
          pendingJamRoomId: readPendingSessionKey(PENDING_JAM_SESSION_KEY),
          rejoinableJamRoom: null,
          collabPlaylists: [],
          collabError: null,
          incomingCollabPlaylist: s.incomingCollabPlaylist,
          pendingCollabId: readPendingSessionKey(PENDING_COLLAB_SESSION_KEY),
          artistTarget: null,
          albumTargetId: null,
          entityHistory: [],
          activePage: readPendingSessionKey(PENDING_COLLAB_SESSION_KEY)
            ? 'playlists'
            : s.activePage === 'artist' || s.activePage === 'album'
            ? 'discover'
            : s.activePage,
          handoffCandidate: null,
          handoffDismissedAt: 0,
          activeAudioMeta: null,
          forYouTracks: [],
          forYouBasedOn: [],
          forYouColdStart: true,
          forYouStale: true,
          forYouSignalsSinceFetch: 0,
        }));
      };

      const detectedPendingInvite = getPendingInviteCode();
      if (detectedPendingInvite) {
        set({ pendingInviteCode: detectedPendingInvite });
      }

      if (isFirebaseConfigured) {
        const applyAuthenticatedUserToStore = (user: {
          uid: string;
          email: string | null;
          displayName: string | null;
          photoURL: string | null;
        }) => {
          if (get().authUser?.uid === user.uid) return;
          const previousUid = get().authUser?.uid || getLastSignedInUid();
          const wasGuestSession = !previousUid;

          flushPendingStorageNow();

          // Isolate accounts strictly on direct user switch before loading new user's Firestore doc
          if (previousUid && previousUid !== user.uid) {
            stopCloudSync();
            resetAccountSessionInStore();
          } else {
            resetConnectPermissionState();
          }

          const preSignIn = get();
          const hasLocalGuestData =
            hasGuestMigrationPending() ||
            Object.values(preSignIn.likedIds).some(Boolean) ||
            preSignIn.playlists.length > 0 ||
            loadPlaylistsFromStorage().length > 0 ||
            preSignIn.followedArtists.length > 0 ||
            loadOnlineTracksFromStorage().length > 0 ||
            preSignIn.customDSPPresets.length > 0;
          const expectGuestMigration = wasGuestSession && hasLocalGuestData;

          setLastSignedInUid(user.uid);
          set({
            authUser: {
              uid: user.uid,
              email: user.email,
              displayName: user.displayName,
              photoURL: user.photoURL,
            },
            authRestrictedError: null,
            isAuthModalOpen: false,
            pendingInviteCode: getPendingInviteCode(),
          });
          const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
          if (onlineNow) {
            startCloudSync(user.uid, {
              expectGuestMigration,
              onGuestMigrationSynced: () => {
                get().showPlaylistToast(t(get().locale, 'auth.guestMergedToast'));
              },
            });
            void get().loadSupportConfig();
            subscribeUserCollabPlaylists(
              user.uid,
              (docs) => set({ collabPlaylists: docs, collabError: null }),
              (errMsg) => set({ collabError: errMsg })
            );
          }

          if (
            !hasDirectShareLaunchParam &&
            !get().isPlaying &&
            !audioEngine.hasActiveSource() &&
            (!get().currentTrack || lastLocalPlaybackStartedAt === 0) &&
            loadSessionSnapshotFromStorage(user.uid)?.track?.id
          ) {
            if (get().currentTrack) {
              set({ currentTrack: null });
            }
            get().restoreLastSession();
          }

          if (onlineNow) {
            const pendingInvite = get().pendingInviteCode || getPendingInviteCode();
            if (pendingInvite && user.email) {
              void redeemInviteWithNode(pendingInvite, user.email).then((res) => {
                if (res.ok) {
                  setPendingInviteCode(null);
                  set({ pendingInviteCode: null });
                }
              });
            }

            const queuedJamCode =
              get().pendingJamRoomId || readPendingSessionKey(PENDING_JAM_SESSION_KEY);
            if (queuedJamCode) {
              writePendingSessionKey(PENDING_JAM_SESSION_KEY, null);
              set({ pendingJamRoomId: null, isJamModalOpen: true, jamError: null });
              void get().joinJamRoom(queuedJamCode);
            } else if (!get().jamRoom) {
              const lastSessionJamId = getLastActiveJamRoomId();
              if (lastSessionJamId) {
                checkJamRoomStillActive(lastSessionJamId)
                  .then((info) => {
                    if (info && !get().jamRoom && get().authUser?.uid === user.uid) {
                      set({ rejoinableJamRoom: info });
                    }
                  })
                  .catch(() => {});
              }
            }

            const queuedCollabId =
              get().pendingCollabId || readPendingSessionKey(PENDING_COLLAB_SESSION_KEY);
            if (queuedCollabId) {
              set({ activePage: 'playlists', pendingCollabId: queuedCollabId, collabError: null });
              if (!get().incomingCollabPlaylist) {
                fetchCollabPlaylistPreview(queuedCollabId)
                  .then((preview) => {
                    if (preview) {
                      set({ incomingCollabPlaylist: preview });
                      if (preview.memberUids.includes(user.uid)) {
                        const linkedPl = get().playlists.find(
                          (p) => p.collabPlaylistId === preview.id
                        );
                        const openId = linkedPl?.id || preview.id;
                        try {
                          window.sessionStorage.setItem('monolith_open_playlist_id', openId);
                        } catch {}
                        window.dispatchEvent(
                          new CustomEvent('monolith-open-playlist', { detail: openId })
                        );
                      }
                    } else {
                      writePendingSessionKey(PENDING_COLLAB_SESSION_KEY, null);
                      set({
                        pendingCollabId: null,
                        collabError: 'Collaborative playlist not found or sharing was closed.',
                      });
                    }
                  })
                  .catch((err) => {
                    set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
                  });
              }
            }
          }
        };

        // Never stall offline startup waiting for OAuth redirect results
        if (typeof navigator === 'undefined' || navigator.onLine) {
          consumeGoogleRedirectResult().then((outcome) => {
            if (outcome.error) {
              set({
                authRestrictedError: outcome.error,
                isAuthModalOpen: true,
              });
              return;
            }
            if (outcome.user) {
              applyAuthenticatedUserToStore(outcome.user);
            }
          });
        }

        subscribeToAuthChanges((user, restrictedError) => {
          const previousUid = get().authUser?.uid || getLastSignedInUid();

          if (restrictedError) {
            stopCloudSync();
            if (previousUid) {
              resetAccountSessionInStore();
            }
            set({
              authUser: null,
              authRestrictedError: restrictedError,
              isAuthModalOpen: true,
            });
            return;
          }

          if (user) {
            applyAuthenticatedUserToStore(user);
          } else {
            stopCloudSync();
            stopJamRoomListeners();
            stopCollabPlaylistsSubscription();
            resetConnectPermissionState();
            if (previousUid) {
              resetAccountSessionInStore();
            }
            set({ authUser: null, jamRoom: null, collabPlaylists: [] });
          }
        });
      }
    }
  },

  setDSPPreset: (preset) => {
    set({ dspPreset: preset });
    saveSettingsToStorage({ dspPreset: preset });
    scheduleCloudSync();
  },

  setEQGains: (gains) => {
    set({ eqGains: gains });
    saveSettingsToStorage({ eqGains: gains });
    scheduleCloudSync();
  },

  setPlaybackRate: (rate) => {
    set({ playbackRate: rate });
    saveSettingsToStorage({ playbackRate: rate });
  },

  setReverbWet: (wet) => {
    set({ reverbWet: wet });
    saveSettingsToStorage({ reverbWet: wet });
  },

  setIs8D: (enabled) => {
    set({ is8D: enabled });
    saveSettingsToStorage({ is8D: enabled });
  },

  setAutoGain: (enabled) => {
    set({ autoGain: enabled });
    audioEngine.setAutoGain(enabled);
    saveSettingsToStorage({ autoGain: enabled });
    scheduleCloudSync();
  },

  setPreservesPitch: (enabled) => {
    set({ preservesPitch: enabled });
    audioEngine.setPreservesPitch(enabled);
    saveSettingsToStorage({ preservesPitch: enabled });
    scheduleCloudSync();
  },

  setCrossfadeDuration: (seconds) => {
    const val = Math.max(0, Math.min(8, seconds));
    set({ crossfadeDuration: val });
    audioEngine.setCrossfadeDuration(val);
    saveSettingsToStorage({ crossfadeDuration: val });
    scheduleCloudSync();
  },

  setAutoDjEnabled: (enabled) => {
    const next = Boolean(enabled);
    const currentXfade = get().crossfadeDuration;
    const nextXfade = next && currentXfade < 5 ? 6 : currentXfade;
    set({
      autoDjEnabled: next,
      ...(nextXfade !== currentXfade ? { crossfadeDuration: nextXfade } : {}),
    });
    audioEngine.setAutoDjEnabled(next);
    if (nextXfade !== currentXfade) {
      audioEngine.setCrossfadeDuration(nextXfade);
    }
    saveSettingsToStorage({
      autoDjEnabled: next,
      ...(nextXfade !== currentXfade ? { crossfadeDuration: nextXfade } : {}),
    });
    scheduleCloudSync();
  },

  setVocalCutEnabled: (enabled) => {
    const next = Boolean(enabled);
    set({ vocalCutEnabled: next });
    audioEngine.setVocalCut(next);
    saveSettingsToStorage({ vocalCutEnabled: next });
    scheduleCloudSync();
  },

  setLoopA: (sec) => {
    const s = get();
    const nextA = sec !== null && Number.isFinite(sec) ? Math.max(0, sec) : null;
    let nextB = s.loopB;
    if (nextA !== null && nextB !== null && nextB <= nextA + 0.5) {
      nextB = null;
    }
    const nextActive = Boolean(
      s.isAbLoopActive && nextA !== null && nextB !== null && nextB > nextA + 0.5
    );
    set({ loopA: nextA, loopB: nextB, isAbLoopActive: nextActive });
    audioEngine.setAbLoop(nextA, nextB, nextActive);
  },

  setLoopB: (sec) => {
    const s = get();
    const nextB = sec !== null && Number.isFinite(sec) ? Math.max(0, sec) : null;
    let nextA = s.loopA;
    if (nextB !== null && nextA !== null && nextB <= nextA + 0.5) {
      // Swap cleanly if user placed B before A
      const oldA = nextA;
      nextA = nextB;
      const swappedB = oldA;
      const canLoop = swappedB > nextA + 0.5;
      set({ loopA: nextA, loopB: swappedB, isAbLoopActive: canLoop });
      audioEngine.setAbLoop(nextA, swappedB, canLoop);
      return;
    }
    const canLoop = Boolean(nextA !== null && nextB !== null && nextB > nextA + 0.5);
    set({ loopB: nextB, isAbLoopActive: canLoop });
    audioEngine.setAbLoop(nextA, nextB, canLoop);
  },

  setAbLoopActive: (active) => {
    const s = get();
    const valid = Boolean(
      active && s.loopA !== null && s.loopB !== null && s.loopB > s.loopA + 0.5
    );
    set({ isAbLoopActive: valid });
    audioEngine.setAbLoop(s.loopA, s.loopB, valid);
  },

  resetAbLoop: () => {
    set({ loopA: null, loopB: null, isAbLoopActive: false });
    audioEngine.clearAbLoop();
  },

  setSleepTimer: (mode) => {
    if (sleepTimerInterval) {
      clearInterval(sleepTimerInterval);
      sleepTimerInterval = null;
    }
    sleepTimerFadeTriggered = false;
    audioEngine.rampMasterGain(1, 0.25);

    if (mode === 'off') {
      set({ sleepTimerMode: 'off', sleepTimerEndsAt: null, sleepTimerRemainingSec: null });
      return;
    }

    if (mode === 'end-of-track') {
      set({ sleepTimerMode: 'end-of-track', sleepTimerEndsAt: null, sleepTimerRemainingSec: null });
      return;
    }

    const minutesMap: Record<'15m' | '30m' | '45m' | '60m', number> = {
      '15m': 15 * 60,
      '30m': 30 * 60,
      '45m': 45 * 60,
      '60m': 60 * 60,
    };
    const totalSec = minutesMap[mode];
    const endsAt = Date.now() + totalSec * 1000;
    set({ sleepTimerMode: mode, sleepTimerEndsAt: endsAt, sleepTimerRemainingSec: totalSec });

    sleepTimerInterval = setInterval(() => {
      checkSleepTimer();
    }, 1000);
  },

  cancelSleepTimer: () => {
    if (sleepTimerInterval) {
      clearInterval(sleepTimerInterval);
      sleepTimerInterval = null;
    }
    sleepTimerFadeTriggered = false;
    audioEngine.rampMasterGain(1, 0.25);
    set({ sleepTimerMode: 'off', sleepTimerEndsAt: null, sleepTimerRemainingSec: null });
  },

  saveCustomDSPPreset: (name) => {
    const { eqGains, playbackRate, reverbWet, is8D, customDSPPresets } = get();
    const newPreset: CustomDSPPreset = {
      id: `dsp-${Date.now()}`,
      name: name.trim() || 'Custom Preset',
      eqGains: [...eqGains],
      playbackRate,
      reverbWet,
      is8D,
    };
    const updated = [...customDSPPresets, newPreset];
    set({ customDSPPresets: updated, dspPreset: 'custom' });
    saveCustomDSPPresetsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
  },

  deleteCustomDSPPreset: (id) => {
    const updated = get().customDSPPresets.filter((p) => p.id !== id);
    set({ customDSPPresets: updated });
    saveCustomDSPPresetsToStorage(updated);
    scheduleCloudSync();
  },

  applyCustomDSPPreset: (preset) => {
    set({
      dspPreset: 'custom',
      eqGains: [...preset.eqGains],
      playbackRate: preset.playbackRate,
      reverbWet: preset.reverbWet,
      is8D: preset.is8D,
    });
    audioEngine.setPlaybackRate(preset.playbackRate);
    audioEngine.setReverbWet(preset.reverbWet);
    audioEngine.toggle8D(preset.is8D);
    preset.eqGains.forEach((g, i) => audioEngine.setEQBand(i, g));
    saveSettingsToStorage({
      dspPreset: 'custom',
      eqGains: preset.eqGains,
      playbackRate: preset.playbackRate,
      reverbWet: preset.reverbWet,
      is8D: preset.is8D,
    });
    scheduleCloudSync();
  },

  setRadarCoords: (coords) => {
    const x = Number(Math.max(-1, Math.min(1, Number(coords.x) || 0)).toFixed(3));
    const y = Number(Math.max(-1, Math.min(1, Number(coords.y) || 0)).toFixed(3));
    set({ radarCoords: { x, y } });
    if (get().radarAutoVibeEnabled) {
      get().syncRadarAutoVibeCoords({ x, y });
    }
  },

  setRadarAutoVibeEnabled: (enabled, coords) => {
    if (isIOS()) {
      set({
        radarAutoVibeEnabled: false,
        radarAutoVibeBaseline: null,
        radarAutoVibeActiveProfile: null,
      });
      return;
    }
    const s = get();
    const targetCoords = coords ?? s.radarCoords;
    const amb = ambienceEngine.getState();
    const currentSnapshot: RadarDspSnapshot = {
      dspPreset: s.dspPreset,
      eqGains: [...s.eqGains],
      playbackRate: s.playbackRate,
      reverbWet: s.reverbWet,
      is8D: s.is8D,
      preservesPitch: s.preservesPitch,
      ambienceLayer: amb.layer,
      ambienceVolume: amb.volume,
    };

    const transition = resolveAutoVibeDspTransition({
      enabled,
      current: currentSnapshot,
      baseline: s.radarAutoVibeBaseline,
      x: targetCoords.x,
      y: targetCoords.y,
    });

    const next = transition.nextDsp;
    audioEngine.setPreservesPitch(next.preservesPitch);
    audioEngine.setPlaybackRate(next.playbackRate);
    audioEngine.setReverbWet(next.reverbWet);
    audioEngine.toggle8D(next.is8D);
    next.eqGains.forEach((g, idx) => audioEngine.setEQBand(idx, g));
    ambienceEngine.setVolume(next.ambienceVolume);
    ambienceEngine.setLayer(next.ambienceLayer);

    // Ephemeral runtime update: never overwrites user's persisted DSP settings in localStorage/Firestore
    set({
      radarAutoVibeEnabled: enabled,
      radarAutoVibeBaseline: transition.baseline,
      radarAutoVibeActiveProfile: transition.activeProfile?.id ?? null,
      dspPreset: next.dspPreset,
      eqGains: [...next.eqGains],
      playbackRate: next.playbackRate,
      reverbWet: next.reverbWet,
      is8D: next.is8D,
      preservesPitch: next.preservesPitch,
    });
  },

  syncRadarAutoVibeCoords: (coords) => {
    const s = get();
    if (!s.radarAutoVibeEnabled || isIOS()) return;
    const amb = ambienceEngine.getState();
    const currentSnapshot: RadarDspSnapshot = {
      dspPreset: s.dspPreset,
      eqGains: [...s.eqGains],
      playbackRate: s.playbackRate,
      reverbWet: s.reverbWet,
      is8D: s.is8D,
      preservesPitch: s.preservesPitch,
      ambienceLayer: amb.layer,
      ambienceVolume: amb.volume,
    };
    const transition = resolveAutoVibeDspTransition({
      enabled: true,
      current: currentSnapshot,
      baseline: s.radarAutoVibeBaseline,
      x: coords.x,
      y: coords.y,
    });

    const nextProfileId = transition.activeProfile?.id ?? null;
    if (nextProfileId === s.radarAutoVibeActiveProfile && s.radarAutoVibeBaseline) {
      return;
    }

    const next = transition.nextDsp;
    audioEngine.setPreservesPitch(next.preservesPitch);
    audioEngine.setPlaybackRate(next.playbackRate);
    audioEngine.setReverbWet(next.reverbWet);
    audioEngine.toggle8D(next.is8D);
    next.eqGains.forEach((g, idx) => audioEngine.setEQBand(idx, g));
    ambienceEngine.setVolume(next.ambienceVolume);
    ambienceEngine.setLayer(next.ambienceLayer);

    set({
      radarAutoVibeBaseline: transition.baseline,
      radarAutoVibeActiveProfile: nextProfileId,
      dspPreset: next.dspPreset,
      eqGains: [...next.eqGains],
      playbackRate: next.playbackRate,
      reverbWet: next.reverbWet,
      is8D: next.is8D,
      preservesPitch: next.preservesPitch,
    });
  },

  launchRadarStream: async (tracks, startIndex = 0, options) => {
    if (!Array.isArray(tracks) || tracks.length === 0) return;
    const safeIdx = Math.max(0, Math.min(tracks.length - 1, startIndex));
    const seedTrack = tracks[safeIdx];
    const nextFilter = options?.radioFilter ?? 'all';
    set({
      autoRadio: true,
      radioFilter: nextFilter,
      radioContext: {
        seedTrack,
        title: options?.title || `${seedTrack.artist} - ${seedTrack.title}`,
        filter: nextFilter,
        isActive: true,
        isLoading: false,
        similarArtists: [],
      },
    });
    await get().playTrack(seedTrack, safeIdx, tracks, { preserveRadioContext: true });
  },

  setVisualizerMode: (mode) => {
    set({ visualizerMode: mode });
    saveSettingsToStorage({ visualizerMode: mode });
  },

  // Navigation & UI
  setActivePage: (page) =>
    set((s) => ({
      activePage: page,
      ...(page !== 'artist' && page !== 'album' ? { entityHistory: [] } : {}),
    })),
  openArtistPage: (target) => {
    const cleanName = target.name?.trim();
    const cleanId = target.id?.trim();
    const cleanUrl = target.artistUrl?.trim();
    if (!cleanName && !cleanId && !cleanUrl) return;
    set((s) => ({
      entityHistory: [
        ...s.entityHistory.slice(-19),
        {
          page: s.activePage,
          artistTarget: s.artistTarget,
          albumTargetId: s.albumTargetId,
        },
      ],
      activePage: 'artist',
      artistTarget: {
        id: cleanId || undefined,
        name: cleanName || undefined,
        source: target.source || undefined,
        artistUrl: cleanUrl || undefined,
      },
    }));
  },
  openAlbumPage: (albumId) => {
    const cleanId = albumId?.trim();
    if (!cleanId) return;
    set((s) => ({
      entityHistory: [
        ...s.entityHistory.slice(-19),
        {
          page: s.activePage,
          artistTarget: s.artistTarget,
          albumTargetId: s.albumTargetId,
        },
      ],
      activePage: 'album',
      albumTargetId: cleanId,
    }));
  },
  goBackFromEntityPage: () =>
    set((s) => {
      if (s.entityHistory.length === 0) {
        return { activePage: 'discover', artistTarget: null, albumTargetId: null };
      }
      const nextHistory = [...s.entityHistory];
      const prev = nextHistory.pop()!;
      return {
        entityHistory: nextHistory,
        activePage: prev.page,
        artistTarget: prev.artistTarget,
        albumTargetId: prev.albumTargetId,
      };
    }),
  setAdminModalOpen: (open) => set({ isAdminModalOpen: open }),
  setRightPanel: (panel) => set({ rightPanel: panel }),
  toggleRightPanel: (panel) =>
    set((s) => ({ rightPanel: s.rightPanel === panel ? null : panel })),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setMonochromeCover: (mono) => {
    set({ isMonochromeCover: mono });
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('monochrome-covers', mono);
    }
    saveSettingsToStorage({ isMonochromeCover: mono });
  },
  setTracksLoaded: (loaded) => set({ tracksLoaded: loaded }),
  setPulseModalOpen: (open) => set({ isPulseModalOpen: open }),
  setShortcutsModalOpen: (open) => set({ isShortcutsModalOpen: open }),
  setGuideModalOpen: (open) =>
    set((s) => ({
      isGuideModalOpen: open,
      guideTopicId: open ? s.guideTopicId : null,
    })),
  openGuideTopic: (topicId) =>
    set({
      guideTopicId: topicId,
      isGuideModalOpen: true,
    }),
  setShareCardModalOpen: (open, presetLines) =>
    set({
      isShareCardModalOpen: open,
      shareCardLinesSnapshot: open ? presetLines ?? null : null,
    }),
  setCarModeOpen: (open) => set({ isCarModeOpen: open }),
  setEdgeModeOpen: (open) => set({ edgeModeOpen: open }),
  setEdgeColorMode: (mode) => {
    if (mode !== 'accent' && mode !== 'cover' && mode !== 'custom') return;
    set({ edgeColorMode: mode });
    saveSettingsToStorage({ edgeColorMode: mode });
  },
  setEdgeCustomColor: (color) => {
    const trimmed = typeof color === 'string' ? color.trim().toLowerCase() : '';
    if (!/^#[0-9a-f]{6}$/.test(trimmed)) return;
    set({ edgeCustomColor: trimmed });
    saveSettingsToStorage({ edgeCustomColor: trimmed });
  },
  setEdgeStyle: (style) => {
    const normalized: EdgeVisualizerStyle | null =
      style === 'aurora' || style === 'bars' || style === 'wave'
        ? style
        : (style as string) === 'pulse'
        ? 'aurora'
        : null;
    if (!normalized) return;
    set({ edgeStyle: normalized });
    saveSettingsToStorage({ edgeStyle: normalized });
  },
  setEdgeThickness: (thickness) => {
    if (typeof thickness !== 'number' || !Number.isFinite(thickness)) return;
    const clamped = Math.round(Math.max(1, Math.min(3, thickness)) * 10) / 10;
    set({ edgeThickness: clamped });
    saveSettingsToStorage({ edgeThickness: clamped });
  },
  setEdgeAndroidLockscreen: (enabled) => {
    const next = Boolean(enabled);
    set({ edgeAndroidLockscreen: next });
    saveSettingsToStorage({ edgeAndroidLockscreen: next });
  },

  /* ========================================================================= */
  /*               MONOLITH Jam (Listen Together) Actions                      */
  /* ========================================================================= */

  setJamModalOpen: (open) => {
    if (open && !get().authUser) {
      get().promptAuthForAction(t(get().locale, 'auth.guestPromptJam'));
      return;
    }
    set({ isJamModalOpen: open });
  },
  clearJamError: () => set({ jamError: null }),
  clearPendingJamRoom: () => {
    writePendingSessionKey(PENDING_JAM_SESSION_KEY, null);
    set({ pendingJamRoomId: null });
  },
  dismissRejoinJam: () => {
    clearLastActiveJamRoomId();
    set({ rejoinableJamRoom: null });
  },
  rejoinLastJamRoom: async () => {
    const info = get().rejoinableJamRoom;
    const roomId = info?.roomId || getLastActiveJamRoomId();
    if (!roomId) {
      set({ rejoinableJamRoom: null });
      return;
    }
    set({ rejoinableJamRoom: null });
    await get().joinJamRoom(roomId);
  },

  startJamSession: async () => {
    const { authUser, currentTrack, isPlaying, currentTime, queue } = get();
    if (!authUser) {
      const msg = t(get().locale, 'auth.guestPromptJam');
      set({
        isAuthModalOpen: true,
        authPromptReason: msg,
        jamError: msg,
      });
      return;
    }

    set({ jamError: null });
    try {
      const room = await createJamRoomSession({
        host: {
          uid: authUser.uid,
          name: getDisplayNameForUser(authUser),
          ...(authUser.photoURL ? { photoURL: authUser.photoURL } : {}),
          supporterTier: get().supporterTier,
        },
        currentTrack,
        isPlaying,
        positionSec: currentTime,
        queue,
        allowGuestControl: false,
        onRoomUpdate: (updatedRoom, closedMsg) => {
          applyRemoteJamRoomUpdate(updatedRoom, closedMsg);
        },
        onError: (errMsg) => set({ jamError: errMsg }),
        onResumeFromBackground: () => {
          resyncActiveJamOnForeground();
        },
      });
      saveLastActiveJamRoomId(room.roomId);
      set({ jamRoom: room, jamError: null, pendingJamRoomId: null, rejoinableJamRoom: null });
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
    }
  },

  joinJamRoom: async (roomCode) => {
    const normalizedCode = normalizeJamRoomCode(roomCode) || roomCode.trim();
    const { authUser } = get();
    if (!authUser) {
      const msg = t(get().locale, 'auth.guestPromptJam');
      writePendingSessionKey(PENDING_JAM_SESSION_KEY, normalizedCode);
      set({
        pendingJamRoomId: normalizedCode,
        isJamModalOpen: true,
        isAuthModalOpen: true,
        authPromptReason: msg,
        jamError: msg,
      });
      return;
    }

    set({ jamError: null, isJamModalOpen: true });
    try {
      const room = await joinJamRoomSession({
        roomCode: normalizedCode,
        participant: {
          uid: authUser.uid,
          name: getDisplayNameForUser(authUser),
          ...(authUser.photoURL ? { photoURL: authUser.photoURL } : {}),
          supporterTier: get().supporterTier,
        },
        onRoomUpdate: (updatedRoom, closedMsg) => {
          applyRemoteJamRoomUpdate(updatedRoom, closedMsg);
        },
        onError: (errMsg) => set({ jamError: errMsg }),
        onResumeFromBackground: () => {
          resyncActiveJamOnForeground();
        },
      });
      writePendingSessionKey(PENDING_JAM_SESSION_KEY, null);
      saveLastActiveJamRoomId(room.roomId);
      set({ jamRoom: room, pendingJamRoomId: null, rejoinableJamRoom: null });
      await applyRemoteJamRoomUpdate(room);
    } catch (err) {
      writePendingSessionKey(PENDING_JAM_SESSION_KEY, null);
      set({
        pendingJamRoomId: null,
        isJamModalOpen: true,
        jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam'),
      });
    }
  },

  leaveJamRoom: async () => {
    const { jamRoom, authUser } = get();
    clearLastActiveJamRoomId();
    writePendingSessionKey(PENDING_JAM_SESSION_KEY, null);
    if (jamRoom && authUser) {
      await leaveJamRoomSession(jamRoom.roomId, authUser.uid);
    } else {
      stopJamRoomListeners();
    }
    set({
      jamRoom: null,
      jamError: null,
      jamAutoplayBlocked: false,
      pendingJamRoomId: null,
      rejoinableJamRoom: null,
    });
  },

  endJamSession: async () => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser || jamRoom.hostUid !== authUser.uid) return;
    try {
      clearLastActiveJamRoomId();
      await endJamRoomSession(jamRoom.roomId);
      set({
        jamRoom: null,
        jamError: null,
        jamAutoplayBlocked: false,
        rejoinableJamRoom: null,
      });
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
    }
  },

  toggleJamAllowGuestControl: async () => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser || jamRoom.hostUid !== authUser.uid) return;
    try {
      const nextVal = !jamRoom.allowGuestControl;
      await pushJamPlaybackState(jamRoom.roomId, { allowGuestControl: nextVal });
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
    }
  },

  addTrackToJam: async (track) => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser) return false;
    try {
      await appendTrackToJamRoom(jamRoom.roomId, jamRoom.queue, track, {
        uid: authUser.uid,
        name: getDisplayNameForUser(authUser),
      });
      set({ jamError: null });
      return true;
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
      return false;
    }
  },

  removeTrackFromJam: async (index) => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser) return;
    const targetItem = jamRoom.queue[index];
    const isHost = jamRoom.hostUid === authUser.uid;
    if (!isHost && targetItem?.addedByUid !== authUser.uid && !jamRoom.allowGuestControl) return;
    try {
      await removeTrackFromJamRoom(jamRoom.roomId, jamRoom.queue, index);
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
    }
  },

  sendJamChat: async (text) => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser) return false;
    try {
      return await sendJamChatMessage(
        jamRoom.roomId,
        jamRoom.messages,
        {
          uid: authUser.uid,
          name: getDisplayNameForUser(authUser),
        },
        text
      );
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
      return false;
    }
  },

  sendJamEmojiReaction: async (emoji) => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser) return false;
    try {
      return await sendJamReaction(
        jamRoom.roomId,
        {
          uid: authUser.uid,
          name: getDisplayNameForUser(authUser),
        },
        emoji
      );
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
      return false;
    }
  },

  voteSkipJamTrack: async () => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser || !jamRoom.currentTrack?.id) {
      return { voted: false, skipped: false };
    }
    try {
      const res = await voteSkipInJamRoom(
        jamRoom.roomId,
        jamRoom.currentTrack.id,
        authUser.uid
      );
      return { voted: res.voted, skipped: res.skipped };
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
      return { voted: false, skipped: false };
    }
  },

  tapToSyncJamAudio: async () => {
    const { jamRoom, currentTrack } = get();
    if (!jamRoom) return;
    set({ jamAutoplayBlocked: false });

    if (!audioEngine.isInitialized) {
      await audioEngine.init();
    }

    const targetSec = computeJamTargetPositionSec(jamRoom, currentTrack?.duration || 0);

    isApplyingRemoteJamUpdate = true;
    try {
      if (jamRoom.currentTrack && (!currentTrack || currentTrack.id !== jamRoom.currentTrack.id)) {
        const trackObj = hydrateSocialTrack(jamRoom.currentTrack);
        const jamQueue = (jamRoom.queue || []).map(hydrateSocialTrack);
        const matchIdx = jamQueue.findIndex((t) => t.id === trackObj.id);
        const syncQueue = matchIdx >= 0 ? jamQueue : [trackObj, ...jamQueue];
        await get().playTrack(trackObj, matchIdx >= 0 ? matchIdx : 0, syncQueue);
      } else {
        await audioEngine.resume(currentTrack?.buffer, targetSec);
        if (jamRoom.isPlaying) {
          set({ isPlaying: true });
        }
      }

      if (targetSec > 0.5) {
        applyJamAutoSeekIfAllowed(targetSec, get().currentTrack?.buffer, true);
      }
      if (!jamRoom.isPlaying) {
        audioEngine.pause();
        set({ isPlaying: false });
      }
    } finally {
      isApplyingRemoteJamUpdate = false;
    }
  },

  /* ========================================================================= */
  /*                    Collaborative Playlists Actions                        */
  /* ========================================================================= */

  clearCollabError: () => set({ collabError: null }),

  makePlaylistCollaborative: async (playlistId) => {
    const { authUser, playlists, collabPlaylists } = get();
    if (!authUser) {
      const msg = t(get().locale, 'auth.guestPromptCollab');
      set({
        isAuthModalOpen: true,
        authPromptReason: msg,
        collabError: msg,
      });
      return null;
    }

    const targetPl = playlists.find((p) => p.id === playlistId);
    if (!targetPl) return null;

    // If already linked and active in Firestore, return existing invite URL immediately
    if (
      targetPl.collabPlaylistId &&
      collabPlaylists.some((c) => c.id === targetPl.collabPlaylistId)
    ) {
      return buildCollabInviteUrl(targetPl.collabPlaylistId);
    }

    set({ collabError: null });
    try {
      const created = await createCollaborativePlaylist({
        owner: {
          uid: authUser.uid,
          name: getDisplayNameForUser(authUser),
        },
        playlist: targetPl,
      });

      const updatedPlaylists = playlists.map((p) =>
        p.id === playlistId ? { ...p, collabPlaylistId: created.id, updatedAt: Date.now() } : p
      );
      set({ playlists: updatedPlaylists });
      savePlaylistsToStorage(updatedPlaylists);
      scheduleCloudSync();

      return buildCollabInviteUrl(created.id);
    } catch (err) {
      set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
      return null;
    }
  },

  joinIncomingCollabPlaylist: async () => {
    const { authUser, incomingCollabPlaylist } = get();
    if (!incomingCollabPlaylist) return;
    if (!authUser) {
      const msg = t(get().locale, 'auth.guestPromptCollab');
      set({
        isAuthModalOpen: true,
        authPromptReason: msg,
        collabError: msg,
      });
      return;
    }

    try {
      await joinCollaborativePlaylist(incomingCollabPlaylist.id, {
        uid: authUser.uid,
        name: getDisplayNameForUser(authUser),
      });
      writePendingSessionKey(PENDING_COLLAB_SESSION_KEY, null);
      set({ incomingCollabPlaylist: null, pendingCollabId: null, collabError: null });
    } catch (err) {
      set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
    }
  },

  dismissIncomingCollabPlaylist: () => {
    writePendingSessionKey(PENDING_COLLAB_SESSION_KEY, null);
    set({ incomingCollabPlaylist: null, pendingCollabId: null });
  },

  addTrackToCollab: async (collabId, track) => {
    const { authUser, collabPlaylists } = get();
    if (!authUser) {
      get().promptAuthForAction(t(get().locale, 'auth.guestPromptCollab'));
      return false;
    }
    const targetDoc = collabPlaylists.find((c) => c.id === collabId);
    if (!targetDoc) return false;
    try {
      const added = await addTrackToCollabPlaylist(targetDoc, track, {
        uid: authUser.uid,
        name: getDisplayNameForUser(authUser),
      });
      set({ collabError: null });
      return added;
    } catch (err) {
      set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
      return false;
    }
  },

  removeTrackFromCollab: async (collabId, index) => {
    const { authUser, collabPlaylists } = get();
    if (!authUser) return;
    const targetDoc = collabPlaylists.find((c) => c.id === collabId);
    if (!targetDoc) return;
    const item = targetDoc.tracks[index];
    if (targetDoc.ownerUid !== authUser.uid && item?.addedByUid !== authUser.uid) {
      return;
    }
    try {
      await removeTrackAtCollabPlaylist(targetDoc, index);
      // Preserve deleted track key in knownSourceKeys if this collab playlist has a linked importSource
      if (item) {
        const linkedLocal = get().playlists.find((p) => p.collabPlaylistId === collabId);
        if (linkedLocal?.importSource) {
          const tombstones = buildExistingTrackSourceKeys(linkedLocal.importSource.provider, item);
          const updatedLocal = get().playlists.map((p) =>
            p.id === linkedLocal.id && p.importSource
              ? {
                  ...p,
                  updatedAt: Date.now(),
                  importSource: {
                    ...p.importSource,
                    knownSourceKeys: mergeKnownSourceKeys(p.importSource.knownSourceKeys, tombstones),
                  },
                }
              : p
          );
          set({ playlists: updatedLocal, collabError: null });
          savePlaylistsToStorage(updatedLocal);
          scheduleCloudSync();
          return;
        }
      }
      set({ collabError: null });
    } catch (err) {
      set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
    }
  },

  closeCollabSharing: async (collabId) => {
    const { authUser, collabPlaylists, playlists } = get();
    if (!authUser) return;
    const targetDoc = collabPlaylists.find((c) => c.id === collabId);
    if (!targetDoc || targetDoc.ownerUid !== authUser.uid) return;
    try {
      await closeCollaborativePlaylist(collabId);
      const updated = playlists.map((pl) => {
        if (pl.collabPlaylistId !== collabId) return pl;
        const { collabPlaylistId: _, ...rest } = pl;
        return {
          ...rest,
          updatedAt: Date.now(),
          tracks: targetDoc.tracks.map(hydrateSocialTrack),
        };
      });
      set({ playlists: updated, collabError: null });
      savePlaylistsToStorage(updated);
      scheduleCloudSync();
    } catch (err) {
      set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
    }
  },

  leaveCollabPlaylist: async (collabId) => {
    const { authUser } = get();
    if (!authUser) return;
    try {
      await leaveCollaborativePlaylist(collabId, authUser.uid);
      set({ collabError: null });
    } catch (err) {
      set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
    }
  },

  // Derived filter
  filteredLibrary: (filters) => {
    const { library } = get();
    return library.filter((track) => {
      if (
        filters.bpmRange &&
        (track.bpm < filters.bpmRange[0] || track.bpm > filters.bpmRange[1])
      ) {
        return false;
      }
      if (
        filters.durationRange &&
        (track.duration < filters.durationRange[0] ||
          track.duration > filters.durationRange[1])
      ) {
        return false;
      }
      if (filters.moods && filters.moods.length > 0) {
        const hasMood = filters.moods.some((m) => track.tags.includes(m));
        if (!hasMood) return false;
      }
      if (
        filters.genre &&
        track.genre.toLowerCase() !== filters.genre.toLowerCase()
      ) {
        return false;
      }
      if (filters.search) {
        const query = filters.search.toLowerCase();
        const matchTitle = track.title.toLowerCase().includes(query);
        const matchArtist = track.artist.toLowerCase().includes(query);
        const matchAlbum = track.album.toLowerCase().includes(query);
        if (!matchTitle && !matchArtist && !matchAlbum) return false;
      }
      return true;
    });
  },
}));

export default useMonolithStore;
