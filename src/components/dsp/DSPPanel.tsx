'use client';

import React, { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  Sliders,
  Gauge,
  Waves,
  Sparkles,
  RotateCcw,
  Save,
  Trash2,
  Bookmark,
  Download,
  Loader2,
  Moon,
  Activity,
  X,
  Wifi,
  Signal,
  Disc3,
  Repeat,
  Scissors,
  MicOff,
  Headphones,
  CloudRain,
  Flame,
  TrainFront,
  Volume2,
} from 'lucide-react';
import audioEngine, { DSPPreset, MAX_WAV_CLIP_SECONDS } from '@/lib/audioEngine';
import ambienceEngine, {
  AmbienceLayerId,
  AmbienceStateSnapshot,
} from '@/lib/ambienceEngine';
import { AUTO_EQ_PRESETS, getAutoEqPresetById } from '@/lib/autoEqPresets';
import { useMonolithStore } from '@/lib/store';
import { getLocalTrackBlob, getOfflineAudio } from '@/lib/storage';
import { resolveStreamUrl } from '@/lib/streamNode';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';
import { MonolitikHelpButton } from '@/components/onboarding/MonolitikHelpButton';

const EQ_LABELS = ['32', '64', '125', '250', '500', '1K', '2K', '4K', '8K', '16K'];

export interface DSPPanelProps {
  compact?: boolean;
}

export const DSPPanel: React.FC<DSPPanelProps> = ({ compact = false }) => {
  const {
    currentTrack,
    dspPreset,
    setDSPPreset,
    eqGains,
    setEQGains,
    playbackRate,
    setPlaybackRate,
    reverbWet,
    setReverbWet,
    is8D,
    setIs8D,
    autoGain,
    setAutoGain,
    preservesPitch,
    setPreservesPitch,
    crossfadeDuration,
    setCrossfadeDuration,
    autoDjEnabled,
    setAutoDjEnabled,
    vocalCutEnabled,
    setVocalCutEnabled,
    loopA,
    loopB,
    isAbLoopActive,
    setLoopA,
    setLoopB,
    setAbLoopActive,
    resetAbLoop,
    customDSPPresets,
    saveCustomDSPPreset,
    deleteCustomDSPPreset,
    applyCustomDSPPreset,
    sleepTimerMode,
    sleepTimerRemainingSec,
    setSleepTimer,
    cancelSleepTimer,
    audioQuality,
    setAudioQuality,
    autoCacheLikesWifi,
    setAutoCacheLikesWifi,
    showPlaylistToast,
  } = useMonolithStore(
    useShallow((s) => ({
      currentTrack: s.currentTrack,
      dspPreset: s.dspPreset,
      setDSPPreset: s.setDSPPreset,
      eqGains: s.eqGains,
      setEQGains: s.setEQGains,
      playbackRate: s.playbackRate,
      setPlaybackRate: s.setPlaybackRate,
      reverbWet: s.reverbWet,
      setReverbWet: s.setReverbWet,
      is8D: s.is8D,
      setIs8D: s.setIs8D,
      autoGain: s.autoGain,
      setAutoGain: s.setAutoGain,
      preservesPitch: s.preservesPitch,
      setPreservesPitch: s.setPreservesPitch,
      crossfadeDuration: s.crossfadeDuration,
      setCrossfadeDuration: s.setCrossfadeDuration,
      autoDjEnabled: s.autoDjEnabled,
      setAutoDjEnabled: s.setAutoDjEnabled,
      vocalCutEnabled: s.vocalCutEnabled,
      setVocalCutEnabled: s.setVocalCutEnabled,
      loopA: s.loopA,
      loopB: s.loopB,
      isAbLoopActive: s.isAbLoopActive,
      setLoopA: s.setLoopA,
      setLoopB: s.setLoopB,
      setAbLoopActive: s.setAbLoopActive,
      resetAbLoop: s.resetAbLoop,
      customDSPPresets: s.customDSPPresets,
      saveCustomDSPPreset: s.saveCustomDSPPreset,
      deleteCustomDSPPreset: s.deleteCustomDSPPreset,
      applyCustomDSPPreset: s.applyCustomDSPPreset,
      sleepTimerMode: s.sleepTimerMode,
      sleepTimerRemainingSec: s.sleepTimerRemainingSec,
      setSleepTimer: s.setSleepTimer,
      cancelSleepTimer: s.cancelSleepTimer,
      audioQuality: s.audioQuality,
      setAudioQuality: s.setAudioQuality,
      autoCacheLikesWifi: s.autoCacheLikesWifi,
      setAutoCacheLikesWifi: s.setAutoCacheLikesWifi,
      showPlaylistToast: s.showPlaylistToast,
    }))
  );

  const [activeEQPreset, setActiveEQPreset] = useState<string>('flat');
  const [selectedAutoEqId, setSelectedAutoEqId] = useState<string>('');
  const [ambienceState, setAmbienceState] = useState<AmbienceStateSnapshot>(() =>
    ambienceEngine.getState()
  );
  const [isSavingPreset, setIsSavingPreset] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [isExportingClip, setIsExportingClip] = useState(false);
  const [clipExportProgress, setClipExportProgress] = useState(0);
  const { t } = useTranslation();

  useEffect(() => {
    setAmbienceState(ambienceEngine.getState());
    return ambienceEngine.subscribe(setAmbienceState);
  }, []);

  const dspPresets: { id: Exclude<DSPPreset, 'custom'>; label: string; desc: string }[] = [
    { id: 'original', label: t('dsp.presetOriginalLabel'), desc: t('dsp.presetOriginalDesc') },
    { id: 'slowed-reverb', label: t('dsp.presetSlowedLabel'), desc: t('dsp.presetSlowedDesc') },
    { id: 'sped-up', label: t('dsp.presetNightcoreLabel'), desc: t('dsp.presetNightcoreDesc') },
    { id: '8d-spatial', label: t('dsp.presetSpatial8dLabel'), desc: t('dsp.presetSpatial8dDesc') },
    { id: 'bass-boosted', label: t('dsp.presetSubBassLabel'), desc: t('dsp.presetSubBassDesc') },
  ];

  const eqPresetItems = [
    { id: 'flat', label: t('dsp.eqFlat') },
    { id: 'sub-bass', label: t('dsp.eqSubBass') },
    { id: 'dark', label: t('dsp.eqDark') },
    { id: 'vocal', label: t('dsp.eqVocal') },
    { id: 'club', label: t('dsp.eqClub') },
  ];

  const activePresetLabel =
    dspPreset === 'custom'
      ? t('dsp.presetCustomLabel')
      : dspPresets.find((p) => p.id === dspPreset)?.label || dspPreset;

  const handleApplyDSPPreset = (preset: Exclude<DSPPreset, 'custom'>) => {
    setDSPPreset(preset);
    audioEngine.applyDSPPreset(preset);

    if (preset === 'original') {
      setPlaybackRate(1.0);
      setPreservesPitch(true);
      setReverbWet(0);
      setIs8D(false);
      setEQGains([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      setActiveEQPreset('flat');
    } else if (preset === 'slowed-reverb') {
      setPlaybackRate(0.84);
      setPreservesPitch(false);
      setReverbWet(0.38);
      setIs8D(false);
      setEQGains([2, 2, 1, 0, -1, -1, -2, -3, -4, -4]);
      setActiveEQPreset('dark');
    } else if (preset === 'sped-up') {
      setPlaybackRate(1.22);
      setPreservesPitch(false);
      setReverbWet(0);
      setIs8D(false);
      setEQGains([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      setActiveEQPreset('flat');
    } else if (preset === 'bass-boosted') {
      setPlaybackRate(1.0);
      setPreservesPitch(true);
      setReverbWet(0.05);
      setIs8D(false);
      setEQGains([8, 6.5, 4, 1.5, 0, 0, 0.5, 1.5, 2.5, 2]);
      setActiveEQPreset('sub-bass');
    } else if (preset === '8d-spatial') {
      setPlaybackRate(1.0);
      setPreservesPitch(true);
      setReverbWet(0.2);
      setIs8D(true);
      setEQGains([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      setActiveEQPreset('flat');
    }
  };

  const handleSaveCustomPreset = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newPresetName.trim();
    if (!trimmed) return;
    saveCustomDSPPreset(trimmed);
    setNewPresetName('');
    setIsSavingPreset(false);
  };

  const handleEQSliderChange = (index: number, gain: number) => {
    const nextGains = [...eqGains];
    nextGains[index] = gain;
    setEQGains(nextGains);
    audioEngine.setEQBand(index, gain);
    setActiveEQPreset('custom');
    setSelectedAutoEqId('');
    setDSPPreset('custom');
  };

  const handleEQPreset = (presetName: string) => {
    setActiveEQPreset(presetName);
    setSelectedAutoEqId('');
    const gains = audioEngine.setEQPreset(presetName);
    if (gains) {
      setEQGains(gains);
    }
    setDSPPreset('custom');
  };

  const handleAutoEqChange = (profileId: string) => {
    setSelectedAutoEqId(profileId);
    if (!profileId) return;
    const profile = getAutoEqPresetById(profileId);
    if (!profile) return;
    const gains = [...profile.gains];
    setEQGains(gains);
    gains.forEach((g, idx) => audioEngine.setEQBand(idx, g));
    setActiveEQPreset(profile.id === 'studio-flat' ? 'flat' : 'custom');
    setDSPPreset('custom');
  };

  const handleResetAllDsp = () => {
    handleApplyDSPPreset('original');
    setVocalCutEnabled(false);
    setSelectedAutoEqId('studio-flat');
  };

  const ambienceLayers: Array<{
    id: AmbienceLayerId;
    label: string;
    icon: React.ReactNode;
  }> = [
    { id: 'rain', label: t('dsp.ambienceRain'), icon: <CloudRain className="w-3 h-3 shrink-0" /> },
    { id: 'vinyl', label: t('dsp.ambienceVinyl'), icon: <Disc3 className="w-3 h-3 shrink-0" /> },
    { id: 'brown', label: t('dsp.ambienceBrown'), icon: <Waves className="w-3 h-3 shrink-0" /> },
    { id: 'train', label: t('dsp.ambienceTrain'), icon: <TrainFront className="w-3 h-3 shrink-0" /> },
    { id: 'fire', label: t('dsp.ambienceFire'), icon: <Flame className="w-3 h-3 shrink-0" /> },
  ];

  const handleRateChange = (val: number) => {
    const clamped = Math.max(0.65, Math.min(1.5, Number(val.toFixed(2))));
    setPlaybackRate(clamped);
    audioEngine.setPlaybackRate(clamped);
    setDSPPreset('custom');
  };

  const handleReverbChange = (val: number) => {
    const clamped = Math.max(0, Math.min(1, val));
    setReverbWet(clamped);
    audioEngine.setReverbWet(clamped);
    setDSPPreset('custom');
  };

  const handle8DToggle = () => {
    const next = !is8D;
    setIs8D(next);
    audioEngine.toggle8D(next);
    setDSPPreset('custom');
  };

  const handleExportWAV = async () => {
    if (!currentTrack || isExporting) return;
    if (currentTrack.duration > 900) return;

    setIsExporting(true);
    setExportProgress(0);
    try {
      let buffer: AudioBuffer | undefined = currentTrack.buffer;

      if (!buffer && currentTrack.isLocal) {
        const blob = await getLocalTrackBlob(currentTrack.id);
        if (blob) {
          buffer = await audioEngine.decodeFile(blob);
        }
      }

      if (!buffer) {
        const offline = await getOfflineAudio(currentTrack.id);
        if (offline?.blob) {
          buffer = await audioEngine.decodeFile(offline.blob);
        }
      }

      if (!buffer && currentTrack.streamUrl) {
        const url = resolveStreamUrl(currentTrack.streamUrl, { download: true });
        if (url) {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const arrayBuf = await res.arrayBuffer();
          buffer = await audioEngine.decodeAudioData(arrayBuf);
        }
      }

      if (!buffer) {
        throw new Error('No audio source available for export.');
      }

      const wavBlob = await audioEngine.renderProcessedWAV(buffer, (p) => {
        setExportProgress(p);
      });

      const safeTitle = (currentTrack.title || 'track')
        .replace(/[\\/:*?"<>|]+/g, '')
        .slice(0, 48);
      const filename = `${safeTitle} [${dspPreset}].wav`;

      const url = URL.createObjectURL(wavBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      console.error('[DSP WAV EXPORT ERROR]', err);
      alert(t('dsp.exportError'));
    } finally {
      setIsExporting(false);
      setExportProgress(0);
    }
  };

  const formatClipStamp = (sec: number) => {
    const total = Math.max(0, Math.round(sec));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}m${String(s).padStart(2, '0')}s`;
  };

  const resolveCurrentAudioBuffer = async (): Promise<AudioBuffer | undefined> => {
    if (!currentTrack) return undefined;
    let buffer: AudioBuffer | undefined = currentTrack.buffer;
    if (!buffer && currentTrack.isLocal) {
      const blob = await getLocalTrackBlob(currentTrack.id);
      if (blob) buffer = await audioEngine.decodeFile(blob);
    }
    if (!buffer) {
      const offline = await getOfflineAudio(currentTrack.id);
      if (offline?.blob) buffer = await audioEngine.decodeFile(offline.blob);
    }
    if (!buffer && currentTrack.streamUrl) {
      const url = resolveStreamUrl(currentTrack.streamUrl, { download: true });
      if (url) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 25_000);
        try {
          const res = await fetch(url, { signal: controller.signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const arrayBuf = await res.arrayBuffer();
          buffer = await audioEngine.decodeAudioData(arrayBuf);
        } finally {
          clearTimeout(timeoutId);
        }
      }
    }
    return buffer;
  };

  const handleExportClipWAV = async () => {
    if (!currentTrack || isExportingClip || loopA === null || loopB === null || loopB <= loopA + 0.5) {
      return;
    }
    const trackDurationSec = currentTrack.duration || audioEngine.duration || 0;
    if (trackDurationSec > 900) {
      showPlaylistToast(t('dsp.exportMemoryGuard'));
      return;
    }
    if (loopB - loopA > MAX_WAV_CLIP_SECONDS) {
      showPlaylistToast(t('dsp.clipMaxDurationGuard', { maxSec: MAX_WAV_CLIP_SECONDS }));
      return;
    }
    setIsExportingClip(true);
    setClipExportProgress(0.08);
    try {
      const buffer = await resolveCurrentAudioBuffer();
      if (!buffer) {
        throw new Error('No audio source available for clip export.');
      }
      const startSec = Math.max(0, loopA);
      const endSec = Math.min(buffer.duration, startSec + MAX_WAV_CLIP_SECONDS, loopB);
      const wavBlob = await audioEngine.renderProcessedClipWAV(
        buffer,
        startSec,
        endSec,
        (p) => setClipExportProgress(p)
      );
      const safeArtist = (currentTrack.artist || 'Artist').replace(/[\\/:*?"<>|]+/g, '').slice(0, 36);
      const safeTitle = (currentTrack.title || 'Track').replace(/[\\/:*?"<>|]+/g, '').slice(0, 44);
      const filename = `${safeArtist} - ${safeTitle} (clip ${formatClipStamp(startSec)}-${formatClipStamp(endSec)}).wav`;

      const url = URL.createObjectURL(wavBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      console.error('[DSP CLIP WAV EXPORT ERROR]', err);
      alert(t('dsp.exportError'));
    } finally {
      setIsExportingClip(false);
      setClipExportProgress(0);
    }
  };

  const formatTimerClock = (sec: number | null) => {
    if (sec === null) return t('dsp.sleepStopsAfterTrack');
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div
      className={`flex flex-col h-full overflow-y-auto overscroll-contain select-none ${
        compact ? 'p-3 space-y-4' : 'p-4 space-y-5'
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3 shrink-0">
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[var(--accent)]" />
          <span className="font-display font-bold text-xs tracking-wider uppercase text-white">
            {t('dsp.studioTitle')}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <MonolitikHelpButton topicId="dsp" />
          <button
            type="button"
            onClick={handleResetAllDsp}
            className="flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.1] border border-[var(--border-subtle)] text-[10px] font-mono text-white/70 hover:text-white transition-colors"
            title={t('dsp.resetTooltip')}
          >
            <RotateCcw className="w-3 h-3" />
            <span>{t('dsp.resetBtn')}</span>
          </button>
        </div>
      </div>

      {/* 1. Crossfade & Auto-Gain Dynamics */}
      <div className="space-y-3 p-3 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
            <span className="text-white/75 uppercase tracking-wider truncate">
              {t('dsp.seamlessCrossfade')}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[var(--accent)] font-bold">
                {crossfadeDuration === 0
                  ? t('dsp.off')
                  : `${crossfadeDuration.toFixed(1)}${t('dsp.secShort')}`}
              </span>
              <MonolitikHelpButton topicId="crossfade-autodj" size="xs" />
            </div>
          </div>
          <input
            type="range"
            min={0}
            max={8}
            step={0.5}
            value={crossfadeDuration}
            onChange={(e) => setCrossfadeDuration(parseFloat(e.target.value))}
            className="w-full accent-[var(--accent)] cursor-pointer"
          />
        </div>

        {/* Auto-DJ BPM Beatmatch Toggle */}
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex items-start gap-2 min-w-0 pr-1">
            <Disc3
              className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                autoDjEnabled ? 'text-[var(--accent)] animate-spin' : 'text-white/40'
              }`}
              style={autoDjEnabled ? { animationDuration: '4s' } : undefined}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs font-semibold text-white">{t('dsp.autoDjTitle')}</span>
                {autoDjEnabled && (
                  <span className="px-1.5 py-0.5 rounded bg-[var(--accent)]/15 border border-[var(--border-active)] font-mono text-[8px] font-bold uppercase text-[var(--accent)]">
                    {t('dsp.autoDjActiveBadge')}
                  </span>
                )}
              </div>
              <div className="text-[10px] font-mono text-white/45 leading-snug mt-0.5">
                {t('dsp.autoDjDesc')}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setAutoDjEnabled(!autoDjEnabled)}
            className={`w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
              autoDjEnabled ? 'bg-[var(--accent)]' : 'bg-white/15'
            }`}
            aria-label={t('dsp.autoDjTitle')}
          >
            <div
              className={`w-4 h-4 rounded-full transition-transform ${
                autoDjEnabled
                  ? 'translate-x-4 bg-[var(--accent-foreground)]'
                  : 'translate-x-0 bg-white'
              }`}
            />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex items-start gap-2 min-w-0 pr-1">
            <Activity
              className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                autoGain ? 'text-[var(--accent)]' : 'text-white/40'
              }`}
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white">{t('dsp.autoGainTitle')}</div>
              <div className="text-[10px] font-mono text-white/45 leading-snug line-clamp-2 mt-0.5">
                {t('dsp.autoGainDesc')}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setAutoGain(!autoGain)}
            className={`w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
              autoGain ? 'bg-[var(--accent)]' : 'bg-white/15'
            }`}
            aria-label={t('dsp.autoGainAria')}
          >
            <div
              className={`w-4 h-4 rounded-full transition-transform ${
                autoGain
                  ? 'translate-x-4 bg-[var(--accent-foreground)]'
                  : 'translate-x-0 bg-white'
              }`}
            />
          </button>
        </div>
      </div>

      {/* 2. One-Click Studio Presets */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-mono uppercase tracking-widest text-white/45">
            {t('dsp.masterFxPresets')}
          </span>
          <button
            type="button"
            onClick={() => setIsSavingPreset((v) => !v)}
            className="flex items-center gap-1 text-[10px] font-mono text-[var(--accent)] hover:underline"
          >
            <Save className="w-3 h-3" />
            <span>{t('dsp.saveCustom')}</span>
          </button>
        </div>

        {isSavingPreset && (
          <form
            onSubmit={handleSaveCustomPreset}
            className="p-2.5 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-active)] space-y-2"
          >
            <input
              type="text"
              value={newPresetName}
              onChange={(e) => setNewPresetName(e.target.value)}
              placeholder={t('dsp.customNamePlaceholder')}
              autoFocus
              className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.04] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white focus:outline-none font-mono"
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setIsSavingPreset(false);
                  setNewPresetName('');
                }}
                className="px-2.5 py-1 text-[10px] font-mono text-white/50 hover:text-white"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={!newPresetName.trim()}
                className="px-3 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-[10px] font-semibold disabled:opacity-40"
              >
                {t('dsp.saveSnapshot')}
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 gap-1.5">
          {dspPresets.map((p) => {
            const isActive = dspPreset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handleApplyDSPPreset(p.id)}
                className={`flex items-center justify-between px-3 py-2 rounded-[var(--radius-md)] border text-left transition-all ${
                  isActive
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] shadow-[var(--glow-shadow)]'
                    : 'bg-[var(--surface-2)] text-white border-[var(--border-subtle)] hover:border-[var(--border-active)]'
                }`}
              >
                <div>
                  <div className="text-xs font-bold">{p.label}</div>
                  <div
                    className={`text-[10px] font-mono ${
                      isActive ? 'opacity-75' : 'text-white/45'
                    }`}
                  >
                    {p.desc}
                  </div>
                </div>
                {isActive && <Sparkles className="w-3.5 h-3.5 shrink-0" />}
              </button>
            );
          })}
        </div>

        {/* User Custom Presets */}
        {customDSPPresets.length > 0 && (
          <div className="pt-2 space-y-1.5">
            <div className="text-[10px] font-mono uppercase tracking-wider text-white/40 flex items-center gap-1">
              <Bookmark className="w-3 h-3" />
              <span>{t('dsp.customSnapshots', { count: customDSPPresets.length })}</span>
            </div>
            <div className="space-y-1">
              {customDSPPresets.map((cp) => (
                <div
                  key={cp.id}
                  className="flex items-center justify-between px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] border border-[var(--border-subtle)]"
                >
                  <button
                    type="button"
                    onClick={() => {
                      applyCustomDSPPreset(cp);
                      setActiveEQPreset('custom');
                    }}
                    className="flex-1 text-left text-xs text-white/85 hover:text-[var(--accent)] truncate"
                  >
                    {cp.name}{' '}
                    <span className="font-mono text-[10px] text-white/40">
                      ({cp.playbackRate.toFixed(2)}x)
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteCustomDSPPreset(cp.id)}
                    className="p-1 text-white/40 hover:text-rose-400"
                    title={t('dsp.deleteCustomTooltip')}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 3. Speed & Pitch Preservation + Reverb & 8D */}
      <div className="space-y-3 p-3 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
        {/* Tempo Slider */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-mono">
            <span className="flex items-center gap-1.5 text-white/75">
              <Gauge className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{t('dsp.tempoSpeed')}</span>
            </span>
            <div className="flex items-center gap-2">
              <span className="text-[var(--accent)] font-bold">{playbackRate.toFixed(2)}x</span>
              {playbackRate !== 1 && (
                <button
                  type="button"
                  onClick={() => handleRateChange(1)}
                  className="text-[9px] text-white/45 hover:text-white underline"
                >
                  1.0x
                </button>
              )}
            </div>
          </div>
          <input
            type="range"
            min={0.65}
            max={1.5}
            step={0.01}
            value={playbackRate}
            onChange={(e) => handleRateChange(parseFloat(e.target.value))}
            className="w-full accent-[var(--accent)] cursor-pointer"
          />
        </div>

        {/* Preserve Pitch Toggle */}
        <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
          <div className="min-w-0 pr-2">
            <div className="text-xs font-semibold text-white">{t('dsp.preservePitchTitle')}</div>
            <div className="text-[10px] font-mono text-white/40 leading-snug">
              {preservesPitch ? t('dsp.preservePitchOn') : t('dsp.preservePitchOff')}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setPreservesPitch(!preservesPitch)}
            className={`w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
              preservesPitch ? 'bg-[var(--accent)]' : 'bg-white/15'
            }`}
            aria-label={t('dsp.preservePitchAria')}
          >
            <div
              className={`w-4 h-4 rounded-full transition-transform ${
                preservesPitch
                  ? 'translate-x-4 bg-[var(--accent-foreground)]'
                  : 'translate-x-0 bg-white'
              }`}
            />
          </button>
        </div>

        {/* Stereo Impulse Reverb */}
        <div className="space-y-1.5 pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex items-center justify-between text-[11px] font-mono">
            <span className="flex items-center gap-1.5 text-white/75">
              <Waves className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{t('dsp.stereoReverb')}</span>
            </span>
            <span className="text-[var(--accent)] font-bold">{Math.round(reverbWet * 100)}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={reverbWet}
            onChange={(e) => handleReverbChange(parseFloat(e.target.value))}
            className="w-full accent-[var(--accent)] cursor-pointer"
          />
        </div>

        {/* 8D Spatial Orbit */}
        <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
          <div className="min-w-0 pr-2">
            <div className="text-xs font-semibold text-white">{t('dsp.spatial8dTitle')}</div>
            <div className="text-[10px] font-mono text-white/40 leading-snug">
              {t('dsp.spatial8dDesc')}
            </div>
          </div>
          <button
            type="button"
            onClick={handle8DToggle}
            className={`w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
              is8D ? 'bg-[var(--accent)]' : 'bg-white/15'
            }`}
            aria-label={t('dsp.spatial8dAria')}
          >
            <div
              className={`w-4 h-4 rounded-full transition-transform ${
                is8D ? 'translate-x-4 bg-[var(--accent-foreground)]' : 'translate-x-0 bg-white'
              }`}
            />
          </button>
        </div>

        {/* Karaoke Mid/Side Vocal Cut */}
        <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex items-start gap-2 min-w-0 pr-2">
            <MicOff
              className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                vocalCutEnabled ? 'text-[var(--accent)]' : 'text-white/40'
              }`}
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white">{t('dsp.vocalCutTitle')}</div>
              <div className="text-[10px] font-mono text-white/40 leading-snug">
                {t('dsp.vocalCutDesc')}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setVocalCutEnabled(!vocalCutEnabled)}
            className={`w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
              vocalCutEnabled ? 'bg-[var(--accent)]' : 'bg-white/15'
            }`}
            aria-label={t('dsp.vocalCutTitle')}
          >
            <div
              className={`w-4 h-4 rounded-full transition-transform ${
                vocalCutEnabled
                  ? 'translate-x-4 bg-[var(--accent-foreground)]'
                  : 'translate-x-0 bg-white'
              }`}
            />
          </button>
        </div>

        {/* Stream Quality (Data Saver) */}
        <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex items-center justify-between text-[11px] font-mono">
            <span className="flex items-center gap-1.5 text-white/75">
              <Signal className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{t('dsp.audioQualityTitle')}</span>
            </span>
            <span className="text-[10px] text-[var(--accent)] font-bold">
              {audioQuality === 'saver' ? t('dsp.qualitySaverBadge') : t('dsp.qualityHighBadge')}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setAudioQuality('high')}
              className={`px-2.5 py-1.5 rounded-[var(--radius-sm)] text-[10px] font-mono font-bold border transition-colors ${
                audioQuality === 'high'
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                  : 'bg-black/30 text-white/60 border-[var(--border-subtle)] hover:text-white'
              }`}
            >
              {t('dsp.qualityHighBtn')}
            </button>
            <button
              type="button"
              onClick={() => setAudioQuality('saver')}
              className={`px-2.5 py-1.5 rounded-[var(--radius-sm)] text-[10px] font-mono font-bold border transition-colors ${
                audioQuality === 'saver'
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                  : 'bg-black/30 text-white/60 border-[var(--border-subtle)] hover:text-white'
              }`}
            >
              {t('dsp.qualitySaverBtn')}
            </button>
          </div>
        </div>

        {/* Wi-Fi Auto-Cache Liked Tracks */}
        <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
          <div className="min-w-0 pr-2">
            <div className="text-xs font-semibold text-white flex items-center gap-1.5">
              <Wifi className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span>{t('dsp.wifiAutoCacheLikesTitle')}</span>
            </div>
            <div className="text-[10px] font-mono text-white/40 leading-snug">
              {t('dsp.wifiAutoCacheLikesDesc')}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setAutoCacheLikesWifi(!autoCacheLikesWifi)}
            className={`w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
              autoCacheLikesWifi ? 'bg-[var(--accent)]' : 'bg-white/15'
            }`}
            aria-label={t('dsp.wifiAutoCacheLikesTitle')}
          >
            <div
              className={`w-4 h-4 rounded-full transition-transform ${
                autoCacheLikesWifi
                  ? 'translate-x-4 bg-[var(--accent-foreground)]'
                  : 'translate-x-0 bg-white'
              }`}
            />
          </button>
        </div>
      </div>

      {/* 3b. Procedural Offline Ambience Soundscape Mixer */}
      <div className="space-y-2.5 p-3 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <CloudRain
              className={`w-3.5 h-3.5 shrink-0 ${
                ambienceState.layer ? 'text-[var(--accent)]' : 'text-white/45'
              }`}
            />
            <span className="text-[10px] font-mono uppercase tracking-widest text-white/70 truncate">
              {t('dsp.ambienceTitle')}
            </span>
          </div>
          {ambienceState.layer && (
            <button
              type="button"
              onClick={() => ambienceEngine.stop()}
              className="text-[10px] font-mono text-white/50 hover:text-white transition-colors"
            >
              {t('dsp.off')}
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5">
          {ambienceLayers.map((item) => {
            const active = ambienceState.layer === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => ambienceEngine.setLayer(active ? null : item.id)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-pill)] text-[10px] font-mono border transition-all ${
                  active
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
                    : 'bg-black/30 text-white/70 border-[var(--border-subtle)] hover:border-[var(--border-active)] hover:text-white'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="space-y-1 pt-0.5">
          <div className="flex items-center justify-between text-[10px] font-mono">
            <span className="flex items-center gap-1.5 text-white/55">
              <Volume2 className="w-3 h-3 text-[var(--accent)]" />
              <span>{t('dsp.ambienceVolume')}</span>
            </span>
            <span className="text-[var(--accent)] font-bold">
              {Math.round(ambienceState.volume * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={ambienceState.volume}
            onChange={(e) => ambienceEngine.setVolume(parseFloat(e.target.value))}
            aria-label={t('dsp.ambienceVolume')}
            className="w-full accent-[var(--accent)] cursor-pointer"
          />
        </div>
      </div>

      {/* 4. 10-Band Parametric Equalizer */}
      <div className="space-y-3 p-3 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-[10px] font-mono uppercase tracking-widest text-white/50">
            {t('dsp.eqTitle')}
          </span>
          <div className="flex flex-wrap gap-1">
            {eqPresetItems.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleEQPreset(preset.id)}
                className={`px-1.5 py-0.5 rounded text-[9px] font-mono uppercase transition-colors ${
                  activeEQPreset === preset.id
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold'
                    : 'bg-white/[0.06] text-white/60 hover:text-white'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {/* AutoEQ Headphone Compensation Selector */}
        <div className="space-y-1">
          <label
            htmlFor="monolith-autoeq-select"
            className="flex items-center gap-1.5 text-[10px] font-mono text-white/55"
          >
            <Headphones className="w-3 h-3 text-[var(--accent)] shrink-0" />
            <span>{t('dsp.autoEqLabel')}</span>
          </label>
          <select
            id="monolith-autoeq-select"
            value={selectedAutoEqId}
            onChange={(e) => handleAutoEqChange(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--bg-base)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[11px] font-mono text-white focus:outline-none cursor-pointer"
          >
            <option value="">{t('dsp.autoEqPlaceholder')}</option>
            {AUTO_EQ_PRESETS.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.id === 'studio-flat' ? t('dsp.autoEqStudioFlat') : profile.name}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-10 gap-1 pt-1">
          {EQ_LABELS.map((freq, idx) => {
            const val = eqGains[idx] ?? 0;
            return (
              <div key={freq} className="flex flex-col items-center gap-1">
                <span className="font-mono text-[8px] text-[var(--accent)]">
                  {val > 0 ? `+${val}` : val}
                </span>
                <input
                  type="range"
                  min={-12}
                  max={12}
                  step={0.5}
                  value={val}
                  onChange={(e) => handleEQSliderChange(idx, parseFloat(e.target.value))}
                  aria-label={t('dsp.eqBandAria', { freq })}
                  className="h-20 w-2 appearance-none accent-[var(--accent)] cursor-pointer"
                  style={{ writingMode: 'vertical-lr', direction: 'rtl' }}
                />
                <span className="font-mono text-[8px] text-white/40">{freq}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* 5. Sleep Timer */}
      <div className="space-y-2.5 p-3 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Moon
              className={`w-3.5 h-3.5 ${
                sleepTimerMode !== 'off' ? 'text-[var(--accent)]' : 'text-white/50'
              }`}
            />
            <span className="text-[10px] font-mono uppercase tracking-widest text-white/65">
              {t('dsp.sleepTimerTitle')}
            </span>
          </div>
          {sleepTimerMode !== 'off' && (
            <button
              type="button"
              onClick={cancelSleepTimer}
              className="flex items-center gap-1 text-[10px] font-mono text-rose-300 hover:text-rose-200"
            >
              <X className="w-3 h-3" />
              <span>{t('common.cancel')}</span>
            </button>
          )}
        </div>

        {sleepTimerMode !== 'off' && (
          <div className="px-2.5 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 border border-[var(--border-active)] flex items-center justify-between text-xs font-mono">
            <span className="text-white/80">{t('dsp.sleepFadeOutIn')}</span>
            <span className="text-[var(--accent)] font-bold">
              {formatTimerClock(sleepTimerRemainingSec)}
            </span>
          </div>
        )}

        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { id: '15m', label: t('dsp.sleepMinutes', { m: 15 }) },
              { id: '30m', label: t('dsp.sleepMinutes', { m: 30 }) },
              { id: '45m', label: t('dsp.sleepMinutes', { m: 45 }) },
              { id: '60m', label: t('dsp.sleepMinutes', { m: 60 }) },
              { id: 'end-of-track', label: t('dsp.sleepEndOfTrack') },
              { id: 'off', label: t('dsp.sleepOffBtn') },
            ] as const
          ).map((item) => {
            const active = sleepTimerMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSleepTimer(item.id === 'off' ? 'off' : active ? 'off' : item.id)}
                className={`px-2 py-1.5 rounded-[var(--radius-sm)] text-[10px] font-mono border transition-all ${
                  active
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold'
                    : 'bg-black/30 text-white/70 border-[var(--border-subtle)] hover:border-[var(--border-active)] hover:text-white'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 5b. A-B Loop & Processed Clip Export */}
      <div className="space-y-2.5 p-3 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Scissors className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span className="text-[10px] font-mono uppercase tracking-widest text-white/70 truncate">
              {t('dsp.abLoopTitle')}
            </span>
          </div>
          {(loopA !== null || loopB !== null) && (
            <button
              type="button"
              onClick={resetAbLoop}
              className="text-[10px] font-mono text-white/45 hover:text-white transition-colors"
            >
              {t('dsp.resetBtn')}
            </button>
          )}
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            disabled={!currentTrack}
            onClick={() => {
              const nowSec = audioEngine.isPlaying
                ? audioEngine.getCurrentTime()
                : useMonolithStore.getState().currentTime;
              setLoopA(nowSec);
            }}
            className={`px-2 py-1.5 rounded-[var(--radius-sm)] text-[10px] font-mono border transition-all disabled:opacity-40 ${
              loopA !== null
                ? 'bg-[var(--accent)]/18 border-[var(--border-active)] text-[var(--accent)] font-bold'
                : 'bg-black/30 border-[var(--border-subtle)] text-white/75 hover:text-white'
            }`}
          >
            {loopA !== null ? `A · ${formatTime(loopA)}` : t('dsp.pointABtn')}
          </button>

          <button
            type="button"
            disabled={!currentTrack}
            onClick={() => {
              const nowSec = audioEngine.isPlaying
                ? audioEngine.getCurrentTime()
                : useMonolithStore.getState().currentTime;
              setLoopB(nowSec);
            }}
            className={`px-2 py-1.5 rounded-[var(--radius-sm)] text-[10px] font-mono border transition-all disabled:opacity-40 ${
              loopB !== null
                ? 'bg-[var(--accent)]/18 border-[var(--border-active)] text-[var(--accent)] font-bold'
                : 'bg-black/30 border-[var(--border-subtle)] text-white/75 hover:text-white'
            }`}
          >
            {loopB !== null ? `B · ${formatTime(loopB)}` : t('dsp.pointBBtn')}
          </button>

          <button
            type="button"
            disabled={loopA === null || loopB === null || loopB <= loopA + 0.5}
            onClick={() => setAbLoopActive(!isAbLoopActive)}
            className={`flex items-center justify-center gap-1 px-2 py-1.5 rounded-[var(--radius-sm)] text-[10px] font-mono border transition-all disabled:opacity-40 ${
              isAbLoopActive
                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
                : 'bg-black/30 border-[var(--border-subtle)] text-white/75 hover:text-white'
            }`}
          >
            <Repeat className="w-3 h-3 shrink-0" />
            <span>{t('dsp.abLoopToggleBtn')}</span>
          </button>
        </div>

        {(() => {
          const clipSec =
            loopA !== null && loopB !== null && loopB > loopA + 0.5 ? loopB - loopA : 0;
          const exceedsClipCap = clipSec > MAX_WAV_CLIP_SECONDS;
          return (
            <>
              <button
                type="button"
                disabled={
                  !currentTrack ||
                  isExportingClip ||
                  loopA === null ||
                  loopB === null ||
                  loopB <= loopA + 0.5 ||
                  exceedsClipCap
                }
                onClick={() => void handleExportClipWAV()}
                className="w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-[var(--accent)] hover:text-[var(--accent-foreground)] border border-[var(--border-subtle)] hover:border-[var(--accent)] text-white font-semibold text-[11px] disabled:opacity-40 transition-all"
              >
                {isExportingClip ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span>
                      {t('dsp.renderingChain', { pct: Math.round(clipExportProgress * 100) })}
                    </span>
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {t('dsp.exportClipWavBtn')}
                      {clipSec > 0
                        ? ` (${Math.min(MAX_WAV_CLIP_SECONDS, Math.round(clipSec))}${t('dsp.secShort')})`
                        : ''}
                    </span>
                  </>
                )}
              </button>
              {exceedsClipCap && (
                <p className="text-[10px] font-mono text-amber-300 leading-snug">
                  {t('dsp.clipMaxDurationGuard', { maxSec: MAX_WAV_CLIP_SECONDS })}
                </p>
              )}
            </>
          );
        })()}
      </div>

      {/* 6. Offline Master DSP Render & Export */}
      <div className="space-y-2 p-3 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
        <div className="flex items-center justify-between text-[10px] font-mono text-white/50 uppercase gap-2">
          <span>{t('dsp.offlineRenderTitle')}</span>
          <span className="text-[var(--accent)] truncate">{activePresetLabel}</span>
        </div>

        {currentTrack ? (
          currentTrack.duration > 900 ? (
            <div className="text-[11px] font-mono text-white/40 py-1">
              {t('dsp.exportMemoryGuard')}
            </div>
          ) : (
            <button
              type="button"
              disabled={isExporting}
              onClick={handleExportWAV}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 disabled:opacity-50 transition-all shadow-[var(--glow-shadow)]"
            >
              {isExporting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>
                    {t('dsp.renderingChain', { pct: Math.round(exportProgress * 100) })}
                  </span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    {t('dsp.exportWavBtn', { title: currentTrack.title })}
                  </span>
                </>
              )}
            </button>
          )
        ) : (
          <div className="text-[11px] font-mono text-white/40">
            {t('dsp.selectTrackExportHint')}
          </div>
        )}
      </div>
    </div>
  );
};

export default DSPPanel;
