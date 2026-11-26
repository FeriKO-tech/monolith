'use client';

import React, { useState } from 'react';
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
} from 'lucide-react';
import audioEngine, { DSPPreset } from '@/lib/audioEngine';
import { useMonolithStore } from '@/lib/store';
import { getLocalTrackBlob, getOfflineAudio } from '@/lib/storage';
import { resolveStreamUrl } from '@/lib/streamNode';

const EQ_LABELS = ['32', '64', '125', '250', '500', '1K', '2K', '4K', '8K', '16K'];

export const DSPPanel: React.FC = () => {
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
    customDSPPresets,
    saveCustomDSPPreset,
    deleteCustomDSPPreset,
    applyCustomDSPPreset,
    sleepTimerMode,
    sleepTimerRemainingSec,
    setSleepTimer,
    cancelSleepTimer,
  } = useMonolithStore();

  const [activeEQPreset, setActiveEQPreset] = useState<string>('flat');
  const [isSavingPreset, setIsSavingPreset] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);

  const dspPresets: { id: Exclude<DSPPreset, 'custom'>; label: string; desc: string }[] = [
    { id: 'original', label: 'Studio Clean', desc: 'Flat 1.0x reference • Pitch locked' },
    { id: 'slowed-reverb', label: 'Slowed + Reverb', desc: '0.84x tape pitch • 38% IR room' },
    { id: 'sped-up', label: 'Nightcore', desc: '1.22x energy pitch shift' },
    { id: '8d-spatial', label: '8D Spatial', desc: '360° binaural LFO panner' },
    { id: 'bass-boosted', label: 'Sub-Bass Boost', desc: '+8dB sub shelf • Peak limiter' },
  ];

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
    setDSPPreset('custom');
  };

  const handleEQPreset = (presetName: string) => {
    setActiveEQPreset(presetName);
    const gains = audioEngine.setEQPreset(presetName);
    if (gains) {
      setEQGains(gains);
    }
    setDSPPreset('custom');
  };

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
      alert('Unable to render WAV for this stream.');
    } finally {
      setIsExporting(false);
      setExportProgress(0);
    }
  };

  const formatTimerClock = (sec: number | null) => {
    if (sec === null) return 'Stops after current track';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div className="flex flex-col h-full overflow-y-auto p-4 space-y-5 select-none">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3 shrink-0">
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[var(--accent)]" />
          <span className="font-display font-bold text-xs tracking-wider uppercase text-white">
            AUDIO STUDIO 2.0
          </span>
        </div>

        <button
          type="button"
          onClick={() => handleApplyDSPPreset('original')}
          className="flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.1] border border-[var(--border-subtle)] text-[10px] font-mono text-white/70 hover:text-white transition-colors"
          title="Reset DSP to Studio Clean"
        >
          <RotateCcw className="w-3 h-3" />
          <span>Reset</span>
        </button>
      </div>

      {/* 1. Crossfade & Auto-Gain Dynamics */}
      <div className="space-y-3 p-3 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-mono">
            <span className="text-white/75 uppercase tracking-wider">Seamless Crossfade</span>
            <span className="text-[var(--accent)] font-bold">
              {crossfadeDuration === 0 ? 'OFF' : `${crossfadeDuration.toFixed(1)}s`}
            </span>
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

        <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex items-center gap-2 min-w-0 pr-2">
            <Activity
              className={`w-3.5 h-3.5 shrink-0 ${
                autoGain ? 'text-[var(--accent)]' : 'text-white/40'
              }`}
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white">Auto-Gain Normalizer</div>
              <div className="text-[10px] font-mono text-white/40 truncate">
                Broadcast compressor levels quiet & loud tracks
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setAutoGain(!autoGain)}
            className={`w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
              autoGain ? 'bg-[var(--accent)]' : 'bg-white/15'
            }`}
            aria-label="Toggle Auto-Gain Normalization"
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
            Master FX Presets
          </span>
          <button
            type="button"
            onClick={() => setIsSavingPreset((v) => !v)}
            className="flex items-center gap-1 text-[10px] font-mono text-[var(--accent)] hover:underline"
          >
            <Save className="w-3 h-3" />
            <span>Save Custom</span>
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
              placeholder="Custom FX name..."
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
                Cancel
              </button>
              <button
                type="submit"
                disabled={!newPresetName.trim()}
                className="px-3 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-[10px] font-semibold disabled:opacity-40"
              >
                Save Snapshot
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
              <span>Custom Snapshots ({customDSPPresets.length})</span>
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
                    title="Delete custom preset"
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
              <span>TEMPO SPEED</span>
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
          <div>
            <div className="text-xs font-semibold text-white">Preserve Vocal Pitch</div>
            <div className="text-[10px] font-mono text-white/40">
              {preservesPitch ? 'Key-locked timestretch' : 'Analog tape pitch shift'}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setPreservesPitch(!preservesPitch)}
            className={`w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
              preservesPitch ? 'bg-[var(--accent)]' : 'bg-white/15'
            }`}
            aria-label="Toggle Pitch Preservation"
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
              <span>STEREO IR REVERB</span>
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
          <div>
            <div className="text-xs font-semibold text-white">8D Binaural Spatial</div>
            <div className="text-[10px] font-mono text-white/40">360° LFO stereo azimuth sweep</div>
          </div>
          <button
            type="button"
            onClick={handle8DToggle}
            className={`w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
              is8D ? 'bg-[var(--accent)]' : 'bg-white/15'
            }`}
            aria-label="Toggle 8D Spatial Panning"
          >
            <div
              className={`w-4 h-4 rounded-full transition-transform ${
                is8D ? 'translate-x-4 bg-[var(--accent-foreground)]' : 'translate-x-0 bg-white'
              }`}
            />
          </button>
        </div>
      </div>

      {/* 4. 10-Band Parametric Equalizer */}
      <div className="space-y-3 p-3 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-mono uppercase tracking-widest text-white/50">
            10-Band Parametric EQ
          </span>
          <div className="flex flex-wrap gap-1">
            {['flat', 'sub-bass', 'dark', 'vocal', 'club'].map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => handleEQPreset(preset)}
                className={`px-1.5 py-0.5 rounded text-[9px] font-mono uppercase transition-colors ${
                  activeEQPreset === preset
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold'
                    : 'bg-white/[0.06] text-white/60 hover:text-white'
                }`}
              >
                {preset}
              </button>
            ))}
          </div>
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
                  aria-label={`${freq}Hz EQ Band`}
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
              Sleep Timer
            </span>
          </div>
          {sleepTimerMode !== 'off' && (
            <button
              type="button"
              onClick={cancelSleepTimer}
              className="flex items-center gap-1 text-[10px] font-mono text-rose-300 hover:text-rose-200"
            >
              <X className="w-3 h-3" />
              <span>Cancel</span>
            </button>
          )}
        </div>

        {sleepTimerMode !== 'off' && (
          <div className="px-2.5 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 border border-[var(--border-active)] flex items-center justify-between text-xs font-mono">
            <span className="text-white/80">Fade-out & pause in</span>
            <span className="text-[var(--accent)] font-bold">
              {formatTimerClock(sleepTimerRemainingSec)}
            </span>
          </div>
        )}

        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { id: '15m', label: '15 min' },
              { id: '30m', label: '30 min' },
              { id: '45m', label: '45 min' },
              { id: '60m', label: '60 min' },
              { id: 'end-of-track', label: 'End of Track' },
            ] as const
          ).map((item) => {
            const active = sleepTimerMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSleepTimer(active ? 'off' : item.id)}
                className={`px-2 py-1.5 rounded-[var(--radius-sm)] text-[10px] font-mono border transition-all ${
                  item.id === 'end-of-track' ? 'col-span-2' : ''
                } ${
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

      {/* 6. Offline Master DSP Render & Export */}
      <div className="space-y-2 p-3 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
        <div className="flex items-center justify-between text-[10px] font-mono text-white/50 uppercase">
          <span>Offline Master Render</span>
          <span className="text-[var(--accent)]">{dspPreset}</span>
        </div>

        {currentTrack ? (
          currentTrack.duration > 900 ? (
            <div className="text-[11px] font-mono text-white/40 py-1">
              DSP export disabled for tracks &gt; 15 min (memory guard)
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
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Rendering DSP Chain ({Math.round(exportProgress * 100)}%)...</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5" />
                  <span className="truncate">Export Processed WAV ({currentTrack.title})</span>
                </>
              )}
            </button>
          )
        ) : (
          <div className="text-[11px] font-mono text-white/40">
            Select a track to render &amp; export with active DSP
          </div>
        )}
      </div>
    </div>
  );
};

export default DSPPanel;
