// ECHOLITH - Modular Zustand Store Assembly & Public Re-Exports
'use client';

import { create } from 'zustand';
import type { MonolithState } from './types';
import { bindStoreApi } from './shared';
import { createPlaybackSlice } from './slices/playbackSlice';
import { createQueueSlice } from './slices/queueSlice';
import { createLibrarySlice } from './slices/librarySlice';
import { createPlaylistsSlice } from './slices/playlistsSlice';
import { createDspSlice } from './slices/dspSlice';
import { createSocialSlice } from './slices/socialSlice';
import { createUiSlice } from './slices/uiSlice';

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
  MoodTag,
  Page,
  ArtistNavTarget,
  EntityHistorySnapshot,
  RightPanel,
  SleepTimerMode,
  AuthUserInfo,
  TrackItem,
  Playlist,
  ActiveAudioMeta,
  PlaylistDownloadState,
  PlaylistDownloadNotice,
  RadioArtistSummary,
  RadioContextState,
  SessionSkipEntry,
  MonolithState,
  AppStore,
} from './types';

export { hasSupporterPerks, buildArtistNavTargetForTrack } from './helpers';
export {
  getPlaybackStartPriorityRemainingMs,
  isPlaybackStartingOrRecent,
  startTracksMetadataSync,
  buildForYouPayloadFromStore,
} from './shared';

export const useMonolithStore = create<MonolithState>()((...a) => ({
  ...createPlaybackSlice(...a),
  ...createQueueSlice(...a),
  ...createLibrarySlice(...a),
  ...createPlaylistsSlice(...a),
  ...createDspSlice(...a),
  ...createSocialSlice(...a),
  ...createUiSlice(...a),
}));

bindStoreApi(useMonolithStore);

export default useMonolithStore;
