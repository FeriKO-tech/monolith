// ECHOLITH - SoundCloud Provider Facade (100% backward-compatible public re-exports)
// Strictly lightweight HTTP fetch (zero yt-dlp, zero ffmpeg) with bounded LRU caches for 1 GB Oracle VPS.

export type {
  SoundCloudTranscoding,
  RawSoundCloudUser,
  RawSoundCloudTrack,
  RawSoundCloudPlaylist,
  SoundCloudNormalizedTrack,
  SoundCloudUserSummary,
  SoundCloudPlaylistSummary,
  SoundCloudReleaseCard,
  SoundCloudArtistProfile,
  SoundCloudPlaylistDetail,
  SoundCloudSnipEntry,
  ResolvedSoundCloudStream,
  SoundCloudResolvedResource,
} from './soundcloud/types';

export { isValidSoundCloudTrackId, parseSoundCloudNumericId } from './soundcloud/state';

export {
  getSoundCloudClientId,
  invalidateSoundCloudClientId,
  warmSoundCloudClientIdOnce,
} from './soundcloud/clientId';

export { extractSoundCloudUrl, expandSoundCloudShortUrl } from './soundcloud/apiClient';

export {
  isSoundCloudGoPlusSnipOrInvalid,
  isUnsupportedSoundCloudTranscoding,
  rankSoundCloudTranscodings,
  selectPreferredSoundCloudTranscoding,
  invalidateSoundCloudStream,
  getCachedSoundCloudDurationSec,
  resolveSoundCloudStream,
} from './soundcloud/streamResolver';

export {
  upgradeSoundCloudArtworkUrl,
  cleanSoundCloudTitle,
  normalizeSoundCloudTrack,
  isStrictSoundCloudArtistNameMatch,
  classifySoundCloudSetKind,
  hydrateSoundCloudPlaylistTracks,
} from './soundcloud/normalizers';

export {
  searchSoundCloudTracks,
  resolveSoundCloudUrl,
  findBestSoundCloudMatch,
  searchSoundCloudUsers,
  searchSoundCloudPlaylists,
  getSoundCloudRelatedTracks,
} from './soundcloud/catalog';

export {
  fetchSoundCloudArtistProfile,
  fetchSoundCloudPlaylistByIdOrUrl,
} from './soundcloud/profiles';
