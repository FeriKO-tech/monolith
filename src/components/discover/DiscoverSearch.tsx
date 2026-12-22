'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useShallow } from 'zustand/react/shallow';
import {
  Search,
  Mic,
  Radio,
  Flame,
  HardDrive,
  X,
  Loader2,
  Sparkles,
  RefreshCw,
  Clock,
  Users,
  ListMusic,
  Play,
  FolderPlus,
  Check,
  Music,
  ArrowRight,
  Compass,
  Repeat,
  Moon,
  Zap,
  Quote,
  AlertTriangle,
  Server,
  Plus,
  History,
} from 'lucide-react';
import {
  useMonolithStore,
  TrackItem,
  buildForYouPayloadFromStore,
  buildArtistNavTargetForTrack,
} from '@/lib/store';
import {
  getTopSeeds,
  loadTasteProfile,
  getListenAgainShelf,
  getForgottenFavoritesShelf,
  getQuickPicksGrid,
  getBecauseYouListenedShelf,
  ShelfTrackItem,
  ShelfArtistItem,
} from '@/lib/tasteEngine';
import {
  HomeShelfCarousel,
  AutoMixCard,
  ShelfTrackCard,
  ShelfArtistCircleCard,
} from './HomeShelfCarousel';
import { MiniEqualizer } from '@/components/ui/MiniEqualizer';
import {
  LyricPhraseMatch,
  searchTracksByLyricPhrase,
} from '@/lib/lyricsProvider';
import {
  buildSpotifySearchQueries,
  pickBestTrackMatch,
  pickBestYouTubeMatch,
} from '@/lib/spotifyMatch';
import { formatTime } from '@/lib/utils';
import { useClientValue, useIsClient } from '@/hooks/useClientEnv';
import {
  resolveApiUrl,
  awaitStreamNodeResolution,
  isLocalOrigin,
  hasReachableStreamNodeCandidate,
  markStreamNodeOnline,
  recheckStreamNodeHealth,
  getCachedClientSearch,
  searchMusicWithCache,
  fetchSearchSuggestionsWithCache,
  SearchArtistItem,
  SearchPlaylistItem,
} from '@/lib/streamNode';
import {
  searchAudiusDirect,
  fetchAudiusForYouDirect,
} from '@/lib/directProviders';
import {
  loadRecentSearchesFromStorage,
  addRecentSearchToStorage,
  removeRecentSearchFromStorage,
  clearRecentSearchesInStorage,
} from '@/lib/storage';
import { CoverArt } from '@/components/ui/CoverArt';
import { TrackTable } from './TrackTable';
import { useTranslation } from '@/lib/i18n';
import { isLikelyMusicTrack } from '@/lib/musicContentFilter';

const VoiceSearchModal = dynamic(
  () => import('./VoiceSearchModal').then((m) => m.VoiceSearchModal),
  { ssr: false }
);

export type ProviderTab = 'foryou' | 'trending' | 'all' | 'vault';
export type SearchResultFilter = 'all' | 'tracks' | 'artists' | 'playlists';

const FOR_YOU_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const EMPTY_DISCOVER_TRACKS: TrackItem[] = [];
const EMPTY_STRING_LIST: string[] = [];
const EMPTY_LYRIC_RESULTS: LyricPhraseMatch[] = [];

type GreetingKey =
  | 'discover.greetingMorning'
  | 'discover.greetingAfternoon'
  | 'discover.greetingEvening'
  | 'discover.greetingNight';

function computeLocalGreetingKey(): GreetingKey {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 12) return 'discover.greetingMorning';
  if (hour >= 12 && hour < 18) return 'discover.greetingAfternoon';
  if (hour >= 18 && hour < 23) return 'discover.greetingEvening';
  return 'discover.greetingNight';
}

interface CachedForYouFeed {
  tracks: TrackItem[];
  meta: {
    basedOn: string[];
    coldStart: boolean;
  };
  fetchedAt: number;
}

function getForYouStorageKey(uid?: string | null): string {
  return `monolith_for_you_cache_v2_${uid || 'anon'}`;
}

function getLegacyForYouStorageKey(uid?: string | null): string {
  return `monolith_for_you_cache_v1_${uid || 'anon'}`;
}

function loadForYouCache(uid?: string | null): CachedForYouFeed | null {
  if (typeof window === 'undefined') return null;
  try {
    // Purge legacy v1 cache that could contain pre-filter non-music videos
    localStorage.removeItem(getLegacyForYouStorageKey(uid));
    const raw = localStorage.getItem(getForYouStorageKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedForYouFeed> | null;
    if (!parsed || !Array.isArray(parsed.tracks) || parsed.tracks.length === 0) {
      return null;
    }
    const cleanTracks = parsed.tracks.filter(
      (tr) =>
        tr &&
        (tr.source !== 'youtube' ||
          isLikelyMusicTrack(
            { title: tr.title, artist: tr.artist, duration: tr.duration },
            { origin: 'ytmusic-song' }
          ))
    );
    if (cleanTracks.length === 0) {
      return null;
    }
    const fetchedAt =
      typeof parsed.fetchedAt === 'number' && Number.isFinite(parsed.fetchedAt)
        ? parsed.fetchedAt
        : 0;
    const basedOn = Array.isArray(parsed.meta?.basedOn)
      ? parsed.meta.basedOn.filter((v): v is string => typeof v === 'string')
      : [];
    const coldStart = Boolean(parsed.meta?.coldStart);
    return {
      tracks: cleanTracks,
      meta: { basedOn, coldStart },
      fetchedAt,
    };
  } catch {
    return null;
  }
}

function saveForYouCache(
  uid: string | null | undefined,
  data: { tracks: TrackItem[]; basedOn: string[]; coldStart: boolean; fetchedAt?: number }
): void {
  if (typeof window === 'undefined' || !Array.isArray(data.tracks) || data.tracks.length === 0) {
    return;
  }
  try {
    const serializableTracks = data.tracks.slice(0, 30).map((tr) => {
      const copy = { ...tr };
      delete copy.buffer;
      return copy;
    });
    const entry: CachedForYouFeed = {
      tracks: serializableTracks,
      meta: {
        basedOn: Array.isArray(data.basedOn) ? data.basedOn.slice(0, 6) : [],
        coldStart: Boolean(data.coldStart),
      },
      fetchedAt: data.fetchedAt ?? Date.now(),
    };
    localStorage.setItem(getForYouStorageKey(uid), JSON.stringify(entry));
  } catch {
    // Ignore localStorage quota errors
  }
}

export const DiscoverSearch: React.FC = () => {
  const { t, formatTracksCount } = useTranslation();
  const {
    library,
    likedIds,
    history,
    playlists,
    currentTrackId,
    isPlaying,
    streamNodeStatus,
    streamNodeUrl,
    authUser,
    forYouTracks,
    forYouBasedOn,
    forYouColdStart,
    forYouStale,
    setForYouFeed,
    setDiscoverFeedTracks,
    openArtistPage,
    openAlbumPage,
    playTrack,
    startRadioForTrack,
    playAutoMix,
    addToQueue,
    showPlaylistToast,
    setAutoRadio,
    addImportedPlaylist,
    setNodeModalOpen,
    setTasteMigrationOpen,
    isOnline,
  } = useMonolithStore(
    useShallow((s) => ({
      library: s.library,
      likedIds: s.likedIds,
      history: s.history,
      playlists: s.playlists,
      currentTrackId: s.currentTrack?.id ?? null,
      isPlaying: s.isPlaying,
      streamNodeStatus: s.streamNodeStatus,
      streamNodeUrl: s.streamNodeUrl,
      authUser: s.authUser,
      forYouTracks: s.forYouTracks,
      forYouBasedOn: s.forYouBasedOn,
      forYouColdStart: s.forYouColdStart,
      forYouStale: s.forYouStale,
      setForYouFeed: s.setForYouFeed,
      setDiscoverFeedTracks: s.setDiscoverFeedTracks,
      openArtistPage: s.openArtistPage,
      openAlbumPage: s.openAlbumPage,
      playTrack: s.playTrack,
      startRadioForTrack: s.startRadioForTrack,
      playAutoMix: s.playAutoMix,
      addToQueue: s.addToQueue,
      showPlaylistToast: s.showPlaylistToast,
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
  const [activeMixMode, setActiveMixMode] = useState<
    'wave' | 'discover' | 'repeat' | 'night' | 'energy'
  >('wave');
  const [mixTracks, setMixTracks] = useState<TrackItem[] | null>(null);
  const [isMixLoading, setIsMixLoading] = useState(false);
  const [tasteRevision, setTasteRevision] = useState(0);

  // Suggestions & Recent Searches dropdown state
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

  // Playlist card interaction state
  const [loadingPlaylistId, setLoadingPlaylistId] = useState<string | null>(null);
  const [savedPlaylistIds, setSavedPlaylistIds] = useState<Record<string, boolean>>({});

  // Lyric Phrase Search mode (LRCLIB -> best YouTube audio match)
  const [lyricSearchMode, setLyricSearchMode] = useState(false);
  const [lyricFetchState, setLyricFetchState] = useState<{
    reqKey: string;
    results: LyricPhraseMatch[];
  }>({ reqKey: '', results: EMPTY_LYRIC_RESULTS });
  const [resolvingLyricId, setResolvingLyricId] = useState<string | null>(null);
  const [lyricStatusNoticeEntry, setLyricStatusNoticeEntry] = useState<{
    reqKey: string;
    message: string | null;
  }>({ reqKey: '', message: null });
  const [isVoiceModalOpen, setIsVoiceModalOpen] = useState(false);
  const greetingKey = useClientValue<GreetingKey>(
    computeLocalGreetingKey,
    'discover.greetingEvening'
  );

  const trimmedSearchQuery = searchQuery.trim();
  const debouncedQuery = trimmedSearchQuery ? rawDebouncedQuery : '';
  const hasSearched = Boolean(trimmedSearchQuery && rawHasSearched);
  const suggestions = trimmedSearchQuery.length >= 2 ? rawSuggestions : EMPTY_STRING_LIST;
  const isLoading = !lyricSearchMode && rawIsLoading;
  const activeLyricReqKey =
    lyricSearchMode && debouncedQuery.trim().length >= 3
      ? `${debouncedQuery.trim()}::${searchSubmitNonce}`
      : '';
  const lyricResults =
    activeLyricReqKey && lyricFetchState.reqKey === activeLyricReqKey
      ? lyricFetchState.results
      : EMPTY_LYRIC_RESULTS;
  const isLyricLoading = Boolean(
    activeLyricReqKey && lyricFetchState.reqKey !== activeLyricReqKey
  );
  const lyricStatusNotice =
    lyricStatusNoticeEntry.reqKey === activeLyricReqKey
      ? lyricStatusNoticeEntry.message
      : null;
  const setLyricStatusNotice = (message: string | null) => {
    setLyricStatusNoticeEntry({ reqKey: activeLyricReqKey, message });
  };

  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const suggestTimerRef = useRef<NodeJS.Timeout | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const suggestAbortRef = useRef<AbortController | null>(null);
  const mixAbortRef = useRef<AbortController | null>(null);
  const mixSeqRef = useRef<number>(0);
  const forYouControllerRef = useRef<AbortController | null>(null);
  const lastManualRefreshRef = useRef<number>(0);
  const forYouInFlightRef = useRef(false);
  const forYouHasLoadedRef = useRef(false);
  const forYouFetchedAtRef = useRef<number>(0);
  const lastForYouUidRef = useRef<string | null | undefined>(authUser?.uid);
  const isComposingRef = useRef(false);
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
    const handleTasteUpdated = () => {
      setTasteRevision((v) => v + 1);
    };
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
  }, [openArtistPage]);

  // Close autocomplete dropdown on outside pointer interaction (touch + mouse friendly)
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

  // Debounce main search query by 320ms (min 2 chars; waits for IME composition on mobile)
  useEffect(() => {
    if (isComposingRef.current) return;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);

    const trimmed = searchQuery.trim();
    if (!trimmed) {
      searchAbortRef.current?.abort();
      activeRequestKeyRef.current = null;
      return;
    }

    if (trimmed.length < 2) {
      return;
    }

    debounceTimerRef.current = setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 320);

    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, [searchQuery]);

  // Live Autocomplete Suggestions (~200ms debounce with AbortController + LRU cache)
  useEffect(() => {
    if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);

    const trimmed = searchQuery.trim();
    if (trimmed.length < 2 || !isDropdownOpen || activeTab === 'vault' || lyricSearchMode) {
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
        // Aborted or non-fatal suggest lookup failure
      }
    }, 200);

    return () => {
      cancelled = true;
      if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
      suggestAbortRef.current?.abort();
    };
  }, [searchQuery, isDropdownOpen, activeTab, streamNodeStatus, lyricSearchMode]);

  // Lyric Phrase Search effect when lyricSearchMode is active
  useEffect(() => {
    if (!activeLyricReqKey) return;
    const clean = debouncedQuery.trim();

    const controller = new AbortController();
    let cancelled = false;

    void searchTracksByLyricPhrase(clean, controller.signal)
      .then((matches) => {
        if (cancelled || controller.signal.aborted) return;
        setLyricFetchState({ reqKey: activeLyricReqKey, results: matches });
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) {
          setLyricFetchState({ reqKey: activeLyricReqKey, results: EMPTY_LYRIC_RESULTS });
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeLyricReqKey, debouncedQuery]);

  const handlePlayLyricMatch = async (match: LyricPhraseMatch) => {
    if (resolvingLyricId) return;
    setResolvingLyricId(match.id);
    setLyricStatusNotice(null);
    try {
      const preview = {
        title: match.title,
        artist: match.artist,
        durationSec: match.duration || 0,
      };
      const queries = buildSpotifySearchQueries(preview);

      let best: TrackItem | null = null;
      if (hasReachableStreamNodeCandidate()) {
        try {
          const primaryRes = await searchMusicWithCache({
            query: queries.primary,
            provider: 'youtube',
            filter: 'tracks',
            timeoutMs: 7000,
          });
          best = pickBestYouTubeMatch(preview, primaryRes.tracks);
          if (!best && queries.fallback) {
            const fbRes = await searchMusicWithCache({
              query: queries.fallback,
              provider: 'youtube',
              filter: 'tracks',
              timeoutMs: 7000,
            });
            best =
              pickBestYouTubeMatch(preview, fbRes.tracks, { relaxed: true }) ||
              fbRes.tracks[0] ||
              null;
          }
          if (!best && primaryRes.tracks.length > 0) {
            best =
              pickBestYouTubeMatch(preview, primaryRes.tracks, { relaxed: true }) ||
              primaryRes.tracks[0];
          }
          if (!best) {
            const scRes = await searchMusicWithCache({
              query: queries.primary,
              provider: 'soundcloud',
              filter: 'tracks',
              timeoutMs: 6500,
            });
            best =
              pickBestTrackMatch(preview, scRes.tracks, {
                provider: 'soundcloud',
                relaxed: true,
              }) || null;
          }
        } catch {
          // Fall through to Audius direct if stream node failed
        }
      }

      if (!best) {
        const direct = await searchAudiusDirect(queries.primary, 8);
        best = pickBestYouTubeMatch(preview, direct, { relaxed: true }) || direct[0] || null;
      }

      if (best) {
        await playTrack(best, 0, [best]);
      } else {
        setLyricStatusNotice(t('discover.lyricAudioNotFound'));
      }
    } catch {
      setLyricStatusNotice(t('discover.lyricAudioNotFound'));
    } finally {
      setResolvingLyricId(null);
    }
  };

  const renderHighlightedSnippet = (snippet: string, phrase: string) => {
    if (!snippet) return null;
    const tokens = phrase
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 2)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (tokens.length === 0) return snippet;
    const regex = new RegExp(`(${tokens.join('|')})`, 'gi');
    const parts = snippet.split(regex);
    return parts.map((part, idx) =>
      idx % 2 === 1 ? (
        <mark
          key={idx}
          className="bg-[var(--accent)]/25 text-[var(--accent)] font-semibold px-0.5 rounded"
        >
          {part}
        </mark>
      ) : (
        <React.Fragment key={idx}>{part}</React.Fragment>
      )
    );
  };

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
      if (debouncedQuery !== clean) {
        setDebouncedQuery(clean);
      }
      return;
    }

    // Auto-activate unified Search/All tab when submitting a query or pasting any music link
    if (activeTab !== 'all') {
      setActiveTab('all');
    }

    const providerParam = 'all';
    const nextKey = `${clean.toLowerCase()}::${providerParam}::${streamNodeUrl}`;

    // Never abort an identical in-flight search (mobile keyboard submit often races right after debounce)
    if (!forceRefresh && activeRequestKeyRef.current === nextKey) {
      return;
    }

    if (debouncedQuery === clean) {
      if (!forceRefresh && streamNodeStatus !== 'offline') {
        const cached = getCachedClientSearch(clean, providerParam);
        if (cached) {
          setOnlineResults(cached.tracks);
          setSearchArtists(cached.artists);
          setSearchPlaylists(cached.playlists);
          setHasSearched(true);
          setIsLoading(false);
          return;
        }
      }
      setSearchSubmitNonce((prev) => prev + 1);
      return;
    }

    setDebouncedQuery(clean);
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
      // Search effect below still makes a direct attempt to the node
    } finally {
      setIsRetryingNode(false);
      forceBypassCacheRef.current = true;
      if (debouncedQuery.length > 0) {
        setSearchSubmitNonce((prev) => prev + 1);
      } else {
        setRefreshTrigger((prev) => prev + 1);
      }
    }
  };

  const fetchNodeJsonWithTimeout = async (
    url: string,
    init: RequestInit,
    timeoutMs = 7000
  ): Promise<Response> => {
    const extSignal = init.signal;
    const timeoutController = new AbortController();
    const onExtAbort = () => timeoutController.abort(extSignal?.reason);
    if (extSignal) {
      if (extSignal.aborted) {
        timeoutController.abort(extSignal.reason);
      } else {
        extSignal.addEventListener('abort', onExtAbort, { once: true });
      }
    }
    const timer = setTimeout(() => {
      timeoutController.abort(new DOMException('Request timed out', 'TimeoutError'));
    }, timeoutMs);
    try {
      return await fetch(url, { ...init, signal: timeoutController.signal });
    } finally {
      clearTimeout(timer);
      if (extSignal) extSignal.removeEventListener('abort', onExtAbort);
    }
  };

  const handleLaunchMyWave = async () => {
    if (isLaunchingWave) return;
    setAutoRadio(true);

    const currentStore = useMonolithStore.getState();
    // If FOR YOU tracks are already loaded, play immediately without refetching
    if (currentStore.forYouTracks.length > 0) {
      await playTrack(currentStore.forYouTracks[0], 0, currentStore.forYouTracks);
      return;
    }

    if (forYouInFlightRef.current) return;
    forYouInFlightRef.current = true;
    setIsLaunchingWave(true);
    try {
      const payload = buildForYouPayloadFromStore();
      if (!isLocalOrigin() && streamNodeStatus === 'checking') {
        await awaitStreamNodeResolution(4500);
      }

      if (hasReachableStreamNodeCandidate()) {
        try {
          const res = await fetchNodeJsonWithTimeout(
            resolveApiUrl('/api/music/for-you'),
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...payload,
                limit: 20,
                refresh: false,
              }),
            },
            7000
          );

          if (res.ok) {
            markStreamNodeOnline();
            const data = await res.json();
            if (Array.isArray(data?.tracks) && data.tracks.length > 0) {
              const tracks = data.tracks as TrackItem[];
              const basedOn = Array.isArray(data.basedOn) ? data.basedOn : [];
              const coldStart = Boolean(data.coldStart);
              const fetchedAt = Date.now();
              forYouHasLoadedRef.current = true;
              forYouFetchedAtRef.current = fetchedAt;
              setAudiusFallbackActive(false);
              setForYouFeed({ tracks, basedOn, coldStart });
              saveForYouCache(authUser?.uid, { tracks, basedOn, coldStart, fetchedAt });
              await playTrack(tracks[0], 0, tracks);
              return;
            }
          }
        } catch {
          // Fall through to Audius direct wave
        }
      }

      const { seeds, excludeIds } = getTopSeeds();
      const directWave = await fetchAudiusForYouDirect(seeds, excludeIds);
      if (directWave.length > 0) {
        forYouHasLoadedRef.current = true;
        setAudiusFallbackActive(true);
        setForYouFeed({ tracks: directWave, basedOn: [], coldStart: true });
        await playTrack(directWave[0], 0, directWave);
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

  useEffect(() => {
    return () => {
      mixSeqRef.current += 1;
      if (mixAbortRef.current) {
        mixAbortRef.current.abort();
        mixAbortRef.current = null;
      }
    };
  }, []);

  const handleSelectMixMode = async (
    mode: 'wave' | 'discover' | 'repeat' | 'night' | 'energy'
  ) => {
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

    // 1. On Repeat: instant client-side mix from recentPlays + favorites (zero network requests)
    if (mode === 'repeat') {
      setIsMixLoading(false);
      const s = useMonolithStore.getState();
      const lookup = new Map<string, TrackItem>();
      for (const tr of [...s.library, ...s.history, ...s.playlists.flatMap((p) => p.tracks), ...s.forYouTracks]) {
        if (!lookup.has(tr.id)) lookup.set(tr.id, tr);
      }
      const profile = loadTasteProfile();
      const picked: TrackItem[] = [];
      const seen = new Set<string>();

      const sortedRecent = [...profile.recentPlays].sort(
        (a, b) =>
          (b.playCount || 1) + (b.completedCount || 0) * 2 -
          ((a.playCount || 1) + (a.completedCount || 0) * 2)
      );
      for (const rp of sortedRecent) {
        const candidateId = `yt-${rp.videoId}`;
        const found = lookup.get(candidateId) || lookup.get(rp.videoId);
        if (found && !seen.has(found.id)) {
          seen.add(found.id);
          picked.push(found);
        } else if (!seen.has(candidateId)) {
          seen.add(candidateId);
          picked.push({
            id: candidateId,
            title: rp.title || 'YouTube Track',
            artist: rp.artist || 'YouTube Artist',
            album: 'On Repeat',
            genre: 'Electronic',
            bpm: 0,
            duration: 0,
            mood: { x: 0.5, y: 0.5 },
            tags: ['energetic'],
            coverSeed: rp.videoId.length * 19,
            coverUrl: `https://i.ytimg.com/vi/${rp.videoId}/hqdefault.jpg`,
            streamUrl: `/api/music/stream?provider=youtube&id=${rp.videoId}`,
            source: 'youtube',
          });
        }
        if (picked.length >= 20) break;
      }

      if (picked.length < 20) {
        for (const [id, liked] of Object.entries(s.likedIds)) {
          if (!liked || seen.has(id)) continue;
          const found = lookup.get(id);
          if (found) {
            seen.add(id);
            picked.push(found);
          }
          if (picked.length >= 20) break;
        }
      }

      setMixTracks(picked);
      return;
    }

    // 2. Server-backed mixes (discover / night / energy) — triggered ONLY on explicit click
    const controller = new AbortController();
    mixAbortRef.current = controller;
    setIsMixLoading(true);
    try {
      const s = useMonolithStore.getState();
      const payload = buildForYouPayloadFromStore();
      const libraryIds = Array.from(
        new Set([
          ...s.library.map((t) => t.id),
          ...s.history.map((t) => t.id),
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
        const data = await res.json();
        if (seq !== mixSeqRef.current || controller.signal.aborted) return;
        if (Array.isArray(data?.tracks)) {
          setMixTracks(data.tracks as TrackItem[]);
        }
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
      if (mixAbortRef.current === controller) {
        mixAbortRef.current = null;
      }
      if (seq === mixSeqRef.current) {
        setIsMixLoading(false);
      }
    }
  };

  const handlePlaylistAction = async (pl: SearchPlaylistItem, saveOnly = false) => {
    if (loadingPlaylistId === pl.id) return;
    setLoadingPlaylistId(pl.id);
    try {
      const res = await fetch(
        resolveApiUrl(`/api/music/playlist?list=${encodeURIComponent(pl.id)}`)
      );
      if (!res.ok) return;
      const data = await res.json();
      const tracks = Array.isArray(data?.tracks) ? (data.tracks as TrackItem[]) : [];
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

  // Main track + entity loader (with AbortController cancellation, stream-node resolution, and 0ms LRU client cache)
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

    const isAbort = (err: unknown) =>
      controller.signal.aborted ||
      (err instanceof DOMException && err.name === 'AbortError');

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
        if (!hasCachedForYou) {
          setIsLoading(true);
        }
        if (debouncedQuery.length > 0) {
          setHasSearched(true);
        }
        await awaitStreamNodeResolution(4500);
        if (isCancelled || controller.signal.aborted) return;
      }

      const canTryNode = hasReachableStreamNodeCandidate();

      // Active search query takes priority across providers.
      // NEVER skip /api/music/search just because cached streamNodeStatus blinked 'offline'.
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
          if (canTryNode) {
            const data = await searchMusicWithCache({
              query: debouncedQuery,
              provider: providerParam,
              filter: 'all',
              signal: controller.signal,
              bypassCache,
              timeoutMs: 7000,
            });
            if (!isCancelled && !controller.signal.aborted) {
              setOnlineResults(data.tracks);
              setSearchArtists(data.artists);
              setSearchPlaylists(data.playlists);
              setAudiusFallbackActive(false);
              setLoadError(false);
            }
            return;
          }
          throw new Error('Stream node URL unavailable');
        } catch (err) {
          if (isAbort(err)) return;
          console.warn('YouTube node search failed, falling back to Audius direct:', err);
          try {
            const direct = await searchAudiusDirect(debouncedQuery, 20);
            if (!isCancelled && !controller.signal.aborted) {
              setOnlineResults(direct);
              setSearchArtists([]);
              setSearchPlaylists([]);
              setLoadError(false);
              setAudiusFallbackActive(true);
            }
          } catch (fallbackErr) {
            if (isAbort(fallbackErr)) return;
            if (!isCancelled && !controller.signal.aborted) {
              setOnlineResults([]);
              setSearchArtists([]);
              setSearchPlaylists([]);
              setAudiusFallbackActive(false);
              setLoadError(true);
            }
          }
        } finally {
          if (activeRequestKeyRef.current === reqKey) {
            activeRequestKeyRef.current = null;
          }
          if (!isCancelled && !controller.signal.aborted) setIsLoading(false);
        }
        return;
      }

      // Clear entity strips when search query clears
      setSearchArtists([]);
      setSearchPlaylists([]);

      // FOR YOU: 0ms paint from localStorage cache (< 30m & not stale => zero network request;
      // stale/expired => keep existing tracks visible and silently refresh in background)
      if (activeTab === 'foryou') {
        const isManualRefresh = refreshTrigger !== lastManualRefreshRef.current;
        if (isManualRefresh) {
          lastManualRefreshRef.current = refreshTrigger;
        }

        let currentStore = useMonolithStore.getState();

        // Instant 0ms hydrate from localStorage if store is still empty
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
        const isWithinCacheTtl = cachedAgeMs < FOR_YOU_CACHE_TTL_MS;

        if (
          !isManualRefresh &&
          !bypassCache &&
          hasExistingTracks &&
          isWithinCacheTtl &&
          !currentStore.forYouStale
        ) {
          forYouHasLoadedRef.current = true;
          setLoadError(false);
          setIsLoading(false);
          setIsForYouRefreshing(false);
          setHasSearched(false);
          return;
        }

        if (forYouInFlightRef.current && !isManualRefresh && !bypassCache) {
          return;
        }

        const payload = buildForYouPayloadFromStore();
        forYouControllerRef.current = controller;
        forYouInFlightRef.current = true;
        setLoadError(false);
        // Never hide existing tracks behind a blank skeleton — use subtle background refresh indicator instead
        if (hasExistingTracks) {
          setIsLoading(false);
          setIsForYouRefreshing(true);
        } else {
          setIsLoading(true);
          setIsForYouRefreshing(false);
        }
        setHasSearched(false);
        try {
          if (canTryNode) {
            const res = await fetchNodeJsonWithTimeout(
              resolveApiUrl('/api/music/for-you'),
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({
                  ...payload,
                  limit: 20,
                  refresh: isManualRefresh || bypassCache,
                }),
              },
              7000
            );
            if (!res.ok) {
              throw new Error(`For You request failed (${res.status})`);
            }
            markStreamNodeOnline();
            const data = await res.json();
            if (!isCancelled && !controller.signal.aborted && Array.isArray(data?.tracks)) {
              const tracks = data.tracks as TrackItem[];
              const basedOn = Array.isArray(data.basedOn) ? data.basedOn : [];
              const coldStart = Boolean(data.coldStart);
              const fetchedAt = Date.now();
              forYouHasLoadedRef.current = true;
              forYouFetchedAtRef.current = fetchedAt;
              setAudiusFallbackActive(false);
              setLoadError(false);
              setForYouFeed({ tracks, basedOn, coldStart });
              saveForYouCache(authUser?.uid, { tracks, basedOn, coldStart, fetchedAt });
            }
            return;
          }
          throw new Error('Stream node URL unavailable');
        } catch (err) {
          if (isAbort(err)) return;
          console.warn('Personalized mix error, falling back to Audius Direct:', err);
          if (!hasExistingTracks) {
            try {
              const { seeds, excludeIds } = getTopSeeds();
              const directWave = await fetchAudiusForYouDirect(seeds, excludeIds);
              if (!isCancelled && !controller.signal.aborted) {
                if (directWave.length > 0) {
                  const fetchedAt = Date.now();
                  forYouHasLoadedRef.current = true;
                  forYouFetchedAtRef.current = fetchedAt;
                  setAudiusFallbackActive(true);
                  setLoadError(false);
                  setForYouFeed({
                    tracks: directWave,
                    basedOn: [],
                    coldStart: true,
                  });
                  saveForYouCache(authUser?.uid, {
                    tracks: directWave,
                    basedOn: [],
                    coldStart: true,
                    fetchedAt,
                  });
                } else {
                  setLoadError(true);
                }
              }
            } catch {
              if (!isCancelled && !controller.signal.aborted) {
                setLoadError(true);
              }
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

      // Browse feeds: trending / all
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
          if (canTryNode) {
            const data = await searchMusicWithCache({
              query: '',
              provider: activeTab,
              signal: controller.signal,
              bypassCache,
              timeoutMs: 7000,
            });
            if (!isCancelled && !controller.signal.aborted) {
              setOnlineResults(data.tracks);
              setAudiusFallbackActive(false);
              setLoadError(false);
              if (activeTab === 'trending') setHasSearched(false);
            }
            return;
          }
          throw new Error('Stream node URL unavailable');
        } catch (err) {
          if (isAbort(err)) return;
          console.warn(`Failed to load ${activeTab} tracks from node, trying Audius fallback:`, err);
          try {
            const direct = await searchAudiusDirect(undefined, 20);
            if (!isCancelled && !controller.signal.aborted) {
              setOnlineResults(direct);
              setLoadError(direct.length === 0);
              setAudiusFallbackActive(direct.length > 0);
              if (activeTab === 'trending') setHasSearched(false);
            }
          } catch {
            if (!isCancelled && !controller.signal.aborted) {
              setOnlineResults([]);
              setAudiusFallbackActive(false);
              setLoadError(true);
            }
          }
        } finally {
          if (!isCancelled && !controller.signal.aborted) setIsLoading(false);
        }
      }
    }

    loadTracks();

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
  }, [activeTab, debouncedQuery, refreshTrigger, streamNodeStatus, streamNodeUrl, searchSubmitNonce, authUser?.uid, lyricSearchMode, setForYouFeed]);

  const tabs: {
    id: ProviderTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'foryou', label: t('discover.tabForYou'), icon: Sparkles },
    { id: 'trending', label: t('discover.tabTrending'), icon: Flame },
    { id: 'all', label: t('discover.tabSearchAll'), icon: Radio },
    { id: 'vault', label: t('discover.tabVault'), icon: HardDrive },
  ];

  const activeTabLabel =
    tabs.find((tab) => tab.id === activeTab)?.label || activeTab.toUpperCase();

  const forYouStatusLabel =
    !forYouColdStart && forYouBasedOn.length > 0
      ? t('discover.personalMixBasedOn', { artists: forYouBasedOn.slice(0, 3).join(', ') })
      : t('discover.discoveryMixHint');

  // Determine what tracks to display (memoized to keep TrackTable React.memo intact)
  const displayedTracks = useMemo<TrackItem[]>(() => {
    if (activeTab === 'vault') {
      if (debouncedQuery) {
        const q = debouncedQuery.toLowerCase();
        return library.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.artist.toLowerCase().includes(q) ||
            t.genre.toLowerCase().includes(q)
        );
      }
      return library;
    }
    if (activeTab === 'foryou' && !debouncedQuery) {
      return activeMixMode === 'wave' ? forYouTracks : mixTracks ?? EMPTY_DISCOVER_TRACKS;
    }
    return onlineResults;
  }, [activeTab, debouncedQuery, library, activeMixMode, forYouTracks, mixTracks, onlineResults]);

  let tableTitle = t('discover.titlePersonalizedWave');

  if (activeTab === 'vault') {
    tableTitle = t('discover.titleVault');
  } else if (activeTab === 'foryou' && !debouncedQuery) {
    tableTitle =
      activeMixMode === 'discover'
        ? t('discover.mixDiscoveryTitle')
        : activeMixMode === 'repeat'
        ? t('discover.mixRepeatTitle')
        : activeMixMode === 'night'
        ? t('discover.mixNightTitle')
        : activeMixMode === 'energy'
        ? t('discover.mixEnergyTitle')
        : t('discover.titlePersonalMixGraph');
  } else {
    if (debouncedQuery) {
      tableTitle = t('discover.titleSearchResults', {
        query: debouncedQuery,
        tab: activeTabLabel,
      });
    } else if (activeTab === 'foryou') {
      tableTitle = t('discover.titlePersonalizedWave');
    } else if (activeTab === 'trending') {
      tableTitle = t('discover.titleTrending');
    } else if (activeTab === 'all') {
      tableTitle = t('discover.titleAll');
    }
  }

  useEffect(() => {
    if (activeTab !== 'vault' && useMonolithStore.getState().discoverFeedTracks !== displayedTracks) {
      setDiscoverFeedTracks(displayedTracks);
    }
  }, [activeTab, displayedTracks, setDiscoverFeedTracks]);

  const filterChips: {
    id: SearchResultFilter;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'all', label: t('discover.filterAll'), icon: Sparkles },
    { id: 'tracks', label: t('discover.filterTracks'), icon: Music },
    { id: 'artists', label: t('discover.filterArtists'), icon: Users },
    { id: 'playlists', label: t('discover.filterPlaylists'), icon: ListMusic },
  ];

  const isTyping = searchQuery.trim().length > 0;
  const dropdownItems = isTyping ? suggestions : recentSearches;
  const showDropdown =
    isDropdownOpen && activeTab !== 'vault' && !lyricSearchMode && dropdownItems.length > 0;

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
      setActiveDropdownIdx((prev) =>
        prev <= 0 ? dropdownItems.length - 1 : prev - 1
      );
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

  const isOnlineLoading =
    !lyricSearchMode && (isLoading || (activeTab === 'foryou' && isMixLoading)) && activeTab !== 'vault';
  const showForYouShelves = !lyricSearchMode && activeTab === 'foryou' && !debouncedQuery;

  // Stable memoized local FOR YOU shelves (zero extra server requests, zero player-tick re-renders)
  const shelfInputSnapshot = useMemo(() => {
    if (!showForYouShelves) return null;
    return {
      profile: loadTasteProfile(),
      likedIds,
      library: library as unknown as ShelfTrackItem[],
      history: history as unknown as ShelfTrackItem[],
      playlists: playlists as unknown as Array<{ tracks?: ShelfTrackItem[] }>,
    };
    // Keyed strictly on stable revisions & lengths to prevent unnecessary recomputations
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showForYouShelves, tasteRevision, likedIds, library.length, history.length, playlists.length, authUser?.uid]);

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
        ? getBecauseYouListenedShelf(shelfInputSnapshot, forYouTracks as unknown as ShelfTrackItem[])
        : [],
    [shelfInputSnapshot, forYouTracks]
  );

  const handlePlayShelfTrack = (rawTrack: ShelfTrackItem) => {
    const asTrack = rawTrack as unknown as TrackItem;
    void startRadioForTrack(asTrack);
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
  const showEntityFilters = !lyricSearchMode && activeTab !== 'vault' && debouncedQuery.length > 0;
  const showArtistsSection =
    !isOnlineLoading &&
    showEntityFilters &&
    (resultFilter === 'artists' || (resultFilter === 'all' && searchArtists.length > 0));
  const showPlaylistsSection =
    !lyricSearchMode &&
    !isOnlineLoading &&
    showEntityFilters &&
    (resultFilter === 'playlists' || (resultFilter === 'all' && searchPlaylists.length > 0));
  const showTracksSection =
    !lyricSearchMode &&
    !isOnlineLoading &&
    (!showEntityFilters || resultFilter === 'all' || resultFilter === 'tracks');

  const firstForYouShelfKind: 'listenAgain' | 'quickPicks' | 'forgotten' | 'because' | 'table' =
    showForYouShelves
      ? listenAgainShelf
        ? 'listenAgain'
        : quickPicksTracks.length >= 4
        ? 'quickPicks'
        : forgottenShelf
        ? 'forgotten'
        : becauseShelves.length > 0
        ? 'because'
        : 'table'
      : 'table';

  const statusLineContent = lyricSearchMode ? (
    isLyricLoading ? (
      <span className="flex items-center gap-1.5 text-white/85">
        <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0" />
        <span className="truncate">{t('discover.byLyricsSearching')}</span>
      </span>
    ) : (
      <span className="truncate">
        <strong className="text-white/90">{t('discover.byLyricsHeading')}</strong>
        {lyricResults.length > 0 ? ` // ${formatTracksCount(lyricResults.length)}` : ''}
      </span>
    )
  ) : isLoading ? (
    <span className="flex items-center gap-1.5 text-white/85">
      <Loader2 className="w-3.5 h-3.5 animate-spin text-white shrink-0" />
      <span>{t('discover.computingStreams')}</span>
    </span>
  ) : activeTab === 'vault' ? (
    <span>
      {t('discover.vaultStoragePrefix')}:{' '}
      <strong className="text-white/90">{t('discover.localArchive')}</strong> {'// '}
      {formatTracksCount(displayedTracks.length)}
    </span>
  ) : activeTab === 'foryou' && !debouncedQuery ? (
    <span className="flex items-center gap-1.5 truncate">
      <strong className="text-white/90">{t('discover.tabForYou')}</strong> {'// '}
      {formatTracksCount(displayedTracks.length)}
      {isForYouRefreshing && (
        <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0 ml-1" />
      )}
    </span>
  ) : displayedTracks.length > 0 || searchArtists.length > 0 || searchPlaylists.length > 0 ? (
    <span>
      {t('discover.streamNodePrefix')}:{' '}
      <strong className="text-white/90">{activeTabLabel}</strong> {'// '}
      {formatTracksCount(displayedTracks.length)}
      {searchArtists.length > 0
        ? ` • ${searchArtists.length} ${t('common.artists').toLowerCase()}`
        : ''}
      {searchPlaylists.length > 0
        ? ` • ${searchPlaylists.length} ${t('common.playlists').toLowerCase()}`
        : ''}
    </span>
  ) : (
    <span className="text-white/70">
      {t('discover.streamNodePrefix')}:{' '}
      <strong className="text-white/90">{activeTabLabel}</strong> {'// '}
      {hasSearched && debouncedQuery
        ? t('discover.noResultsFor', { query: debouncedQuery })
        : activeTab === 'all' && streamNodeStatus === 'offline'
        ? t('discover.nodeOfflineHint')
        : t('discover.calibratingWave')}
    </span>
  );

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Unified Compact Top Block (Desktop Greeting + Single My Wave CTA + Search + Tabs) */}
      <div
        data-discover-top-block="true"
        className="p-3 sm:p-3.5 md:p-4 rounded-[var(--radius-lg)] bg-[var(--bg-surface)]/92 border border-[var(--border-subtle)] hover:border-[var(--border-active)] transition-colors duration-200 shadow-xl space-y-2.5 relative z-20"
      >
        {/* Desktop Unified Greeting & Primary Wave CTA Row (hidden on mobile where HeroSection is above) */}
        <div
          data-desktop-greeting-bar="true"
          className="hidden md:flex items-center justify-between gap-3 pb-2 border-b border-white/[0.07]"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[var(--accent)]/15 border border-[var(--accent)]/35 flex items-center justify-center text-[var(--accent)] shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display font-extrabold text-lg text-white tracking-tight leading-tight truncate">
                {t(greetingKey)}
              </h2>
              <p className="text-xs font-mono text-white/70 truncate">
                {!isOnline
                  ? t('header.offlineMode')
                  : activeTab === 'foryou' && !searchQuery
                  ? forYouStatusLabel
                  : t('discover.heroTag')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeMixMode !== 'wave' && activeTab === 'foryou' && !searchQuery && (
              <button
                type="button"
                onClick={() => handleSelectMixMode('wave')}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] text-xs font-mono bg-white/[0.06] hover:bg-white/[0.12] text-white/85 hover:text-white border border-[var(--border-subtle)] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span>{t('discover.backToMyWave')}</span>
              </button>
            )}

            <button
              type="button"
              data-desktop-my-wave-cta="true"
              onClick={() => {
                if (activeMixMode !== 'wave' && mixTracks && mixTracks.length > 0) {
                  setAutoRadio(true);
                  void playTrack(mixTracks[0], 0, mixTracks);
                } else {
                  void handleLaunchMyWave();
                }
              }}
              disabled={isLaunchingWave || isMixLoading}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-[var(--radius-md)] text-xs font-mono font-bold bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)] hover:opacity-90 active:scale-[0.98] transition-all whitespace-nowrap shrink-0 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-black"
              title={t('discover.playMyWaveTooltip')}
            >
              {isLaunchingWave ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
              <span>{t('discover.playMyWave')}</span>
            </button>

            <button
              type="button"
              onClick={() => setTasteMigrationOpen(true)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] text-xs font-mono bg-[var(--accent)]/14 hover:bg-[var(--accent)]/24 text-white border border-[var(--border-active)] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span>{t('discover.transferTasteBtn')}</span>
            </button>

            {activeTab === 'foryou' && !searchQuery && !lyricSearchMode && (
              <button
                type="button"
                onClick={() => {
                  if (activeMixMode !== 'wave') {
                    void handleSelectMixMode(activeMixMode);
                  } else {
                    handleRefreshWave();
                  }
                }}
                disabled={isLoading || isForYouRefreshing || isLaunchingWave || isMixLoading}
                className="relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] text-xs font-mono bg-white/[0.05] hover:bg-white/[0.12] text-white/85 hover:text-white border border-white/[0.1] transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                title={t('discover.refreshMixTooltip')}
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${
                    isLoading || isForYouRefreshing || isMixLoading ? 'animate-spin' : ''
                  }`}
                />
                <span>{t('discover.refreshMix')}</span>
                {forYouStale && !isLoading && !isForYouRefreshing && activeMixMode === 'wave' && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shadow-[0_0_6px_var(--accent)] shrink-0"
                    aria-hidden="true"
                  />
                )}
              </button>
            )}
          </div>
        </div>

        {/* Search Input + Compact By Lyrics Toggle on same horizontal row */}
        <div className="flex flex-row items-center gap-2 sm:gap-2.5 w-full">
          {/* Search Input + Dropdown */}
          <div ref={searchBoxRef} className="relative flex-1 min-w-0 sm:min-w-[260px]">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const liveValue = inputRef.current?.value ?? searchQuery;
                if (showDropdown && activeDropdownIdx >= 0 && dropdownItems[activeDropdownIdx]) {
                  executeImmediateSearch(dropdownItems[activeDropdownIdx]);
                } else if (liveValue.trim()) {
                  executeImmediateSearch(liveValue);
                }
              }}
              className="relative"
            >
              <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-white/65 z-10" />
              <input
                ref={inputRef}
                type="search"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={searchQuery}
                onFocus={() => setIsDropdownOpen(true)}
                onCompositionStart={() => {
                  isComposingRef.current = true;
                }}
                onCompositionEnd={(e) => {
                  isComposingRef.current = false;
                  const val = e.currentTarget.value;
                  setSearchQuery(val);
                  if (!val.trim()) {
                    setDebouncedQuery('');
                    setHasSearched(false);
                  }
                  if (
                    !lyricSearchMode &&
                    val.trim().length > 0 &&
                    (activeTab === 'foryou' || activeTab === 'trending')
                  ) {
                    setActiveTab('all');
                  }
                  setIsDropdownOpen(true);
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchQuery(val);
                  if (!val.trim()) {
                    setDebouncedQuery('');
                    setHasSearched(false);
                  }
                  if (
                    !lyricSearchMode &&
                    val.trim().length > 0 &&
                    (activeTab === 'foryou' || activeTab === 'trending')
                  ) {
                    setActiveTab('all');
                  }
                  setIsDropdownOpen(true);
                }}
                onKeyDown={handleInputKeyDown}
                placeholder={
                  lyricSearchMode
                    ? t('discover.lyricSearchPlaceholder')
                    : t('discover.searchPlaceholder')
                }
                className={`w-full pl-10 ${
                  searchQuery ? 'pr-[104px]' : 'pr-12'
                } py-2 rounded-[var(--radius-md)] bg-black/60 border border-[var(--border-subtle)] text-sm text-white placeholder-white/65 focus:outline-none focus:border-[var(--border-active)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] transition-colors font-mono [&::-webkit-search-cancel-button]:hidden`}
              />
              <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                {searchQuery && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        isComposingRef.current = false;
                        if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
                        if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
                        searchAbortRef.current?.abort();
                        suggestAbortRef.current?.abort();
                        activeRequestKeyRef.current = null;
                        setSearchQuery('');
                        setDebouncedQuery('');
                        setHasSearched(false);
                        setIsLoading(false);
                        setSuggestions([]);
                        setActiveDropdownIdx(-1);
                      }}
                      className="p-1.5 rounded text-white/65 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      aria-label={t('discover.clearSearch')}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="submit"
                      className="p-1.5 rounded bg-[var(--accent)]/90 hover:bg-[var(--accent)] text-[var(--accent-foreground)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      aria-label={t('common.find')}
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setIsDropdownOpen(false);
                    setIsVoiceModalOpen(true);
                  }}
                  title={t('discover.voiceSearchTooltip')}
                  aria-label={t('discover.voiceSearchBtn')}
                  className="inline-flex items-center justify-center min-w-[40px] min-h-[40px] sm:min-w-[32px] sm:min-h-[32px] rounded-lg text-white/75 hover:text-[var(--accent)] hover:bg-white/[0.08] active:scale-95 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <Mic className="w-4 h-4" />
                </button>
              </div>
            </form>

            {/* Live Suggest / Recent Searches Dropdown */}
            {showDropdown && (
              <div className="absolute left-0 right-0 top-full mt-1.5 rounded-[var(--radius-md)] bg-[#0d0e15]/[0.98] border border-[var(--border-active)] shadow-2xl overflow-hidden z-40">
                <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border-subtle)] bg-black/30">
                  <span className="text-xs font-mono uppercase tracking-wider text-white/70 flex items-center gap-1.5">
                    {isTyping ? (
                      <>
                        <Search className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('discover.liveSuggestions')}</span>
                      </>
                    ) : (
                      <>
                        <Clock className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('discover.recentSearches')}</span>
                      </>
                    )}
                  </span>

                  {!isTyping && recentSearches.length > 0 && (
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        clearRecentSearchesInStorage();
                        setRecentSearches([]);
                        setIsDropdownOpen(false);
                      }}
                      className="text-xs font-mono text-white/70 hover:text-white transition-colors rounded px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      {t('common.clear')}
                    </button>
                  )}
                </div>

                <div className="max-h-72 overflow-y-auto divide-y divide-white/[0.04]">
                  {dropdownItems.map((item, idx) => {
                    const isHighlighted = idx === activeDropdownIdx;
                    return (
                      <div
                        key={`${item}-${idx}`}
                        onMouseEnter={() => setActiveDropdownIdx(idx)}
                        className={`flex items-center justify-between gap-2 px-2 text-xs font-mono transition-colors ${
                          isHighlighted
                            ? 'bg-[var(--accent)]/20 text-white'
                            : 'text-white/85 hover:bg-white/[0.06] hover:text-white'
                        }`}
                      >
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => executeImmediateSearch(item)}
                          className="flex-1 flex items-center gap-2.5 min-w-0 px-1 py-2.5 text-left rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          {isTyping ? (
                            <Search className="w-3.5 h-3.5 text-white/65 shrink-0" />
                          ) : (
                            <Clock className="w-3.5 h-3.5 text-white/65 shrink-0" />
                          )}
                          <span className="truncate">{item}</span>
                        </button>

                        {!isTyping && (
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setRecentSearches(removeRecentSearchFromStorage(item));
                            }}
                            className="p-1.5 rounded text-white/65 hover:text-white transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                            aria-label={t('common.delete')}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Compact Search-By-Lyrics Mode Toggle */}
          <button
            type="button"
            onClick={() => {
              setLyricSearchMode((prev) => {
                const next = !prev;
                if (next) {
                  if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
                  if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
                  searchAbortRef.current?.abort();
                  suggestAbortRef.current?.abort();
                  activeRequestKeyRef.current = null;
                  setIsLoading(false);
                  setSuggestions([]);
                }
                return next;
              });
              setIsDropdownOpen(false);
              setLyricStatusNotice(null);
            }}
            title={t('discover.byLyricsTooltip')}
            aria-label={t('discover.byLyricsBtn')}
            className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 sm:h-auto sm:w-auto sm:px-3 sm:py-2 rounded-[var(--radius-md)] border text-xs font-mono font-semibold whitespace-nowrap shrink-0 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
              lyricSearchMode
                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] shadow-[var(--glow-shadow)]'
                : 'bg-white/[0.04] text-white/80 border-[var(--border-subtle)] hover:text-white hover:border-[var(--border-active)]'
            }`}
          >
            <Quote className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">{t('discover.byLyricsBtn')}</span>
          </button>
        </div>

        {/* Source Provider Tabs + Inline Desktop Status Summary */}
        <div className="flex items-center justify-between gap-3 w-full">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:pb-0 md:flex-wrap scrollbar-none min-w-0">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-mono tracking-wider uppercase transition-colors duration-150 whitespace-nowrap shrink-0 border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                    isActive
                      ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold border-[var(--accent)] shadow-[var(--glow-shadow)]'
                      : 'bg-white/[0.03] text-white/75 border-[var(--border-subtle)] hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="hidden lg:flex items-center gap-2 text-xs font-mono text-white/70 shrink-0 max-w-[340px] truncate">
            {statusLineContent}
          </div>
        </div>

        {/* Result Type Filter Chips when Searching Online */}
        {showEntityFilters && (
          <div className="flex items-center gap-1.5 flex-wrap pt-1">
            <span className="text-xs font-mono uppercase tracking-wider text-white/70 mr-1">
              {t('discover.filterLabel')}
            </span>
            {filterChips.map((chip) => {
              const Icon = chip.icon;
              const isActive = resultFilter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setResultFilter(chip.id)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-pill)] text-xs font-mono uppercase tracking-wider transition-colors duration-150 border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                    isActive
                      ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold border-[var(--accent)] shadow-[var(--glow-shadow)]'
                      : 'bg-white/[0.03] text-white/75 border-[var(--border-subtle)] hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{chip.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* 4 Compact Themed Auto-Mixes Strip (visible on FOR YOU tab; duplicate mobile CTA row removed) */}
        {!lyricSearchMode && activeTab === 'foryou' && !searchQuery && (
          <div className="pt-2 border-t border-white/[0.06] space-y-2">
            {/* Mobile-only compact return pill when a sub-mix is active */}
            {activeMixMode !== 'wave' && (
              <div className="flex md:hidden items-center justify-end">
                <button
                  type="button"
                  onClick={() => handleSelectMixMode('wave')}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] text-xs font-mono bg-white/[0.06] hover:bg-white/[0.12] text-white/85 hover:text-white border border-[var(--border-subtle)] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <span>{t('discover.backToMyWave')}</span>
                </button>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {(
                [
                  {
                    id: 'discover' as const,
                    title: t('discover.mixDiscoveryTitle'),
                    desc: t('discover.mixDiscoveryDesc'),
                    icon: Compass,
                  },
                  {
                    id: 'repeat' as const,
                    title: t('discover.mixRepeatTitle'),
                    desc: t('discover.mixRepeatDesc'),
                    icon: Repeat,
                  },
                  {
                    id: 'night' as const,
                    title: t('discover.mixNightTitle'),
                    desc: t('discover.mixNightDesc'),
                    icon: Moon,
                  },
                  {
                    id: 'energy' as const,
                    title: t('discover.mixEnergyTitle'),
                    desc: t('discover.mixEnergyDesc'),
                    icon: Zap,
                  },
                ]
              ).map((mix) => {
                const MixIcon = mix.icon;
                const isActive = activeMixMode === mix.id;
                return (
                  <button
                    key={mix.id}
                    type="button"
                    title={mix.desc}
                    onClick={() =>
                      void handleSelectMixMode(isActive ? 'wave' : mix.id)
                    }
                    className={`flex items-center gap-2 px-2.5 py-2 rounded-[var(--radius-md)] border text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                      isActive
                        ? 'bg-[var(--accent)]/18 border-[var(--accent)] shadow-[var(--glow-shadow)]'
                        : 'bg-white/[0.03] border-[var(--border-subtle)] hover:bg-white/[0.07] hover:border-[var(--border-active)]'
                    }`}
                  >
                    <div
                      className={`p-1.5 rounded-[var(--radius-sm)] shrink-0 ${
                        isActive
                          ? 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                          : 'bg-white/[0.06] text-[var(--accent)]'
                      }`}
                    >
                      <MixIcon className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-display font-bold text-white truncate">
                        {mix.title}
                      </div>
                      <div className="md:hidden text-xs font-mono text-white/70 truncate">
                        {mix.desc}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Compact Status Line (< lg only, since lg+ shows status inline beside tabs) */}
        <div className="flex lg:hidden items-center justify-between text-xs font-mono text-white/70 px-1 pt-1 border-t border-white/[0.04]">
          <div className="flex items-center gap-2 min-w-0 truncate">{statusLineContent}</div>
          <span className="hidden sm:inline-block shrink-0">{t('discover.recommendActive')}</span>
        </div>
      </div>

      {/* Lyric Phrase Search Results Section */}
      {lyricSearchMode && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2">
              <Quote className="w-4 h-4 text-[var(--accent)]" />
              <h3 className="font-display text-xs font-bold uppercase tracking-widest text-white/85">
                {t('discover.byLyricsHeading')}
              </h3>
            </div>
            {lyricStatusNotice && (
              <span className="text-xs font-mono text-amber-300">{lyricStatusNotice}</span>
            )}
          </div>

          {debouncedQuery.trim().length < 3 ? (
            <div className="p-6 rounded-[var(--radius-lg)] glass-panel border border-[var(--border-subtle)] text-center space-y-1.5">
              <Quote className="w-6 h-6 text-[var(--accent)] mx-auto opacity-80" />
              <p className="text-sm font-medium text-white/90">{t('discover.byLyricsHintTitle')}</p>
              <p className="text-xs font-mono text-white/70">{t('discover.byLyricsHintDesc')}</p>
            </div>
          ) : isLyricLoading ? (
            <div className="p-8 rounded-[var(--radius-lg)] glass-panel border border-[var(--border-subtle)] flex items-center justify-center gap-2 text-xs font-mono text-white/75">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
              <span>{t('discover.byLyricsSearching')}</span>
            </div>
          ) : lyricResults.length === 0 ? (
            <div className="p-6 rounded-[var(--radius-lg)] glass-panel border border-[var(--border-subtle)] text-center text-xs font-mono text-white/70">
              {t('discover.byLyricsEmpty', { query: debouncedQuery })}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {lyricResults.map((match) => {
                const isResolving = resolvingLyricId === match.id;
                return (
                  <button
                    key={match.id}
                    type="button"
                    onClick={() => void handlePlayLyricMatch(match)}
                    disabled={Boolean(resolvingLyricId)}
                    className="group p-3.5 rounded-[var(--radius-lg)] glass-panel border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-left transition-all flex items-start gap-3 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    <div className="w-10 h-10 rounded-[var(--radius-md)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] flex items-center justify-center shrink-0 group-hover:bg-[var(--accent)] group-hover:text-[var(--accent-foreground)] transition-colors">
                      {isResolving ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Play className="w-4 h-4 fill-current ml-0.5" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-display font-bold text-sm text-white truncate">
                          {match.title}
                        </span>
                        {match.duration > 0 && (
                          <span className="text-xs font-mono text-white/70 shrink-0 tabular-nums">
                            {formatTime(match.duration)}
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-mono text-white/70 truncate">
                        {match.artist}
                        {match.album ? ` • ${match.album}` : ''}
                      </div>
                      {match.matchedSnippet && (
                        <p className="text-xs text-white/80 leading-relaxed line-clamp-2 pt-0.5 italic">
                          «{renderHighlightedSnippet(match.matchedSnippet, debouncedQuery)}»
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Matching Artists Shelf */}
      {!lyricSearchMode && showArtistsSection && (
        <section className="space-y-2.5">
          <div className="flex items-center gap-2 px-1">
            <Users className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="font-display text-xs font-bold uppercase tracking-widest text-white/80">
              {t('discover.artistsMatching', { query: debouncedQuery })}
            </h3>
          </div>

          {searchArtists.length === 0 ? (
            <div className="p-4 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs font-mono text-white/70">
              {t('discover.noArtistsMatch', { query: debouncedQuery })}
            </div>
          ) : (
            <div
              className={
                resultFilter === 'artists'
                  ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3'
                  : 'flex items-stretch gap-3 overflow-x-auto pb-1 scrollbar-none'
              }
            >
              {searchArtists.map((artist) => (
                <button
                  key={artist.id}
                  type="button"
                  onClick={() =>
                    openArtistPage({
                      id: artist.id.startsWith('artist-ref-') ? undefined : artist.id,
                      name: artist.name,
                      source: artist.source === 'soundcloud' ? 'soundcloud' : 'auto',
                      artistUrl: artist.artistUrl,
                    })
                  }
                  className={`group p-3 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-active)] hover:bg-white/[0.05] transition-colors duration-150 flex items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                    resultFilter === 'artists' ? '' : 'shrink-0 w-60'
                  }`}
                >
                  <CoverArt
                    seed={artist.name.length * 31}
                    coverUrl={artist.avatarUrl}
                    size={48}
                    className="rounded-full shrink-0 group-hover:scale-105 transition-transform"
                    alt={artist.name}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-sm font-display font-bold text-white truncate group-hover:text-[var(--accent)] transition-colors">
                        {artist.name}
                      </span>
                      {artist.source === 'soundcloud' && (
                        <span className="font-mono text-xs px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-white/[0.05] text-white/75 shrink-0">
                          SC
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-mono text-white/70 truncate mt-0.5">
                      {artist.subscribers || t('discover.artistPage')}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Matching Playlists Shelf */}
      {showPlaylistsSection && (
        <section className="space-y-2.5">
          <div className="flex items-center gap-2 px-1">
            <ListMusic className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="font-display text-xs font-bold uppercase tracking-widest text-white/80">
              {t('discover.playlistsMatching', { query: debouncedQuery })}
            </h3>
          </div>

          {searchPlaylists.length === 0 ? (
            <div className="p-4 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs font-mono text-white/70">
              {t('discover.noPlaylistsMatch', { query: debouncedQuery })}
            </div>
          ) : (
            <div
              className={
                resultFilter === 'playlists'
                  ? 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3'
                  : 'flex items-stretch gap-3 overflow-x-auto pb-1 scrollbar-none'
              }
            >
              {searchPlaylists.map((pl) => {
                const isPlLoading = loadingPlaylistId === pl.id;
                const isSaved = Boolean(savedPlaylistIds[pl.id]);
                return (
                  <div
                    key={pl.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (pl.source === 'soundcloud' || pl.id.startsWith('sc-pl-')) {
                        openAlbumPage(pl.id);
                      } else {
                        void handlePlaylistAction(pl, false);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (pl.source === 'soundcloud' || pl.id.startsWith('sc-pl-')) {
                          openAlbumPage(pl.id);
                        } else {
                          void handlePlaylistAction(pl, false);
                        }
                      }
                    }}
                    className={`group p-3 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-active)] hover:bg-white/[0.05] transition-colors duration-150 flex items-center gap-3 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                      resultFilter === 'playlists' ? '' : 'shrink-0 w-72'
                    }`}
                  >
                    <CoverArt
                      seed={pl.title.length * 17}
                      coverUrl={pl.coverUrl}
                      size={50}
                      className="rounded-[var(--radius-sm)] shrink-0"
                      alt={pl.title}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-sm font-display font-bold text-white truncate group-hover:text-[var(--accent)] transition-colors">
                          {pl.title}
                        </span>
                        {pl.source === 'soundcloud' && (
                          <span className="font-mono text-xs px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-white/[0.05] text-white/75 shrink-0">
                            SC
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-mono text-white/70 truncate mt-0.5">
                        {[pl.author, pl.itemCount].filter(Boolean).join(' • ') || t('common.playlist')}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => handlePlaylistAction(pl, true)}
                        disabled={isPlLoading}
                        className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.12] text-white/75 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        title={t('discover.importPlaylistToVault')}
                      >
                        {isSaved ? (
                          <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                        ) : (
                          <FolderPlus className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => handlePlaylistAction(pl, false)}
                        disabled={isPlLoading}
                        className="w-8 h-8 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        title={t('discover.playPlaylist')}
                      >
                        {isPlLoading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Fast Monochrome Skeleton Loader while fetching uncached results */}
      {isOnlineLoading && (
        <div className="space-y-4 animate-pulse" aria-busy="true" aria-label={t('discover.computingStreams')}>
          {showEntityFilters && resultFilter !== 'tracks' && (
            <div className="flex items-stretch gap-3 overflow-hidden">
              {[0, 1, 2].map((idx) => (
                <div
                  key={`entity-skel-${idx}`}
                  className="shrink-0 w-60 p-3 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center gap-3"
                >
                  <div className="w-12 h-12 rounded-full bg-white/[0.07] shrink-0" />
                  <div className="flex-1 space-y-2 min-w-0">
                    <div className="h-3 w-3/4 rounded bg-white/[0.08]" />
                    <div className="h-2.5 w-1/2 rounded bg-white/[0.05]" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {(!showEntityFilters || resultFilter === 'all' || resultFilter === 'tracks') && (
            <div className="rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-4 space-y-3">
              <div className="h-3.5 w-44 rounded bg-white/[0.08]" />
              <div className="space-y-2 pt-1">
                {[0, 1, 2, 3, 4, 5, 6].map((row) => (
                  <div
                    key={`track-skel-${row}`}
                    className="flex items-center gap-3 py-2 px-2 rounded-[var(--radius-sm)] bg-white/[0.02]"
                  >
                    <div className="w-10 h-10 rounded-[var(--radius-sm)] bg-white/[0.07] shrink-0" />
                    <div className="flex-1 space-y-2 min-w-0">
                      <div className="h-3 w-2/5 max-w-[220px] rounded bg-white/[0.08]" />
                      <div className="h-2.5 w-1/4 max-w-[140px] rounded bg-white/[0.05]" />
                    </div>
                    <div className="h-2.5 w-10 rounded bg-white/[0.05] shrink-0" />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Honest Neo-Noir Banner when YouTube Stream Node failed and results fell back to Audius */}
      {!lyricSearchMode &&
        !isOnlineLoading &&
        activeTab !== 'vault' &&
        audiusFallbackActive && (
          <div
            role="status"
            data-audius-fallback-banner="true"
            className="p-3.5 sm:px-4 rounded-[var(--radius-lg)] bg-[#131018]/95 border border-amber-400/35 shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <p className="text-xs font-mono text-amber-100/90 leading-relaxed">
                {t('discover.audiusFallbackBanner')}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleRetryNodeSearch()}
                disabled={isRetryingNode}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-55 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRetryingNode ? 'animate-spin' : ''}`} />
                <span>{t('discover.retryBtn')}</span>
              </button>
              <button
                type="button"
                onClick={() => setNodeModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 text-xs font-mono text-white/90 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <Server className="w-3.5 h-3.5 text-white/75" />
                <span>{t('discover.nodeSettingsBtn')}</span>
              </button>
            </div>
          </div>
        )}

      {/* Compact Network / Timeout Error State (never leave a blank void on slow mobile networks) */}
      {!lyricSearchMode &&
        !isOnlineLoading &&
        activeTab !== 'vault' &&
        loadError &&
        displayedTracks.length === 0 &&
        searchArtists.length === 0 &&
        searchPlaylists.length === 0 && (
          <div
            role="alert"
            className="p-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center space-y-3"
          >
            <div className="w-10 h-10 rounded-full bg-amber-500/12 border border-amber-400/30 flex items-center justify-center mx-auto text-amber-400">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="space-y-1 max-w-md mx-auto">
              <h3 className="font-display font-bold text-sm text-white">
                {t('discover.loadErrorTitle')}
              </h3>
              <p className="text-xs font-mono text-white/70 leading-relaxed">
                {t('discover.loadErrorDesc')}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleRetryNodeSearch()}
                disabled={isRetryingNode}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRetryingNode ? 'animate-spin' : ''}`} />
                <span>{t('discover.retryBtn')}</span>
              </button>
              <button
                type="button"
                onClick={() => setNodeModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 text-xs font-mono text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <Server className="w-3.5 h-3.5 text-white/75" />
                <span>{t('discover.nodeSettingsBtn')}</span>
              </button>
            </div>
          </div>
        )}

      {/* FOR YOU Local Horizontal Shelves (Replay Radar, Quick Picks, Time Capsule, Similar to <Artist>) */}
      {showForYouShelves && (
        <div className="space-y-5">
          {/* 1. Replay Radar ("Listen again") */}
          {listenAgainShelf && (
            <HomeShelfCarousel
              title={t('discover.shelfListenAgainTitle')}
              subtitle={t('discover.shelfListenAgainSub')}
              icon={<Repeat className="w-3.5 h-3.5" />}
              isFirstShelf={firstForYouShelfKind === 'listenAgain'}
            >
              <AutoMixCard
                mix={listenAgainShelf.mix}
                title={t('discover.replayMixCardTitle')}
                description={t('discover.replayMixCardDesc')}
                tracksCountLabel={formatTracksCount(listenAgainShelf.mix.tracks.length)}
                onPlay={() => void playAutoMix('replay')}
              />
              {listenAgainShelf.tracks.map((tr) => (
                <ShelfTrackCard
                  key={`replay-${tr.id}`}
                  track={tr}
                  isCurrent={currentTrackId === tr.id}
                  isPlaying={currentTrackId === tr.id && isPlaying}
                  onPlay={handlePlayShelfTrack}
                  onOpenArtist={handleOpenShelfTrackArtist}
                />
              ))}
              {listenAgainShelf.artists.map((art) => (
                <ShelfArtistCircleCard
                  key={`replay-art-${art.name}`}
                  artist={art}
                  subtitle={t('discover.shelfArtistTag')}
                  onOpen={handleOpenShelfArtist}
                />
              ))}
            </HomeShelfCarousel>
          )}

          {/* 2. Quick Picks Compact Grid (2-3 cols x 4 rows desktop, swipe columns mobile) */}
          {quickPicksTracks.length >= 4 && (
            <section
              data-first-music-shelf={firstForYouShelfKind === 'quickPicks' ? 'true' : undefined}
              className="space-y-2.5"
            >
              <div className="flex items-end justify-between gap-3 px-0.5">
                <div className="min-w-0">
                  <div className="text-xs font-mono uppercase tracking-[0.14em] text-[var(--accent)] flex items-center gap-1.5 mb-0.5">
                    <Zap className="w-3.5 h-3.5" />
                    <span className="truncate">{t('discover.shelfQuickPicksSub')}</span>
                  </div>
                  <h3 className="font-display text-base sm:text-lg font-extrabold tracking-tight text-white truncate">
                    {t('discover.shelfQuickPicksTitle')}
                  </h3>
                </div>
              </div>

              <div className="grid grid-flow-col auto-cols-[84%] grid-rows-4 gap-2 overflow-x-auto pb-1.5 scrollbar-none snap-x snap-mandatory sm:grid-flow-row sm:grid-rows-none sm:grid-cols-2 lg:grid-cols-3 sm:overflow-visible">
                {quickPicksTracks.map((tr) => {
                  const isActive = currentTrackId === tr.id;
                  const isSc = tr.source === 'soundcloud' || tr.id.startsWith('sc-');
                  return (
                    <div
                      key={`qp-${tr.id}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => handlePlayShelfTrack(tr)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handlePlayShelfTrack(tr);
                        }
                      }}
                      className={`group snap-start flex items-center gap-2.5 p-2 rounded-[var(--radius-md)] border cursor-pointer transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                        isActive
                          ? 'bg-[var(--accent)]/15 border-[var(--accent)] shadow-[var(--glow-shadow)]'
                          : 'bg-[var(--bg-surface)]/85 border-[var(--border-subtle)] hover:bg-white/[0.06] hover:border-[var(--border-active)]'
                      }`}
                    >
                      <div className="relative shrink-0">
                        <CoverArt
                          seed={tr.coverSeed || tr.title.length * 17}
                          coverUrl={tr.coverUrl}
                          coverFallbacks={tr.coverFallbacks}
                          size={44}
                          className="rounded-[var(--radius-sm)]"
                          alt={tr.title}
                        />
                        {isActive ? (
                          <div className="absolute inset-0 bg-black/50 rounded-[var(--radius-sm)] flex items-center justify-center">
                            <MiniEqualizer isPlaying={isPlaying} />
                          </div>
                        ) : (
                          <div className="absolute inset-0 bg-black/0 group-hover:bg-black/45 rounded-[var(--radius-sm)] flex items-center justify-center transition-colors">
                            <Play className="w-4 h-4 text-white fill-current opacity-0 group-hover:opacity-100 transition-opacity ml-0.5" />
                          </div>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-sm font-display font-semibold text-white truncate group-hover:text-[var(--accent)] transition-colors">
                            {tr.title}
                          </span>
                          {isSc && (
                            <span className="font-mono text-xs px-1.5 rounded bg-white/[0.07] border border-white/15 text-white/80 shrink-0">
                              SC
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenShelfTrackArtist(tr);
                          }}
                          className="block max-w-full text-left text-xs font-mono text-white/70 hover:text-white truncate mt-0.5 transition-colors rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          {tr.artist}
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          addToQueue(tr as unknown as TrackItem);
                          showPlaylistToast(t('table.addedToQueueToast', { title: tr.title }));
                        }}
                        className="p-1.5 rounded-[var(--radius-sm)] bg-white/[0.04] hover:bg-[var(--accent)] text-white/70 hover:text-[var(--accent-foreground)] border border-[var(--border-subtle)] opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] transition-all shrink-0"
                        title={t('table.addToQueueTooltip')}
                        aria-label={t('table.addToQueueTooltip')}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 3. Time Capsule ("Forgotten favorites" - strictly shown only when >= 3 tracks > 14d) */}
          {forgottenShelf && (
            <HomeShelfCarousel
              title={t('discover.shelfForgottenTitle')}
              subtitle={t('discover.shelfForgottenSub')}
              icon={<History className="w-3.5 h-3.5" />}
              isFirstShelf={firstForYouShelfKind === 'forgotten'}
            >
              <AutoMixCard
                mix={forgottenShelf.mix}
                title={t('discover.archiveMixCardTitle')}
                description={t('discover.archiveMixCardDesc')}
                tracksCountLabel={formatTracksCount(forgottenShelf.mix.tracks.length)}
                onPlay={() => void playAutoMix('archive')}
              />
              {forgottenShelf.tracks.map((tr) => (
                <ShelfTrackCard
                  key={`archive-${tr.id}`}
                  track={tr}
                  isCurrent={currentTrackId === tr.id}
                  isPlaying={currentTrackId === tr.id && isPlaying}
                  onPlay={handlePlayShelfTrack}
                  onOpenArtist={handleOpenShelfTrackArtist}
                />
              ))}
            </HomeShelfCarousel>
          )}

          {/* 4. Optional "Because you listened to <Artist>" Shelves */}
          {becauseShelves.map((shelf, shelfIdx) => (
            <HomeShelfCarousel
              key={`because-${shelf.anchorName}`}
              title={t('discover.shelfBecauseListened', { name: shelf.anchorName })}
              subtitle={t('discover.tabForYou')}
              icon={<Sparkles className="w-3.5 h-3.5" />}
              isFirstShelf={firstForYouShelfKind === 'because' && shelfIdx === 0}
            >
              {shelf.tracks.map((tr) => (
                <ShelfTrackCard
                  key={`because-${shelf.anchorName}-${tr.id}`}
                  track={tr}
                  isCurrent={currentTrackId === tr.id}
                  isPlaying={currentTrackId === tr.id && isPlaying}
                  onPlay={handlePlayShelfTrack}
                  onOpenArtist={handleOpenShelfTrackArtist}
                />
              ))}
            </HomeShelfCarousel>
          ))}
        </div>
      )}

      {/* Track Table Display */}
      {showTracksSection &&
        !(loadError && displayedTracks.length === 0 && activeTab !== 'vault') && (
          <div data-first-music-shelf={firstForYouShelfKind === 'table' ? 'true' : undefined}>
            <TrackTable tracks={displayedTracks} title={tableTitle} />
          </div>
        )}

      {/* Voice Search & Audio / Voice-Note Recognition Modal */}
      {isVoiceModalOpen && (
        <VoiceSearchModal
          isOpen={isVoiceModalOpen}
          onClose={() => setIsVoiceModalOpen(false)}
          onSubmitQuery={(query, mode) => {
            const clean = query.trim();
            if (!clean) return;
            setIsDropdownOpen(false);
            if (mode === 'lyrics') {
              setLyricSearchMode(true);
              setSearchQuery(clean);
              setDebouncedQuery(clean);
              setLyricStatusNotice(null);
            } else {
              setLyricSearchMode(false);
              setActiveTab('all');
              executeImmediateSearch(clean);
            }
          }}
        />
      )}
    </div>
  );
};

export default DiscoverSearch;
