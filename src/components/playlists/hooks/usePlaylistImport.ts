'use client';

import { useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useMonolithStore } from '@/lib/store';
import { parseUniversalTrackList } from '@/lib/universalImport';
import {
  isLocalOrigin,
  fetchYoutubePlaylist,
  fetchSpotifyPlaylist,
  fetchSoundCloudPlaylist,
  type SoundCloudImportPreviewData,
} from '@/lib/streamNode';
import {
  matchImportedTracksBatch,
  type SpotifyImportPreviewData,
  type SpotifyTrackPreviewItem,
} from '@/lib/spotifyMatch';
import {
  buildInitialKnownSourceKeys,
  type PlaylistImportProvider,
} from '@/lib/playlistSync';
import { useTranslation } from '@/lib/i18n';
import { classifyImportedTrackSource } from '../playlistViewHelpers';
import {
  partitionMatchedExternalSlots,
  stripPlaylistFileExtension,
  type ExternalImportSummary,
  type ImportTab,
  type YoutubeImportPreview,
} from '../playlistImportHelpers';

export type { ExternalImportSummary, ImportTab, YoutubeImportPreview };

export interface UsePlaylistImportParams {
  onPlaylistCreated: (playlistId: string) => void;
}

export function usePlaylistImport({ onPlaylistCreated }: UsePlaylistImportParams) {
  const { t } = useTranslation();
  const { addImportedPlaylist, addTrackToPlaylist } = useMonolithStore(
    useShallow((s) => ({
      addImportedPlaylist: s.addImportedPlaylist,
      addTrackToPlaylist: s.addTrackToPlaylist,
    }))
  );

  const [showImportModal, setShowImportModal] = useState(false);
  const [importTab, setImportTab] = useState<ImportTab>('youtube');
  const [importAutoSync, setImportAutoSync] = useState(true);
  const [trainTasteOnImport, setTrainTasteOnImport] = useState(true);
  const [keepRareAsCatalog, setKeepRareAsCatalog] = useState(true);

  const [universalRawText, setUniversalRawText] = useState('');
  const [universalPlaylistName, setUniversalPlaylistName] = useState('');
  const [universalError, setUniversalError] = useState<string | null>(null);

  const [importUrl, setImportUrl] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<YoutubeImportPreview | null>(null);
  const [previewEditableName, setPreviewEditableName] = useState('');

  const [spotifyUrl, setSpotifyUrl] = useState('');
  const [spotifyPreviewUrl, setSpotifyPreviewUrl] = useState('');
  const [isLoadingSpotify, setIsLoadingSpotify] = useState(false);
  const [spotifyError, setSpotifyError] = useState<string | null>(null);
  const [spotifyPreview, setSpotifyPreview] = useState<SpotifyImportPreviewData | null>(null);
  const [spotifyEditableName, setSpotifyEditableName] = useState('');

  const [soundcloudUrl, setSoundcloudUrl] = useState('');
  const [soundcloudPreviewUrl, setSoundcloudPreviewUrl] = useState('');
  const [isLoadingSoundcloud, setIsLoadingSoundcloud] = useState(false);
  const [soundcloudError, setSoundcloudError] = useState<string | null>(null);
  const [soundcloudPreview, setSoundcloudPreview] = useState<SoundCloudImportPreviewData | null>(
    null
  );
  const [soundcloudEditableName, setSoundcloudEditableName] = useState('');

  const [isMatchingExternal, setIsMatchingExternal] = useState(false);
  const [externalMatchProgress, setExternalMatchProgress] = useState({
    done: 0,
    total: 0,
    matched: 0,
  });
  const [externalImportSummary, setExternalImportSummary] =
    useState<ExternalImportSummary | null>(null);
  const [showUnmatchedTracks, setShowUnmatchedTracks] = useState(false);
  const [isRetryingUnmatched, setIsRetryingUnmatched] = useState(false);
  const externalAbortRef = useRef<AbortController | null>(null);

  const parsedUniversalTracks = useMemo(
    () => parseUniversalTrackList(universalRawText),
    [universalRawText]
  );

  const importBusy =
    isImporting ||
    isLoadingSpotify ||
    isLoadingSoundcloud ||
    isMatchingExternal ||
    isRetryingUnmatched;

  const isNodeOffline = () =>
    !isLocalOrigin() && useMonolithStore.getState().streamNodeStatus === 'offline';

  const openImportModal = () => {
    setImportError(null);
    setImportPreview(null);
    setSpotifyError(null);
    setSpotifyPreview(null);
    setSpotifyPreviewUrl('');
    setSoundcloudError(null);
    setSoundcloudPreview(null);
    setSoundcloudPreviewUrl('');
    setExternalImportSummary(null);
    setShowUnmatchedTracks(false);
    setImportAutoSync(true);
    setShowImportModal(true);
  };

  const closeImportModal = () => {
    if (importBusy) return;
    setShowImportModal(false);
    setImportPreview(null);
    setSpotifyPreview(null);
    setSoundcloudPreview(null);
    setExternalImportSummary(null);
    setShowUnmatchedTracks(false);
  };

  const switchImportTab = (tab: ImportTab) => {
    setImportTab(tab);
    setImportError(null);
    setSpotifyError(null);
    setSoundcloudError(null);
    setUniversalError(null);
  };

  const handleImportPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = importUrl.trim();
    if (!trimmed) return;
    if (isNodeOffline()) {
      setImportError(t('playlists.ytNodeOfflineError'));
      return;
    }

    setIsImporting(true);
    setImportError(null);
    try {
      const data = await fetchYoutubePlaylist(trimmed);
      const resolvedName = data.playlistName || t('playlists.ytDefaultImportedName');
      setImportPreview({
        playlistName: resolvedName,
        tracks: data.tracks,
        sourceUrl: trimmed,
        skippedUnavailableCount: data.skippedUnavailableCount,
      });
      setPreviewEditableName(resolvedName);
    } catch (err: unknown) {
      console.error('[IMPORT ERROR]', err);
      setImportError(
        err instanceof Error && err.message ? err.message : t('playlists.ytFetchError')
      );
    } finally {
      setIsImporting(false);
    }
  };

  const handleConfirmSavePreview = () => {
    if (!importPreview || importPreview.tracks.length === 0) return;
    const finalName = previewEditableName.trim() || importPreview.playlistName;
    const createdId = addImportedPlaylist(finalName, importPreview.tracks, {
      trainTaste: trainTasteOnImport,
      importSource: {
        provider: 'youtube',
        url: importPreview.sourceUrl,
        autoSync: importAutoSync,
        lastSyncedAt: Date.now(),
        knownSourceKeys: buildInitialKnownSourceKeys('youtube', importPreview.tracks),
      },
    });
    setImportUrl('');
    setImportPreview(null);
    setPreviewEditableName('');
    setShowImportModal(false);
    onPlaylistCreated(createdId);
  };

  const handleLoadSpotifyPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = spotifyUrl.trim();
    if (!trimmed) return;
    if (isNodeOffline()) {
      setSpotifyError(t('playlists.spotifyNodeOfflineError'));
      return;
    }

    setIsLoadingSpotify(true);
    setSpotifyError(null);
    setExternalImportSummary(null);
    try {
      const payload = await fetchSpotifyPlaylist(trimmed);
      setSpotifyPreview(payload);
      setSpotifyPreviewUrl(trimmed);
      setSpotifyEditableName(payload.title);
    } catch (err) {
      setSpotifyError(err instanceof Error ? err.message : t('playlists.spotifyLoadFailed'));
    } finally {
      setIsLoadingSpotify(false);
    }
  };

  const handleLoadSoundcloudPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = soundcloudUrl.trim();
    if (!trimmed) return;
    if (isNodeOffline()) {
      setSoundcloudError(t('playlists.soundcloudNodeOfflineError'));
      return;
    }

    setIsLoadingSoundcloud(true);
    setSoundcloudError(null);
    setExternalImportSummary(null);
    try {
      const payload = await fetchSoundCloudPlaylist(trimmed);
      setSoundcloudPreview(payload);
      setSoundcloudPreviewUrl(trimmed);
      setSoundcloudEditableName(payload.title);
    } catch (err) {
      setSoundcloudError(
        err instanceof Error ? err.message : t('playlists.soundcloudLoadFailed')
      );
    } finally {
      setIsLoadingSoundcloud(false);
    }
  };

  const handleCancelExternalMatch = () => {
    externalAbortRef.current?.abort();
  };

  const handleMatchAndImportExternal = async (opts: {
    tracks: SpotifyTrackPreviewItem[];
    totalTracks?: number;
    truncatedBySpotifyLimit?: boolean;
    finalName: string;
    coverUrl?: string;
    descriptionPrefix: string;
    sourceLabel: string;
    importSourceMeta?: {
      provider: PlaylistImportProvider;
      url: string;
      autoSync: boolean;
    };
    setError: (msg: string | null) => void;
    onComplete: () => void;
  }) => {
    if (opts.tracks.length === 0) return;
    if (isNodeOffline()) {
      opts.setError(t('playlists.externalNodeOfflineError', { source: opts.sourceLabel }));
      return;
    }

    const controller = new AbortController();
    externalAbortRef.current = controller;
    setIsMatchingExternal(true);
    opts.setError(null);
    setExternalImportSummary(null);
    setShowUnmatchedTracks(false);

    const total = opts.tracks.length;
    try {
      const resolvedSlots = await matchImportedTracksBatch(opts.tracks, {
        signal: controller.signal,
        keepUnmatchedAsCatalog: keepRareAsCatalog,
        onItemComplete: (done, batchTotal, matchedCount) => {
          setExternalMatchProgress({ done, total: batchTotal, matched: matchedCount });
        },
      });

      const partitioned = partitionMatchedExternalSlots(opts.tracks, resolvedSlots);
      if (controller.signal.aborted) {
        opts.setError(
          t('playlists.importCanceledPartial', { count: partitioned.matched.length })
        );
        return;
      }
      if (partitioned.matched.length === 0) {
        opts.setError(t('playlists.noExternalMatchesFound', { source: opts.sourceLabel }));
        return;
      }

      const newId = addImportedPlaylist(opts.finalName, partitioned.matched, {
        coverUrl: opts.coverUrl,
        trainTaste: trainTasteOnImport,
        description: t('playlists.externalMatchedDesc', {
          prefix: opts.descriptionPrefix,
          matched: partitioned.matched.length,
          total,
        }),
        ...(opts.importSourceMeta?.url
          ? {
              importSource: {
                provider: opts.importSourceMeta.provider,
                url: opts.importSourceMeta.url,
                autoSync: opts.importSourceMeta.autoSync,
                lastSyncedAt: Date.now(),
                knownSourceKeys: buildInitialKnownSourceKeys(
                  opts.importSourceMeta.provider,
                  opts.tracks
                ),
              },
            }
          : {}),
      });

      opts.onComplete();
      setExternalMatchProgress({ done: 0, total: 0, matched: 0 });
      onPlaylistCreated(newId);
      setExternalImportSummary({
        playlistId: newId,
        playlistName: opts.finalName,
        sourceLabel: opts.sourceLabel,
        loaded: total,
        totalTracks: opts.totalTracks,
        truncatedBySpotifyLimit: opts.truncatedBySpotifyLimit,
        matched: partitioned.matched.length,
        matchedYoutube: partitioned.matchedYoutube,
        matchedSoundcloud: partitioned.matchedSoundcloud,
        matchedCatalog: partitioned.matchedCatalog,
        unmatched: partitioned.unmatched,
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        opts.setError(t('playlists.matchingCanceled', { source: opts.sourceLabel }));
      } else {
        opts.setError(
          err instanceof Error
            ? err.message
            : t('playlists.externalImportFailed', { source: opts.sourceLabel })
        );
      }
    } finally {
      if (externalAbortRef.current === controller) externalAbortRef.current = null;
      setIsMatchingExternal(false);
    }
  };

  const handleRetryUnmatchedExternal = async () => {
    if (
      !externalImportSummary ||
      externalImportSummary.unmatched.length === 0 ||
      isRetryingUnmatched
    ) {
      return;
    }
    if (isNodeOffline()) {
      setSpotifyError(
        t('playlists.externalNodeOfflineError', { source: externalImportSummary.sourceLabel })
      );
      return;
    }

    const controller = new AbortController();
    externalAbortRef.current = controller;
    setIsRetryingUnmatched(true);

    const targets = [...externalImportSummary.unmatched];
    const stillUnmatched: SpotifyTrackPreviewItem[] = [];
    let addedCount = 0;
    let addedYoutube = 0;
    let addedSoundcloud = 0;
    let addedCatalog = 0;

    try {
      const results = await matchImportedTracksBatch(targets, {
        signal: controller.signal,
        keepUnmatchedAsCatalog: keepRareAsCatalog,
      });

      for (let i = 0; i < targets.length; i++) {
        const st = targets[i];
        const hit = results[i];
        if (hit) {
          if (addTrackToPlaylist(externalImportSummary.playlistId, hit)) {
            addedCount += 1;
            const bucket = classifyImportedTrackSource(hit);
            if (bucket === 'catalog') addedCatalog += 1;
            else if (bucket === 'soundcloud') addedSoundcloud += 1;
            else addedYoutube += 1;
          }
        } else {
          stillUnmatched.push(st);
        }
      }

      setExternalImportSummary((prev) =>
        prev
          ? {
              ...prev,
              matched: prev.matched + addedCount,
              matchedYoutube: prev.matchedYoutube + addedYoutube,
              matchedSoundcloud: prev.matchedSoundcloud + addedSoundcloud,
              matchedCatalog: prev.matchedCatalog + addedCatalog,
              unmatched: stillUnmatched,
            }
          : null
      );
    } finally {
      if (externalAbortRef.current === controller) externalAbortRef.current = null;
      setIsRetryingUnmatched(false);
    }
  };

  const handleMatchAndImportSpotify = () => {
    if (!spotifyPreview) return;
    return handleMatchAndImportExternal({
      tracks: spotifyPreview.tracks,
      totalTracks: spotifyPreview.totalTracks,
      truncatedBySpotifyLimit: spotifyPreview.truncatedBySpotifyLimit,
      finalName: spotifyEditableName.trim() || spotifyPreview.title,
      coverUrl: spotifyPreview.coverUrl,
      descriptionPrefix: t('playlists.importedFromSpotifyPrefix', {
        kind: spotifyPreview.kind,
        owner: spotifyPreview.ownerOrArtist,
      }),
      sourceLabel: 'Spotify',
      importSourceMeta: spotifyPreviewUrl
        ? { provider: 'spotify', url: spotifyPreviewUrl, autoSync: importAutoSync }
        : undefined,
      setError: setSpotifyError,
      onComplete: () => {
        setSpotifyUrl('');
        setSpotifyPreviewUrl('');
        setSpotifyPreview(null);
        setSpotifyEditableName('');
      },
    });
  };

  const handleMatchAndImportSoundcloud = () => {
    if (!soundcloudPreview) return;
    return handleMatchAndImportExternal({
      tracks: soundcloudPreview.tracks,
      finalName: soundcloudEditableName.trim() || soundcloudPreview.title,
      coverUrl: soundcloudPreview.coverUrl,
      descriptionPrefix: t('playlists.importedFromSoundcloudPrefix'),
      sourceLabel: 'SoundCloud',
      importSourceMeta: soundcloudPreviewUrl
        ? { provider: 'soundcloud', url: soundcloudPreviewUrl, autoSync: importAutoSync }
        : undefined,
      setError: setSoundcloudError,
      onComplete: () => {
        setSoundcloudUrl('');
        setSoundcloudPreviewUrl('');
        setSoundcloudPreview(null);
        setSoundcloudEditableName('');
      },
    });
  };

  const handleUniversalFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setUniversalRawText(content);
      setUniversalError(null);
      if (!universalPlaylistName.trim()) {
        const cleanFileName = stripPlaylistFileExtension(file.name);
        if (cleanFileName) setUniversalPlaylistName(cleanFileName);
      }
    } catch {
      setUniversalError(t('playlists.universalFileReadError'));
    }
    e.target.value = '';
  };

  const handleMatchAndImportUniversal = () => {
    if (parsedUniversalTracks.length === 0) return;
    return handleMatchAndImportExternal({
      tracks: parsedUniversalTracks.map((tr) => ({
        title: tr.title,
        artist: tr.artist,
        durationSec: tr.durationSec || 0,
      })),
      finalName: universalPlaylistName.trim() || t('playlists.universalDefaultName'),
      descriptionPrefix: t('playlists.importedFromTextCsvPrefix'),
      sourceLabel: 'Text / CSV',
      setError: setUniversalError,
      onComplete: () => {
        setUniversalRawText('');
        setUniversalPlaylistName('');
      },
    });
  };

  const switchSummaryToCsv = () => {
    setExternalImportSummary(null);
    setShowUnmatchedTracks(false);
    setSpotifyPreview(null);
    setSpotifyError(null);
    setImportTab('text');
  };

  const openImportedPlaylistAndClose = () => {
    if (!externalImportSummary) return;
    onPlaylistCreated(externalImportSummary.playlistId);
    setExternalImportSummary(null);
    setShowUnmatchedTracks(false);
    setShowImportModal(false);
  };

  return {
    showImportModal,
    importTab,
    importBusy,
    importAutoSync,
    setImportAutoSync,
    trainTasteOnImport,
    setTrainTasteOnImport,
    keepRareAsCatalog,
    setKeepRareAsCatalog,
    universalRawText,
    setUniversalRawText,
    universalPlaylistName,
    setUniversalPlaylistName,
    universalError,
    setUniversalError,
    parsedUniversalTracks,
    importUrl,
    setImportUrl,
    isImporting,
    importError,
    importPreview,
    setImportPreview,
    previewEditableName,
    setPreviewEditableName,
    spotifyUrl,
    setSpotifyUrl,
    isLoadingSpotify,
    spotifyError,
    setSpotifyError,
    spotifyPreview,
    setSpotifyPreview,
    spotifyEditableName,
    setSpotifyEditableName,
    soundcloudUrl,
    setSoundcloudUrl,
    isLoadingSoundcloud,
    soundcloudError,
    setSoundcloudError,
    soundcloudPreview,
    setSoundcloudPreview,
    soundcloudEditableName,
    setSoundcloudEditableName,
    isMatchingExternal,
    externalMatchProgress,
    externalImportSummary,
    showUnmatchedTracks,
    setShowUnmatchedTracks,
    isRetryingUnmatched,
    openImportModal,
    closeImportModal,
    switchImportTab,
    switchSummaryToCsv,
    openImportedPlaylistAndClose,
    handleImportPreview,
    handleConfirmSavePreview,
    handleLoadSpotifyPreview,
    handleLoadSoundcloudPreview,
    handleCancelExternalMatch,
    handleRetryUnmatchedExternal,
    handleMatchAndImportSpotify,
    handleMatchAndImportSoundcloud,
    handleUniversalFilePick,
    handleMatchAndImportUniversal,
  };
}

export type PlaylistImportController = ReturnType<typeof usePlaylistImport>;
