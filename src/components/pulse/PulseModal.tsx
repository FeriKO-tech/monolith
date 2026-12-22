'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  Activity,
  X,
  Clock,
  Music,
  Flame,
  Sun,
  Sunset,
  Moon,
  Sparkles,
  Play,
  User,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import {
  getPulseSnapshot,
  PulseSnapshot,
  PulseTrackStat,
  TimeOfDayBucket,
} from '@/lib/tasteEngine';
import { generateSyntheticWaveform } from '@/lib/waveformUtils';
import { CoverArt } from '@/components/ui/CoverArt';
import { useTranslation } from '@/lib/i18n';
import { MonolitikHelpButton } from '@/components/onboarding/MonolitikHelpButton';

const BUCKET_KEYS: Record<
  TimeOfDayBucket,
  {
    labelKey: 'pulse.morning' | 'pulse.afternoon' | 'pulse.evening' | 'pulse.night';
    rangeKey:
      | 'pulse.rangeMorning'
      | 'pulse.rangeAfternoon'
      | 'pulse.rangeEvening'
      | 'pulse.rangeNight';
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  morning: { labelKey: 'pulse.morning', rangeKey: 'pulse.rangeMorning', icon: Sun },
  afternoon: { labelKey: 'pulse.afternoon', rangeKey: 'pulse.rangeAfternoon', icon: Sunset },
  evening: { labelKey: 'pulse.evening', rangeKey: 'pulse.rangeEvening', icon: Sparkles },
  night: { labelKey: 'pulse.night', rangeKey: 'pulse.rangeNight', icon: Moon },
};

export const PulseModal: React.FC = () => {
  const {
    isPulseModalOpen,
    setPulseModalOpen,
    authUser,
    library,
    playlists,
    playTrack,
    openArtistPage,
  } = useMonolithStore(
    useShallow((s) => ({
      isPulseModalOpen: s.isPulseModalOpen,
      setPulseModalOpen: s.setPulseModalOpen,
      authUser: s.authUser,
      library: s.library,
      playlists: s.playlists,
      playTrack: s.playTrack,
      openArtistPage: s.openArtistPage,
    }))
  );
  const { t, formatDurationHuman, formatDaysCount, formatPlaysCount, formatTracksCount } =
    useTranslation();

  const [tasteRev, setTasteRev] = useState(0);

  useEffect(() => {
    if (!isPulseModalOpen) return;
    const handleUpdate = () => setTasteRev((v) => v + 1);
    window.addEventListener('monolith-taste-updated', handleUpdate);
    return () => window.removeEventListener('monolith-taste-updated', handleUpdate);
  }, [isPulseModalOpen]);

  const snapshot = useMemo<PulseSnapshot | null>(() => {
    void tasteRev;
    if (!isPulseModalOpen) return null;
    return getPulseSnapshot();
  }, [isPulseModalOpen, tasteRev]);

  const toPlayableTrack = (stat: PulseTrackStat): TrackItem => {
    const existing =
      library.find((t) => t.id === stat.id) ||
      playlists.flatMap((p) => p.tracks).find((t) => t.id === stat.id);
    if (existing) return existing;

    const ytMatch = stat.id.startsWith('yt-') ? stat.id.slice(3) : null;
    const resolvedSource = stat.source || (ytMatch ? 'youtube' : stat.id.startsWith('audius-') ? 'audius' : 'youtube');
    const resolvedStreamUrl =
      stat.streamUrl || (ytMatch ? `/api/music/youtube/stream?v=${ytMatch}` : undefined);

    return {
      id: stat.id,
      title: stat.title,
      artist: stat.artist,
      album: 'ECHOLITH Pulse',
      genre: 'Personal Mix',
      bpm: 0,
      duration: stat.duration && stat.duration > 0 ? Math.round(stat.duration) : 0,
      mood: { x: 0.5, y: 0.5 },
      tags: ['atmospheric'],
      coverSeed: stat.id.split('').reduce((a, c) => a + c.charCodeAt(0), 0),
      coverUrl:
        stat.coverUrl ||
        (ytMatch ? `https://i.ytimg.com/vi/${ytMatch}/hqdefault.jpg` : undefined),
      waveform: generateSyntheticWaveform(stat.id, 100),
      streamUrl: resolvedStreamUrl,
      source: resolvedSource,
    };
  };

  const handlePlayTopMix = () => {
    if (!snapshot || snapshot.topMixTracks.length === 0) return;
    const playable = snapshot.topMixTracks
      .map(toPlayableTrack)
      .filter((t) => Boolean(t.streamUrl || t.buffer || t.isLocal));
    if (playable.length === 0) return;
    playTrack(playable[0], 0, playable);
    setPulseModalOpen(false);
  };

  const handleArtistClick = (artistName: string) => {
    setPulseModalOpen(false);
    openArtistPage({ name: artistName });
  };

  const handleTrackClick = (stat: PulseTrackStat) => {
    const playable = toPlayableTrack(stat);
    if (!playable.streamUrl && !playable.buffer && !playable.isLocal) return;
    playTrack(playable);
    setPulseModalOpen(false);
  };

  const buckets = snapshot
    ? (['morning', 'afternoon', 'evening', 'night'] as TimeOfDayBucket[])
    : [];
  const totalBucketSec = snapshot
    ? Math.max(
        1,
        Object.values(snapshot.timeBuckets).reduce((acc, v) => acc + v, 0)
      )
    : 1;

  return (
    <AnimatePresence>
      {isPulseModalOpen && (
        <div
          className="fixed inset-0 z-[75] flex items-end sm:items-center justify-center p-0 sm:p-6 bg-black/80 select-none"
          onClick={() => setPulseModalOpen(false)}
        >
          <motion.div
            data-mobile-sheet="true"
            initial={{ opacity: 0, scale: 0.96, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 20 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-3xl max-h-[90dvh] sm:max-h-[88dvh] overflow-y-auto overscroll-contain rounded-t-[24px] sm:rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border-t sm:border border-[var(--border-active)] shadow-[var(--glow-shadow)] p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-6 space-y-6"
          >
            {/* Mobile Sheet Handle */}
            <div className="sm:hidden flex justify-center -mt-2 pb-0.5" aria-hidden="true">
              <div className="w-10 h-1 rounded-full bg-white/20" />
            </div>

            {/* Header */}
            <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <Activity className="w-5 h-5 text-[var(--accent)] shrink-0" />
                  <h2 className="font-display font-black text-xl tracking-tight text-white">
                    {t('pulse.title')}
                  </h2>
                  <span className="px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] font-mono text-xs uppercase">
                    {t('pulse.badge')}
                  </span>
                </div>
                <p className="text-xs font-mono text-white/65 flex items-center gap-1.5">
                  <User className="w-3 h-3 shrink-0" />
                  <span className="truncate">
                    {authUser
                      ? t('pulse.syncedProfile', {
                          name: authUser.displayName || authUser.email || '',
                        })
                      : t('pulse.guestTelemetry')}
                  </span>
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <MonolitikHelpButton topicId="pulse" size="md" />
                <button
                  type="button"
                  onClick={() => setPulseModalOpen(false)}
                  className="p-2 rounded-[var(--radius-sm)] text-white/70 hover:text-white hover:bg-white/[0.06] transition-colors shrink-0"
                  aria-label={t('pulse.closeAria')}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {!snapshot ||
            (snapshot.tracksPlayedCount === 0 &&
              snapshot.totalListenSeconds === 0 &&
              snapshot.topTracks.length === 0) ? (
              <div className="py-12 text-center space-y-3">
                <Activity className="w-10 h-10 text-white/20 mx-auto" />
                <div className="space-y-1">
                  <h3 className="font-display font-bold text-base text-white">
                    {t('pulse.emptyTitle')}
                  </h3>
                  <p className="text-xs font-mono text-white/65 max-w-md mx-auto">
                    {t('pulse.emptyDesc')}
                  </p>
                </div>
              </div>
            ) : (
              <>
                {/* Summary KPI Cards */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 items-stretch">
                  <div className="h-full flex flex-col justify-between gap-2 p-3.5 sm:p-4 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-mono uppercase text-white/70">
                      <Clock className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span className="truncate">{t('pulse.totalTime')}</span>
                    </div>
                    <div className="font-mono font-bold tabular-nums text-xl sm:text-2xl leading-snug py-0.5 text-white whitespace-nowrap">
                      {formatDurationHuman(snapshot.totalListenSeconds)}
                    </div>
                  </div>

                  <div className="h-full flex flex-col justify-between gap-2 p-3.5 sm:p-4 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-mono uppercase text-white/70">
                      <Music className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span className="truncate">{t('pulse.streamsPlayed')}</span>
                    </div>
                    <div className="font-mono font-bold tabular-nums text-xl sm:text-2xl leading-snug py-0.5 text-white whitespace-nowrap">
                      {snapshot.tracksPlayedCount}
                    </div>
                  </div>

                  <div className="h-full flex flex-col justify-between gap-2 p-3.5 sm:p-4 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-mono uppercase text-white/70">
                      <Flame className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span className="truncate">{t('pulse.activeStreak')}</span>
                    </div>
                    <div className="font-mono font-bold tabular-nums text-xl sm:text-2xl leading-snug py-0.5 text-white whitespace-nowrap">
                      {formatDaysCount(snapshot.streakDays)}
                    </div>
                  </div>

                  <div className="h-full flex flex-col justify-between gap-2 p-3.5 sm:p-4 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-mono uppercase text-white/70">
                      <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span className="truncate">{t('pulse.peakWindow')}</span>
                    </div>
                    <div className="font-sans font-bold text-lg sm:text-2xl leading-snug py-0.5 text-[var(--accent)] whitespace-nowrap">
                      {t(BUCKET_KEYS[snapshot.dominantBucket].labelKey)}
                    </div>
                  </div>
                </div>

                {/* Time of Day Breakdown */}
                <div className="p-4 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-mono uppercase tracking-widest text-white/70">
                      {t('pulse.circadianTitle')}
                    </span>
                    <span className="text-xs font-mono text-white/65">
                      {t('pulse.circadianSubtitle')}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {buckets.map((bKey) => {
                      const meta = BUCKET_KEYS[bKey];
                      const Icon = meta.icon;
                      const sec = snapshot.timeBuckets[bKey] || 0;
                      const pct = Math.round((sec / totalBucketSec) * 100);
                      const isDominant = bKey === snapshot.dominantBucket;
                      return (
                        <div
                          key={bKey}
                          className={`p-2.5 rounded-[var(--radius-sm)] border ${
                            isDominant
                              ? 'border-[var(--border-active)] bg-[var(--accent)]/10'
                              : 'border-[var(--border-subtle)] bg-black/25'
                          }`}
                        >
                          <div className="flex items-center justify-between text-xs mb-1">
                            <span className="flex items-center gap-1.5 font-semibold text-white">
                              <Icon
                                className={`w-3.5 h-3.5 ${
                                  isDominant ? 'text-[var(--accent)]' : 'text-white/70'
                                }`}
                              />
                              <span>{t(meta.labelKey)}</span>
                            </span>
                            <span className="font-mono text-xs text-white/60 tabular-nums">
                              {pct}%
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-white/10 overflow-hidden mb-1">
                            <div
                              className="h-full bg-[var(--accent)] rounded-full transition-all"
                              style={{ width: `${pct === 0 ? 0 : Math.max(4, pct)}%` }}
                            />
                          </div>
                          <div className="flex items-center justify-between font-mono text-xs text-white/65">
                            <span>{t(meta.rangeKey)}</span>
                            <span className="tabular-nums">{formatDurationHuman(sec)}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Top Artists & Top Tracks Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Top 5 Artists */}
                  <div className="p-4 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] space-y-3">
                    <div className="text-xs font-mono uppercase tracking-widest text-white/70">
                      {t('pulse.topArtistsTitle')}
                    </div>
                    {snapshot.topArtists.length === 0 ? (
                      <div className="text-xs font-mono text-white/65 py-6 text-center">
                        {t('pulse.topArtistsEmpty')}
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {snapshot.topArtists.map((artist, idx) => (
                          <button
                            key={artist.key}
                            type="button"
                            onClick={() => handleArtistClick(artist.name)}
                            className="w-full flex items-center justify-between p-2.5 rounded-[var(--radius-sm)] bg-black/25 hover:bg-white/[0.06] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-left transition-all group"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <span className="font-mono text-xs font-bold text-[var(--accent)] w-5 shrink-0">
                                #{idx + 1}
                              </span>
                              <span className="text-xs font-semibold text-white group-hover:text-[var(--accent)] truncate">
                                {artist.name}
                              </span>
                            </div>
                            <span className="font-mono text-xs text-white/65 shrink-0 ml-2 tabular-nums">
                              {t('pulse.artistStats', {
                                playsLabel: formatPlaysCount(artist.plays),
                                duration: formatDurationHuman(artist.seconds),
                              })}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Top 5 Tracks */}
                  <div className="p-4 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] space-y-3">
                    <div className="text-xs font-mono uppercase tracking-widest text-white/70">
                      {t('pulse.topTracksTitle')}
                    </div>
                    {snapshot.topTracks.length === 0 ? (
                      <div className="text-xs font-mono text-white/65 py-6 text-center">
                        {t('pulse.topTracksEmpty')}
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {snapshot.topTracks.map((stat, idx) => (
                          <button
                            key={stat.id}
                            type="button"
                            onClick={() => handleTrackClick(stat)}
                            className="w-full flex items-center gap-2.5 p-2 rounded-[var(--radius-sm)] bg-black/25 hover:bg-white/[0.06] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-left transition-all group"
                          >
                            <span className="font-mono text-xs font-bold text-[var(--accent)] w-5 shrink-0">
                              #{idx + 1}
                            </span>
                            <CoverArt
                              seed={stat.id.length * 13}
                              coverUrl={stat.coverUrl}
                              size={32}
                              className="rounded-[var(--radius-sm)] shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-semibold text-white group-hover:text-[var(--accent)] truncate">
                                {stat.title}
                              </div>
                              <div className="text-xs text-white/65 truncate">
                                {stat.artist}
                              </div>
                            </div>
                            <span className="font-mono text-xs text-white/65 shrink-0 tabular-nums">
                              {stat.plays}x
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Bottom Action: Play My Top Mix */}
                {snapshot.topMixTracks.length > 0 && (
                  <div className="flex justify-end pt-2 border-t border-[var(--border-subtle)]">
                    <button
                      type="button"
                      onClick={handlePlayTopMix}
                      className="flex items-center gap-2 px-5 py-2.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
                    >
                      <Play className="w-4 h-4 fill-current" />
                      <span>
                        {t('pulse.playTopMix', {
                          tracksLabel: formatTracksCount(snapshot.topMixTracks.length),
                        })}
                      </span>
                    </button>
                  </div>
                )}
              </>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export default PulseModal;
