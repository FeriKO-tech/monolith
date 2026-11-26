'use client';

import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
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

const BUCKET_META: Record<
  TimeOfDayBucket,
  { label: string; range: string; icon: React.ComponentType<{ className?: string }> }
> = {
  morning: { label: 'Morning', range: '05–12h', icon: Sun },
  afternoon: { label: 'Daylight', range: '12–18h', icon: Sunset },
  evening: { label: 'Evening', range: '18–23h', icon: Sparkles },
  night: { label: 'Late Night', range: '23–05h', icon: Moon },
};

function formatDurationHuman(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export const PulseModal: React.FC = () => {
  const {
    isPulseModalOpen,
    setPulseModalOpen,
    authUser,
    library,
    playlists,
    playTrack,
    setQueue,
    openArtistPage,
  } = useMonolithStore();

  const [snapshot, setSnapshot] = useState<PulseSnapshot | null>(null);

  useEffect(() => {
    if (!isPulseModalOpen) return;
    setSnapshot(getPulseSnapshot());

    const handleUpdate = () => setSnapshot(getPulseSnapshot());
    window.addEventListener('monolith-taste-updated', handleUpdate);
    return () => window.removeEventListener('monolith-taste-updated', handleUpdate);
  }, [isPulseModalOpen]);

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
      album: 'MONOLITH Pulse',
      genre: 'Personal Mix',
      bpm: 120,
      duration: stat.duration || 180,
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
    setQueue(playable);
    playTrack(playable[0], 0);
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
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-md select-none"
          onClick={() => setPulseModalOpen(false)}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ duration: 0.2 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl max-h-[88dvh] overflow-y-auto rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] p-5 sm:p-6 space-y-6"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Activity className="w-5 h-5 text-[var(--accent)]" />
                  <h2 className="font-display font-black text-xl tracking-tight text-white">
                    MONOLITH PULSE
                  </h2>
                  <span className="px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] font-mono text-[10px] uppercase">
                    24/7 WRAPPED
                  </span>
                </div>
                <p className="text-xs font-mono text-white/45 flex items-center gap-1.5">
                  <User className="w-3 h-3" />
                  <span>
                    {authUser
                      ? `Synced Profile • ${authUser.displayName || authUser.email}`
                      : 'Guest Local Telemetry (Sign in to sync across devices)'}
                  </span>
                </p>
              </div>

              <button
                type="button"
                onClick={() => setPulseModalOpen(false)}
                className="p-2 rounded-[var(--radius-sm)] text-white/50 hover:text-white hover:bg-white/[0.06] transition-colors"
                aria-label="Close MONOLITH Pulse"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!snapshot ||
            (snapshot.tracksPlayedCount === 0 &&
              snapshot.totalListenSeconds === 0 &&
              snapshot.topTracks.length === 0) ? (
              <div className="py-12 text-center space-y-3">
                <Activity className="w-10 h-10 text-white/20 mx-auto" />
                <div className="space-y-1">
                  <h3 className="font-display font-bold text-base text-white">
                    No listening signal yet
                  </h3>
                  <p className="text-xs font-mono text-white/45 max-w-md mx-auto">
                    Start streaming tracks in Discover or Library — MONOLITH Pulse automatically compiles your streak, listening windows, and Top Mix.
                  </p>
                </div>
              </div>
            ) : (
              <>
                {/* Summary KPI Cards */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] space-y-1">
                    <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase text-white/45">
                      <Clock className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Total Time</span>
                    </div>
                    <div className="font-display font-black text-lg text-white">
                      {formatDurationHuman(snapshot.totalListenSeconds)}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] space-y-1">
                    <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase text-white/45">
                      <Music className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Streams Played</span>
                    </div>
                    <div className="font-display font-black text-lg text-white">
                      {snapshot.tracksPlayedCount}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] space-y-1">
                    <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase text-white/45">
                      <Flame className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Active Streak</span>
                    </div>
                    <div className="font-display font-black text-lg text-white">
                      {snapshot.streakDays} {snapshot.streakDays === 1 ? 'Day' : 'Days'}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] space-y-1">
                    <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase text-white/45">
                      <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Peak Window</span>
                    </div>
                    <div className="font-display font-black text-lg text-[var(--accent)]">
                      {BUCKET_META[snapshot.dominantBucket].label}
                    </div>
                  </div>
                </div>

                {/* Time of Day Breakdown */}
                <div className="p-4 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono uppercase tracking-widest text-white/50">
                      Circadian Frequency Breakdown
                    </span>
                    <span className="text-[10px] font-mono text-white/40">
                      Based on real listening time
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {buckets.map((bKey) => {
                      const meta = BUCKET_META[bKey];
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
                                  isDominant ? 'text-[var(--accent)]' : 'text-white/50'
                                }`}
                              />
                              <span>{meta.label}</span>
                            </span>
                            <span className="font-mono text-[10px] text-white/60">{pct}%</span>
                          </div>
                          <div className="h-1.5 rounded-full bg-white/10 overflow-hidden mb-1">
                            <div
                              className="h-full bg-[var(--accent)] rounded-full transition-all"
                              style={{ width: `${Math.max(4, pct)}%` }}
                            />
                          </div>
                          <div className="flex items-center justify-between font-mono text-[9px] text-white/40">
                            <span>{meta.range}</span>
                            <span>{formatDurationHuman(sec)}</span>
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
                    <div className="text-[10px] font-mono uppercase tracking-widest text-white/50">
                      Top 5 Artists (Click to Explore)
                    </div>
                    {snapshot.topArtists.length === 0 ? (
                      <div className="text-xs font-mono text-white/35 py-6 text-center">
                        Play more tracks to rank artists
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
                            <span className="font-mono text-[10px] text-white/45 shrink-0 ml-2">
                              {artist.plays} plays • {formatDurationHuman(artist.seconds)}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Top 5 Tracks */}
                  <div className="p-4 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] space-y-3">
                    <div className="text-[10px] font-mono uppercase tracking-widest text-white/50">
                      Top 5 Heavy Rotation Tracks
                    </div>
                    {snapshot.topTracks.length === 0 ? (
                      <div className="text-xs font-mono text-white/35 py-6 text-center">
                        Play more tracks to rank rotation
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
                              <div className="text-[10px] text-white/45 truncate">
                                {stat.artist}
                              </div>
                            </div>
                            <span className="font-mono text-[10px] text-white/45 shrink-0">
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
                      <span>Play My Top Mix ({snapshot.topMixTracks.length} Tracks)</span>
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
