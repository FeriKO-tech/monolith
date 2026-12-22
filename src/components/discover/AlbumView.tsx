'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  ArrowLeft,
  Play,
  FolderPlus,
  Check,
  Loader2,
  AlertTriangle,
  RefreshCw,
  Disc3,
  Search,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import {
  getCachedBpm,
  getCachedDuration,
  getTrackMetaFromMap,
  resolveVerifiedTrackBpm,
} from '@/lib/bpmDetector';
import { resolveApiUrl } from '@/lib/streamNode';
import { CoverArt } from '@/components/ui/CoverArt';
import { ArtistLinks } from '@/components/ui/ArtistLinks';
import { upgradeSafeBaseCoverUrl } from '@/lib/coverArt';
import { TrackTable } from './TrackTable';
import { useTranslation } from '@/lib/i18n';

interface AlbumDetailData {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
  year?: string;
  subtitle?: string;
  coverUrl?: string;
  source?: 'youtube' | 'soundcloud';
  isPlaylist?: boolean;
  permalinkUrl?: string;
  tracksUnavailable?: boolean;
  tracks: TrackItem[];
}

export const AlbumView: React.FC = () => {
  const { t, formatTracksCount } = useTranslation();
  const {
    albumTargetId,
    currentTrack,
    library,
    trackMetaById,
    trackMetaRevision,
    goBackFromEntityPage,
    openArtistPage,
    playTrack,
    addImportedPlaylist,
    setActivePage,
  } = useMonolithStore(
    useShallow((s) => ({
      albumTargetId: s.albumTargetId,
      currentTrack: s.currentTrack,
      library: s.library,
      trackMetaById: s.trackMetaById,
      trackMetaRevision: s.trackMetaRevision,
      goBackFromEntityPage: s.goBackFromEntityPage,
      openArtistPage: s.openArtistPage,
      playTrack: s.playTrack,
      addImportedPlaylist: s.addImportedPlaylist,
      setActivePage: s.setActivePage,
    }))
  );

  const [retryCount, setRetryCount] = useState(0);
  const requestKey = albumTargetId ? `${albumTargetId}:${retryCount}` : null;
  const [fetchState, setFetchState] = useState<{
    key: string | null;
    album: AlbumDetailData | null;
    error: string | null;
  }>({ key: null, album: null, error: null });
  const [savedForKey, setSavedForKey] = useState<string | null>(null);

  const isLoading = Boolean(requestKey && fetchState.key !== requestKey);
  const album = fetchState.key === requestKey ? fetchState.album : null;
  const error = fetchState.key === requestKey ? fetchState.error : null;
  const savedNotice = Boolean(requestKey && savedForKey === requestKey);
  const setSavedNotice = (next: boolean) => setSavedForKey(next ? requestKey : null);
  const albumLoadErrorText = t('entity.albumLoadError');

  useEffect(() => {
    if (!albumTargetId || !requestKey) return;

    let cancelled = false;

    async function loadAlbum() {
      try {
        const res = await fetch(
          resolveApiUrl(`/api/music/album?id=${encodeURIComponent(albumTargetId!)}`)
        );
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload?.error || `HTTP ${res.status}`);
        }
        const data = (await res.json()) as AlbumDetailData;
        if (!cancelled) {
          setFetchState({ key: requestKey, album: data, error: null });
        }
      } catch (err) {
        if (!cancelled) {
          setFetchState({
            key: requestKey,
            album: null,
            error: err instanceof Error ? err.message : albumLoadErrorText,
          });
        }
      }
    }

    void loadAlbum();
    return () => {
      cancelled = true;
    };
  }, [albumTargetId, requestKey, albumLoadErrorText]);

  const albumTracks = album?.tracks;

  const syncedTracks = useMemo(() => {
    if (!albumTracks || trackMetaRevision < 0) return [];
    const libraryMap = new Map(library.map((item) => [item.id, item]));
    return albumTracks.map((tr) => {
      const isCurr = currentTrack?.id === tr.id;
      const libTrack = libraryMap.get(tr.id);
      const reactiveMeta = getTrackMetaFromMap(trackMetaById, tr.id);
      const currDuration =
        isCurr && currentTrack && Number.isFinite(currentTrack.duration) && currentTrack.duration > 0
          ? Math.round(currentTrack.duration)
          : 0;
      const cachedDuration =
        (reactiveMeta?.duration && reactiveMeta.duration > 0 ? reactiveMeta.duration : 0) ||
        (getCachedDuration(tr.id) ?? 0);
      const libDuration =
        libTrack && Number.isFinite(libTrack.duration) && libTrack.duration > 0
          ? Math.round(libTrack.duration)
          : 0;
      const nextDuration =
        currDuration > 0 && (!tr.duration || Math.abs(tr.duration - currDuration) >= 2)
          ? currDuration
          : cachedDuration > 0
          ? cachedDuration
          : !tr.duration && libDuration > 0
          ? libDuration
          : tr.duration;
      const currBpm = isCurr && currentTrack ? resolveVerifiedTrackBpm(currentTrack) : 0;
      const libBpm = libTrack ? resolveVerifiedTrackBpm(libTrack) : 0;
      const reactiveBpm = reactiveMeta?.bpm && reactiveMeta.bpm > 0 ? reactiveMeta.bpm : 0;
      const nextBpm =
        currBpm > 0
          ? currBpm
          : reactiveBpm > 0
          ? reactiveBpm
          : getCachedBpm(tr.id) ?? (libBpm > 0 ? libBpm : resolveVerifiedTrackBpm(tr));

      if (nextDuration === tr.duration && nextBpm === tr.bpm) {
        return tr;
      }
      return {
        ...tr,
        duration: nextDuration,
        bpm: nextBpm,
      };
    });
  }, [
    albumTracks,
    currentTrack,
    library,
    trackMetaById,
    trackMetaRevision,
  ]);

  const handlePlayAlbum = () => {
    if (!syncedTracks.length) return;
    playTrack(syncedTracks[0], 0, syncedTracks);
  };

  const handleSaveAsPlaylist = () => {
    if (!syncedTracks.length) return;
    addImportedPlaylist(`${album!.title} - ${album!.artist}`, syncedTracks);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2500);
  };

  const handleSearchRelease = () => {
    if (!album) return;
    const query = [album.artist, album.title]
      .map((s) => (s || '').trim())
      .filter(Boolean)
      .join(' ');
    if (!query) return;
    setActivePage('discover');
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('monolith-search-query', { detail: query }));
    }, 60);
  };

  return (
    <div className="space-y-6">
      {/* Top Navigation Row */}
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={goBackFromEntityPage}
          className="flex items-center gap-2 px-3 py-1.5 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-white/[0.1] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs font-mono text-white/80 hover:text-white transition-all"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>{t('entity.backBtn')}</span>
        </button>

        <span className="text-xs font-mono uppercase tracking-widest text-white/65 truncate">
          {t('entity.releasePrefix', { title: album?.title || albumTargetId || '' })}
        </span>
      </div>

      {isLoading && (
        <div className="p-8 rounded-[var(--radius-lg)] glass-panel flex items-center justify-center gap-3 text-xs font-mono text-white/70">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
          <span>{t('entity.loadingAlbum')}</span>
        </div>
      )}

      {!isLoading && error && (
        <div className="p-6 rounded-[var(--radius-lg)] glass-panel border border-red-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-display font-bold text-white">{t('entity.albumUnavailableTitle')}</h3>
              <p className="text-xs font-mono text-white/60 mt-1">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setRetryCount((c) => c + 1)}
            className="flex items-center gap-2 px-3.5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{t('entity.retryBtn')}</span>
          </button>
        </div>
      )}

      {!isLoading && !error && album && (
        <>
          {/* Album Hero Card */}
          <div className="relative overflow-hidden rounded-[var(--radius-lg)] glass-panel border border-[var(--border-subtle)] p-5 sm:p-8 shadow-2xl">
            {album.coverUrl && (
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-cover bg-center opacity-20 blur-2xl scale-110 pointer-events-none"
                style={{ backgroundImage: `url(${upgradeSafeBaseCoverUrl(album.coverUrl, 'lg')})` }}
              />
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-[var(--bg-base)]/95 via-[var(--bg-surface)]/70 to-transparent pointer-events-none" />

            <div className="relative z-10 flex flex-col sm:flex-row items-center sm:items-end gap-5 sm:gap-7">
              <CoverArt
                seed={album.title.length * 41}
                coverUrl={album.coverUrl}
                size={156}
                quality="lg"
                className="rounded-[var(--radius-md)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] shrink-0"
                alt={album.title}
              />

              <div className="flex-1 min-w-0 text-center sm:text-left space-y-2.5">
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                  <span className="text-xs font-mono uppercase tracking-[0.2em] text-[var(--accent)] font-bold">
                    {album.isPlaylist ? t('entity.playlistSetTag') : t('entity.albumReleaseTag')}
                  </span>
                  {album.source === 'soundcloud' && (
                    <span className="px-1.5 py-0.5 rounded-[var(--radius-sm)] text-xs font-mono uppercase tracking-wider bg-white/[0.08] border border-white/15 text-white/75">
                      SC
                    </span>
                  )}
                </div>
                <h2 className="font-display text-2xl sm:text-3xl font-black tracking-tight text-white line-clamp-2">
                  {album.title}
                </h2>
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 text-xs font-mono text-white/70">
                  <ArtistLinks
                    artist={album.artist}
                    onOpenArtist={(name) => {
                      const samePrimary =
                        name.trim().toLowerCase() === (album.artist || '').trim().toLowerCase();
                      openArtistPage({
                        id: samePrimary ? album.artistId : undefined,
                        name,
                        source:
                          samePrimary && album.source === 'soundcloud' ? 'soundcloud' : 'auto',
                        artistUrl: samePrimary ? album.artistUrl : undefined,
                      });
                    }}
                    className="text-white font-semibold"
                    buttonClassName="hover:text-[var(--accent)] hover:underline transition-colors"
                  />
                  {album.year && (
                    <>
                      <span className="text-white/65">•</span>
                      <span>{album.year}</span>
                    </>
                  )}
                  <span className="text-white/65">•</span>
                  <span>{formatTracksCount(album.tracks.length)}</span>
                </div>

                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={handlePlayAlbum}
                    disabled={syncedTracks.length === 0}
                    className="flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 transition-all disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>
                      {album.isPlaylist ? t('discover.playPlaylist') : t('entity.playAlbumBtn')}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={handleSaveAsPlaylist}
                    disabled={syncedTracks.length === 0}
                    className="flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs font-mono text-white transition-all disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    {savedNotice ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span className="text-[var(--accent)]">{t('entity.savedToPlaylists')}</span>
                      </>
                    ) : (
                      <>
                        <FolderPlus className="w-3.5 h-3.5" />
                        <span>{t('entity.saveAsPlaylist')}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {syncedTracks.length > 0 ? (
            <TrackTable
              tracks={syncedTracks}
              title={t('entity.tracklistTitle', { title: album.title })}
            />
          ) : (
            <div className="p-8 rounded-[var(--radius-lg)] glass-panel border border-[var(--border-subtle)] text-center space-y-3">
              <div className="w-12 h-12 rounded-full bg-white/[0.05] border border-[var(--border-subtle)] flex items-center justify-center mx-auto text-[var(--accent)]">
                <Disc3 className="w-5 h-5" />
              </div>
              <div className="space-y-1 max-w-md mx-auto">
                <h3 className="font-display font-bold text-sm text-white">
                  {t('entity.albumEmptyTitle')}
                </h3>
                <p className="text-xs font-mono text-white/70 leading-relaxed">
                  {t('entity.albumEmptyDesc')}
                </p>
              </div>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={handleSearchRelease}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 transition-all"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>{t('entity.searchReleaseBtn')}</span>
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default AlbumView;
