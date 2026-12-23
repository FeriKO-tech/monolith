'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useMonolithStore, type TrackItem } from '@/lib/store';
import { useClientValue, useIsClient } from '@/hooks/useClientEnv';
import {
  resolveApiUrl,
  hasReachableStreamNodeCandidate,
  fetchSearchSuggestionsWithCache,
  type SearchPlaylistItem,
} from '@/lib/streamNode';
import {
  loadRecentSearchesFromStorage,
  addRecentSearchToStorage,
  removeRecentSearchFromStorage,
  clearRecentSearchesInStorage,
} from '@/lib/storage';
import { useTranslation } from '@/lib/i18n';
import {
  computeLocalGreetingKey,
  EMPTY_DISCOVER_TRACKS,
  EMPTY_STRING_LIST,
  filterVaultTracks,
  type GreetingKey,
  type ProviderTab,
  type SearchResultFilter,
} from '../discoverHelpers';
import { useLyricSearch } from './useLyricSearch';
import { useDiscoverFeedLoader } from './useDiscoverFeedLoader';
import { useForYouShelves } from './useForYouShelves';

export function useDiscoverSearch() {
  const { t } = useTranslation();
  const {
    library,
    currentTrackId,
    isPlaying,
    setDiscoverFeedTracks,
    openArtistPage,
    openAlbumPage,
    playTrack,
    playAutoMix,
    setAutoRadio,
    addImportedPlaylist,
    setNodeModalOpen,
    setTasteMigrationOpen,
    isOnline,
  } = useMonolithStore(
    useShallow((s) => ({
      library: s.library,
      currentTrackId: s.currentTrack?.id ?? null,
      isPlaying: s.isPlaying,
      setDiscoverFeedTracks: s.setDiscoverFeedTracks,
      openArtistPage: s.openArtistPage,
      openAlbumPage: s.openAlbumPage,
      playTrack: s.playTrack,
      playAutoMix: s.playAutoMix,
      setAutoRadio: s.setAutoRadio,
      addImportedPlaylist: s.addImportedPlaylist,
      setNodeModalOpen: s.setNodeModalOpen,
      setTasteMigrationOpen: s.setTasteMigrationOpen,
      isOnline: s.isOnline,
    }))
  );

  const [activeTab, setActiveTab] = useState<ProviderTab>('foryou');
  const [searchQuery, setSearchQuery] = useState('');
  const [rawDebouncedQuery, setDebouncedQuery] = useState('');
  const [searchSubmitNonce, setSearchSubmitNonce] = useState(0);
  const [resultFilter, setResultFilter] = useState<SearchResultFilter>('all');
  const [tasteRevision, setTasteRevision] = useState(0);

  const isClient = useIsClient();
  const [recentSearchesOverride, setRecentSearchesOverride] = useState<string[] | null>(null);
  const initialRecentSearches = useMemo(
    () => (isClient ? loadRecentSearchesFromStorage() : EMPTY_STRING_LIST),
    [isClient]
  );
  const recentSearches = recentSearchesOverride ?? initialRecentSearches;
  const setRecentSearches = setRecentSearchesOverride;
  const [rawSuggestions, setSuggestions] = useState<string[]>([]);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [activeDropdownIdx, setActiveDropdownIdx] = useState(-1);

  const [loadingPlaylistId, setLoadingPlaylistId] = useState<string | null>(null);
  const [savedPlaylistIds, setSavedPlaylistIds] = useState<Record<string, boolean>>({});
  const [isVoiceModalOpen, setIsVoiceModalOpen] = useState(false);
  const greetingKey = useClientValue<GreetingKey>(
    computeLocalGreetingKey,
    'discover.greetingEvening'
  );

  const trimmedSearchQuery = searchQuery.trim();
  const debouncedQuery = trimmedSearchQuery ? rawDebouncedQuery : '';
  const suggestions = trimmedSearchQuery.length >= 2 ? rawSuggestions : EMPTY_STRING_LIST;

  const lyric = useLyricSearch({ debouncedQuery, searchSubmitNonce });
  const feed = useDiscoverFeedLoader({
    activeTab,
    debouncedQuery,
    searchSubmitNonce,
    lyricSearchMode: lyric.lyricSearchMode,
    onTriggerSubmitNonce: () => setSearchSubmitNonce((prev) => prev + 1),
  });

  const hasSearched = Boolean(trimmedSearchQuery && feed.rawHasSearched);
  const isLoading = !lyric.lyricSearchMode && feed.rawIsLoading;
  const isOnlineLoading =
    !lyric.lyricSearchMode &&
    (isLoading || (activeTab === 'foryou' && feed.isMixLoading)) &&
    activeTab !== 'vault';
  const showForYouShelves = !lyric.lyricSearchMode && activeTab === 'foryou' && !debouncedQuery;

  const shelves = useForYouShelves({
    showForYouShelves,
    tasteRevision,
    forYouTracks: feed.forYouTracks,
  });

  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const suggestTimerRef = useRef<NodeJS.Timeout | null>(null);
  const suggestAbortRef = useRef<AbortController | null>(null);
  const isComposingRef = useRef(false);
  const abortActiveSearchRef = useRef(feed.abortActiveSearch);
  useEffect(() => {
    abortActiveSearchRef.current = feed.abortActiveSearch;
  }, [feed.abortActiveSearch]);

  const { setLyricSearchMode } = lyric;

  useEffect(() => {
    const handleArtistSearch = (ev: Event) => {
      const detail = (ev as CustomEvent<string>).detail;
      if (typeof detail === 'string' && detail.trim()) {
        openArtistPage({ name: detail.trim() });
      }
    };
    const handleQuerySearch = (ev: Event) => {
      const detail = (ev as CustomEvent<string>).detail;
      if (typeof detail === 'string' && detail.trim()) {
        setLyricSearchMode(false);
        setActiveTab('all');
        setSearchQuery(detail.trim());
        setDebouncedQuery(detail.trim());
        setSearchSubmitNonce((n) => n + 1);
      }
    };
    const handleTasteUpdated = () => setTasteRevision((v) => v + 1);
    const handleFocusSearch = () => {
      try {
        sessionStorage.removeItem('monolith_focus_search_pending');
      } catch {}
      searchBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        setIsDropdownOpen(true);
      });
    };
    try {
      if (sessionStorage.getItem('monolith_focus_search_pending') === '1') {
        handleFocusSearch();
      }
    } catch {}
    window.addEventListener('monolith-search-artist', handleArtistSearch);
    window.addEventListener('monolith-search-query', handleQuerySearch);
    window.addEventListener('monolith-taste-updated', handleTasteUpdated);
    window.addEventListener('monolith-focus-search', handleFocusSearch);
    return () => {
      window.removeEventListener('monolith-search-artist', handleArtistSearch);
      window.removeEventListener('monolith-search-query', handleQuerySearch);
      window.removeEventListener('monolith-taste-updated', handleTasteUpdated);
      window.removeEventListener('monolith-focus-search', handleFocusSearch);
    };
  }, [setLyricSearchMode, openArtistPage]);

  useEffect(() => {
    const handleOutsidePointerDown = (e: PointerEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setIsDropdownOpen(false);
        setActiveDropdownIdx(-1);
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    return () => document.removeEventListener('pointerdown', handleOutsidePointerDown);
  }, []);

  useEffect(() => {
    if (isComposingRef.current) return;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);

    const trimmed = searchQuery.trim();
    if (!trimmed) {
      abortActiveSearchRef.current();
      return;
    }
    if (trimmed.length < 2) return;

    debounceTimerRef.current = setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 320);

    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, [searchQuery]);

  useEffect(() => {
    if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);

    const trimmed = searchQuery.trim();
    if (
      trimmed.length < 2 ||
      !isDropdownOpen ||
      activeTab === 'vault' ||
      lyric.lyricSearchMode
    ) {
      suggestAbortRef.current?.abort();
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (!hasReachableStreamNodeCandidate()) return;

    let cancelled = false;
    suggestTimerRef.current = setTimeout(async () => {
      suggestAbortRef.current?.abort();
      const controller = new AbortController();
      suggestAbortRef.current = controller;
      try {
        const items = await fetchSearchSuggestionsWithCache(trimmed, controller.signal);
        if (!cancelled && !controller.signal.aborted) {
          setSuggestions(items);
          setActiveDropdownIdx(-1);
        }
      } catch {
        // Non-fatal suggest failure
      }
    }, 200);

    return () => {
      cancelled = true;
      if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
      suggestAbortRef.current?.abort();
    };
  }, [searchQuery, isDropdownOpen, activeTab, feed.streamNodeStatus, lyric.lyricSearchMode]);

  const executeImmediateSearch = (rawQuery: string, forceRefresh = false) => {
    const clean = rawQuery.trim();
    if (!clean) return;

    isComposingRef.current = false;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
    suggestAbortRef.current?.abort();

    setSearchQuery(clean);
    setIsDropdownOpen(false);
    setActiveDropdownIdx(-1);
    setRecentSearches(addRecentSearchToStorage(clean));
    inputRef.current?.blur();

    if (activeTab === 'vault') {
      if (debouncedQuery !== clean) setDebouncedQuery(clean);
      return;
    }
    if (activeTab !== 'all') setActiveTab('all');

    const providerParam = 'all';
    if (!forceRefresh && feed.isSameInFlightQuery(clean, providerParam)) return;

    if (debouncedQuery === clean) {
      if (!forceRefresh && feed.applyCachedSearchHit(clean, providerParam)) return;
      setSearchSubmitNonce((prev) => prev + 1);
      return;
    }
    setDebouncedQuery(clean);
  };

  const handleClearSearch = () => {
    isComposingRef.current = false;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
    feed.abortActiveSearch();
    suggestAbortRef.current?.abort();
    setSearchQuery('');
    setDebouncedQuery('');
    feed.setHasSearched(false);
    feed.setIsLoading(false);
    setSuggestions([]);
    setActiveDropdownIdx(-1);
  };

  const handleToggleLyricSearchMode = () => {
    lyric.setLyricSearchMode((prev) => {
      const next = !prev;
      if (next) {
        if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
        if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
        feed.abortActiveSearch();
        suggestAbortRef.current?.abort();
        feed.setIsLoading(false);
        setSuggestions([]);
      }
      return next;
    });
    setIsDropdownOpen(false);
    lyric.setLyricStatusNotice(null);
  };

  const handleInputChange = (val: string) => {
    setSearchQuery(val);
    if (!val.trim()) {
      setDebouncedQuery('');
      feed.setHasSearched(false);
    }
    if (
      !lyric.lyricSearchMode &&
      val.trim().length > 0 &&
      (activeTab === 'foryou' || activeTab === 'trending')
    ) {
      setActiveTab('all');
    }
    setIsDropdownOpen(true);
  };

  const handleCompositionStart = () => {
    isComposingRef.current = true;
  };

  const handleCompositionEnd = (val: string) => {
    isComposingRef.current = false;
    handleInputChange(val);
  };

  const handleClearRecentSearches = () => {
    clearRecentSearchesInStorage();
    setRecentSearches([]);
    setIsDropdownOpen(false);
  };

  const handleRemoveRecentSearch = (item: string) => {
    setRecentSearches(removeRecentSearchFromStorage(item));
  };

  const handlePlaylistAction = async (pl: SearchPlaylistItem, saveOnly = false) => {
    if (loadingPlaylistId === pl.id) return;
    setLoadingPlaylistId(pl.id);
    try {
      const res = await fetch(
        resolveApiUrl(`/api/music/playlist?list=${encodeURIComponent(pl.id)}`)
      );
      if (!res.ok) return;
      const data = (await res.json()) as { tracks?: TrackItem[] };
      const tracks = Array.isArray(data?.tracks) ? data.tracks : [];
      if (tracks.length === 0) return;

      if (saveOnly) {
        addImportedPlaylist(pl.title, tracks);
        setSavedPlaylistIds((prev) => ({ ...prev, [pl.id]: true }));
        setTimeout(() => {
          setSavedPlaylistIds((prev) => ({ ...prev, [pl.id]: false }));
        }, 2500);
      } else {
        playTrack(tracks[0], 0, tracks);
      }
    } catch (err) {
      console.warn('[PLAYLIST CARD LOAD ERROR]', err);
    } finally {
      setLoadingPlaylistId(null);
    }
  };

  const displayedTracks = useMemo<TrackItem[]>(() => {
    if (activeTab === 'vault') return filterVaultTracks(library, debouncedQuery);
    if (activeTab === 'foryou' && !debouncedQuery) {
      return feed.activeMixMode === 'wave'
        ? feed.forYouTracks
        : feed.mixTracks ?? EMPTY_DISCOVER_TRACKS;
    }
    return feed.onlineResults;
  }, [
    activeTab,
    debouncedQuery,
    library,
    feed.activeMixMode,
    feed.forYouTracks,
    feed.mixTracks,
    feed.onlineResults,
  ]);

  useEffect(() => {
    if (
      activeTab !== 'vault' &&
      useMonolithStore.getState().discoverFeedTracks !== displayedTracks
    ) {
      setDiscoverFeedTracks(displayedTracks);
    }
  }, [activeTab, displayedTracks, setDiscoverFeedTracks]);

  const isTyping = trimmedSearchQuery.length > 0;
  const dropdownItems = isTyping ? suggestions : recentSearches;
  const showDropdown =
    isDropdownOpen &&
    activeTab !== 'vault' &&
    !lyric.lyricSearchMode &&
    dropdownItems.length > 0;

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || isComposingRef.current || e.keyCode === 229) {
      if (e.key === 'Escape') {
        setIsDropdownOpen(false);
        setActiveDropdownIdx(-1);
      }
      return;
    }
    if (e.key === 'ArrowDown' && showDropdown) {
      e.preventDefault();
      setActiveDropdownIdx((prev) => (prev + 1) % dropdownItems.length);
      return;
    }
    if (e.key === 'ArrowUp' && showDropdown) {
      e.preventDefault();
      setActiveDropdownIdx((prev) => (prev <= 0 ? dropdownItems.length - 1 : prev - 1));
      return;
    }
    if (e.key === 'Escape') {
      setIsDropdownOpen(false);
      setActiveDropdownIdx(-1);
      return;
    }
    if (e.key === 'Enter' || e.keyCode === 13) {
      e.preventDefault();
      const liveValue = inputRef.current?.value ?? searchQuery;
      if (showDropdown && activeDropdownIdx >= 0 && dropdownItems[activeDropdownIdx]) {
        executeImmediateSearch(dropdownItems[activeDropdownIdx]);
      } else if (liveValue.trim()) {
        executeImmediateSearch(liveValue);
      }
    }
  };

  const handleVoiceSubmit = (query: string, mode: 'search' | 'lyrics') => {
    const clean = query.trim();
    if (!clean) return;
    setIsDropdownOpen(false);
    if (mode === 'lyrics') {
      lyric.setLyricSearchMode(true);
      setSearchQuery(clean);
      setDebouncedQuery(clean);
      lyric.setLyricStatusNotice(null);
    } else {
      lyric.setLyricSearchMode(false);
      setActiveTab('all');
      executeImmediateSearch(clean);
    }
  };

  const handlePlayMyWaveOrMix = () => {
    if (feed.activeMixMode !== 'wave' && feed.mixTracks && feed.mixTracks.length > 0) {
      setAutoRadio(true);
      void playTrack(feed.mixTracks[0], 0, feed.mixTracks);
    } else {
      void feed.handleLaunchMyWave();
    }
  };

  const forYouStatusLabel =
    !feed.forYouColdStart && feed.forYouBasedOn.length > 0
      ? t('discover.personalMixBasedOn', { artists: feed.forYouBasedOn.slice(0, 3).join(', ') })
      : t('discover.discoveryMixHint');

  const showEntityFilters =
    !lyric.lyricSearchMode && activeTab !== 'vault' && debouncedQuery.length > 0;
  const showArtistsSection =
    !isOnlineLoading &&
    showEntityFilters &&
    (resultFilter === 'artists' || (resultFilter === 'all' && feed.searchArtists.length > 0));
  const showPlaylistsSection =
    !lyric.lyricSearchMode &&
    !isOnlineLoading &&
    showEntityFilters &&
    (resultFilter === 'playlists' || (resultFilter === 'all' && feed.searchPlaylists.length > 0));
  const showTracksSection =
    !lyric.lyricSearchMode &&
    !isOnlineLoading &&
    (!showEntityFilters || resultFilter === 'all' || resultFilter === 'tracks');

  return {
    currentTrackId,
    isPlaying,
    streamNodeStatus: feed.streamNodeStatus,
    forYouStale: feed.forYouStale,
    isOnline,
    greetingKey,
    forYouStatusLabel,
    openArtistPage,
    openAlbumPage,
    playAutoMix,
    setNodeModalOpen,
    setTasteMigrationOpen,
    activeTab,
    setActiveTab,
    searchQuery,
    debouncedQuery,
    resultFilter,
    setResultFilter,
    hasSearched,
    isLoading,
    isOnlineLoading,
    isForYouRefreshing: feed.isForYouRefreshing,
    isLaunchingWave: feed.isLaunchingWave,
    audiusFallbackActive: feed.audiusFallbackActive,
    loadError: feed.loadError,
    isRetryingNode: feed.isRetryingNode,
    activeMixMode: feed.activeMixMode,
    isMixLoading: feed.isMixLoading,
    displayedTracks,
    searchArtists: feed.searchArtists,
    searchPlaylists: feed.searchPlaylists,
    loadingPlaylistId,
    savedPlaylistIds,
    searchBoxRef,
    inputRef,
    isTyping,
    dropdownItems,
    showDropdown,
    recentSearches,
    setIsDropdownOpen,
    activeDropdownIdx,
    setActiveDropdownIdx,
    isVoiceModalOpen,
    setIsVoiceModalOpen,
    lyric,
    showForYouShelves,
    showEntityFilters,
    showArtistsSection,
    showPlaylistsSection,
    showTracksSection,
    ...shelves,
    executeImmediateSearch,
    handleClearSearch,
    handleToggleLyricSearchMode,
    handleInputChange,
    handleCompositionStart,
    handleCompositionEnd,
    handleInputKeyDown,
    handleClearRecentSearches,
    handleRemoveRecentSearch,
    handleRefreshWave: feed.handleRefreshWave,
    handleRetryNodeSearch: feed.handleRetryNodeSearch,
    handlePlayMyWaveOrMix,
    handleSelectMixMode: feed.handleSelectMixMode,
    handlePlaylistAction,
    handleVoiceSubmit,
  };
}
