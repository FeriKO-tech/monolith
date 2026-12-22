'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence, useDragControls } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  Sparkles,
  Link2,
  Users,
  ListMusic,
  Search,
  Check,
  CheckCircle2,
  Loader2,
  X,
  Upload,
  AlertCircle,
  Play,
  ArrowRight,
  Radio,
} from 'lucide-react';
import {
  useMonolithStore,
  buildForYouPayloadFromStore,
  type TrackItem,
} from '@/lib/store';
import { ingestMigratedTaste } from '@/lib/tasteEngine';
import {
  extractMigrationLinks,
  extractTasteProfileFromTracks,
  parseMigrationArtistOrTrackText,
  normalizeMigrationArtistKey,
  type TasteMigrationTrackInput,
} from '@/lib/tasteMigration';
import {
  resolveApiUrl,
  isLocalOrigin,
  fetchSpotifyPlaylist,
  fetchYoutubePlaylist,
  fetchSoundCloudPlaylist,
} from '@/lib/streamNode';
import { matchImportedTrack } from '@/lib/spotifyMatch';
import { flushCloudSyncNow } from '@/lib/cloudSync';
import { triggerHaptic } from '@/lib/haptics';
import { CoverArt } from '@/components/ui/CoverArt';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { useTranslation } from '@/lib/i18n';

type MigrationTab = 'links' | 'artists' | 'playlists';

interface ArtistChoice {
  id?: string;
  name: string;
  thumbnail?: string;
}

interface MigrationResultState {
  topArtists: string[];
  artistsCount: number;
  seedsCount: number;
  tracksAnalyzed: number;
}

const QUICK_ARTIST_PICKS: ArtistChoice[] = [
  { name: 'The Weeknd' },
  { name: 'Daft Punk' },
  { name: 'Billie Eilish' },
  { name: 'Linkin Park' },
  { name: 'Lana Del Rey' },
  { name: 'Kendrick Lamar' },
  { name: 'Travis Scott' },
  { name: 'Deftones' },
  { name: 'Kordhell' },
  { name: 'Radiohead' },
  { name: 'Arctic Monkeys' },
  { name: 'Fred again..' },
];

const MAX_MIGRATION_SEEDS = 8;

function isDirectGraphTrackId(id?: string): boolean {
  return Boolean(id && (id.startsWith('yt-') || id.startsWith('sc-')));
}

export const TasteMigrationModal: React.FC = () => {
  const { t } = useTranslation();
  const dragControls = useDragControls();

  const {
    isTasteMigrationOpen,
    setTasteMigrationOpen,
    playlists,
    library,
    likedIds,
    followedArtists,
    toggleFollowArtist,
    setTasteOnboardingDone,
    setForYouFeed,
    markForYouStale,
    setActivePage,
    launchMyWave,
    streamNodeStatus,
  } = useMonolithStore(
    useShallow((s) => ({
      isTasteMigrationOpen: s.isTasteMigrationOpen,
      setTasteMigrationOpen: s.setTasteMigrationOpen,
      playlists: s.playlists,
      library: s.library,
      likedIds: s.likedIds,
      followedArtists: s.followedArtists,
      toggleFollowArtist: s.toggleFollowArtist,
      setTasteOnboardingDone: s.setTasteOnboardingDone,
      setForYouFeed: s.setForYouFeed,
      markForYouStale: s.markForYouStale,
      setActivePage: s.setActivePage,
      launchMyWave: s.launchMyWave,
      streamNodeStatus: s.streamNodeStatus,
    }))
  );

  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 767px)').matches : false
  );
  const [activeTab, setActiveTab] = useState<MigrationTab>('links');

  // Tab A: Links
  const [linksText, setLinksText] = useState('');

  // Tab B: Artists / CSV
  const [selectedArtists, setSelectedArtists] = useState<ArtistChoice[]>([]);
  const [artistQuery, setArtistQuery] = useState('');
  const [artistHits, setArtistHits] = useState<ArtistChoice[]>([]);
  const [isSearchingArtists, setIsSearchingArtists] = useState(false);
  const [pasteListText, setPasteListText] = useState('');

  // Shared run state
  const [isRunning, setIsRunning] = useState(false);
  const [stageMessage, setStageMessage] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<MigrationResultState | null>(null);

  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 767px)');
    const update = () => setIsMobileViewport(mq.matches);
    update();
    mq.addEventListener?.('change', update);
    return () => mq.removeEventListener?.('change', update);
  }, []);

  useEffect(() => {
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
      abortRef.current?.abort();
    };
  }, []);

  const detectedLinks = useMemo(() => extractMigrationLinks(linksText, 3), [linksText]);

  const localCollectionTracks = useMemo(() => {
    const map = new Map<string, TrackItem>();
    for (const pl of playlists) {
      for (const tr of pl.tracks || []) {
        if (tr?.id && !map.has(tr.id)) {
          map.set(tr.id, tr);
        }
      }
    }
    for (const tr of library) {
      if (tr?.id && likedIds[tr.id] && !map.has(tr.id)) {
        map.set(tr.id, tr);
      }
    }
    return Array.from(map.values());
  }, [playlists, library, likedIds]);

  const displayedArtists = useMemo(() => {
    const map = new Map<string, ArtistChoice>();
    for (const a of selectedArtists) {
      map.set(a.name.toLowerCase(), a);
    }
    for (const h of artistHits) {
      const k = h.name.toLowerCase();
      if (!map.has(k)) map.set(k, h);
    }
    if (!artistQuery.trim()) {
      for (const c of QUICK_ARTIST_PICKS) {
        const k = c.name.toLowerCase();
        if (!map.has(k)) map.set(k, c);
      }
    }
    return Array.from(map.values()).slice(0, 15);
  }, [selectedArtists, artistHits, artistQuery]);

  const parsedPasteInput = useMemo(
    () => parseMigrationArtistOrTrackText(pasteListText),
    [pasteListText]
  );

  const handleClose = () => {
    if (isRunning) {
      abortRef.current?.abort();
      setIsRunning(false);
    }
    setTasteMigrationOpen(false);
  };

  const handleToggleArtist = (artist: ArtistChoice) => {
    const key = artist.name.toLowerCase();
    setErrorMsg(null);
    if (selectedArtists.some((a) => a.name.toLowerCase() === key)) {
      setSelectedArtists((prev) => prev.filter((a) => a.name.toLowerCase() !== key));
      return;
    }
    if (selectedArtists.length >= 8) return;
    setSelectedArtists((prev) => [...prev, artist]);
  };

  const handleArtistQueryChange = (val: string) => {
    setArtistQuery(val);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    const trimmed = val.trim();
    if (trimmed.length < 2) {
      setArtistHits([]);
      setIsSearchingArtists(false);
      return;
    }
    setIsSearchingArtists(true);
    searchTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch(
          resolveApiUrl(
            `/api/music/search?q=${encodeURIComponent(trimmed)}&provider=youtube&filter=artists&limit=8`
          )
        );
        if (res.ok) {
          const data: unknown = await res.json();
          const rawArtists =
            typeof data === 'object' &&
            data !== null &&
            Array.isArray((data as { artists?: unknown }).artists)
              ? (data as { artists: unknown[] }).artists
              : [];
          const artists: ArtistChoice[] = [];
          for (const item of rawArtists) {
            if (!item || typeof item !== 'object') continue;
            const rec = item as { id?: unknown; name?: unknown; avatarUrl?: unknown; thumbnail?: unknown };
            if (!rec.name) continue;
            artists.push({
              id: typeof rec.id === 'string' ? rec.id : undefined,
              name: String(rec.name),
              thumbnail:
                typeof rec.avatarUrl === 'string'
                  ? rec.avatarUrl
                  : typeof rec.thumbnail === 'string'
                  ? rec.thumbnail
                  : undefined,
            });
          }
          setArtistHits(artists.length > 0 ? artists : [{ name: trimmed }]);
        } else {
          setArtistHits([{ name: trimmed }]);
        }
      } catch {
        setArtistHits([{ name: trimmed }]);
      } finally {
        setIsSearchingArtists(false);
      }
    }, 300);
  };

  const handleCsvFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setPasteListText(content.slice(0, 120_000));
      setErrorMsg(null);
    } catch {
      setErrorMsg(t('tasteMigration.errorGeneric'));
    } finally {
      e.target.value = '';
    }
  };

  const finalizeTasteIngestion = async (params: {
    topArtists: Array<{ name: string; weight: number }>;
    representativeTracks: TasteMigrationTrackInput[];
    nativeTrackByKey: Map<string, TrackItem>;
    totalTracksAnalyzed: number;
    signal: AbortSignal;
  }) => {
    const { topArtists, representativeTracks, nativeTrackByKey, totalTracksAnalyzed, signal } =
      params;

    const resolvedSeeds: TrackItem[] = [];
    const seenSeedIds = new Set<string>();

    const pushSeed = (tr: TrackItem | null | undefined) => {
      if (!tr?.id || seenSeedIds.has(tr.id)) return;
      if (!isDirectGraphTrackId(tr.id)) return;
      seenSeedIds.add(tr.id);
      resolvedSeeds.push(tr);
    };

    // 1. Pull already-native YT/SC tracks first (0 extra API calls)
    const needsLookup: TasteMigrationTrackInput[] = [];
    for (const item of representativeTracks) {
      if (resolvedSeeds.length >= MAX_MIGRATION_SEEDS) break;
      const lookupKey = item.id || `${normalizeMigrationArtistKey(item.artist)}::${item.title.trim().toLowerCase()}`;
      const nativeHit = nativeTrackByKey.get(lookupKey);
      if (nativeHit && isDirectGraphTrackId(nativeHit.id)) {
        pushSeed(nativeHit);
      } else {
        needsLookup.push(item);
      }
    }

    const canQueryNode =
      isLocalOrigin() || useMonolithStore.getState().streamNodeStatus !== 'offline';

    // 2. Resolve up to remaining slots from representative tracks (concurrency 2, fast timeouts)
    if (canQueryNode && resolvedSeeds.length < MAX_MIGRATION_SEEDS && needsLookup.length > 0) {
      const targets = needsLookup.slice(0, Math.min(10, (MAX_MIGRATION_SEEDS - resolvedSeeds.length) + 2));
      let done = 0;
      setStageMessage(
        t('tasteMigration.stageResolvingSeeds', { done: 0, total: targets.length })
      );

      for (let i = 0; i < targets.length; i += 2) {
        if (signal.aborted || resolvedSeeds.length >= MAX_MIGRATION_SEEDS) break;
        const batch = targets.slice(i, i + 2);
        const hits = await Promise.all(
          batch.map(async (item) => {
            try {
              return await matchImportedTrack(
                {
                  title: item.title,
                  artist: item.artist,
                  durationSec: item.durationSec || 0,
                  coverUrl: item.coverUrl,
                },
                signal,
                {
                  keepUnmatchedAsCatalog: false,
                  retryDelaysMs: [500],
                  requestTimeoutMs: 6500,
                }
              );
            } catch {
              return null;
            }
          })
        );
        for (const h of hits) {
          done += 1;
          pushSeed(h);
        }
        setStageMessage(
          t('tasteMigration.stageResolvingSeeds', {
            done: Math.min(done, targets.length),
            total: targets.length,
          })
        );
      }
    }

    // 3. If still short on seeds (e.g. artist-only pick), fetch 1 seed track per top artist
    if (canQueryNode && resolvedSeeds.length < MAX_MIGRATION_SEEDS && topArtists.length > 0) {
      const artistTargets = topArtists.slice(0, MAX_MIGRATION_SEEDS - resolvedSeeds.length);
      let done = 0;
      setStageMessage(
        t('tasteMigration.stageResolvingSeeds', { done: 0, total: artistTargets.length })
      );

      for (let i = 0; i < artistTargets.length; i += 2) {
        if (signal.aborted || resolvedSeeds.length >= MAX_MIGRATION_SEEDS) break;
        const batch = artistTargets.slice(i, i + 2);
        const hits = await Promise.all(
          batch.map(async (a) => {
            try {
              const res = await fetch(
                resolveApiUrl(
                  `/api/music/search?q=${encodeURIComponent(
                    `${a.name} official audio`
                  )}&provider=youtube&limit=2`
                ),
                { signal }
              );
              if (!res.ok) return null;
              const data = await res.json();
              const topTrack: TrackItem | null = Array.isArray(data?.tracks)
                ? data.tracks[0] || null
                : null;
              return topTrack;
            } catch {
              return null;
            }
          })
        );
        for (const h of hits) {
          done += 1;
          pushSeed(h);
        }
        setStageMessage(
          t('tasteMigration.stageResolvingSeeds', {
            done: Math.min(done, artistTargets.length),
            total: artistTargets.length,
          })
        );
      }
    }

    if (signal.aborted) return;

    // 4. Write strong weights + seeds into tasteEngine, follow top artists, sync to Firestore
    setStageMessage(t('tasteMigration.stageRebuildingWave'));

    ingestMigratedTaste({
      topArtists,
      seedTracks: resolvedSeeds.map((tr) => ({
        id: tr.id,
        title: tr.title,
        artist: tr.artist,
        genre: tr.genre,
        source: tr.source,
        coverUrl: tr.coverUrl,
        streamUrl: tr.streamUrl,
        duration: tr.duration,
      })),
    });

    const existingFollowed = new Set(followedArtists.map((a) => a.name.toLowerCase()));
    for (const artist of topArtists.slice(0, 6)) {
      if (!existingFollowed.has(artist.name.toLowerCase())) {
        const matchedChoice = selectedArtists.find(
          (s) => s.name.toLowerCase() === artist.name.toLowerCase()
        );
        toggleFollowArtist({
          id: matchedChoice?.id,
          name: artist.name,
          thumbnail: matchedChoice?.thumbnail,
        });
        existingFollowed.add(artist.name.toLowerCase());
      }
    }

    setTasteOnboardingDone(true);
    void flushCloudSyncNow();

    // 5. Immediately rebuild personalized "For You" & "My Wave" feed
    let feedUpdated = false;
    if (canQueryNode) {
      try {
        const payload = buildForYouPayloadFromStore();
        const feedRes = await fetch(resolveApiUrl('/api/music/for-you'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, limit: 24, refresh: true }),
          signal,
        });
        if (feedRes.ok) {
          const feedData = await feedRes.json();
          if (Array.isArray(feedData?.tracks) && feedData.tracks.length > 0) {
            setForYouFeed({
              tracks: feedData.tracks,
              basedOn: Array.isArray(feedData.basedOn) ? feedData.basedOn : [],
              coldStart: Boolean(feedData.coldStart),
            });
            feedUpdated = true;
          }
        }
      } catch {
        // Non-fatal: mark stale so Discover refreshes on next render
      }
    }
    if (!feedUpdated) {
      markForYouStale();
    }

    triggerHaptic('medium');
    setResult({
      topArtists: topArtists.slice(0, 10).map((a) => a.name),
      artistsCount: topArtists.length,
      seedsCount: resolvedSeeds.length,
      tracksAnalyzed: totalTracksAnalyzed,
    });
  };

  const handleRunLinksMigration = async () => {
    if (detectedLinks.length === 0) {
      setErrorMsg(t('tasteMigration.noValidLinksError'));
      return;
    }
    if (!isLocalOrigin() && streamNodeStatus === 'offline') {
      setErrorMsg(t('tasteMigration.errorNodeOffline'));
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    setErrorMsg(null);
    setStageMessage(t('tasteMigration.stageReadingSources'));

    try {
      const collectedTracks: TasteMigrationTrackInput[] = [];
      const nativeTrackByKey = new Map<string, TrackItem>();

      const fetchedResults = await Promise.allSettled(
        detectedLinks.map(async (link) => {
          if (link.provider === 'spotify') {
            const data = await fetchSpotifyPlaylist(link.url);
            return { provider: 'spotify' as const, tracks: data.tracks || [] };
          }
          if (link.provider === 'youtube') {
            const data = await fetchYoutubePlaylist(link.url);
            return { provider: 'youtube' as const, tracks: data.tracks || [] };
          }
          const data = await fetchSoundCloudPlaylist(link.url);
          return { provider: 'soundcloud' as const, tracks: data.tracks || [] };
        })
      );

      for (const res of fetchedResults) {
        if (res.status !== 'fulfilled') continue;
        const payload = res.value;
        if (payload.provider === 'youtube') {
          for (const tr of payload.tracks) {
            if (!tr?.title) continue;
            collectedTracks.push({
              id: tr.id,
              title: tr.title,
              artist: tr.artist,
              durationSec: tr.duration,
              source: tr.source,
              coverUrl: tr.coverUrl,
              streamUrl: tr.streamUrl,
            });
            if (tr.id) nativeTrackByKey.set(tr.id, tr);
          }
        } else if (payload.provider === 'soundcloud') {
          for (const tr of payload.tracks) {
            if (!tr?.title) continue;
            const native = tr.nativeTrack;
            const id = native?.id;
            collectedTracks.push({
              id,
              title: tr.title,
              artist: tr.artist,
              durationSec: tr.durationSec,
              source: native?.source || 'soundcloud',
              coverUrl: tr.coverUrl || native?.coverUrl,
              streamUrl: native?.streamUrl,
            });
            if (native && native.id) {
              nativeTrackByKey.set(native.id, native);
            }
          }
        } else {
          for (const tr of payload.tracks) {
            if (!tr?.title) continue;
            collectedTracks.push({
              title: tr.title,
              artist: tr.artist,
              durationSec: tr.durationSec,
              source: 'spotify',
              coverUrl: tr.coverUrl,
            });
          }
        }
      }

      if (controller.signal.aborted) return;

      setStageMessage(t('tasteMigration.stageExtractingTaste'));
      const summary = extractTasteProfileFromTracks(collectedTracks, {
        maxArtists: 20,
        maxTracks: 15,
      });

      if (summary.topArtists.length === 0 && summary.representativeTracks.length === 0) {
        setErrorMsg(t('tasteMigration.errorNoTracksFound'));
        return;
      }

      await finalizeTasteIngestion({
        topArtists: summary.topArtists.map((a) => ({ name: a.name, weight: a.weight })),
        representativeTracks: summary.representativeTracks,
        nativeTrackByKey,
        totalTracksAnalyzed: summary.totalTracksAnalyzed,
        signal: controller.signal,
      });
    } catch {
      if (!controller.signal.aborted) {
        setErrorMsg(t('tasteMigration.errorGeneric'));
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setIsRunning(false);
    }
  };

  const handleRunArtistsOrCsvMigration = async () => {
    const manualNames = selectedArtists.map((a) => a.name);
    const { tracks: parsedTracks, artistNames: pastedArtists } = parsedPasteInput;

    const totalArtistsInput = manualNames.length + pastedArtists.length;
    if (totalArtistsInput === 0 && parsedTracks.length === 0) {
      setErrorMsg(t('tasteMigration.errorNoTracksFound'));
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    setErrorMsg(null);
    setStageMessage(t('tasteMigration.stageExtractingTaste'));

    try {
      const summary = extractTasteProfileFromTracks(parsedTracks, {
        maxArtists: 20,
        maxTracks: 15,
      });

      const mergedArtists = new Map<string, { name: string; weight: number }>();
      // Explicitly picked artists get strong top weights
      [...manualNames, ...pastedArtists].forEach((name, idx) => {
        const norm = normalizeMigrationArtistKey(name);
        if (!norm || mergedArtists.has(norm)) return;
        const w = Math.max(9, 15 - idx * 0.5);
        mergedArtists.set(norm, { name: name.trim(), weight: w });
      });

      for (const a of summary.topArtists) {
        const existing = mergedArtists.get(a.norm);
        if (existing) {
          existing.weight = Math.min(18, Math.max(existing.weight, a.weight + 2));
        } else {
          mergedArtists.set(a.norm, { name: a.name, weight: a.weight });
        }
      }

      const finalArtists = Array.from(mergedArtists.values())
        .sort((a, b) => b.weight - a.weight)
        .slice(0, 20);

      if (finalArtists.length === 0) {
        setErrorMsg(t('tasteMigration.errorNoTracksFound'));
        return;
      }

      await finalizeTasteIngestion({
        topArtists: finalArtists,
        representativeTracks: summary.representativeTracks,
        nativeTrackByKey: new Map(),
        totalTracksAnalyzed: summary.totalTracksAnalyzed || finalArtists.length,
        signal: controller.signal,
      });
    } catch {
      if (!controller.signal.aborted) {
        setErrorMsg(t('tasteMigration.errorGeneric'));
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setIsRunning(false);
    }
  };

  const handleRunMyPlaylistsMigration = async () => {
    if (localCollectionTracks.length === 0) {
      setErrorMsg(t('tasteMigration.errorNoTracksFound'));
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    setErrorMsg(null);
    setStageMessage(t('tasteMigration.stageExtractingTaste'));

    try {
      const nativeTrackByKey = new Map<string, TrackItem>();
      const inputs: TasteMigrationTrackInput[] = localCollectionTracks.map((tr) => {
        if (tr.id) nativeTrackByKey.set(tr.id, tr);
        return {
          id: tr.id,
          title: tr.title,
          artist: tr.artist,
          durationSec: tr.duration,
          source: tr.source,
          coverUrl: tr.coverUrl,
          streamUrl: tr.streamUrl,
        };
      });

      const summary = extractTasteProfileFromTracks(inputs, {
        maxArtists: 20,
        maxTracks: 15,
      });

      if (summary.topArtists.length === 0) {
        setErrorMsg(t('tasteMigration.errorNoTracksFound'));
        return;
      }

      await finalizeTasteIngestion({
        topArtists: summary.topArtists.map((a) => ({ name: a.name, weight: a.weight })),
        representativeTracks: summary.representativeTracks,
        nativeTrackByKey,
        totalTracksAnalyzed: summary.totalTracksAnalyzed,
        signal: controller.signal,
      });
    } catch {
      if (!controller.signal.aborted) {
        setErrorMsg(t('tasteMigration.errorGeneric'));
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setIsRunning(false);
    }
  };

  const handleLaunchWaveNow = () => {
    triggerHaptic('medium');
    setTasteMigrationOpen(false);
    setActivePage('discover');
    void launchMyWave({ forceRefresh: false });
  };

  if (!isTasteMigrationOpen || typeof document === 'undefined') return null;

  const canSubmitArtists =
    selectedArtists.length > 0 ||
    parsedPasteInput.tracks.length > 0 ||
    parsedPasteInput.artistNames.length > 0;

  return createPortal(
    <AnimatePresence>
      <div className="fixed inset-0 z-[140] isolate flex items-end md:items-center justify-center p-0 md:p-4">
        {/* Layer 1: Dedicated Backdrop */}
        <div
          className="absolute inset-0 z-0 bg-black/75 backdrop-blur-sm"
          onClick={() => {
            if (!isRunning) handleClose();
          }}
          aria-hidden="true"
        />

        {/* Layer 2: Opaque Solid Bottom Sheet / Modal Card */}
        <motion.div
          initial={
            isMobileViewport
              ? { y: '100%', opacity: 1, scale: 1 }
              : { scale: 0.95, opacity: 0, y: 0 }
          }
          animate={{ y: 0, scale: 1, opacity: 1 }}
          exit={
            isMobileViewport
              ? { y: '100%', opacity: 1, scale: 1 }
              : { scale: 0.95, opacity: 0, y: 0 }
          }
          transition={{ type: 'spring', damping: 28, stiffness: 320 }}
          drag={isMobileViewport && !isRunning ? 'y' : false}
          dragControls={dragControls}
          dragListener={false}
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0, bottom: 0.45 }}
          onDragEnd={(_, info) => {
            if (isMobileViewport && !isRunning && (info.offset.y > 110 || info.velocity.y > 420)) {
              handleClose();
            }
          }}
          className="relative z-10 w-full md:max-w-xl rounded-t-[24px] md:rounded-2xl bg-[#12121a] border border-white/15 shadow-2xl text-white opacity-100 overflow-hidden flex flex-col max-h-[90dvh] pb-[calc(1.5rem+env(safe-area-inset-bottom))] md:pb-0"
        >
          {/* Mobile Drag Handle */}
          <div
            onPointerDown={(e) => {
              if (isMobileViewport && !isRunning) dragControls.start(e);
            }}
            className="md:hidden flex justify-center pt-2.5 pb-1 cursor-grab active:cursor-grabbing touch-none"
          >
            <div className="w-11 h-1.5 rounded-full bg-white/20" />
          </div>

          {/* Header */}
          <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3 shrink-0">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-[0.2em] text-[var(--accent)] font-bold">
                <BrandLogo className="w-3.5 h-3.5 shrink-0" />
                <span>{t('tasteMigration.badge')}</span>
              </div>
              <h2 className="font-display font-black text-lg sm:text-xl text-white">
                {t('tasteMigration.title')}
              </h2>
              <p className="text-xs font-mono text-white/70 leading-relaxed">
                {t('tasteMigration.subtitle')}
              </p>
            </div>
            <button
              type="button"
              onClick={handleClose}
              className="p-2 rounded-[var(--radius-sm)] text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors shrink-0"
              aria-label={t('common.close')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Success Result View */}
          {result ? (
            <div className="p-5 sm:p-6 space-y-5 overflow-y-auto">
              <div className="p-4 rounded-2xl bg-[var(--accent)]/12 border border-[var(--border-active)] space-y-3">
                <div className="flex items-center gap-2.5 text-white font-display font-black text-lg">
                  <CheckCircle2 className="w-5 h-5 text-[var(--accent)] shrink-0" />
                  <span>{t('tasteMigration.successTitle')}</span>
                </div>
                <p className="text-xs font-mono text-white/70 leading-relaxed">
                  {t('tasteMigration.successSubtitle')}
                </p>
                <div className="text-xs font-mono text-[var(--accent)] font-bold">
                  {t('tasteMigration.statsSummary', {
                    artists: result.artistsCount,
                    seeds: result.seedsCount,
                    tracks: result.tracksAnalyzed,
                  })}
                </div>
              </div>

              {result.topArtists.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-mono uppercase tracking-widest text-white/65">
                    {t('tasteMigration.topArtistsLabel')}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {result.topArtists.map((artistName) => (
                      <span
                        key={artistName}
                        className="px-2.5 py-1 rounded-full bg-white/[0.07] border border-white/[0.12] text-xs font-medium text-white"
                      >
                        {artistName}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={handleLaunchWaveNow}
                  className="flex-1 flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-sm shadow-[var(--glow-shadow)] hover:opacity-95 active:scale-[0.99] transition-all"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>{t('tasteMigration.launchWaveNowBtn')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setResult(null);
                    setErrorMsg(null);
                  }}
                  className="px-4 py-2.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-xs font-mono text-white/80 transition-colors"
                >
                  {t('tasteMigration.migrateMoreBtn')}
                </button>
                <button
                  type="button"
                  onClick={handleClose}
                  className="px-4 py-2.5 rounded-xl text-xs font-mono text-white/70 hover:text-white transition-colors"
                >
                  {t('tasteMigration.doneBtn')}
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* 3 Method Tabs */}
              <div className="px-5 pt-4 shrink-0">
                <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-black/50 border border-[var(--border-subtle)]">
                  {(
                    [
                      { id: 'links', label: t('tasteMigration.tabLinks'), icon: Link2 },
                      { id: 'artists', label: t('tasteMigration.tabArtistsCsv'), icon: Users },
                      { id: 'playlists', label: t('tasteMigration.tabMyPlaylists'), icon: ListMusic },
                    ] as const
                  ).map((tab) => {
                    const Icon = tab.icon;
                    const active = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        disabled={isRunning}
                        onClick={() => {
                          setActiveTab(tab.id);
                          setErrorMsg(null);
                        }}
                        className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg text-xs font-mono transition-all truncate disabled:opacity-50 ${
                          active
                            ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                            : 'text-white/60 hover:text-white'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{tab.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Body */}
              <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
                {activeTab === 'links' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-mono uppercase tracking-wider text-white/65">
                        {t('tasteMigration.linksLabel')}
                      </label>
                      {detectedLinks.length > 0 && (
                        <span className="text-xs font-mono font-bold text-[var(--accent)] shrink-0">
                          {t('tasteMigration.detectedLinksCount', { count: detectedLinks.length })}
                        </span>
                      )}
                    </div>

                    <textarea
                      rows={4}
                      value={linksText}
                      onChange={(e) => {
                        setLinksText(e.target.value);
                        setErrorMsg(null);
                      }}
                      disabled={isRunning}
                      placeholder={t('tasteMigration.linksPlaceholder')}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-black/55 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none resize-none disabled:opacity-50"
                    />

                    {detectedLinks.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {detectedLinks.map((item, idx) => (
                          <span
                            key={`${item.provider}-${idx}`}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--accent)]/15 border border-[var(--border-active)] text-xs font-mono font-bold text-white"
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
                            <span className="uppercase">{item.provider}</span>
                          </span>
                        ))}
                      </div>
                    )}

                    <p className="text-xs font-mono text-white/65 leading-relaxed">
                      {t('tasteMigration.linksHint')}
                    </p>
                  </div>
                )}

                {activeTab === 'artists' && (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-xs font-mono uppercase tracking-wider text-white/65">
                          {t('tasteMigration.artistsSearchLabel')}
                        </label>
                        <span className="text-xs font-mono font-bold text-[var(--accent)]">
                          {t('tasteMigration.selectedArtistsCount', {
                            count: selectedArtists.length,
                          })}
                        </span>
                      </div>

                      <div className="relative">
                        <Search className="w-4 h-4 text-white/65 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={artistQuery}
                          onChange={(e) => handleArtistQueryChange(e.target.value)}
                          disabled={isRunning}
                          placeholder={t('tasteMigration.artistsSearchPlaceholder')}
                          className="w-full pl-9 pr-9 py-2 rounded-xl bg-black/55 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/65 focus:outline-none disabled:opacity-50"
                        />
                        {isSearchingArtists && (
                          <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
                        )}
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-44 overflow-y-auto pr-0.5">
                        {displayedArtists.map((artist) => {
                          const active = selectedArtists.some(
                            (a) => a.name.toLowerCase() === artist.name.toLowerCase()
                          );
                          return (
                            <button
                              key={artist.name.toLowerCase()}
                              type="button"
                              disabled={isRunning}
                              onClick={() => handleToggleArtist(artist)}
                              className={`flex items-center gap-2 p-2 rounded-xl border text-left transition-all ${
                                active
                                  ? 'bg-[var(--accent)]/20 border-[var(--accent)] text-white'
                                  : 'bg-white/[0.03] border-[var(--border-subtle)] text-white/75 hover:bg-white/[0.08] hover:text-white'
                              }`}
                            >
                              <div className="relative shrink-0">
                                <CoverArt
                                  seed={artist.name.length * 47}
                                  coverUrl={artist.thumbnail}
                                  size={28}
                                  className="rounded-full"
                                  alt={artist.name}
                                />
                                {active && (
                                  <span className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center">
                                    <Check className="w-2 h-2 stroke-[3]" />
                                  </span>
                                )}
                              </div>
                              <span className="text-xs font-semibold truncate flex-1">
                                {artist.name}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-2 pt-2 border-t border-white/[0.06]">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-xs font-mono uppercase tracking-wider text-white/60">
                          {t('tasteMigration.orPasteListLabel')}
                        </label>
                        <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs font-mono text-white cursor-pointer transition-colors shrink-0">
                          <Upload className="w-3 h-3 text-[var(--accent)]" />
                          <span>{t('tasteMigration.uploadCsvBtn')}</span>
                          <input
                            type="file"
                            accept=".csv,.txt,text/csv,text/plain"
                            onChange={handleCsvFilePick}
                            disabled={isRunning}
                            className="hidden"
                          />
                        </label>
                      </div>
                      <textarea
                        rows={3}
                        value={pasteListText}
                        onChange={(e) => {
                          setPasteListText(e.target.value);
                          setErrorMsg(null);
                        }}
                        disabled={isRunning}
                        placeholder={t('tasteMigration.pasteListPlaceholder')}
                        className="w-full px-3 py-2 rounded-xl bg-black/55 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none resize-none disabled:opacity-50"
                      />
                    </div>
                  </div>
                )}

                {activeTab === 'playlists' && (
                  <div className="space-y-4">
                    <div className="p-4 rounded-2xl bg-white/[0.03] border border-[var(--border-subtle)] space-y-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-white">
                        <Radio className="w-4 h-4 text-[var(--accent)]" />
                        <span>{t('tasteMigration.tabMyPlaylists')}</span>
                      </div>
                      <p className="text-xs font-mono text-white/65 leading-relaxed">
                        {localCollectionTracks.length > 0
                          ? t('tasteMigration.playlistsSummary', {
                              playlists: playlists.length,
                              tracks: localCollectionTracks.length,
                            })
                          : t('tasteMigration.playlistsEmptyHint')}
                      </p>
                    </div>
                  </div>
                )}

                {/* Live Progress Indicator */}
                {isRunning && (
                  <div className="p-3.5 rounded-xl bg-[var(--accent)]/12 border border-[var(--border-active)] flex items-center gap-3 text-xs font-mono text-white">
                    <Loader2 className="w-4 h-4 text-[var(--accent)] animate-spin shrink-0" />
                    <span className="truncate">{stageMessage}</span>
                  </div>
                )}

                {/* Error Message */}
                {errorMsg && (
                  <div className="p-3 rounded-xl bg-rose-500/12 border border-rose-500/35 flex items-start gap-2.5 text-xs text-rose-200">
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    <span>{errorMsg}</span>
                  </div>
                )}
              </div>

              {/* Footer Actions */}
              <div className="px-5 py-4 border-t border-[var(--border-subtle)] bg-black/30 flex items-center justify-between gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleClose}
                  className="px-3.5 py-2 rounded-xl text-xs font-mono text-white/60 hover:text-white transition-colors"
                >
                  {t('common.cancel')}
                </button>

                {activeTab === 'links' && (
                  <button
                    type="button"
                    disabled={isRunning || detectedLinks.length === 0}
                    onClick={() => void handleRunLinksMigration()}
                    className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-40 transition-all"
                  >
                    {isRunning ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>{t('tasteMigration.startMigrationBtn')}</span>
                    {!isRunning && <ArrowRight className="w-3.5 h-3.5" />}
                  </button>
                )}

                {activeTab === 'artists' && (
                  <button
                    type="button"
                    disabled={isRunning || !canSubmitArtists}
                    onClick={() => void handleRunArtistsOrCsvMigration()}
                    className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-40 transition-all"
                  >
                    {isRunning ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>{t('tasteMigration.startMigrationBtn')}</span>
                    {!isRunning && <ArrowRight className="w-3.5 h-3.5" />}
                  </button>
                )}

                {activeTab === 'playlists' && (
                  <button
                    type="button"
                    disabled={isRunning || localCollectionTracks.length === 0}
                    onClick={() => void handleRunMyPlaylistsMigration()}
                    className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-40 transition-all"
                  >
                    {isRunning ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>{t('tasteMigration.trainFromPlaylistsBtn')}</span>
                  </button>
                )}
              </div>
            </>
          )}
        </motion.div>
      </div>
    </AnimatePresence>,
    document.body
  );
};
