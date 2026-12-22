'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  ArrowLeft,
  Play,
  Shuffle,
  Disc3,
  ListMusic,
  Users,
  Loader2,
  AlertTriangle,
  RefreshCw,
  UserPlus,
  UserCheck,
  ChevronDown,
  ChevronUp,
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
import { splitCollabArtists, normalizeArtistForMatch } from '@/lib/artistUtils';
import { upgradeSafeBaseCoverUrl } from '@/lib/coverArt';
import { TrackTable } from './TrackTable';
import { useTranslation } from '@/lib/i18n';

interface ArtistAlbumItem {
  id: string;
  title: string;
  artist: string;
  year?: string;
  type?: string;
  coverUrl?: string;
  subtitle?: string;
  source?: 'youtube' | 'soundcloud';
  permalinkUrl?: string;
  trackCount?: number;
}

interface RelatedArtistItem {
  id: string;
  name: string;
  subscribers?: string;
  avatarUrl?: string;
  source?: 'youtube' | 'soundcloud' | 'merged';
  artistUrl?: string;
  scUserId?: string;
}

interface ArtistProfileData {
  id: string;
  scUserId?: string;
  name: string;
  description?: string;
  avatarUrl?: string;
  bannerUrl?: string;
  subscribers?: string;
  followersCount?: number;
  trackCount?: number;
  verified?: boolean;
  permalinkUrl?: string;
  source?: 'youtube' | 'soundcloud' | 'merged';
  topTracks: TrackItem[];
  allTracks?: TrackItem[];
  albums: ArtistAlbumItem[];
  playlists?: ArtistAlbumItem[];
  relatedArtists: RelatedArtistItem[];
}

export const ArtistView: React.FC = () => {
  const { t } = useTranslation();
  const {
    artistTarget,
    currentTrack,
    library,
    trackMetaById,
    trackMetaRevision,
    goBackFromEntityPage,
    openAlbumPage,
    openArtistPage,
    playTrack,
    setAutoRadio,
    followedArtists,
    toggleFollowArtist,
  } = useMonolithStore(
    useShallow((s) => ({
      artistTarget: s.artistTarget,
      currentTrack: s.currentTrack,
      library: s.library,
      trackMetaById: s.trackMetaById,
      trackMetaRevision: s.trackMetaRevision,
      goBackFromEntityPage: s.goBackFromEntityPage,
      openAlbumPage: s.openAlbumPage,
      openArtistPage: s.openArtistPage,
      playTrack: s.playTrack,
      setAutoRadio: s.setAutoRadio,
      followedArtists: s.followedArtists,
      toggleFollowArtist: s.toggleFollowArtist,
    }))
  );

  const [retryCount, setRetryCount] = useState(0);
  const hasArtistTarget = Boolean(
    artistTarget?.id || artistTarget?.name || artistTarget?.artistUrl
  );
  const requestKey = hasArtistTarget
    ? `${artistTarget?.id || ''}|${artistTarget?.name || ''}|${artistTarget?.source || ''}|${
        artistTarget?.artistUrl || ''
      }|${retryCount}`
    : null;
  const [fetchState, setFetchState] = useState<{
    key: string | null;
    profile: ArtistProfileData | null;
    error: string | null;
  }>({ key: null, profile: null, error: null });
  const [expandedBioKey, setExpandedBioKey] = useState<string | null>(null);
  const [showAllTracksKey, setShowAllTracksKey] = useState<string | null>(null);

  const isLoading = Boolean(requestKey && fetchState.key !== requestKey);
  const profile = fetchState.key === requestKey ? fetchState.profile : null;
  const error = fetchState.key === requestKey ? fetchState.error : null;
  const expandBio = Boolean(requestKey && expandedBioKey === requestKey);
  const showAllTracks = Boolean(requestKey && showAllTracksKey === requestKey);
  const setExpandBio = (next: boolean | ((prev: boolean) => boolean)) => {
    setExpandedBioKey((prevKey) => {
      const cur = Boolean(requestKey && prevKey === requestKey);
      const val = typeof next === 'function' ? next(cur) : next;
      return val ? requestKey : null;
    });
  };
  const setShowAllTracks = (next: boolean | ((prev: boolean) => boolean)) => {
    setShowAllTracksKey((prevKey) => {
      const cur = Boolean(requestKey && prevKey === requestKey);
      const val = typeof next === 'function' ? next(cur) : next;
      return val ? requestKey : null;
    });
  };
  const artistLoadErrorText = t('entity.artistLoadError');

  useEffect(() => {
    if (!requestKey) return;

    let cancelled = false;

    async function loadArtist() {
      try {
        const params = new URLSearchParams();
        if (artistTarget?.id) params.set('id', artistTarget.id);
        if (artistTarget?.name) params.set('name', artistTarget.name);
        if (artistTarget?.source) params.set('source', artistTarget.source);
        if (artistTarget?.artistUrl) params.set('artistUrl', artistTarget.artistUrl);

        const res = await fetch(resolveApiUrl(`/api/music/artist?${params.toString()}`));
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload?.error || `HTTP ${res.status}`);
        }
        const data = (await res.json()) as ArtistProfileData;
        if (!cancelled) {
          setFetchState({ key: requestKey, profile: data, error: null });
        }
      } catch (err) {
        if (!cancelled) {
          setFetchState({
            key: requestKey,
            profile: null,
            error: err instanceof Error ? err.message : artistLoadErrorText,
          });
        }
      }
    }

    void loadArtist();
    return () => {
      cancelled = true;
    };
  }, [
    requestKey,
    artistTarget?.id,
    artistTarget?.name,
    artistTarget?.source,
    artistTarget?.artistUrl,
    artistLoadErrorText,
  ]);

  const syncTrackList = (rawTracks: TrackItem[]): TrackItem[] => {
    if (rawTracks.length === 0) return rawTracks;
    const libraryMap = new Map(library.map((tr) => [tr.id, tr]));
    return rawTracks.map((track) => {
      const isCurr = currentTrack?.id === track.id;
      const libTrack = libraryMap.get(track.id);
      const reactiveMeta = getTrackMetaFromMap(trackMetaById, track.id);
      const currDuration =
        isCurr && currentTrack && Number.isFinite(currentTrack.duration) && currentTrack.duration > 0
          ? Math.round(currentTrack.duration)
          : 0;
      const cachedDuration =
        (reactiveMeta?.duration && reactiveMeta.duration > 0 ? reactiveMeta.duration : 0) ||
        (getCachedDuration(track.id) ?? 0);
      const libDuration =
        libTrack && Number.isFinite(libTrack.duration) && libTrack.duration > 0
          ? Math.round(libTrack.duration)
          : 0;
      const nextDuration =
        currDuration > 0 && (!track.duration || Math.abs(track.duration - currDuration) >= 2)
          ? currDuration
          : cachedDuration > 0
          ? cachedDuration
          : !track.duration && libDuration > 0
          ? libDuration
          : track.duration;
      const currBpm = isCurr && currentTrack ? resolveVerifiedTrackBpm(currentTrack) : 0;
      const libBpm = libTrack ? resolveVerifiedTrackBpm(libTrack) : 0;
      const reactiveBpm = reactiveMeta?.bpm && reactiveMeta.bpm > 0 ? reactiveMeta.bpm : 0;
      const nextBpm =
        currBpm > 0
          ? currBpm
          : reactiveBpm > 0
          ? reactiveBpm
          : getCachedBpm(track.id) ?? (libBpm > 0 ? libBpm : resolveVerifiedTrackBpm(track));

      if (nextDuration === track.duration && nextBpm === track.bpm) {
        return track;
      }
      return {
        ...track,
        duration: nextDuration,
        bpm: nextBpm,
      };
    });
  };

  const syncedTopTracks = useMemo(
    () => syncTrackList(profile?.topTracks || []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      profile?.topTracks,
      currentTrack?.id,
      currentTrack?.duration,
      currentTrack?.bpm,
      library,
      trackMetaById,
      trackMetaRevision,
    ]
  );

  const syncedAllTracks = useMemo(() => {
    const raw =
      profile?.allTracks && profile.allTracks.length > 0
        ? profile.allTracks
        : profile?.topTracks || [];
    return syncTrackList(raw);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    profile?.allTracks,
    profile?.topTracks,
    currentTrack?.id,
    currentTrack?.duration,
    currentTrack?.bpm,
    library,
    trackMetaById,
    trackMetaRevision,
  ]);

  const canExpandTracks = syncedAllTracks.length > 10;
  const displayedArtistTracks = useMemo(() => {
    if (!canExpandTracks) return syncedAllTracks;
    return showAllTracks ? syncedAllTracks : syncedTopTracks.slice(0, 10);
  }, [canExpandTracks, showAllTracks, syncedAllTracks, syncedTopTracks]);

  const handlePlayTopTracks = () => {
    const queue = showAllTracks ? syncedAllTracks : syncedTopTracks;
    if (!queue.length) return;
    playTrack(queue[0], 0, queue);
  };

  const handleShuffleArtistRadio = () => {
    const pool = syncedAllTracks.length > 0 ? syncedAllTracks : syncedTopTracks;
    if (!pool.length) return;
    const shuffled = [...pool];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    setAutoRadio(true);
    playTrack(shuffled[0], 0, shuffled);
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

        {artistTarget?.name && (
          <span className="text-xs font-mono uppercase tracking-widest text-white/65 truncate">
            {t('entity.artistNodePrefix', { name: artistTarget.name })}
          </span>
        )}
      </div>

      {/* Loading Skeleton */}
      {isLoading && (
        <div className="p-8 rounded-[var(--radius-lg)] glass-panel flex items-center justify-center gap-3 text-xs font-mono text-white/70">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
          <span>{t('entity.loadingArtist')}</span>
        </div>
      )}

      {/* Error State */}
      {!isLoading && error && (
        <div className="p-6 rounded-[var(--radius-lg)] glass-panel border border-red-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-display font-bold text-white">{t('entity.artistUnavailableTitle')}</h3>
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

      {/* Artist Content */}
      {!isLoading && !error && profile && (
        <>
          {/* Hero Card */}
          <div className="relative overflow-hidden rounded-[var(--radius-lg)] glass-panel border border-[var(--border-subtle)] p-5 sm:p-8 shadow-2xl">
            {(profile.bannerUrl || profile.avatarUrl) && (
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-cover bg-center opacity-15 pointer-events-none"
                style={{
                  backgroundImage: `url(${upgradeSafeBaseCoverUrl(
                    profile.bannerUrl || profile.avatarUrl,
                    'xl'
                  )})`,
                }}
              />
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-[var(--bg-base)]/95 via-[var(--bg-surface)]/70 to-transparent pointer-events-none" />

            <div className="relative z-10 flex flex-col sm:flex-row items-center sm:items-end gap-5 sm:gap-7">
              <div className="shrink-0">
                <CoverArt
                  seed={profile.name.length * 37}
                  coverUrl={profile.avatarUrl}
                  size={136}
                  quality="lg"
                  className="rounded-full border-2 border-[var(--border-active)] shadow-[var(--glow-shadow)]"
                  alt={profile.name}
                />
              </div>

              <div className="flex-1 min-w-0 text-center sm:text-left space-y-2.5">
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                  <span className="text-xs font-mono uppercase tracking-[0.2em] text-[var(--accent)] font-bold">
                    {profile.source === 'soundcloud'
                      ? t('entity.soundcloudArtistTag')
                      : t('entity.verifiedArtistTag')}
                  </span>
                  {(profile.source === 'soundcloud' || profile.source === 'merged') && (
                    <span className="px-1.5 py-0.5 rounded-[var(--radius-sm)] text-xs font-mono uppercase tracking-wider bg-white/[0.08] border border-white/15 text-white/75">
                      {profile.source === 'merged' ? 'YT + SC' : 'SC'}
                    </span>
                  )}
                </div>
                <h2 className="font-display text-2xl sm:text-4xl font-black tracking-tight text-white truncate">
                  {profile.name}
                </h2>
                {(() => {
                  const collabParts = splitCollabArtists(artistTarget?.name || '');
                  if (collabParts.length <= 1) return null;
                  const activeNorm = normalizeArtistForMatch(profile.name);
                  return (
                    <div className="flex flex-wrap items-center justify-center sm:justify-start gap-1.5 pt-0.5">
                      {collabParts.map((part) => {
                        const isActivePart = normalizeArtistForMatch(part) === activeNorm;
                        return (
                          <button
                            key={part}
                            type="button"
                            onClick={() => openArtistPage({ name: part })}
                            className={`px-2.5 py-0.5 rounded-full text-xs font-mono border transition-colors ${
                              isActivePart
                                ? 'bg-[var(--accent)]/20 border-[var(--border-active)] text-[var(--accent)] font-semibold'
                                : 'bg-white/[0.05] border-[var(--border-subtle)] text-white/75 hover:text-white hover:border-[var(--border-active)]'
                            }`}
                          >
                            {part}
                          </button>
                        );
                      })}
                    </div>
                  );
                })()}
                {profile.subscribers && (
                  <p className="text-xs font-mono text-white/60">{profile.subscribers}</p>
                )}

                {profile.description && (
                  <div className="max-w-2xl">
                    <p
                      className={`text-xs text-white/65 leading-relaxed ${
                        expandBio ? '' : 'line-clamp-2'
                      }`}
                    >
                      {profile.description}
                    </p>
                    {profile.description.length > 140 && (
                      <button
                        type="button"
                        onClick={() => setExpandBio((b) => !b)}
                        className="mt-1 text-xs font-mono uppercase text-[var(--accent)] hover:underline"
                      >
                        {expandBio ? t('entity.showLessBtn') : t('entity.readBioBtn')}
                      </button>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={handlePlayTopTracks}
                    disabled={syncedTopTracks.length === 0 && syncedAllTracks.length === 0}
                    className="flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 transition-all disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>{t('entity.playTopTracksBtn')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleShuffleArtistRadio}
                    disabled={syncedTopTracks.length === 0 && syncedAllTracks.length === 0}
                    className="flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs font-mono text-white transition-all disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <Shuffle className="w-3.5 h-3.5" />
                    <span>{t('entity.shuffleArtistRadioBtn')}</span>
                  </button>

                  {(() => {
                    const isFollowing = followedArtists.some(
                      (a) => a.name.trim().toLowerCase() === profile.name.trim().toLowerCase()
                    );
                    return (
                      <button
                        type="button"
                        onClick={() =>
                          toggleFollowArtist({
                            id: profile.id,
                            name: profile.name,
                            thumbnail: profile.avatarUrl,
                            source: profile.source,
                            artistUrl: profile.permalinkUrl,
                          })
                        }
                        className={`flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] border text-xs font-mono font-bold transition-all ${
                          isFollowing
                            ? 'bg-[var(--accent)]/20 border-[var(--border-active)] text-[var(--accent)]'
                            : 'bg-white/[0.06] hover:bg-white/[0.12] border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white'
                        }`}
                      >
                        {isFollowing ? (
                          <>
                            <UserCheck className="w-3.5 h-3.5" />
                            <span>{t('entity.followingArtistBtn')}</span>
                          </>
                        ) : (
                          <>
                            <UserPlus className="w-3.5 h-3.5" />
                            <span>{t('entity.followArtistBtn')}</span>
                          </>
                        )}
                      </button>
                    );
                  })()}
                </div>
              </div>
            </div>
          </div>

          {/* Top / All Tracks */}
          {displayedArtistTracks.length > 0 && (
            <div className="space-y-2.5">
              <TrackTable
                tracks={displayedArtistTracks}
                title={
                  showAllTracks
                    ? t('entity.allTracksTitle', { name: profile.name })
                    : t('entity.topTracksTitle', { name: profile.name })
                }
              />
              {canExpandTracks && (
                <div className="flex justify-center pt-1">
                  <button
                    type="button"
                    onClick={() => setShowAllTracks((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-white/[0.1] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs font-mono text-white/80 hover:text-white transition-all"
                  >
                    {showAllTracks ? (
                      <>
                        <ChevronUp className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('entity.showTopTracksBtn')}</span>
                      </>
                    ) : (
                      <>
                        <ChevronDown className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>
                          {t('entity.showAllTracksBtn', { count: syncedAllTracks.length })}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Albums & Singles Shelf */}
          {profile.albums.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center gap-2 px-1">
                <Disc3 className="w-4 h-4 text-[var(--accent)]" />
                <h3 className="font-display text-sm font-bold tracking-wide text-white uppercase">
                  {t('entity.albumsSinglesTitle')}
                </h3>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4">
                {profile.albums.map((album) => (
                  <button
                    key={album.id}
                    type="button"
                    onClick={() => openAlbumPage(album.id)}
                    className="group text-left p-3 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-active)] hover:bg-white/[0.05] transition-all flex flex-col gap-2.5"
                  >
                    <div className="relative w-full aspect-square flex items-center justify-center overflow-hidden rounded-[var(--radius-sm)] bg-black/50">
                      <CoverArt
                        seed={album.title.length * 19}
                        coverUrl={album.coverUrl}
                        size={160}
                        quality="md"
                        className="w-full h-full group-hover:scale-105 transition-transform duration-300"
                        alt={album.title}
                      />
                      {album.source === 'soundcloud' && (
                        <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-[var(--radius-sm)] text-xs font-mono uppercase bg-black/75 border border-white/15 text-white/80">
                          SC
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 w-full">
                      <div className="text-xs font-display font-semibold text-white truncate group-hover:text-[var(--accent)] transition-colors">
                        {album.title}
                      </div>
                      <div className="text-xs font-mono text-white/65 truncate mt-0.5">
                        {album.subtitle ||
                          [album.year, album.type].filter(Boolean).join(' • ') ||
                          t('entity.releaseFallback')}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Playlists & Sets Shelf (SoundCloud sets / artist playlists) */}
          {Array.isArray(profile.playlists) && profile.playlists.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center gap-2 px-1">
                <ListMusic className="w-4 h-4 text-[var(--accent)]" />
                <h3 className="font-display text-sm font-bold tracking-wide text-white uppercase">
                  {t('entity.playlistsSetsTitle')}
                </h3>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4">
                {profile.playlists.map((pl) => (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={() => openAlbumPage(pl.id)}
                    className="group text-left p-3 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-active)] hover:bg-white/[0.05] transition-all flex flex-col gap-2.5"
                  >
                    <div className="relative w-full aspect-square flex items-center justify-center overflow-hidden rounded-[var(--radius-sm)] bg-black/50">
                      <CoverArt
                        seed={pl.title.length * 29}
                        coverUrl={pl.coverUrl}
                        size={160}
                        quality="md"
                        className="w-full h-full group-hover:scale-105 transition-transform duration-300"
                        alt={pl.title}
                      />
                      {pl.source === 'soundcloud' && (
                        <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-[var(--radius-sm)] text-xs font-mono uppercase bg-black/75 border border-white/15 text-white/80">
                          SC
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 w-full">
                      <div className="text-xs font-display font-semibold text-white truncate group-hover:text-[var(--accent)] transition-colors">
                        {pl.title}
                      </div>
                      <div className="text-xs font-mono text-white/65 truncate mt-0.5">
                        {pl.subtitle ||
                          [pl.year, pl.type].filter(Boolean).join(' • ') ||
                          t('common.playlist')}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Related Artists Shelf */}
          {profile.relatedArtists.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center gap-2 px-1">
                <Users className="w-4 h-4 text-[var(--accent)]" />
                <h3 className="font-display text-sm font-bold tracking-wide text-white uppercase">
                  {t('entity.fansAlsoListenTitle')}
                </h3>
              </div>

              <div className="flex items-stretch gap-3 overflow-x-auto pb-2 scrollbar-none">
                {profile.relatedArtists.map((rel) => (
                  <button
                    key={rel.id}
                    type="button"
                    onClick={() =>
                      openArtistPage({
                        id: rel.id,
                        name: rel.name,
                        source: rel.source === 'soundcloud' ? 'soundcloud' : 'auto',
                        artistUrl: rel.artistUrl,
                      })
                    }
                    className="group shrink-0 w-36 p-3 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-active)] hover:bg-white/[0.05] transition-all flex flex-col items-center text-center gap-2"
                  >
                    <CoverArt
                      seed={rel.name.length * 23}
                      coverUrl={rel.avatarUrl}
                      size={88}
                      className="rounded-full group-hover:scale-105 transition-transform duration-300"
                      alt={rel.name}
                    />
                    <div className="w-full min-w-0">
                      <div className="flex items-center justify-center gap-1 min-w-0">
                        <span className="text-xs font-display font-semibold text-white truncate group-hover:text-[var(--accent)]">
                          {rel.name}
                        </span>
                        {rel.source === 'soundcloud' && (
                          <span className="font-mono text-xs px-1 py-0.2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-white/[0.05] text-white/60 shrink-0">
                            SC
                          </span>
                        )}
                      </div>
                      {rel.subscribers && (
                        <div className="text-xs font-mono text-white/65 truncate mt-0.5">
                          {rel.subscribers}
                        </div>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
};

export default ArtistView;
