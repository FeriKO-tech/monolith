// ECHOLITH - Store Contracts, Domain Types & Slice Interfaces (Zero Runtime Imports)
import type { StateCreator } from 'zustand';
import type { RemoteDeviceDoc } from '../remoteConnect';
import type { FriendRequestDoc } from '../socialProfiles';
import type {
  AudioQualityMode,
  CustomDSPPreset,
  EdgeColorMode,
  EdgeVisualizerStyle,
  FollowedArtist,
} from '../storage';
import type { SharedPlaylistSnapshot } from '../shareUtils';
import type { DSPPreset, VisualizerMode } from '../audioEngine';
import type { AutoVibeProfileId, RadarDspSnapshot } from '../sonicRadarEngine';
import type { RadioFilter } from '../radioRanker';
import type { DynamicColorOverride, ThemePresetId, UserThemeConfig } from '../themeEngine';
import type { CloudPlaybackState, CloudSyncStatus } from '../cloudSync';
import type { StreamNodeStatus } from '../streamNode';
import type { PlaylistImportProvider, PlaylistImportSource } from '../playlistSync';
import type { PublicSupportConfig, SupporterTier } from '../supportTypes';
import type { JamReactionEmoji, JamRoomDoc, RejoinableJamRoomInfo } from '../jamEngine';
import type { CollabPlaylistDoc } from '../collabPlaylists';
import type { Locale } from '../i18n/core';

export type {
  VisualizerMode,
  DSPPreset,
  EdgeColorMode,
  EdgeVisualizerStyle,
  RadioFilter,
  UserThemeConfig,
  ThemePresetId,
  PlaylistImportProvider,
  PlaylistImportSource,
  PublicSupportConfig,
  SupporterTier,
  Locale,
  StreamNodeStatus,
};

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

export type TrackTag = MoodTag | (string & {});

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

export interface EntityHistorySnapshot {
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
  tags: TrackTag[];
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

export interface DualGraphRadioResponse {
  tracks: TrackItem[];
  similarArtists: RadioArtistSummary[];
  radioTitle?: string;
  filter?: RadioFilter;
  sourceMix?: { youtube: number; soundcloud: number };
}

export interface PlaybackSlice {
  currentTrack: TrackItem | null;
  isPlaying: boolean;
  isBuffering: boolean;
  playbackError: string | null;
  sleepTimerNotice: string | null;
  standbyReady: boolean;
  audioSampleRate: number;
  currentTime: number;
  volume: number;
  isMuted: boolean;
  isShuffled: boolean;
  repeatMode: 'off' | 'all' | 'one';
  isTheaterMode: boolean;
  activeAudioMeta: ActiveAudioMeta | null;
  sleepTimerMode: SleepTimerMode;
  sleepTimerEndsAt: number | null;
  sleepTimerRemainingSec: number | null;
  trackMetaById: Record<string, { bpm?: number; duration?: number }>;
  trackMetaRevision: number;

  restoreLastSession: () => boolean;
  playTrack: (
    track: TrackItem,
    index?: number,
    contextQueue?: TrackItem[],
    options?: { startAtSec?: number; preserveRadioContext?: boolean }
  ) => Promise<void>;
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
  mergeTrackMetaBatch: (
    items: Record<string, { bpm?: number; duration?: number }>
  ) => void;
  applyServerTrackMetadataBatch: (
    items: Record<string, { bpm?: number; duration?: number }>
  ) => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  setTheaterMode: (open: boolean) => void;
  setSleepTimer: (mode: SleepTimerMode) => void;
  cancelSleepTimer: () => void;
}

export interface QueueSlice {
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
  forYouTracks: TrackItem[];
  forYouBasedOn: string[];
  forYouColdStart: boolean;
  forYouStale: boolean;
  forYouSignalsSinceFetch: number;
  discoverFeedTracks: TrackItem[];
  isLaunchingMyWave: boolean;

  setDiscoverFeedTracks: (tracks: TrackItem[]) => void;
  setForYouFeed: (payload: {
    tracks: TrackItem[];
    basedOn: string[];
    coldStart: boolean;
    preserveStale?: boolean;
  }) => void;
  markForYouStale: () => void;
  removeFromForYou: (trackId: string) => void;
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
  fetchRelatedForCurrentTrack: (force?: boolean) => Promise<void>;
  dislikeTrack: (track: TrackItem) => void;
  autoFillRadioQueue: (track: TrackItem) => Promise<void>;
  launchRadarStream: (
    tracks: TrackItem[],
    startIndex?: number,
    options?: { title?: string; radioFilter?: RadioFilter }
  ) => Promise<void>;
}

export interface LibrarySlice {
  library: TrackItem[];
  likedIds: Record<string, boolean>;
  followedArtists: FollowedArtist[];
  audioQuality: AudioQualityMode;
  autoCacheLikesWifi: boolean;
  tasteOnboardingDone: boolean;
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

  setIsOnline: (online: boolean) => void;
  setAutoCacheEnabled: (enabled: boolean) => void;
  setAudioQuality: (quality: AudioQualityMode) => void;
  setAutoCacheLikesWifi: (enabled: boolean) => void;
  setTasteOnboardingDone: (done: boolean) => void;
  toggleFollowArtist: (artist: {
    id?: string;
    name: string;
    thumbnail?: string;
    source?: 'youtube' | 'soundcloud' | 'merged';
    artistUrl?: string;
  }) => boolean;
  refreshOfflineStatus: () => Promise<void>;
  downloadTrackOffline: (track: TrackItem, externalSignal?: AbortSignal) => Promise<boolean>;
  downloadPlaylistOffline: (playlistId: string, overrideTracks?: TrackItem[]) => Promise<void>;
  cancelPlaylistDownload: (playlistId: string) => void;
  removePlaylistOffline: (playlistId: string, overrideTracks?: TrackItem[]) => Promise<void>;
  removeOfflineTrack: (trackId: string) => Promise<void>;
  clearAutoCache: () => Promise<void>;
  clearAllOfflineCache: () => Promise<void>;
  setLibrary: (tracks: TrackItem[]) => void;
  addToLibrary: (track: TrackItem) => void;
  saveOnlineTrackToLibrary: (track: TrackItem) => void;
  isOnlineTrackSaved: (id: string) => boolean;
  removeTrackFromVault: (trackId: string) => Promise<void>;
  deleteTrack: (trackId: string) => Promise<void>;
  toggleLike: (id: string, trackMeta?: TrackItem) => void;
  hydrateStorage: () => Promise<void>;
  filteredLibrary: (filters: {
    bpmRange?: [number, number];
    durationRange?: [number, number];
    moods?: MoodTag[];
    genre?: string;
    search?: string;
  }) => TrackItem[];
}

export interface PlaylistsSlice {
  playlists: Playlist[];
  deletedPlaylistIds: Record<string, number>;
  syncingPlaylistIds: string[];
  hiddenSystemPlaylistIds: string[];
  playlistToast: string | null;
  incomingSharedPlaylist: SharedPlaylistSnapshot | null;
  collabPlaylists: CollabPlaylistDoc[];
  collabError: string | null;
  incomingCollabPlaylist: CollabPlaylistDoc | null;
  pendingCollabId: string | null;

  showPlaylistToast: (msg: string) => void;
  setIncomingSharedPlaylist: (snapshot: SharedPlaylistSnapshot | null) => void;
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
  makePlaylistCollaborative: (playlistId: string) => Promise<string | null>;
  joinIncomingCollabPlaylist: () => Promise<void>;
  dismissIncomingCollabPlaylist: () => void;
  addTrackToCollab: (collabId: string, track: TrackItem) => Promise<boolean>;
  removeTrackFromCollab: (collabId: string, index: number) => Promise<void>;
  closeCollabSharing: (collabId: string) => Promise<void>;
  leaveCollabPlaylist: (collabId: string) => Promise<void>;
  clearCollabError: () => void;
}

export interface DspSlice {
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
  visualizerMode: VisualizerMode;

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
  setVisualizerMode: (mode: VisualizerMode) => void;
}

export interface SocialSlice {
  shareActivityPublicly: boolean;
  friendUids: string[];
  incomingFriendRequests: FriendRequestDoc[];
  pendingFriendCode: string | null;
  isFriendsModalOpen: boolean;
  activeFriendUid: string | null;
  supporterTier: SupporterTier;
  supportConfig: PublicSupportConfig | null;
  isSupportModalOpen: boolean;
  handoffCandidate: CloudPlaybackState | null;
  handoffDismissedAt: number;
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
  streamNodeStatus: StreamNodeStatus;
  streamNodeUrl: string;
  firestoreNodeUrl: string;
  customNodeUrl: string;
  isNodeModalOpen: boolean;
  isJamModalOpen: boolean;
  jamRoom: JamRoomDoc | null;
  jamError: string | null;
  jamAutoplayBlocked: boolean;
  pendingJamRoomId: string | null;
  rejoinableJamRoom: RejoinableJamRoomInfo | null;

  setShareActivityPublicly: (enabled: boolean) => void;
  addFriendUid: (uid: string) => void;
  removeFriendUid: (uid: string) => void;
  setIncomingFriendRequests: (requests: FriendRequestDoc[]) => void;
  setPendingFriendCode: (code: string | null) => void;
  setFriendsModalOpen: (open: boolean) => void;
  openFriendProfile: (uid: string | null) => void;
  setSupportModalOpen: (open: boolean) => void;
  setSupporterTier: (tier: SupporterTier) => void;
  loadSupportConfig: () => Promise<void>;
  resumeFromHandoff: () => Promise<void>;
  dismissHandoff: () => void;
  setAuthModalOpen: (open: boolean) => void;
  promptAuthForAction: (reason?: string | null) => void;
  setFeedbackModalOpen: (open: boolean) => void;
  setScrobbleModalOpen: (open: boolean) => void;
  setConnectDevices: (devices: RemoteDeviceDoc[]) => void;
  setRemoteTargetDeviceId: (deviceId: string | null) => void;
  setAuthRestrictedError: (err: string | null) => void;
  setPendingInviteCodeState: (code: string | null) => void;
  setNodeModalOpen: (open: boolean) => void;
  handleUrlShareParams: () => Promise<void>;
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
}

export interface UiSlice {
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
  locale: Locale;
  themeConfig: UserThemeConfig;
  dynamicCoverColors: DynamicColorOverride | null;
  isThemeStudioOpen: boolean;

  setLocale: (locale: Locale) => void;
  setThemeStudioOpen: (open: boolean) => void;
  setThemeConfig: (patch: Partial<UserThemeConfig>) => void;
  applyThemePreset: (presetId: Exclude<ThemePresetId, 'custom'>) => void;
  resetThemeToDefault: () => void;
  importThemeFromCode: (code: string) => boolean;
  setDynamicCoverColors: (colors: DynamicColorOverride | null) => void;
  setLibraryFilterTab: (tab: 'all' | 'liked' | 'offline' | 'artists') => void;
  setTasteMigrationOpen: (open: boolean) => void;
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
}

export type MonolithState = PlaybackSlice &
  QueueSlice &
  LibrarySlice &
  PlaylistsSlice &
  DspSlice &
  SocialSlice &
  UiSlice;

export type AppStore = MonolithState;

export type MonolithSliceCreator<TSlice> = StateCreator<MonolithState, [], [], TSlice>;
