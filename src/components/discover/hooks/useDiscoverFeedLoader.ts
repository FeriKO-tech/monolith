'use client';

import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  useMonolithStore,
  type TrackItem,
  buildForYouPayloadFromStore,
} from '@/lib/store';
import { loadTasteProfile } from '@/lib/tasteEngine';
import {
  resolveApiUrl,
  awaitStreamNodeResolution,
  isLocalOrigin,
  hasReachableStreamNodeCandidate,
  recheckStreamNodeHealth,
  getCachedClientSearch,
  type SearchArtistItem,
  type SearchPlaylistItem,
} from '@/lib/streamNode';
import {
  buildOnRepeatMixTracks,
  FOR_YOU_CACHE_TTL_MS,
  loadForYouCache,
  saveForYouCache,
  type MixMode,
  type ProviderTab,
} from '../discoverHelpers';
import {
  fetchBrowseFeedWithFallback,
  fetchForYouWithAudiusFallback,
  fetchSearchWithAudiusFallback,
} from '../discoverFeedFetchers';

export interface UseDiscoverFeedLoaderParams {
  activeTab: ProviderTab;
  debouncedQuery: string;
  searchSubmitNonce: number;
  lyricSearchMode: boolean;
  onTriggerSubmitNonce: () => void;
}

export function useDiscoverFeedLoader({
  activeTab,
  debouncedQuery,
  searchSubmitNonce,
  lyricSearchMode,
  onTriggerSubmitNonce,
}: UseDiscoverFeedLoaderParams) {
  const {
    streamNodeStatus,
    streamNodeUrl,
    authUser,
    forYouTracks,
    forYouBasedOn,
    forYouColdStart,
    forYouStale,
    setForYouFeed,
    playTrack,
    setAutoRadio,
  } = useMonolithStore(
    useShallow((s) => ({
      streamNodeStatus: s.streamNodeStatus,
      streamNodeUrl: s.streamNodeUrl,
      authUser: s.authUser,
      forYouTracks: s.forYouTracks,
      forYouBasedOn: s.forYouBasedOn,
      forYouColdStart: s.forYouColdStart,
      forYouStale: s.forYouStale,
      setForYouFeed: s.setForYouFeed,
      playTrack: s.playTrack,
      setAutoRadio: s.setAutoRadio,
    }))
  );

  const [onlineResults, setOnlineResults] = useState<TrackItem[]>([]);
  const [searchArtists, setSearchArtists] = useState<SearchArtistItem[]>([]);
  const [searchPlaylists, setSearchPlaylists] = useState<SearchPlaylistItem[]>([]);
  const [rawIsLoading, setIsLoading] = useState(false);
  const [isForYouRefreshing, setIsForYouRefreshing] = useState(false);
  const [isLaunchingWave, setIsLaunchingWave] = useState(false);
  const [rawHasSearched, setHasSearched] = useState(false);
  const [audiusFallbackActive, setAudiusFallbackActive] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [isRetryingNode, setIsRetryingNode] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [activeMixMode, setActiveMixMode] = useState<MixMode>('wave');
  const [mixTracks, setMixTracks] = useState<TrackItem[] | null>(null);
  const [isMixLoading, setIsMixLoading] = useState(false);

  const searchAbortRef = useRef<AbortController | null>(null);
  const mixAbortRef = useRef<AbortController | null>(null);
  const mixSeqRef = useRef<number>(0);
  const forYouControllerRef = useRef<AbortController | null>(null);
  const lastManualRefreshRef = useRef<number>(0);
  const forYouInFlightRef = useRef(false);
  const forYouHasLoadedRef = useRef(false);
  const forYouFetchedAtRef = useRef<number>(0);
  const lastForYouUidRef = useRef<string | null | undefined>(authUser?.uid);
  const activeRequestKeyRef = useRef<string | null>(null);
  const forceBypassCacheRef = useRef(false);

  // Reset session guard on account change & hydrate 0ms For You cache
  useEffect(() => {
    if (lastForYouUidRef.current !== authUser?.uid) {
      lastForYouUidRef.current = authUser?.uid;
      forYouHasLoadedRef.current = false;
      forYouFetchedAtRef.current = 0;
    }
    const storeState = useMonolithStore.getState();
    if (storeState.forYouTracks.length === 0) {
      const cached = loadForYouCache(authUser?.uid);
      if (cached && cached.tracks.length > 0) {
        forYouFetchedAtRef.current = cached.fetchedAt;
        const cacheAgeMs = Date.now() - cached.fetchedAt;
        const isCacheFresh =
          cached.fetchedAt > 0 &&
          cacheAgeMs < FOR_YOU_CACHE_TTL_MS &&
          storeState.forYouSignalsSinceFetch === 0;
        forYouHasLoadedRef.current = isCacheFresh;
        setForYouFeed({
          tracks: cached.tracks,
          basedOn: cached.meta.basedOn,
          coldStart: cached.meta.coldStart,
          preserveStale: !isCacheFresh,
        });
      }
    }
  }, [authUser?.uid, setForYouFeed]);

  useEffect(() => {
    return () => {
      mixSeqRef.current += 1;
      if (mixAbortRef.current) {
        mixAbortRef.current.abort();
        mixAbortRef.current = null;
      }
    };
  }, []);

  const abortActiveSearch = () => {
    // Only abort in-flight search queries (never an active FOR YOU / browse feed request).
    if (activeRequestKeyRef.current !== null) {
      searchAbortRef.current?.abort();
      activeRequestKeyRef.current = null;
    }
  };

  const applyCachedSearchHit = (cleanQuery: string, providerParam: string): boolean => {
    if (streamNodeStatus === 'offline') return false;
    const cached = getCachedClientSearch(cleanQuery, providerParam);
    if (!cached) return false;
    setOnlineResults(cached.tracks);
    setSearchArtists(cached.artists);
    setSearchPlaylists(cached.playlists);
    setHasSearched(true);
    setIsLoading(false);
    return true;
  };

  const isSameInFlightQuery = (cleanQuery: string, providerParam: string): boolean => {
    const nextKey = `${cleanQuery.toLowerCase()}::${providerParam}::${streamNodeUrl}`;
    return activeRequestKeyRef.current === nextKey;
  };

  const handleRefreshWave = () => {
    forceBypassCacheRef.current = true;
    setRefreshTrigger((prev) => prev + 1);
  };

  const handleRetryNodeSearch = async () => {
    if (isRetryingNode) return;
    setIsRetryingNode(true);
    setLoadError(false);
    try {
      await recheckStreamNodeHealth({ force: true });
    } catch {
      // Search effect below still makes a direct attempt
    } finally {
      setIsRetryingNode(false);
      forceBypassCacheRef.current = true;
      if (debouncedQuery.length > 0) {
        onTriggerSubmitNonce();
      } else {
        setRefreshTrigger((prev) => prev + 1);
      }
    }
  };

  const handleLaunchMyWave = async () => {
    if (isLaunchingWave) return;
    setAutoRadio(true);

    const currentStore = useMonolithStore.getState();
    if (currentStore.forYouTracks.length > 0) {
      await playTrack(currentStore.forYouTracks[0], 0, currentStore.forYouTracks);
      return;
    }

    if (forYouInFlightRef.current) return;
    forYouInFlightRef.current = true;
    setIsLaunchingWave(true);
    try {
      if (!isLocalOrigin() && streamNodeStatus === 'checking') {
        await awaitStreamNodeResolution(4500);
      }
      const { outcome } = await fetchForYouWithAudiusFallback({
        canTryNode: hasReachableStreamNodeCandidate(),
        refresh: false,
        hasExistingTracks: false,
      });
      if (outcome && outcome.tracks.length > 0) {
        forYouHasLoadedRef.current = true;
        forYouFetchedAtRef.current = outcome.fetchedAt;
        setAudiusFallbackActive(outcome.audiusFallback);
        setForYouFeed({
          tracks: outcome.tracks,
          basedOn: outcome.basedOn,
          coldStart: outcome.coldStart,
        });
        if (!outcome.audiusFallback) {
          saveForYouCache(authUser?.uid, outcome);
        }
        await playTrack(outcome.tracks[0], 0, outcome.tracks);
      }
    } catch (err) {
      console.warn('[MY WAVE LAUNCH ERROR]', err);
      const fallbackTracks = useMonolithStore.getState().forYouTracks;
      if (fallbackTracks.length > 0) {
        await playTrack(fallbackTracks[0], 0, fallbackTracks);
      }
    } finally {
      forYouInFlightRef.current = false;
      setIsLaunchingWave(false);
    }
  };

  const handleSelectMixMode = async (mode: MixMode) => {
    const seq = ++mixSeqRef.current;
    if (mixAbortRef.current) {
      mixAbortRef.current.abort();
      mixAbortRef.current = null;
    }

    if (mode === 'wave') {
      setActiveMixMode('wave');
      setMixTracks(null);
      setIsMixLoading(false);
      return;
    }

    setActiveMixMode(mode);

    if (mode === 'repeat') {
      setIsMixLoading(false);
      const s = useMonolithStore.getState();
      setMixTracks(
        buildOnRepeatMixTracks({
          profile: loadTasteProfile(),
          library: s.library,
          history: s.history,
          playlists: s.playlists,
          forYouTracks: s.forYouTracks,
          likedIds: s.likedIds,
        })
      );
      return;
    }

    const controller = new AbortController();
    mixAbortRef.current = controller;
    setIsMixLoading(true);
    try {
      const s = useMonolithStore.getState();
      const payload = buildForYouPayloadFromStore();
      const libraryIds = Array.from(
        new Set([
          ...s.library.map((tr) => tr.id),
          ...s.history.map((tr) => tr.id),
          ...Object.keys(s.likedIds).filter((id) => s.likedIds[id]),
        ])
      ).slice(0, 250);

      const res = await fetch(resolveApiUrl('/api/music/for-you'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          ...payload,
          mode,
          ...(mode === 'discover' ? { libraryIds } : {}),
          limit: 20,
          refresh: true,
        }),
      });
      if (seq !== mixSeqRef.current || controller.signal.aborted) return;
      if (res.ok) {
        const data = (await res.json()) as { tracks?: TrackItem[] };
        if (seq !== mixSeqRef.current || controller.signal.aborted) return;
        if (Array.isArray(data?.tracks)) setMixTracks(data.tracks);
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        seq !== mixSeqRef.current ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      console.warn(`[AUTO-MIX ${mode} ERROR]`, err);
    } finally {
      if (mixAbortRef.current === controller) mixAbortRef.current = null;
      if (seq === mixSeqRef.current) setIsMixLoading(false);
    }
  };

  // Main track + entity loader
  useEffect(() => {
    searchAbortRef.current?.abort();
    if (lyricSearchMode) {
      activeRequestKeyRef.current = null;
      return;
    }
    const controller = new AbortController();
    searchAbortRef.current = controller;
    let isCancelled = false;

    const providerParam = 'all';
    const reqKey =
      activeTab !== 'vault' && debouncedQuery.length > 0
        ? `${debouncedQuery.toLowerCase()}::${providerParam}::${streamNodeUrl}`
        : null;
    activeRequestKeyRef.current = reqKey;

    async function loadTracks() {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setIsLoading(false);
        return;
      }

      if (activeTab === 'vault') {
        setSearchArtists([]);
        setSearchPlaylists([]);
        setAudiusFallbackActive(false);
        setLoadError(false);
        setIsLoading(false);
        return;
      }

      const bypassCache = forceBypassCacheRef.current;
      forceBypassCacheRef.current = false;

      if (!isLocalOrigin() && streamNodeStatus === 'checking') {
        const hasCachedForYou =
          activeTab === 'foryou' &&
          debouncedQuery.length === 0 &&
          useMonolithStore.getState().forYouTracks.length > 0;
        if (!hasCachedForYou) setIsLoading(true);
        if (debouncedQuery.length > 0) setHasSearched(true);
        await awaitStreamNodeResolution(4500);
        if (isCancelled || controller.signal.aborted) return;
      }

      const canTryNode = hasReachableStreamNodeCandidate();

      if (debouncedQuery.length > 0) {
        if (!bypassCache && canTryNode) {
          const cached = getCachedClientSearch(debouncedQuery, providerParam);
          if (cached) {
            setOnlineResults(cached.tracks);
            setSearchArtists(cached.artists);
            setSearchPlaylists(cached.playlists);
            setAudiusFallbackActive(false);
            setLoadError(false);
            setHasSearched(true);
            setIsLoading(false);
            return;
          }
        }

        setIsLoading(true);
        setLoadError(false);
        setHasSearched(true);
        try {
          const outcome = await fetchSearchWithAudiusFallback({
            query: debouncedQuery,
            provider: providerParam,
            canTryNode,
            bypassCache,
            signal: controller.signal,
          });
          if (outcome && !isCancelled && !controller.signal.aborted) {
            setOnlineResults(outcome.tracks);
            setSearchArtists(outcome.artists);
            setSearchPlaylists(outcome.playlists);
            setAudiusFallbackActive(outcome.audiusFallback);
            setLoadError(outcome.loadError);
          }
        } finally {
          if (activeRequestKeyRef.current === reqKey) activeRequestKeyRef.current = null;
          if (!isCancelled && !controller.signal.aborted) setIsLoading(false);
        }
        return;
      }

      setSearchArtists([]);
      setSearchPlaylists([]);

      if (activeTab === 'foryou') {
        const isManualRefresh = refreshTrigger !== lastManualRefreshRef.current;
        if (isManualRefresh) lastManualRefreshRef.current = refreshTrigger;

        let currentStore = useMonolithStore.getState();
        if (currentStore.forYouTracks.length === 0) {
          const cached = loadForYouCache(authUser?.uid);
          if (cached && cached.tracks.length > 0) {
            forYouFetchedAtRef.current = cached.fetchedAt;
            const cacheAgeMs = Date.now() - cached.fetchedAt;
            const isFresh =
              cached.fetchedAt > 0 &&
              cacheAgeMs < FOR_YOU_CACHE_TTL_MS &&
              currentStore.forYouSignalsSinceFetch === 0;
            setForYouFeed({
              tracks: cached.tracks,
              basedOn: cached.meta.basedOn,
              coldStart: cached.meta.coldStart,
              preserveStale: !isFresh,
            });
            currentStore = useMonolithStore.getState();
          }
        }

        const hasExistingTracks = currentStore.forYouTracks.length > 0;
        const cachedAgeMs =
          forYouFetchedAtRef.current > 0
            ? Date.now() - forYouFetchedAtRef.current
            : Infinity;

        if (
          !isManualRefresh &&
          !bypassCache &&
          hasExistingTracks &&
          cachedAgeMs < FOR_YOU_CACHE_TTL_MS &&
          !currentStore.forYouStale
        ) {
          forYouHasLoadedRef.current = true;
          setLoadError(false);
          setIsLoading(false);
          setIsForYouRefreshing(false);
          setHasSearched(false);
          return;
        }

        if (forYouInFlightRef.current && !isManualRefresh && !bypassCache) return;

        forYouControllerRef.current = controller;
        forYouInFlightRef.current = true;
        setLoadError(false);
        setIsLoading(!hasExistingTracks);
        setIsForYouRefreshing(hasExistingTracks);
        setHasSearched(false);
        try {
          const res = await fetchForYouWithAudiusFallback({
            canTryNode,
            refresh: isManualRefresh || bypassCache,
            hasExistingTracks,
            signal: controller.signal,
          });
          if (!isCancelled && !controller.signal.aborted) {
            if (res.outcome) {
              forYouHasLoadedRef.current = true;
              forYouFetchedAtRef.current = res.outcome.fetchedAt;
              setAudiusFallbackActive(res.outcome.audiusFallback);
              setLoadError(false);
              setForYouFeed({
                tracks: res.outcome.tracks,
                basedOn: res.outcome.basedOn,
                coldStart: res.outcome.coldStart,
              });
              if (!res.outcome.audiusFallback) {
                saveForYouCache(authUser?.uid, res.outcome);
              }
            } else if (res.loadError) {
              setLoadError(true);
            }
          }
        } finally {
          if (forYouControllerRef.current === controller) {
            forYouControllerRef.current = null;
            forYouInFlightRef.current = false;
            setIsLoading(false);
            setIsForYouRefreshing(false);
          }
        }
        return;
      }

      if (activeTab === 'trending' || activeTab === 'all') {
        if (!bypassCache && canTryNode) {
          const cached = getCachedClientSearch('', activeTab);
          if (cached) {
            setOnlineResults(cached.tracks);
            setAudiusFallbackActive(false);
            setLoadError(false);
            if (activeTab === 'trending') setHasSearched(false);
            setIsLoading(false);
            return;
          }
        }

        setIsLoading(true);
        setLoadError(false);
        try {
          const outcome = await fetchBrowseFeedWithFallback({
            activeTab,
            canTryNode,
            bypassCache,
            signal: controller.signal,
          });
          if (outcome && !isCancelled && !controller.signal.aborted) {
            setOnlineResults(outcome.tracks);
            setAudiusFallbackActive(outcome.audiusFallback);
            setLoadError(outcome.loadError);
            if (activeTab === 'trending') setHasSearched(false);
          }
        } finally {
          if (!isCancelled && !controller.signal.aborted) setIsLoading(false);
        }
      }
    }

    void loadTracks();

    return () => {
      isCancelled = true;
      controller.abort();
      if (forYouControllerRef.current === controller) {
        forYouControllerRef.current = null;
        forYouInFlightRef.current = false;
        setIsForYouRefreshing(false);
      }
      if (activeRequestKeyRef.current === reqKey) {
        activeRequestKeyRef.current = null;
      }
    };
  }, [
    activeTab,
    debouncedQuery,
    refreshTrigger,
    streamNodeStatus,
    streamNodeUrl,
    searchSubmitNonce,
    authUser?.uid,
    lyricSearchMode,
    setForYouFeed,
  ]);

  return {
    streamNodeStatus,
    forYouTracks,
    forYouBasedOn,
    forYouColdStart,
    forYouStale,
    onlineResults,
    searchArtists,
    searchPlaylists,
    rawIsLoading,
    setIsLoading,
    isForYouRefreshing,
    isLaunchingWave,
    rawHasSearched,
    setHasSearched,
    audiusFallbackActive,
    loadError,
    isRetryingNode,
    activeMixMode,
    mixTracks,
    isMixLoading,
    abortActiveSearch,
    applyCachedSearchHit,
    isSameInFlightQuery,
    handleRefreshWave,
    handleRetryNodeSearch,
    handleLaunchMyWave,
    handleSelectMixMode,
  };
}
