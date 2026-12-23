// ECHOLITH - YouTube Music Helpers Facade (100% backward-compatible public re-exports)

export type {
  NormalizedTrackItem,
  ArtistSummary,
  AlbumSummary,
  PlaylistSummary,
  ArtistProfileResponse,
  AlbumDetailResponse,
  FastJsonSearchOptions,
  FastJsonSearchDebug,
  FastJsonSearchResult,
  YtMusicVideoCandidateItem,
  YoutubePlaylistPaginatedResult,
} from './youtube/music/types';

export { withTimeout } from './youtube/music/types';

export {
  normalizePlaylistId,
  buildCatalogFallbackTrackFromYtAlbumItem,
} from './youtube/music/nodeParsers';

export {
  MAX_YT_TRACK_DURATION_SEC,
  LONG_MARKER_MAX_DURATION_SEC,
  isLiveYtItem,
  isAcceptableYtAudioTrack,
} from './youtube/music/trackFilters';

export {
  fetchSearchSuggestions,
  searchYoutubeFastJSON,
  searchYouTubeSongsFast,
  searchMusicEntities,
} from './youtube/music/searchHelpers';

export {
  searchYouTubeMusicVideoCandidates,
  fetchDirectYoutubeTrackById,
} from './youtube/music/videoLookupHelpers';

export {
  fetchArtistProfile,
  fetchAlbumDetail,
  searchYoutubeMusicAlbumTracksFallback,
} from './youtube/music/artistAlbumHelpers';

export { fetchYoutubePlaylistPaginated } from './youtube/music/playlistRecommendHelpers';
