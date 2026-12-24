// ECHOLITH - DSP, EQ, Audio Effects, Sonic Radar Auto-Vibe & Visualizer Slice
import audioEngine from '../../audioEngine';
import ambienceEngine from '../../ambienceEngine';
import { isIOS } from '../../platform';
import { resolveAutoVibeDspTransition, type RadarDspSnapshot } from '../../sonicRadarEngine';
import {
  markGuestMigrationPending,
  saveCustomDSPPresetsToStorage,
  saveSettingsToStorage,
  type CustomDSPPreset,
} from '../../storage';
import { scheduleCloudSyncLazy as scheduleCloudSync } from '../cloudBridge';
import type { DspSlice, MonolithSliceCreator } from '../types';

export const createDspSlice: MonolithSliceCreator<DspSlice> = (set, get) => ({
  dspPreset: 'original',
  eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  playbackRate: 1,
  reverbWet: 0,
  is8D: false,
  autoGain: false,
  preservesPitch: true,
  crossfadeDuration: 0,
  autoDjEnabled: false,
  vocalCutEnabled: false,
  loopA: null,
  loopB: null,
  isAbLoopActive: false,
  customDSPPresets: [],
  radarCoords: { x: 0, y: 0 },
  radarAutoVibeEnabled: false,
  radarAutoVibeBaseline: null,
  radarAutoVibeActiveProfile: null,
  visualizerMode: 'bars',

  setDSPPreset: (preset) => {
    set({ dspPreset: preset });
    saveSettingsToStorage({ dspPreset: preset });
    scheduleCloudSync();
  },

  setEQGains: (gains) => {
    set({ eqGains: gains });
    saveSettingsToStorage({ eqGains: gains });
    scheduleCloudSync();
  },

  setPlaybackRate: (rate) => {
    set({ playbackRate: rate });
    saveSettingsToStorage({ playbackRate: rate });
  },

  setReverbWet: (wet) => {
    set({ reverbWet: wet });
    saveSettingsToStorage({ reverbWet: wet });
  },

  setIs8D: (enabled) => {
    set({ is8D: enabled });
    saveSettingsToStorage({ is8D: enabled });
  },

  setAutoGain: (enabled) => {
    set({ autoGain: enabled });
    audioEngine.setAutoGain(enabled);
    saveSettingsToStorage({ autoGain: enabled });
    scheduleCloudSync();
  },

  setPreservesPitch: (enabled) => {
    set({ preservesPitch: enabled });
    audioEngine.setPreservesPitch(enabled);
    saveSettingsToStorage({ preservesPitch: enabled });
    scheduleCloudSync();
  },

  setCrossfadeDuration: (seconds) => {
    const val = Math.max(0, Math.min(8, seconds));
    set({ crossfadeDuration: val });
    audioEngine.setCrossfadeDuration(val);
    saveSettingsToStorage({ crossfadeDuration: val });
    scheduleCloudSync();
  },

  setAutoDjEnabled: (enabled) => {
    const next = Boolean(enabled);
    const currentXfade = get().crossfadeDuration;
    const nextXfade = next && currentXfade < 5 ? 6 : currentXfade;
    set({
      autoDjEnabled: next,
      ...(nextXfade !== currentXfade ? { crossfadeDuration: nextXfade } : {}),
    });
    audioEngine.setAutoDjEnabled(next);
    if (nextXfade !== currentXfade) {
      audioEngine.setCrossfadeDuration(nextXfade);
    }
    saveSettingsToStorage({
      autoDjEnabled: next,
      ...(nextXfade !== currentXfade ? { crossfadeDuration: nextXfade } : {}),
    });
    scheduleCloudSync();
  },

  setVocalCutEnabled: (enabled) => {
    const next = Boolean(enabled);
    set({ vocalCutEnabled: next });
    audioEngine.setVocalCut(next);
    saveSettingsToStorage({ vocalCutEnabled: next });
    scheduleCloudSync();
  },

  setLoopA: (sec) => {
    const s = get();
    const nextA = sec !== null && Number.isFinite(sec) ? Math.max(0, sec) : null;
    let nextB = s.loopB;
    if (nextA !== null && nextB !== null && nextB <= nextA + 0.5) {
      nextB = null;
    }
    const nextActive = Boolean(
      s.isAbLoopActive && nextA !== null && nextB !== null && nextB > nextA + 0.5
    );
    set({ loopA: nextA, loopB: nextB, isAbLoopActive: nextActive });
    audioEngine.setAbLoop(nextA, nextB, nextActive);
  },

  setLoopB: (sec) => {
    const s = get();
    const nextB = sec !== null && Number.isFinite(sec) ? Math.max(0, sec) : null;
    let nextA = s.loopA;
    if (nextB !== null && nextA !== null && nextB <= nextA + 0.5) {
      // Swap cleanly if user placed B before A
      const oldA = nextA;
      nextA = nextB;
      const swappedB = oldA;
      const canLoop = swappedB > nextA + 0.5;
      set({ loopA: nextA, loopB: swappedB, isAbLoopActive: canLoop });
      audioEngine.setAbLoop(nextA, swappedB, canLoop);
      return;
    }
    const canLoop = Boolean(nextA !== null && nextB !== null && nextB > nextA + 0.5);
    set({ loopB: nextB, isAbLoopActive: canLoop });
    audioEngine.setAbLoop(nextA, nextB, canLoop);
  },

  setAbLoopActive: (active) => {
    const s = get();
    const valid = Boolean(
      active && s.loopA !== null && s.loopB !== null && s.loopB > s.loopA + 0.5
    );
    set({ isAbLoopActive: valid });
    audioEngine.setAbLoop(s.loopA, s.loopB, valid);
  },

  resetAbLoop: () => {
    set({ loopA: null, loopB: null, isAbLoopActive: false });
    audioEngine.clearAbLoop();
  },

  saveCustomDSPPreset: (name) => {
    const { eqGains, playbackRate, reverbWet, is8D, customDSPPresets } = get();
    const newPreset: CustomDSPPreset = {
      id: `dsp-${Date.now()}`,
      name: name.trim() || 'Custom Preset',
      eqGains: [...eqGains],
      playbackRate,
      reverbWet,
      is8D,
    };
    const updated = [...customDSPPresets, newPreset];
    set({ customDSPPresets: updated, dspPreset: 'custom' });
    saveCustomDSPPresetsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
  },

  deleteCustomDSPPreset: (id) => {
    const updated = get().customDSPPresets.filter((p) => p.id !== id);
    set({ customDSPPresets: updated });
    saveCustomDSPPresetsToStorage(updated);
    scheduleCloudSync();
  },

  applyCustomDSPPreset: (preset) => {
    set({
      dspPreset: 'custom',
      eqGains: [...preset.eqGains],
      playbackRate: preset.playbackRate,
      reverbWet: preset.reverbWet,
      is8D: preset.is8D,
    });
    audioEngine.setPlaybackRate(preset.playbackRate);
    audioEngine.setReverbWet(preset.reverbWet);
    audioEngine.toggle8D(preset.is8D);
    preset.eqGains.forEach((g, i) => audioEngine.setEQBand(i, g));
    saveSettingsToStorage({
      dspPreset: 'custom',
      eqGains: preset.eqGains,
      playbackRate: preset.playbackRate,
      reverbWet: preset.reverbWet,
      is8D: preset.is8D,
    });
    scheduleCloudSync();
  },

  setRadarCoords: (coords) => {
    const x = Number(Math.max(-1, Math.min(1, Number(coords.x) || 0)).toFixed(3));
    const y = Number(Math.max(-1, Math.min(1, Number(coords.y) || 0)).toFixed(3));
    set({ radarCoords: { x, y } });
    if (get().radarAutoVibeEnabled) {
      get().syncRadarAutoVibeCoords({ x, y });
    }
  },

  setRadarAutoVibeEnabled: (enabled, coords) => {
    if (isIOS()) {
      set({
        radarAutoVibeEnabled: false,
        radarAutoVibeBaseline: null,
        radarAutoVibeActiveProfile: null,
      });
      return;
    }
    const s = get();
    const targetCoords = coords ?? s.radarCoords;
    const amb = ambienceEngine.getState();
    const currentSnapshot: RadarDspSnapshot = {
      dspPreset: s.dspPreset,
      eqGains: [...s.eqGains],
      playbackRate: s.playbackRate,
      reverbWet: s.reverbWet,
      is8D: s.is8D,
      preservesPitch: s.preservesPitch,
      ambienceLayer: amb.layer,
      ambienceVolume: amb.volume,
    };

    const transition = resolveAutoVibeDspTransition({
      enabled,
      current: currentSnapshot,
      baseline: s.radarAutoVibeBaseline,
      x: targetCoords.x,
      y: targetCoords.y,
    });

    const next = transition.nextDsp;
    audioEngine.setPreservesPitch(next.preservesPitch);
    audioEngine.setPlaybackRate(next.playbackRate);
    audioEngine.setReverbWet(next.reverbWet);
    audioEngine.toggle8D(next.is8D);
    next.eqGains.forEach((g, idx) => audioEngine.setEQBand(idx, g));
    ambienceEngine.setVolume(next.ambienceVolume);
    ambienceEngine.setLayer(next.ambienceLayer);

    // Ephemeral runtime update: never overwrites user's persisted DSP settings in localStorage/Firestore
    set({
      radarAutoVibeEnabled: enabled,
      radarAutoVibeBaseline: transition.baseline,
      radarAutoVibeActiveProfile: transition.activeProfile?.id ?? null,
      dspPreset: next.dspPreset,
      eqGains: [...next.eqGains],
      playbackRate: next.playbackRate,
      reverbWet: next.reverbWet,
      is8D: next.is8D,
      preservesPitch: next.preservesPitch,
    });
  },

  syncRadarAutoVibeCoords: (coords) => {
    const s = get();
    if (!s.radarAutoVibeEnabled || isIOS()) return;
    const amb = ambienceEngine.getState();
    const currentSnapshot: RadarDspSnapshot = {
      dspPreset: s.dspPreset,
      eqGains: [...s.eqGains],
      playbackRate: s.playbackRate,
      reverbWet: s.reverbWet,
      is8D: s.is8D,
      preservesPitch: s.preservesPitch,
      ambienceLayer: amb.layer,
      ambienceVolume: amb.volume,
    };
    const transition = resolveAutoVibeDspTransition({
      enabled: true,
      current: currentSnapshot,
      baseline: s.radarAutoVibeBaseline,
      x: coords.x,
      y: coords.y,
    });

    const nextProfileId = transition.activeProfile?.id ?? null;
    if (nextProfileId === s.radarAutoVibeActiveProfile && s.radarAutoVibeBaseline) {
      return;
    }

    const next = transition.nextDsp;
    audioEngine.setPreservesPitch(next.preservesPitch);
    audioEngine.setPlaybackRate(next.playbackRate);
    audioEngine.setReverbWet(next.reverbWet);
    audioEngine.toggle8D(next.is8D);
    next.eqGains.forEach((g, idx) => audioEngine.setEQBand(idx, g));
    ambienceEngine.setVolume(next.ambienceVolume);
    ambienceEngine.setLayer(next.ambienceLayer);

    set({
      radarAutoVibeBaseline: transition.baseline,
      radarAutoVibeActiveProfile: nextProfileId,
      dspPreset: next.dspPreset,
      eqGains: [...next.eqGains],
      playbackRate: next.playbackRate,
      reverbWet: next.reverbWet,
      is8D: next.is8D,
      preservesPitch: next.preservesPitch,
    });
  },

  setVisualizerMode: (mode) => {
    set({ visualizerMode: mode });
    saveSettingsToStorage({ visualizerMode: mode });
  },
});
