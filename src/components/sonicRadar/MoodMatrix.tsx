'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  Play,
  Pause,
  Sparkles,
  Activity,
  Radio,
  HardDrive,
  Loader2,
  Compass,
  Disc3,
  Sliders,
  Moon,
  Headphones,
  Flame,
  Star,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  useMonolithStore,
  buildForYouPayloadFromStore,
  type TrackItem,
} from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import { CoverArt } from '@/components/ui/CoverArt';
import { MiniEqualizer } from '@/components/ui/MiniEqualizer';
import { formatTime } from '@/lib/utils';
import { resolveApiUrl } from '@/lib/streamNode';
import { fetchAudiusMoodDirect } from '@/lib/directProviders';
import { triggerHaptic } from '@/lib/haptics';
import { isIOS } from '@/lib/platform';
import {
  RADAR_PRESETS,
  classifyRadarQuadrant,
  estimateTrackRadarCoords,
  getAutoVibeDspProfile,
  getRadarVectorProfile,
  isValidRadarTrack,
  scoreTrackForRadarVector,
  type RadarQuadrantId,
  type RadarScopeMode,
} from '@/lib/sonicRadarEngine';
import { useTranslation } from '@/lib/i18n';
import { useClientValue } from '@/hooks/useClientEnv';
import { MonolitikHelpButton } from '@/components/onboarding/MonolitikHelpButton';

const RADAR_FETCH_DEBOUNCE_MS = 350;
const MAX_VISIBLE_BLIPS = 8;

const QUADRANT_GLOW_MAP: Record<RadarQuadrantId, string> = {
  'dark-energetic': 'rgba(244, 63, 94, 0.24)',
  'bright-energetic': 'rgba(34, 211, 238, 0.24)',
  'dark-calm': 'rgba(139, 92, 246, 0.26)',
  'bright-calm': 'rgba(16, 185, 129, 0.22)',
  balanced: 'rgba(var(--accent-rgb), 0.22)',
};

const PRESET_ICON_MAP = {
  'night-drift': Moon,
  'focus-coding': Headphones,
  'gym-overdrive': Flame,
  nostalgia: Star,
} as const;

export const MoodMatrix: React.FC = () => {
  const { t } = useTranslation();
  const {
    library,
    currentTrack,
    isPlaying,
    setIsPlaying,
    launchRadarStream,
    startRadioForTrack,
    streamNodeStatus,
    radarCoords,
    setRadarCoords,
    radarAutoVibeEnabled,
    radarAutoVibeActiveProfile,
    setRadarAutoVibeEnabled,
  } = useMonolithStore(
    useShallow((s) => ({
      library: s.library,
      currentTrack: s.currentTrack,
      isPlaying: s.isPlaying,
      setIsPlaying: s.setIsPlaying,
      launchRadarStream: s.launchRadarStream,
      startRadioForTrack: s.startRadioForTrack,
      streamNodeStatus: s.streamNodeStatus,
      radarCoords: s.radarCoords,
      setRadarCoords: s.setRadarCoords,
      radarAutoVibeEnabled: s.radarAutoVibeEnabled,
      radarAutoVibeActiveProfile: s.radarAutoVibeActiveProfile,
      setRadarAutoVibeEnabled: s.setRadarAutoVibeEnabled,
    }))
  );

  const matrixRef = useRef<HTMLDivElement | null>(null);
  const moodDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastQuadrantRef = useRef<RadarQuadrantId>(
    classifyRadarQuadrant(radarCoords.x, radarCoords.y)
  );

  const isIosClient = useClientValue(isIOS, false);
  const [rawRadarScope, setRadarScope] = useState<RadarScopeMode>('taste');
  const radarScope: RadarScopeMode =
    rawRadarScope === 'track' && !currentTrack ? 'taste' : rawRadarScope;
  const [seeker, setSeeker] = useState<{ x: number; y: number }>(() => ({
    x: radarCoords.x,
    y: radarCoords.y,
  }));
  const [isDragging, setIsDragging] = useState(false);
  const [onlineTracks, setOnlineTracks] = useState<TrackItem[]>([]);
  const [sourceMix, setSourceMix] = useState<{ youtube: number; soundcloud: number }>({
    youtube: 0,
    soundcloud: 0,
  });
  const [rawRadarLoading, setIsRadarLoading] = useState(false);
  const isRadarLoading = radarScope !== 'vault' && rawRadarLoading;
  const [inspectedBlipId, setInspectedBlipId] = useState<string | null>(null);
  const [showAllPreview, setShowAllPreview] = useState(false);

  // Anchor track ID only triggers refetch when scope === 'track'
  const anchoredTrackId = radarScope === 'track' ? currentTrack?.id ?? null : null;

  const vectorProfile = useMemo(
    () => getRadarVectorProfile(seeker.x, seeker.y),
    [seeker.x, seeker.y]
  );

  const localizedZoneLabel = useMemo(
    () => t(vectorProfile.zoneKey as Parameters<typeof t>[0]),
    [vectorProfile.zoneKey, t]
  );

  const activeAutoVibeLabel = useMemo(() => {
    if (!radarAutoVibeEnabled) return t('radar.autoVibeSub');
    const profile = getAutoVibeDspProfile(seeker.x, seeker.y);
    if (!profile || !radarAutoVibeActiveProfile) return t('radar.autoVibeNeutral');
    return t(profile.labelKey as Parameters<typeof t>[0]);
  }, [radarAutoVibeEnabled, radarAutoVibeActiveProfile, seeker.x, seeker.y, t]);

  // Debounced personalized dual-graph fetch (350ms debounce + AbortController race guard)
  useEffect(() => {
    if (radarScope === 'vault') {
      return;
    }

    if (moodDebounceRef.current) {
      clearTimeout(moodDebounceRef.current);
      moodDebounceRef.current = null;
    }

    let isCancelled = false;
    const controller = new AbortController();

    moodDebounceRef.current = setTimeout(async () => {
      if (isCancelled || controller.signal.aborted) return;
      setIsRadarLoading(true);
      setInspectedBlipId(null);

      try {
        if (streamNodeStatus === 'offline') {
          const direct = await fetchAudiusMoodDirect(seeker.x, seeker.y);
          if (isCancelled || controller.signal.aborted) return;
          const valid = direct.tracks.filter(isValidRadarTrack).map((tr, idx, arr) => ({
            ...tr,
            mood: estimateTrackRadarCoords(tr, seeker.x, seeker.y, idx, arr.length),
          }));
          setOnlineTracks(valid);
          setSourceMix({ youtube: 0, soundcloud: 0 });
          return;
        }

        const s = useMonolithStore.getState();
        const tastePayload = buildForYouPayloadFromStore();
        const familiarIds = Array.from(
          new Set([
            ...s.library.map((tr) => tr.id),
            ...s.history.map((tr) => tr.id),
            ...Object.keys(s.likedIds).filter((id) => s.likedIds[id]),
          ])
        ).slice(0, 60);
        const familiarArtists = Array.from(
          new Set([
            ...(tastePayload.favoriteArtists || []),
            ...s.followedArtists.map((a) => a.name),
            ...s.history.slice(0, 15).map((tr) => tr.artist),
          ])
        ).slice(0, 20);

        const activeTrack = s.currentTrack;
        const res = await fetch(resolveApiUrl('/api/music/recommend'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            mode: 'radar',
            radarScope,
            x: seeker.x,
            y: seeker.y,
            seeds: tastePayload.seeds.slice(0, 5),
            currentTrack:
              radarScope === 'track' && activeTrack
                ? {
                    id: activeTrack.id,
                    title: activeTrack.title,
                    artist: activeTrack.artist,
                    genre: activeTrack.genre,
                    source: activeTrack.source || 'youtube',
                  }
                : null,
            favoriteArtists: tastePayload.favoriteArtists || [],
            familiarIds,
            familiarArtists,
            dislikedIds: tastePayload.dislikedIds || [],
            dislikedArtists: tastePayload.dislikedArtists || [],
            excludeIds: tastePayload.excludeIds || [],
            limit: 18,
          }),
        });

        if (isCancelled || controller.signal.aborted) return;

        if (res.ok) {
          const data = await res.json();
          if (isCancelled || controller.signal.aborted) return;
          if (Array.isArray(data?.tracks)) {
            const cleaned: TrackItem[] = data.tracks
              .filter(isValidRadarTrack)
              .map((tr: TrackItem, idx: number, arr: TrackItem[]) => ({
                ...tr,
                mood:
                  tr.mood &&
                  Number.isFinite(tr.mood.x) &&
                  Number.isFinite(tr.mood.y)
                    ? tr.mood
                    : estimateTrackRadarCoords(tr, seeker.x, seeker.y, idx, arr.length),
              }));
            setOnlineTracks(cleaned);
            const cleanedSc = cleaned.filter(
              (tr) => tr.source === 'soundcloud' || tr.id.startsWith('sc-')
            ).length;
            const cleanedYt = cleaned.length - cleanedSc;
            setSourceMix({
              youtube: cleanedYt,
              soundcloud: cleanedSc,
            });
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
        try {
          const direct = await fetchAudiusMoodDirect(seeker.x, seeker.y);
          if (isCancelled || controller.signal.aborted) return;
          const valid = direct.tracks.filter(isValidRadarTrack).map((tr, idx, arr) => ({
            ...tr,
            mood: estimateTrackRadarCoords(tr, seeker.x, seeker.y, idx, arr.length),
          }));
          setOnlineTracks(valid);
          setSourceMix({ youtube: 0, soundcloud: 0 });
        } catch {}
      } finally {
        if (!isCancelled && !controller.signal.aborted) {
          setIsRadarLoading(false);
        }
      }
    }, RADAR_FETCH_DEBOUNCE_MS);

    return () => {
      isCancelled = true;
      controller.abort();
      if (moodDebounceRef.current) {
        clearTimeout(moodDebounceRef.current);
        moodDebounceRef.current = null;
      }
    };
  }, [radarScope, seeker.x, seeker.y, streamNodeStatus, anchoredTrackId]);

  const commitSeekerCoords = (rawX: number, rawY: number, isPreset = false) => {
    const nextX = Number(Math.max(-1, Math.min(1, rawX)).toFixed(3));
    const nextY = Number(Math.max(-1, Math.min(1, rawY)).toFixed(3));
    const nextQuad = classifyRadarQuadrant(nextX, nextY);

    if (isPreset || nextQuad !== lastQuadrantRef.current) {
      lastQuadrantRef.current = nextQuad;
      triggerHaptic('light');
    }

    setSeeker({ x: nextX, y: nextY });
    setRadarCoords({ x: nextX, y: nextY });
  };

  const updateSeekerFromPointer = (clientX: number, clientY: number) => {
    const el = matrixRef.current;
    if (!el) return;

    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const rawX = (clientX - rect.left) / rect.width;
    const rawY = (clientY - rect.top) / rect.height;

    // X: -1 (Dark / Underground) .. +1 (Bright / Melodic)
    // Y: +1 (Energetic / Drive at top) .. -1 (Calm / Night at bottom)
    const normX = Math.max(-1, Math.min(1, rawX * 2 - 1));
    const normY = Math.max(-1, Math.min(1, (1 - rawY) * 2 - 1));

    commitSeekerCoords(normX, normY, false);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    setIsDragging(true);
    setInspectedBlipId(null);
    updateSeekerFromPointer(e.clientX, e.clientY);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    updateSeekerFromPointer(e.clientX, e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    setIsDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  // Active pool: online personalized dual-graph tracks vs local vault ranked by vector
  const rankedTracks = useMemo<TrackItem[]>(() => {
    if (radarScope !== 'vault') {
      return onlineTracks.filter(isValidRadarTrack);
    }
    const validVault = library.filter(isValidRadarTrack);
    const scored = [...validVault]
      .map((tr) => ({
        track: tr,
        score: scoreTrackForRadarVector(tr, vectorProfile, { radarScope: 'vault' }),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 20);

    return scored.map((entry, idx, arr) => ({
      ...entry.track,
      mood: estimateTrackRadarCoords(entry.track, seeker.x, seeker.y, idx, arr.length),
    }));
  }, [radarScope, onlineTracks, library, vectorProfile, seeker.x, seeker.y]);

  const liveBlips = useMemo(() => rankedTracks.slice(0, MAX_VISIBLE_BLIPS), [rankedTracks]);
  const previewTracks = useMemo(
    () => (showAllPreview ? rankedTracks : rankedTracks.slice(0, 5)),
    [rankedTracks, showAllPreview]
  );

  const handlePlayRadarTrack = async (track: TrackItem) => {
    const idx = rankedTracks.findIndex((tr) => tr.id === track.id);
    if (currentTrack?.id === track.id) {
      if (isPlaying) {
        audioEngine.pause();
        setIsPlaying(false);
      } else {
        if (!audioEngine.isInitialized) await audioEngine.init();
        await audioEngine.resume(track.buffer, useMonolithStore.getState().currentTime);
        setIsPlaying(true);
      }
      return;
    }

    triggerHaptic('medium');
    await launchRadarStream(
      rankedTracks.length > 0 ? rankedTracks : [track],
      idx >= 0 ? idx : 0,
      {
        title: `${t('radar.title')} · ${localizedZoneLabel}`,
        radioFilter: vectorProfile.radioFilter,
      }
    );
  };

  const handleLaunchFullStream = async () => {
    if (rankedTracks.length === 0) return;
    triggerHaptic('medium');
    await launchRadarStream(rankedTracks, 0, {
      title: `${t('radar.title')} · ${localizedZoneLabel}`,
      radioFilter: vectorProfile.radioFilter,
    });
  };

  const handleToggleAutoVibe = () => {
    if (isIosClient) return;
    triggerHaptic('light');
    setRadarAutoVibeEnabled(!radarAutoVibeEnabled, seeker);
  };

  const activePresetId = useMemo(() => {
    for (const preset of RADAR_PRESETS) {
      const dist = Math.hypot(seeker.x - preset.x, seeker.y - preset.y);
      if (dist < 0.14) return preset.id;
    }
    return null;
  }, [seeker.x, seeker.y]);

  const seekerLeftPct = ((seeker.x + 1) / 2) * 100;
  const seekerTopPct = ((1 - seeker.y) / 2) * 100;

  return (
    <div
      data-sonic-radar-view="true"
      className="px-0 sm:px-2 lg:px-4 pt-0.5 pb-12 lg:pb-16 max-w-6xl mx-auto space-y-3 lg:space-y-2.5 select-none"
    >
      {/* Header Row + Auto-Vibe DSP Toggle */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="p-1.5 rounded-lg bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)] shrink-0">
              <Activity className="w-4 h-4" />
            </span>
            <h1 className="font-display font-black text-lg sm:text-xl lg:text-2xl tracking-tight text-white flex items-center gap-2">
              <span>{t('radar.title')}</span>
              {isRadarLoading && (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
              )}
            </h1>
            <MonolitikHelpButton topicId="sonic-radar" />
          </div>
          <p className="text-xs text-white/75 max-w-2xl leading-snug">
            {t('radar.subtitle')}
          </p>
        </div>

        {/* Auto-Vibe DSP Toggle Card */}
        <div className="flex items-center justify-between lg:justify-end gap-3 shrink-0">
          <button
            type="button"
            onClick={handleToggleAutoVibe}
            disabled={isIosClient}
            aria-pressed={radarAutoVibeEnabled}
            className={`group flex items-center gap-2.5 px-3 py-2 rounded-2xl border transition-all text-left w-full sm:w-auto ${
              isIosClient
                ? 'bg-white/[0.03] border-white/[0.08] opacity-60 cursor-not-allowed'
                : radarAutoVibeEnabled
                ? 'bg-[var(--accent)]/16 border-[var(--accent)] shadow-[var(--glow-shadow)]'
                : 'bg-[var(--bg-surface)]/90 border-[var(--border-subtle)] hover:border-[var(--border-active)]'
            }`}
          >
            <div
              className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
                radarAutoVibeEnabled && !isIosClient
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                  : 'bg-white/[0.06] text-[var(--accent)]'
              }`}
            >
              <Sliders className="w-4 h-4" />
            </div>

            <div className="min-w-0 flex-1 sm:max-w-[235px]">
              <div className="text-xs font-display font-bold text-white leading-tight">
                {t('radar.autoVibeTitle')}
              </div>
              <div className="text-xs font-mono text-white/75 mt-0.5 leading-snug">
                {isIosClient ? t('radar.autoVibeIosNote') : activeAutoVibeLabel}
              </div>
            </div>

            {!isIosClient && (
              <span
                className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors ${
                  radarAutoVibeEnabled
                    ? 'bg-[var(--accent)] border-[var(--accent)]'
                    : 'bg-white/10 border-white/15'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform mt-[1px] ${
                    radarAutoVibeEnabled ? 'translate-x-4' : 'translate-x-0.5'
                  }`}
                />
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Mode Switcher Bar + Active Zone Readout */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
        <div
          data-radar-scopes="true"
          className="grid grid-cols-2 sm:inline-flex items-center p-1 gap-1 rounded-2xl bg-[var(--bg-surface)]/90 border border-[var(--border-subtle)]"
        >
          {(
            [
              { id: 'taste' as const, label: t('radar.scopeTaste'), icon: Sparkles, disabled: false },
              {
                id: 'track' as const,
                label: t('radar.scopeTrack'),
                icon: Disc3,
                disabled: !currentTrack,
              },
              {
                id: 'discover' as const,
                label: t('radar.scopeDiscover'),
                icon: Compass,
                disabled: false,
              },
              {
                id: 'vault' as const,
                label: t('radar.scopeVault'),
                icon: HardDrive,
                disabled: false,
              },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = radarScope === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={item.disabled}
                title={item.disabled ? t('radar.scopeTrackHint') : item.label}
                onClick={() => {
                  triggerHaptic('light');
                  setRadarScope(item.id);
                }}
                className={`min-h-[40px] sm:min-h-[34px] flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-xl text-xs font-mono transition-all whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed ${
                  active
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                    : 'text-white/75 hover:text-white hover:bg-white/[0.05]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Active Zone + Vector Telemetry */}
        <div className="flex items-center justify-between md:justify-end gap-3 px-3 py-1.5 rounded-2xl bg-[var(--bg-surface)]/85 border border-[var(--border-subtle)] font-mono">
          <div className="min-w-0">
            <span className="text-xs uppercase tracking-widest text-white/65 block">
              {t('radar.activeZoneLabel')}
            </span>
            <span className="text-xs font-bold text-[var(--accent)] truncate block">
              {radarScope === 'vault' ? t('radar.modeLocal') : localizedZoneLabel}
            </span>
          </div>
          <div className="w-[1px] h-6 bg-white/[0.1] shrink-0" />
          <div className="flex items-center gap-3 shrink-0 text-xs">
            <div>
              <span className="text-xs text-white/65 block">{t('radar.energyAxis')}</span>
              <span className="text-white font-bold tabular-nums">
                {seeker.x >= 0 ? `+${seeker.x.toFixed(2)}` : seeker.x.toFixed(2)}
              </span>
            </div>
            <div>
              <span className="text-xs text-white/65 block">{t('radar.euphoriaAxis')}</span>
              <span className="text-white font-bold tabular-nums">
                {seeker.y >= 0 ? `+${seeker.y.toFixed(2)}` : seeker.y.toFixed(2)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Anchored Current Track Strip when "From Track" scope is active */}
      {radarScope === 'track' && currentTrack && (
        <div className="flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-[var(--accent)]/12 border border-[var(--border-active)] text-xs font-mono text-white/90">
          <CoverArt
            seed={currentTrack.coverSeed}
            coverUrl={currentTrack.coverUrl}
            size={26}
            className="rounded-md shrink-0"
          />
          <span className="truncate">
            {t('radar.scopeTrackAnchored', {
              track: `${currentTrack.artist} - ${currentTrack.title}`,
            })}
          </span>
        </div>
      )}

      {/* Main 2-Column Stage: Interactive Radar (Left) & Presets + Stream Preview + Launch CTA (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-5 items-start">
        {/* LEFT: 2D RADAR CANVAS */}
        <div className="lg:col-span-6 flex flex-col items-center space-y-2">
          {/* Top Horizontal X-Axis Label */}
          <div className="w-full max-w-[440px] lg:max-w-[clamp(260px,calc(100dvh-20.5rem),430px)] flex items-center justify-between px-6 sm:px-8 text-xs font-mono tracking-wider text-white/75 uppercase">
            <span>{t('radar.axisAmbient')}</span>
            <span className="text-white/70 px-2 shrink-0">← · →</span>
            <span className="text-right">{t('radar.axisIntense')}</span>
          </div>

          <div className="flex items-center justify-center w-full max-w-[440px] lg:max-w-[clamp(260px,calc(100dvh-20.5rem),430px)]">
            {/* Left Vertical Y-Axis Label */}
            <div className="shrink-0 w-5 sm:w-6 flex items-center justify-center">
              <span className="-rotate-90 whitespace-nowrap text-xs font-mono tracking-wider text-white/75 uppercase select-none">
                {t('radar.axisVerticalHint')}
              </span>
            </div>

            {/* Interactive Square Radar Field (scales cleanly to fit 1366x768 & 1920x1080 above DockPlayer) */}
            <div
              ref={matrixRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              style={{ touchAction: 'none' }}
              className="relative flex-1 max-w-[410px] lg:max-w-[clamp(240px,calc(100dvh-21.5rem),410px)] aspect-square rounded-3xl bg-[#07070c] border border-[var(--border-active)]/75 shadow-[0_18px_48px_rgba(0,0,0,0.75)] overflow-hidden cursor-crosshair touch-none"
            >
              {/* Reactive Ambient Nebula Tracking Cursor */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 transition-opacity duration-300"
                style={{
                  background: `radial-gradient(circle 220px at ${seekerLeftPct}% ${seekerTopPct}%, ${
                    QUADRANT_GLOW_MAP[vectorProfile.quadrant]
                  }, transparent 72%)`,
                }}
              />

              {/* Concentric Sonar Range Rings */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-[14%] rounded-full border border-white/[0.06]"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-[32%] rounded-full border border-white/[0.07]"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-[43%] rounded-full border border-dashed border-[var(--accent)]/25"
              />

              {/* 4x4 Grid + Center Crosshair */}
              <div className="absolute inset-0 grid grid-cols-4 grid-rows-4 pointer-events-none opacity-20">
                {Array.from({ length: 16 }).map((_, i) => (
                  <div key={i} className="border border-white/[0.1]" />
                ))}
              </div>
              <div className="absolute left-1/2 top-0 bottom-0 w-[1px] bg-white/[0.18] pointer-events-none" />
              <div className="absolute top-1/2 left-0 right-0 h-[1px] bg-white/[0.18] pointer-events-none" />

              {/* 4 Localized Quadrant Labels */}
              <div className="absolute top-2.5 left-3 pointer-events-none max-w-[45%]">
                <div className="text-xs font-mono font-bold tracking-wider uppercase text-white/80 leading-tight">
                  {t('radar.quadrantDarkEnergetic')}
                </div>
                <div className="text-xs font-mono text-white/65 leading-tight">
                  {t('radar.quadrantDarkEnergeticSub')}
                </div>
              </div>

              <div className="absolute top-2.5 right-3 pointer-events-none text-right max-w-[45%]">
                <div className="text-xs font-mono font-bold tracking-wider uppercase text-white/80 leading-tight">
                  {t('radar.quadrantBrightEnergetic')}
                </div>
                <div className="text-xs font-mono text-white/65 leading-tight">
                  {t('radar.quadrantBrightEnergeticSub')}
                </div>
              </div>

              <div className="absolute bottom-2.5 left-3 pointer-events-none max-w-[45%]">
                <div className="text-xs font-mono font-bold tracking-wider uppercase text-white/80 leading-tight">
                  {t('radar.quadrantDarkCalm')}
                </div>
                <div className="text-xs font-mono text-white/65 leading-tight">
                  {t('radar.quadrantDarkCalmSub')}
                </div>
              </div>

              <div className="absolute bottom-2.5 right-3 pointer-events-none text-right max-w-[45%]">
                <div className="text-xs font-mono font-bold tracking-wider uppercase text-white/80 leading-tight">
                  {t('radar.quadrantBrightCalm')}
                </div>
                <div className="text-xs font-mono text-white/65 leading-tight">
                  {t('radar.quadrantBrightCalmSub')}
                </div>
              </div>

              {/* 6-8 Live Glowing Cover-Art Star Blips */}
              <AnimatePresence mode="popLayout">
                {liveBlips.map((track, idx) => {
                  const coords = track.mood || { x: seeker.x, y: seeker.y };
                  const leftPercent = Math.max(8, Math.min(92, ((coords.x + 1) / 2) * 100));
                  const topPercent = Math.max(10, Math.min(90, ((1 - coords.y) / 2) * 100));
                  const isCurrent = currentTrack?.id === track.id;
                  const isInspected = inspectedBlipId === track.id;
                  const isSc = track.source === 'soundcloud' || track.id.startsWith('sc-');
                  const showTooltipBelow = topPercent < 30;
                  const alignTooltipLeft = leftPercent < 26;
                  const alignTooltipRight = leftPercent > 74;

                  return (
                    <motion.div
                      key={track.id}
                      initial={{ scale: 0.35, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={{ scale: 0.35, opacity: 0 }}
                      transition={{
                        type: 'spring',
                        stiffness: 320,
                        damping: 24,
                        delay: Math.min(0.18, idx * 0.025),
                      }}
                      className={`absolute -translate-x-1/2 -translate-y-1/2 ${
                        isInspected || isCurrent ? 'z-30' : 'z-10 hover:z-30'
                      }`}
                      style={{ left: `${leftPercent}%`, top: `${topPercent}%` }}
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onPointerEnter={(e) => {
                          if (e.pointerType === 'mouse') setInspectedBlipId(track.id);
                        }}
                        onPointerLeave={(e) => {
                          if (e.pointerType === 'mouse') {
                            setInspectedBlipId((prev) => (prev === track.id ? null : prev));
                          }
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          const isTouchLike =
                            typeof window !== 'undefined' &&
                            window.matchMedia?.('(pointer: coarse)').matches;
                          if (isTouchLike && inspectedBlipId !== track.id) {
                            triggerHaptic('light');
                            setInspectedBlipId(track.id);
                            return;
                          }
                          void handlePlayRadarTrack(track);
                        }}
                        className="group relative flex items-center justify-center focus:outline-none"
                        aria-label={`${track.title} - ${track.artist}`}
                      >
                        {/* Outer Neon Star Halo */}
                        <span
                          className={`absolute -inset-1 rounded-full transition-all duration-300 ${
                            isCurrent
                              ? 'bg-[var(--accent)]/45 animate-pulse'
                              : isInspected
                              ? 'bg-[var(--accent)]/35 scale-110'
                              : 'bg-[var(--accent)]/18 group-hover:bg-[var(--accent)]/35 group-hover:scale-110'
                          }`}
                        />

                        {/* Circular Cover Art Blip */}
                        <div
                          className={`relative w-9 h-9 sm:w-10 sm:h-10 rounded-full overflow-hidden border-2 shadow-lg transition-transform duration-200 ${
                            isCurrent
                              ? 'border-[var(--accent)] scale-110 shadow-[0_0_20px_rgba(var(--accent-rgb),0.75)]'
                              : isInspected
                              ? 'border-white scale-110'
                              : 'border-white/55 group-hover:border-white group-hover:scale-110'
                          }`}
                        >
                          <CoverArt
                            seed={track.coverSeed}
                            coverUrl={track.coverUrl}
                            coverFallbacks={track.coverFallbacks}
                            size={40}
                            className="w-full h-full object-cover"
                            alt={track.title}
                          />
                          {isCurrent && (
                            <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                              <MiniEqualizer isPlaying={isPlaying} />
                            </div>
                          )}
                        </div>

                        {/* Mini Provider Indicator Badge (SC / YT) */}
                        <span
                          className={`absolute -bottom-1 -right-1 px-1 py-[1px] rounded-full text-xs font-mono font-bold uppercase border shadow ${
                            isSc
                              ? 'bg-orange-500/90 border-black text-black'
                              : 'bg-black/90 border-white/25 text-white/90'
                          }`}
                        >
                          {isSc ? 'SC' : 'YT'}
                        </span>
                      </button>

                      {/* Floating HUD Chip on Hover / Tap */}
                      {isInspected && (
                        <div
                          onClick={(e) => {
                            e.stopPropagation();
                            void handlePlayRadarTrack(track);
                          }}
                          className={`absolute ${
                            showTooltipBelow ? 'top-full mt-2' : 'bottom-full mb-2'
                          } ${
                            alignTooltipLeft
                              ? 'left-0 translate-x-0'
                              : alignTooltipRight
                              ? 'right-0 translate-x-0'
                              : 'left-1/2 -translate-x-1/2'
                          } z-40 min-w-[175px] max-w-[225px] p-2 rounded-xl bg-[#0c0d16]/95 border border-[var(--border-active)] shadow-2xl cursor-pointer backdrop-blur-md`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-display font-bold text-white truncate">
                                {track.title}
                              </div>
                              <div className="text-xs font-mono text-white/60 truncate">
                                {track.artist}
                              </div>
                            </div>
                            <span className="w-6 h-6 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shrink-0">
                              <Play className="w-3 h-3 fill-current ml-0.5" />
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 mt-1.5 text-xs font-mono">
                            <span className="px-1.5 py-0.5 rounded bg-white/[0.08] text-white/80 font-bold">
                              {isSc ? 'SC' : 'YT'}
                            </span>
                            {track.bpm > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-[var(--accent)]/20 text-[var(--accent)] font-bold">
                                {Math.round(track.bpm)} BPM
                              </span>
                            )}
                            <span className="text-white/65 truncate ml-auto">
                              {t('radar.blipTapToPlay')}
                            </span>
                          </div>
                        </div>
                      )}
                    </motion.div>
                  );
                })}
              </AnimatePresence>

              {/* Draggable Seeker Orb */}
              <motion.div
                animate={{ left: `${seekerLeftPct}%`, top: `${seekerTopPct}%` }}
                transition={
                  isDragging
                    ? { duration: 0 }
                    : { type: 'spring', stiffness: 320, damping: 28 }
                }
                className="absolute z-20 pointer-events-none -translate-x-1/2 -translate-y-1/2"
              >
                <div
                  className={`w-12 h-12 rounded-full border border-[var(--accent)]/70 opacity-45 ${
                    isRadarLoading ? 'animate-ping' : ''
                  }`}
                />
                <div className="absolute inset-0 m-auto w-5 h-5 rounded-full bg-white shadow-[0_0_24px_rgba(var(--accent-rgb),0.9)] flex items-center justify-center ring-2 ring-[var(--accent)]">
                  <span className="w-2 h-2 rounded-full bg-[var(--accent)]" />
                </div>
              </motion.div>
            </div>
          </div>

        </div>

        {/* RIGHT: 2x2 VIBE PRESETS + LAUNCH RADAR STREAM CTA + LIVE PREVIEW */}
        <div className="lg:col-span-6 space-y-3">
          {/* 4 Quick 1-Tap Vibe Presets in a spacious 2x2 grid (zero clipping in ru/uk/en, always above DockPlayer) */}
          <div data-radar-presets="true" className="w-full space-y-1.5">
            <div className="flex items-center justify-between gap-2 px-0.5 text-xs font-mono uppercase tracking-wider text-white/75">
              <span>{t('radar.presetsHeading')}</span>
              <span className="hidden xl:inline text-white/70">{t('radar.hintClickPlay')}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {RADAR_PRESETS.map((preset) => {
                const Icon = PRESET_ICON_MAP[preset.id];
                const isSelected = activePresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-radar-preset-btn="true"
                    onClick={() => commitSeekerCoords(preset.x, preset.y, true)}
                    className={`min-h-[44px] flex flex-col items-start justify-center gap-0.5 px-3 py-2 rounded-2xl border text-left transition-all active:scale-[0.98] ${
                      isSelected
                        ? 'bg-[var(--accent)]/18 border-[var(--accent)] shadow-[var(--glow-shadow)]'
                        : 'bg-[var(--bg-surface)]/85 border-[var(--border-subtle)] hover:border-[var(--border-active)] hover:bg-white/[0.05]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-white w-full">
                      <Icon
                        className={`w-3.5 h-3.5 shrink-0 ${
                          isSelected ? 'text-[var(--accent)]' : 'text-white/75'
                        }`}
                      />
                      <span className="text-xs font-display font-bold leading-snug">
                        {t(preset.labelKey as Parameters<typeof t>[0])}
                      </span>
                    </div>
                    <span className="text-xs font-mono text-white/75 leading-snug w-full">
                      {t(preset.descKey as Parameters<typeof t>[0])}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Primary Launch Stream CTA Card */}
          <div className="p-3.5 rounded-2xl bg-[var(--bg-surface)]/90 border border-[var(--border-active)]/70 shadow-xl space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-display font-bold text-white leading-snug">
                  {t('radar.previewHeading')} ({rankedTracks.length})
                </div>
                <div className="text-xs font-mono text-white/75 leading-snug mt-0.5">
                  {radarScope === 'vault'
                    ? t('radar.subtitleLocal')
                    : t('radar.subtitleOnline')}
                </div>
              </div>
              {radarScope !== 'vault' && (sourceMix.youtube > 0 || sourceMix.soundcloud > 0) && (
                <div className="flex items-center gap-1 text-xs font-mono shrink-0">
                  <span className="px-1.5 py-0.5 rounded bg-white/[0.07] text-white/75">
                    YT {sourceMix.youtube}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-orange-500/15 border border-orange-400/30 text-orange-200">
                    SC {sourceMix.soundcloud}
                  </span>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleLaunchFullStream()}
              disabled={rankedTracks.length === 0 || isRadarLoading}
              className="w-full h-10 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-display font-extrabold text-sm shadow-[var(--glow-shadow)] hover:opacity-95 active:scale-[0.98] transition-all flex items-center justify-center gap-2 disabled:opacity-45"
            >
              {isRadarLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4 fill-current" />
              )}
              <span>{t('radar.launchStreamBtn')}</span>
            </button>
          </div>

          {/* Live Preview Track List (Top 5 by default, expandable) */}
          <div className="space-y-1.5">
            {rankedTracks.length === 0 ? (
              <div className="p-6 text-center text-xs font-mono text-white/65 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70">
                {isRadarLoading
                  ? t('radar.onlineScanning')
                  : radarScope === 'vault'
                  ? t('radar.emptyLocal')
                  : t('radar.emptyOnline')}
              </div>
            ) : (
              previewTracks.map((track, index) => {
                const isCurrent = currentTrack?.id === track.id;
                const isSc = track.source === 'soundcloud' || track.id.startsWith('sc-');

                return (
                  <motion.div
                    key={track.id}
                    layout
                    transition={{ duration: 0.18 }}
                    onClick={() => void handlePlayRadarTrack(track)}
                    onMouseEnter={() => setInspectedBlipId(track.id)}
                    onMouseLeave={() =>
                      setInspectedBlipId((prev) => (prev === track.id ? null : prev))
                    }
                    className={`flex items-center justify-between gap-2.5 p-2 rounded-2xl border cursor-pointer transition-all ${
                      isCurrent
                        ? 'bg-[var(--accent)]/18 border-[var(--accent)] shadow-[var(--glow-shadow)] text-white'
                        : 'bg-[var(--bg-surface)]/80 border-[var(--border-subtle)] hover:bg-white/[0.06] hover:border-[var(--border-active)] text-white'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <span
                        className={`font-mono text-xs w-4 text-center shrink-0 ${
                          isCurrent ? 'text-[var(--accent)] font-bold' : 'text-white/65'
                        }`}
                      >
                        {index + 1}
                      </span>

                      <div className="relative shrink-0">
                        <CoverArt
                          seed={track.coverSeed}
                          coverUrl={track.coverUrl}
                          coverFallbacks={track.coverFallbacks}
                          size={40}
                          className="rounded-lg"
                          alt={track.title}
                        />
                        {isCurrent && (
                          <div className="absolute inset-0 bg-black/45 rounded-lg flex items-center justify-center">
                            <MiniEqualizer isPlaying={isPlaying} />
                          </div>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-display text-xs font-bold truncate">
                            {track.title}
                          </span>
                          <span
                            className={`text-xs font-mono font-bold px-1 py-0.2 rounded shrink-0 ${
                              isSc
                                ? 'bg-orange-500/20 text-orange-200 border border-orange-400/30'
                                : 'bg-white/[0.08] text-white/65'
                            }`}
                          >
                            {isSc ? 'SC' : 'YT'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 text-xs font-mono text-white/70 truncate mt-0.5">
                          <span className="truncate">{track.artist}</span>
                          {track.bpm > 0 && (
                            <span className="text-[var(--accent)]/90 shrink-0">
                              · {Math.round(track.bpm)} BPM
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {track.duration > 0 && (
                        <span className="text-xs font-mono text-white/65 tabular-nums hidden sm:inline">
                          {formatTime(track.duration)}
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void startRadioForTrack(track, vectorProfile.radioFilter);
                        }}
                        className="p-1.5 rounded-lg text-white/65 hover:text-[var(--accent)] hover:bg-white/[0.08] transition-colors"
                        title={t('radar.startRadioTooltip')}
                        aria-label={t('radar.startRadioTooltip')}
                      >
                        <Radio className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handlePlayRadarTrack(track);
                        }}
                        className={`w-7 h-7 rounded-full flex items-center justify-center transition-all ${
                          isCurrent
                            ? 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                            : 'bg-white/10 hover:bg-[var(--accent)] hover:text-[var(--accent-foreground)] text-white'
                        }`}
                        aria-label={isCurrent && isPlaying ? t('player.pause') : t('player.play')}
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
              })
            )}

            {rankedTracks.length > 5 && (
              <button
                type="button"
                onClick={() => setShowAllPreview((v) => !v)}
                className="w-full py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-[var(--border-subtle)] text-xs font-mono text-white/70 hover:text-white flex items-center justify-center gap-1.5 transition-colors"
              >
                {showAllPreview ? (
                  <>
                    <ChevronUp className="w-3.5 h-3.5" />
                    <span>{t('radar.showTop5Tracks')}</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-3.5 h-3.5" />
                    <span>{t('radar.showAllTracks', { count: rankedTracks.length })}</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default MoodMatrix;
