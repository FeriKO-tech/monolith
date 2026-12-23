'use client';

import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  useMonolithStore,
  type TrackItem,
  buildArtistNavTargetForTrack,
} from '@/lib/store';
import {
  loadTasteProfile,
  getListenAgainShelf,
  getForgottenFavoritesShelf,
  getQuickPicksGrid,
  getBecauseYouListenedShelf,
  type ShelfArtistItem,
  type ShelfTrackItem,
} from '@/lib/tasteEngine';
import { useTranslation } from '@/lib/i18n';
import { resolveFirstForYouShelfKind } from '../discoverHelpers';

export interface UseForYouShelvesParams {
  showForYouShelves: boolean;
  tasteRevision: number;
  forYouTracks: TrackItem[];
}

export function useForYouShelves({
  showForYouShelves,
  tasteRevision,
  forYouTracks,
}: UseForYouShelvesParams) {
  const { t } = useTranslation();
  const {
    library,
    likedIds,
    history,
    playlists,
    authUser,
    openArtistPage,
    startRadioForTrack,
    addToQueue,
    showPlaylistToast,
  } = useMonolithStore(
    useShallow((s) => ({
      library: s.library,
      likedIds: s.likedIds,
      history: s.history,
      playlists: s.playlists,
      authUser: s.authUser,
      openArtistPage: s.openArtistPage,
      startRadioForTrack: s.startRadioForTrack,
      addToQueue: s.addToQueue,
      showPlaylistToast: s.showPlaylistToast,
    }))
  );

  const shelfInputSnapshot = useMemo(() => {
    if (!showForYouShelves) return null;
    void tasteRevision;
    void authUser?.uid;
    return {
      profile: loadTasteProfile(),
      likedIds,
      library: library as unknown as ShelfTrackItem[],
      history: history as unknown as ShelfTrackItem[],
      playlists: playlists as unknown as Array<{ tracks?: ShelfTrackItem[] }>,
    };
  }, [showForYouShelves, tasteRevision, likedIds, library, history, playlists, authUser?.uid]);

  const listenAgainShelf = useMemo(
    () => (shelfInputSnapshot ? getListenAgainShelf(shelfInputSnapshot) : null),
    [shelfInputSnapshot]
  );

  const forgottenShelf = useMemo(
    () => (shelfInputSnapshot ? getForgottenFavoritesShelf(shelfInputSnapshot) : null),
    [shelfInputSnapshot]
  );

  const quickPicksTracks = useMemo(
    () =>
      shelfInputSnapshot
        ? getQuickPicksGrid(shelfInputSnapshot, forYouTracks as unknown as ShelfTrackItem[])
        : [],
    [shelfInputSnapshot, forYouTracks]
  );

  const becauseShelves = useMemo(
    () =>
      shelfInputSnapshot
        ? getBecauseYouListenedShelf(
            shelfInputSnapshot,
            forYouTracks as unknown as ShelfTrackItem[]
          )
        : [],
    [shelfInputSnapshot, forYouTracks]
  );

  const firstForYouShelfKind = resolveFirstForYouShelfKind({
    showForYouShelves,
    hasListenAgain: Boolean(listenAgainShelf),
    quickPicksCount: quickPicksTracks.length,
    hasForgotten: Boolean(forgottenShelf),
    becauseCount: becauseShelves.length,
  });

  const handlePlayShelfTrack = (rawTrack: ShelfTrackItem) => {
    void startRadioForTrack(rawTrack as unknown as TrackItem);
  };

  const handleOpenShelfTrackArtist = (rawTrack: ShelfTrackItem) => {
    openArtistPage(buildArtistNavTargetForTrack(rawTrack, rawTrack.artist));
  };

  const handleOpenShelfArtist = (artist: ShelfArtistItem) => {
    openArtistPage({
      id: artist.artistId,
      name: artist.name,
      source: artist.source === 'soundcloud' ? 'soundcloud' : 'auto',
      artistUrl: artist.artistUrl,
    });
  };

  const handleAddShelfTrackToQueue = (rawTrack: ShelfTrackItem) => {
    addToQueue(rawTrack as unknown as TrackItem);
    showPlaylistToast(t('table.addedToQueueToast', { title: rawTrack.title }));
  };

  return {
    listenAgainShelf,
    forgottenShelf,
    quickPicksTracks,
    becauseShelves,
    firstForYouShelfKind,
    handlePlayShelfTrack,
    handleOpenShelfTrackArtist,
    handleOpenShelfArtist,
    handleAddShelfTrackToQueue,
  };
}
