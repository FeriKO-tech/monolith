'use client';

import React, { useState, useRef, useMemo, useEffect } from 'react';
import { motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { Play, Pause, Sparkles, Activity, Radio, Globe, HardDrive, Loader2 } from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import { CoverArt } from '@/components/ui/CoverArt';
import { formatTime } from '@/lib/utils';
import { resolveApiUrl } from '@/lib/streamNode';
import { fetchAudiusMoodDirect } from '@/lib/directProviders';
import { useTranslation } from '@/lib/i18n';
import { MonolitikHelpButton } from '@/components/onboarding/MonolitikHelpButton';

const MAX_RADAR_TRACK_DURATION_SEC = 5400;

function isValidRadarTrack(track: TrackItem): boolean {
  return (
    typeof track.duration === 'number' &&
    Number.isFinite(track.duration) &&
    track.duration > 0 &&
    track.duration <= MAX_RADAR_TRACK_DURATION_SEC
  );
}

const MOOD_ZONE_KEY_MAP: Record<string, string> = {
  'melodic cybernetic': 'radar.zoneMelodicCybernetic',
  'high intensity / dark': 'radar.zoneHighIntensityDark',
  'calm / melancholic noir': 'radar.zoneCalmMelancholicNoir',
  'ambient / euphoric dream': 'radar.zoneAmbientEuphoricDream',
  'high intensity / bright outrun': 'radar.zoneHighIntensityBrightOutrun',
  'intense electronic': 'radar.zoneIntenseElectronic',
  'deep ambient space': 'radar.zoneDeepAmbientSpace',
  'bright retro wave': 'radar.zoneBrightRetroWave',
  'sub-zero darkwave': 'radar.zoneSubZeroDarkwave',
  'dark industrial': 'radar.zoneDarkIndustrial',
};

function getMoodZoneKeyFromCoords(x: number, y: number): string {
  if (x > 0.25 && y < -0.2) return 'radar.zoneHighIntensityDark';
  if (x < -0.25 && y < -0.2) return 'radar.zoneCalmMelancholicNoir';
  if (x < -0.25 && y > 0.2) return 'radar.zoneAmbientEuphoricDream';
  if (x > 0.25 && y > 0.2) return 'radar.zoneHighIntensityBrightOutrun';
  if (x > 0.3) return 'radar.zoneIntenseElectronic';
  if (x < -0.3) return 'radar.zoneDeepAmbientSpace';
  if (y > 0.3) return 'radar.zoneBrightRetroWave';
  if (y < -0.3) return 'radar.zoneSubZeroDarkwave';
  return 'radar.zoneMelodicCybernetic';
}

export const MoodMatrix: React.FC = () => {
  const { t } = useTranslation();
  const {
    library,
    currentTrack,
    isPlaying,
    setIsPlaying,
    playTrack,
    queue,
    queueIndex,
    startRadioForTrack,
    streamNodeStatus,
  } = useMonolithStore(
    useShallow((s) => ({
      library: s.library,
      currentTrack: s.currentTrack,
      isPlaying: s.isPlaying,
      setIsPlaying: s.setIsPlaying,
      playTrack: s.playTrack,
      queue: s.queue,
      queueIndex: s.queueIndex,
      startRadioForTrack: s.startRadioForTrack,
      streamNodeStatus: s.streamNodeStatus,
    }))
  );

  const matrixRef = useRef<HTMLDivElement | null>(null);

  // Radar Mode: Online Real-Time Radar vs Local Vault Library
  const [radarMode, setRadarMode] = useState<'online' | 'vault'>('online');
  const [onlineMoodTracks, setOnlineMoodTracks] = useState<TrackItem[]>([]);
  const [isMoodLoading, setIsMoodLoading] = useState(false);
  const [moodLabel, setMoodLabel] = useState('Melodic Cybernetic');

  // Radar White Seeker Point Coordinates (-1 to 1)
  const [seeker, setSeeker] = useState<{ x: number; y: number }>({ x: 0.1, y: -0.1 });
  const [isDragging, setIsDragging] = useState(false);
  const [hoveredTrack, setHoveredTrack] = useState<TrackItem | null>(null);

  const moodDebounceRef = useRef<NodeJS.Timeout | null>(null);

  // Debounced fetch for Online Radar Mode (450ms debounce + AbortController race guard)
  useEffect(() => {
    if (radarMode !== 'online') return;

    if (moodDebounceRef.current) clearTimeout(moodDebounceRef.current);

    let isCancelled = false;
    const controller = new AbortController();

    moodDebounceRef.current = setTimeout(async () => {
      if (isCancelled || controller.signal.aborted) return;
      setIsMoodLoading(true);
      try {
        if (streamNodeStatus === 'offline') {
          const direct = await fetchAudiusMoodDirect(seeker.x, seeker.y);
          if (isCancelled || controller.signal.aborted) return;
          setOnlineMoodTracks(direct.tracks.filter(isValidRadarTrack));
          setMoodLabel(direct.moodLabel);
        } else {
          const res = await fetch(
            resolveApiUrl(
              `/api/music/recommend?mode=mood&x=${seeker.x}&y=${seeker.y}&qHint=${encodeURIComponent('official audio')}`
            ),
            { signal: controller.signal }
          );
          if (isCancelled || controller.signal.aborted) return;
          if (res.ok) {
            const data = await res.json();
            if (isCancelled || controller.signal.aborted) return;
            if (data?.tracks && Array.isArray(data.tracks)) {
              setOnlineMoodTracks(data.tracks.filter(isValidRadarTrack));
              if (data.moodLabel) setMoodLabel(data.moodLabel);
            }
          }
        }
      } catch (err) {
        if (
          isCancelled ||
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        console.warn('[RADAR] Failed to load online mood tracks, trying Audius direct:', err);
        try {
          const direct = await fetchAudiusMoodDirect(seeker.x, seeker.y);
          if (isCancelled || controller.signal.aborted) return;
          setOnlineMoodTracks(direct.tracks.filter(isValidRadarTrack));
          setMoodLabel(direct.moodLabel);
        } catch {}
      } finally {
        if (!isCancelled && !controller.signal.aborted) {
          setIsMoodLoading(false);
        }
      }
    }, 450);

    return () => {
      isCancelled = true;
      controller.abort();
      if (moodDebounceRef.current) {
        clearTimeout(moodDebounceRef.current);
        moodDebounceRef.current = null;
      }
      setIsMoodLoading(false);
    };
  }, [radarMode, seeker.x, seeker.y, streamNodeStatus]);

  // Calculate coordinates from click / drag
  const updateSeekerFromPointer = (clientX: number, clientY: number) => {
    const el = matrixRef.current;
    if (!el) return;

    const rect = el.getBoundingClientRect();
    const rawX = (clientX - rect.left) / rect.width;
    const rawY = (clientY - rect.top) / rect.height;

    // Map 0..1 to -1..1 (Y inverted so top is +1 Bright, bottom is -1 Dark)
    const normX = Math.max(-1, Math.min(1, rawX * 2 - 1));
    const normY = Math.max(-1, Math.min(1, (1 - rawY) * 2 - 1));

    setSeeker({ x: Number(normX.toFixed(3)), y: Number(normY.toFixed(3)) });
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    setIsDragging(true);
    updateSeekerFromPointer(e.clientX, e.clientY);
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // Ignored
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (isDragging) {
      updateSeekerFromPointer(e.clientX, e.clientY);
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (isDragging) {
      setIsDragging(false);
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // Ignored
      }
    }
  };

  // Active pool of tracks (Online radar streams vs Local Vault)
  const activePool = useMemo(
    () => (radarMode === 'online' ? onlineMoodTracks.filter(isValidRadarTrack) : library),
    [radarMode, onlineMoodTracks, library]
  );

  // Sort active pool by Euclidean distance to seeker point
  const sortedTracks = useMemo(() => {
    return [...activePool]
      .map((t) => {
        const dx = t.mood.x - seeker.x;
        const dy = t.mood.y - seeker.y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        return { track: t, distance };
      })
      .sort((a, b) => a.distance - b.distance);
  }, [activePool, seeker]);

  const handlePlayTrack = async (track: TrackItem) => {
    const playlist = sortedTracks.map((st) => st.track);
    const idx = playlist.findIndex((t) => t.id === track.id);
    const isSameContextPrefix =
      idx >= 0 &&
      playlist.length > 0 &&
      queueIndex === idx &&
      queue[idx]?.id === track.id &&
      queue.length >= playlist.length &&
      playlist.every((t, i) => queue[i]?.id === t.id);

    if (currentTrack?.id === track.id && isSameContextPrefix) {
      if (isPlaying) {
        audioEngine.pause();
        setIsPlaying(false);
      } else {
        if (!audioEngine.isInitialized) await audioEngine.init();
        await audioEngine.resume(track.buffer, useMonolithStore.getState().currentTime);
        setIsPlaying(true);
      }
    } else {
      playTrack(track, idx >= 0 ? idx : 0, playlist.length > 0 ? playlist : [track]);
    }
  };

  const handlePlayRadarMix = () => {
    if (sortedTracks.length === 0) return;
    const playlist = sortedTracks.map((st) => st.track);
    playTrack(playlist[0], 0, playlist);
  };

  const localizedMoodLabel = useMemo(() => {
    const normalized = moodLabel.trim().toLowerCase();
    const mappedKey = MOOD_ZONE_KEY_MAP[normalized] || getMoodZoneKeyFromCoords(seeker.x, seeker.y);
    return t(mappedKey as Parameters<typeof t>[0]);
  }, [moodLabel, seeker.x, seeker.y, t]);

  return (
    <div className="p-6 pb-28 max-w-6xl mx-auto space-y-8 select-none">
      {/* Header Info & Radar Mode Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="p-1 rounded bg-white text-black font-bold text-xs">
              <Activity className="w-3.5 h-3.5" />
            </span>
            <h2 className="font-display font-black text-2xl tracking-tight text-white flex items-center gap-2.5">
              <span>{t('radar.title')}</span>
              {isMoodLoading && (
                <Loader2 className="w-4 h-4 animate-spin text-white/50" />
              )}
            </h2>
            <MonolitikHelpButton topicId="sonic-radar" />
          </div>
          <p className="text-xs text-white/50 max-w-xl">
            {t('radar.subtitle')}
          </p>
        </div>

        {/* Mode Selector & Vector Readout */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          {/* ONLINE RADAR / LOCAL VAULT TOGGLE */}
          <div className="flex items-center p-0.5 rounded-xl bg-white/[0.04] border border-white/[0.08]">
            <button
              onClick={() => setRadarMode('online')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-mono transition-all ${
                radarMode === 'online'
                  ? 'bg-white text-black font-bold shadow-sm'
                  : 'text-white/50 hover:text-white'
              }`}
            >
              <Globe className="w-3 h-3" />
              <span>{t('radar.modeOnline')}</span>
            </button>
            <button
              onClick={() => setRadarMode('vault')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-mono transition-all ${
                radarMode === 'vault'
                  ? 'bg-white text-black font-bold shadow-sm'
                  : 'text-white/50 hover:text-white'
              }`}
            >
              <HardDrive className="w-3 h-3" />
              <span>{t('radar.modeLocal')}</span>
            </button>
          </div>

          {/* Current Vector Readout */}
          <div className="flex items-center gap-4 bg-white/[0.04] px-4 py-2 rounded-xl border border-white/[0.08] font-mono text-xs">
            <div>
              <span className="text-white/40 block text-[9px]">{t('radar.energyAxis')}</span>
              <span className="text-white font-bold">
                {seeker.x > 0 ? `+${seeker.x.toFixed(2)}` : seeker.x.toFixed(2)}
              </span>
            </div>
            <div className="w-[1px] h-6 bg-white/[0.1]" />
            <div>
              <span className="text-white/40 block text-[9px]">{t('radar.euphoriaAxis')}</span>
              <span className="text-white font-bold">
                {seeker.y > 0 ? `+${seeker.y.toFixed(2)}` : seeker.y.toFixed(2)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 2D Interactive Grid & Proximity List */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* RADAR CANVAS FIELD (7 cols) */}
        <div className="lg:col-span-7 flex flex-col items-center">
          {/* Top Horizontal Axis Label (Outside square) */}
          <div className="mb-2.5 text-[10px] font-mono tracking-widest text-white/60 uppercase flex items-center justify-center gap-2">
            <span>{t('radar.axisAmbient')}</span>
            <span className="text-white/30">← &nbsp; →</span>
            <span>{t('radar.axisIntense')}</span>
          </div>

          <div className="flex items-center justify-center w-full max-w-[540px]">
            {/* Left Vertical Axis Label (Outside square) */}
            <div className="shrink-0 w-8 flex items-center justify-center">
              <span className="-rotate-90 whitespace-nowrap text-[9px] font-mono tracking-widest text-white/50 uppercase select-none">
                {t('radar.axisVerticalHint')}
              </span>
            </div>

            {/* Matrix Square */}
            <div
              ref={matrixRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="relative flex-1 max-w-[500px] aspect-square rounded-2xl bg-[#080808] border border-white/[0.12] shadow-2xl overflow-hidden cursor-crosshair touch-none"
            >
              {/* Background Grid Lines */}
              <div className="absolute inset-0 grid grid-cols-4 grid-rows-4 pointer-events-none opacity-20">
                {Array.from({ length: 16 }).map((_, i) => (
                  <div key={i} className="border border-white/[0.1]" />
                ))}
              </div>

              {/* Axis Center Cross */}
              <div className="absolute left-1/2 top-0 bottom-0 w-[1px] bg-white/[0.2] pointer-events-none" />
              <div className="absolute top-1/2 left-0 right-0 h-[1px] bg-white/[0.2] pointer-events-none" />

              {/* Quadrant Labels */}
              <span className="absolute top-3 left-4 text-[9px] font-mono tracking-widest text-white/30 uppercase pointer-events-none">
                {t('radar.quadrantBrightAmbient')}
              </span>
              <span className="absolute top-3 right-4 text-[9px] font-mono tracking-widest text-white/30 uppercase pointer-events-none">
                {t('radar.quadrantEuphoricHyper')}
              </span>
              <span className="absolute bottom-3 left-4 text-[9px] font-mono tracking-widest text-white/30 uppercase pointer-events-none">
                {t('radar.quadrantDarkAmbient')}
              </span>
              <span className="absolute bottom-3 right-4 text-[9px] font-mono tracking-widest text-white/30 uppercase pointer-events-none">
                {t('radar.quadrantDarkAggressive')}
              </span>

              {/* Active Track Dots */}
              {activePool.map((track) => {
                const leftPercent = ((track.mood.x + 1) / 2) * 100;
                const topPercent = ((1 - track.mood.y) / 2) * 100;
                const isCurrent = currentTrack?.id === track.id;

                return (
                  <button
                    key={track.id}
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      handlePlayTrack(track);
                    }}
                    onMouseEnter={() => setHoveredTrack(track)}
                    onMouseLeave={() => setHoveredTrack(null)}
                    className="absolute -translate-x-1/2 -translate-y-1/2 group focus:outline-none z-10"
                    style={{ left: `${leftPercent}%`, top: `${topPercent}%` }}
                  >
                    <span
                      className={`block rounded-full transition-all duration-300 ${
                        isCurrent
                          ? 'w-4 h-4 bg-white shadow-lg shadow-white animate-ping'
                          : 'w-2.5 h-2.5 bg-white/40 group-hover:bg-white group-hover:scale-150 group-hover:shadow-md'
                      }`}
                    />

                    {/* Hover Tooltip */}
                    <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover:flex flex-col items-center pointer-events-none whitespace-nowrap z-30">
                      <div className="bg-black/95 border border-white/[0.2] px-2.5 py-1 rounded shadow-xl text-center">
                        <div className="text-xs font-bold text-white">{track.title}</div>
                        <div className="text-[10px] text-white/60">{track.artist}</div>
                      </div>
                      <div className="w-1.5 h-1.5 bg-black rotate-45 border-r border-b border-white/[0.2] -mt-1" />
                    </div>
                  </button>
                );
              })}

              {/* Seeker / Draggable White Dot */}
              <div
                className="absolute z-20 pointer-events-none -translate-x-1/2 -translate-y-1/2 transition-transform duration-75"
                style={{
                  left: `${((seeker.x + 1) / 2) * 100}%`,
                  top: `${((1 - seeker.y) / 2) * 100}%`,
                }}
              >
                {/* Outer Pulse Ring */}
                <div className={`w-10 h-10 rounded-full border border-white/50 opacity-30 ${isMoodLoading ? 'animate-ping' : ''}`} />
                <div className="absolute inset-0 m-auto w-4 h-4 rounded-full bg-white shadow-2xl shadow-white flex items-center justify-center">
                  <span className="w-1.5 h-1.5 rounded-full bg-black" />
                </div>
              </div>
            </div>
          </div>

          {/* Bottom Guidance Label (Outside square) */}
          <div className="mt-3 text-[9px] font-mono text-white/40 uppercase tracking-widest text-center">
            {t('radar.cursorTitle')} // {radarMode === 'online' ? localizedMoodLabel : t('radar.modeLocal')}
          </div>
        </div>

        {/* PROXIMITY PLAYLIST LIST (5 cols) */}
        <div className="lg:col-span-5 space-y-3">
          <div className="flex items-center justify-between pb-2 border-b border-white/[0.08]">
            <div>
              <span className="font-mono text-xs uppercase tracking-wider text-white/70 font-semibold block">
                {t('radar.nearestTitle')} ({sortedTracks.length})
              </span>
              <span className="text-[10px] font-mono text-white/40">
                {radarMode === 'online' ? t('radar.subtitleOnline') : t('radar.subtitleLocal')}
              </span>
            </div>

            <button
              onClick={handlePlayRadarMix}
              disabled={sortedTracks.length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-black font-bold text-xs hover:bg-white/90 shadow-sm transition-all disabled:opacity-40"
              title={t('radar.playMix')}
            >
              <Play className="w-3 h-3 fill-black ml-0.5" />
              <span>{t('radar.playMix')}</span>
            </button>
          </div>

          <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1">
            {sortedTracks.length === 0 && (
              <div className="p-6 text-center text-xs font-mono text-white/40 rounded-xl border border-white/[0.06] bg-white/[0.02]">
                {isMoodLoading && radarMode === 'online'
                  ? t('radar.onlineScanning')
                  : radarMode === 'online'
                  ? t('radar.emptyOnline')
                  : t('radar.emptyLocal')}
              </div>
            )}
            {sortedTracks.map(({ track, distance }, index) => {
              const isCurrent = currentTrack?.id === track.id;

              return (
                <motion.div
                  key={track.id}
                  layout
                  transition={{ duration: 0.2 }}
                  onClick={() => handlePlayTrack(track)}
                  className={`flex items-center justify-between p-2.5 rounded-xl border cursor-pointer transition-all ${
                    isCurrent
                      ? 'bg-white text-black border-white shadow-lg'
                      : 'bg-white/[0.02] border-white/[0.06] hover:bg-white/[0.06] hover:border-white/[0.15] text-white'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className={`font-mono text-xs w-5 text-center ${
                        isCurrent ? 'text-black font-bold' : 'text-white/40'
                      }`}
                    >
                      {index + 1}
                    </span>

                    <CoverArt
                      seed={track.coverSeed}
                      coverUrl={track.coverUrl}
                      coverFallbacks={track.coverFallbacks}
                      size={36}
                      className="rounded-md shrink-0"
                    />

                    <div className="min-w-0">
                      <div className="font-display text-xs font-bold truncate">
                        {track.title}
                      </div>
                      <div
                        className={`text-[11px] truncate ${
                          isCurrent ? 'text-black/70' : 'text-white/50'
                        }`}
                      >
                        {track.artist}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {/* Instant Radio button */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        startRadioForTrack(track);
                      }}
                      className={`p-1.5 rounded transition-colors ${
                        isCurrent ? 'text-black/60 hover:text-black' : 'text-white/40 hover:text-white'
                      }`}
                      title={t('radar.startRadioTooltip')}
                    >
                      <Radio className="w-3 h-3" />
                    </button>

                    <span
                      className={`font-mono text-[10px] px-1.5 py-0.5 rounded ${
                        isCurrent
                          ? 'bg-black/10 text-black'
                          : 'bg-white/[0.06] text-white/50'
                      }`}
                    >
                      Δ {distance.toFixed(2)}
                    </span>

                    <button
                      className={`w-7 h-7 rounded-full flex items-center justify-center transition-transform ${
                        isCurrent
                          ? 'bg-black text-white'
                          : 'bg-white/10 hover:bg-white hover:text-black text-white'
                      }`}
                    >
                      {isCurrent && isPlaying ? (
                        <Pause className="w-3 h-3 fill-current" />
                      ) : (
                        <Play className="w-3 h-3 fill-current ml-0.5" />
                      )}
                    </button>
                  </div>
                </motion.div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

export default MoodMatrix;
