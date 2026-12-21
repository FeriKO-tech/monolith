// ECHOLITH - Equal-Power Crossfade (cos/sin), Gapless Transitions & Auto-DJ BPM Beatmatch
import type { DeckId, DeckInstance } from './types';

export const DEFAULT_CROSSFADE_SAMPLES = 64;
export const MIN_CROSSFADE_DURATION_SEC = 0.05;
export const MAX_CROSSFADE_DURATION_SEC = 8;
export const GAPLESS_CUT_LEAD_SEC = 0.065;

export interface EqualPowerCurves {
  outCurve: Float32Array;
  inCurve: Float32Array;
}

export interface TransitionScheduleInput {
  cur: number;
  dur: number;
  isPlaying: boolean;
  isCrossfading: boolean;
  directElementMode: boolean;
  isUsingElement: boolean;
  crossfadeDuration: number;
  preloadTriggered: boolean;
  crossfadeTriggered: boolean;
  standbyReady: boolean;
  abLoopActive: boolean;
  abLoopA: number | null;
  abLoopB: number | null;
}

export interface TransitionScheduleDecision {
  triggerPreload: boolean;
  triggerCrossfade: boolean;
  triggerGapless: boolean;
}

export interface GainParamLike {
  value: number;
  cancelScheduledValues: (cancelTime: number) => void;
  setValueAtTime: (value: number, startTime: number) => void;
  setValueCurveAtTime: (
    values: Float32Array | number[],
    startTime: number,
    duration: number
  ) => void;
  linearRampToValueAtTime: (value: number, endTime: number) => void;
}

export interface GainNodeLike {
  gain: GainParamLike;
}

export interface AudioContextTimeLike {
  currentTime: number;
}

export interface CancelTransitionHost {
  crossfadeTimer: ReturnType<typeof setTimeout> | number | null;
  isCrossfading: boolean;
  crossfadeTriggered: boolean;
  preloadTriggered: boolean;
  ctx: AudioContextTimeLike | null;
  masterGain: GainNodeLike | null;
  activeDeck: Pick<DeckInstance, 'audio' | 'isPlaying'> & { gainNode: GainNodeLike | null } | null;
  standbyDeck: Pick<DeckInstance, 'audio' | 'isPlaying'> & { gainNode: GainNodeLike | null } | null;
  cancelAutoDjTempoRamp: (restoreProps?: boolean) => void;
  resetStandbyDeck: () => void;
  cancelStandbyAsyncWork: () => void;
  onTelemetryChange?: () => void;
}

export interface AutoDjRampHost {
  autoDjEnabled: boolean;
  autoDjRampTimer: ReturnType<typeof setInterval> | number | null;
  autoDjActiveDeckId: DeckId | null;
  getActiveDeckId: () => DeckId;
  getPlaybackRate: () => number;
  syncAllDeckPlaybackProps: () => void;
}

export function clampCrossfadeDuration(sec: number): number {
  if (!Number.isFinite(sec)) return 0;
  return Math.max(0, Math.min(MAX_CROSSFADE_DURATION_SEC, sec));
}

export function clampEffectiveFadeDuration(fadeDurationSec: number): number {
  if (!Number.isFinite(fadeDurationSec)) return MIN_CROSSFADE_DURATION_SEC;
  return Math.max(MIN_CROSSFADE_DURATION_SEC, fadeDurationSec);
}

/**
 * Generates equal-power cosine/sine crossfade gain curves:
 *   outCurve[i] = cos(t * pi/2) * startOut
 *   inCurve[i]  = sin(t * pi/2)
 * When startOut === 1, outCurve[i]^2 + inCurve[i]^2 === 1 across the entire transition.
 */
export function buildEqualPowerCurves(
  startOut = 1,
  samples = DEFAULT_CROSSFADE_SAMPLES
): EqualPowerCurves {
  const safeStartOut = Number.isFinite(startOut) ? Math.max(0, Math.min(1, startOut)) : 1;
  const safeSamples = Math.max(2, Math.floor(Number.isFinite(samples) ? samples : DEFAULT_CROSSFADE_SAMPLES));
  const outCurve = new Float32Array(safeSamples);
  const inCurve = new Float32Array(safeSamples);

  for (let i = 0; i < safeSamples; i++) {
    const t = i / (safeSamples - 1);
    outCurve[i] = Math.cos(t * Math.PI * 0.5) * safeStartOut;
    inCurve[i] = Math.sin(t * Math.PI * 0.5);
  }

  return { outCurve, inCurve };
}

export function applyEqualPowerCrossfade(
  ctx: AudioContextTimeLike | null,
  outgoingGain: GainNodeLike,
  incomingGain: GainNodeLike,
  fadeDurationSec: number
): 'curve' | 'linear' | 'skipped' {
  if (!ctx) return 'skipped';
  const now = ctx.currentTime;
  const startOut = Math.max(0, Math.min(1, outgoingGain.gain.value ?? 1));

  outgoingGain.gain.cancelScheduledValues(now);
  outgoingGain.gain.setValueAtTime(startOut, now);

  incomingGain.gain.cancelScheduledValues(now);
  incomingGain.gain.setValueAtTime(0, now);

  const effectiveDur = clampEffectiveFadeDuration(fadeDurationSec);
  try {
    const { outCurve, inCurve } = buildEqualPowerCurves(startOut, DEFAULT_CROSSFADE_SAMPLES);
    outgoingGain.gain.setValueCurveAtTime(outCurve, now + 0.008, effectiveDur);
    incomingGain.gain.setValueCurveAtTime(inCurve, now + 0.008, effectiveDur);
    return 'curve';
  } catch {
    outgoingGain.gain.linearRampToValueAtTime(0, now + effectiveDur);
    incomingGain.gain.linearRampToValueAtTime(1, now + effectiveDur);
    return 'linear';
  }
}

export function evaluateDeckTransitionSchedule(
  input: TransitionScheduleInput
): TransitionScheduleDecision {
  const decision: TransitionScheduleDecision = {
    triggerPreload: false,
    triggerCrossfade: false,
    triggerGapless: false,
  };

  if (
    input.abLoopActive &&
    input.abLoopA !== null &&
    input.abLoopB !== null &&
    input.abLoopB > input.abLoopA + 0.5
  ) {
    return decision;
  }
  if (!input.isPlaying || !Number.isFinite(input.dur) || input.dur <= 0 || input.isCrossfading) {
    return decision;
  }

  // 1. Pre-buffer next track onto standby deck ~30s before active track ends (fits cold yt-dlp latency)
  const preloadLeadSec = Math.max(30, input.crossfadeDuration + 4);
  if (
    !input.preloadTriggered &&
    input.dur > preloadLeadSec + 1 &&
    input.dur - input.cur <= preloadLeadSec
  ) {
    decision.triggerPreload = true;
  }

  // 2. Equal-Power Crossfade trigger when remaining <= crossfadeDuration and standby is ready
  if (input.directElementMode) {
    return decision;
  }
  if (
    input.crossfadeDuration > 0 &&
    !input.crossfadeTriggered &&
    input.dur > input.crossfadeDuration + 2 &&
    input.dur - input.cur <= input.crossfadeDuration
  ) {
    const nearEndFallback =
      input.dur - input.cur <= Math.min(0.45, input.crossfadeDuration * 0.25);

    if (input.standbyReady || nearEndFallback) {
      decision.triggerCrossfade = true;
    }
    return decision;
  }

  // 3. True Gapless transition (crossfade === 0): cut cleanly ~65ms before EOF when pre-buffered
  if (
    input.crossfadeDuration === 0 &&
    input.isUsingElement &&
    !input.crossfadeTriggered &&
    input.dur > 2 &&
    input.dur - input.cur <= GAPLESS_CUT_LEAD_SEC &&
    input.standbyReady
  ) {
    decision.triggerGapless = true;
  }

  return decision;
}

export function cancelActiveTransitionOnHost(
  host: CancelTransitionHost,
  clearStandbySrc = true
): void {
  host.cancelAutoDjTempoRamp(true);
  if (host.crossfadeTimer) {
    clearTimeout(host.crossfadeTimer);
    host.crossfadeTimer = null;
  }
  host.isCrossfading = false;
  host.crossfadeTriggered = false;
  host.preloadTriggered = false;

  if (host.standbyDeck) {
    if (clearStandbySrc) {
      host.resetStandbyDeck();
    } else {
      host.cancelStandbyAsyncWork();
      try {
        host.standbyDeck.audio.pause();
        host.standbyDeck.isPlaying = false;
      } catch {}
    }
  }

  if (host.ctx) {
    const now = host.ctx.currentTime;
    if (host.activeDeck?.gainNode) {
      host.activeDeck.gainNode.gain.cancelScheduledValues(now);
      host.activeDeck.gainNode.gain.setValueAtTime(1, now);
    }
    if (host.standbyDeck?.gainNode) {
      host.standbyDeck.gainNode.gain.cancelScheduledValues(now);
      host.standbyDeck.gainNode.gain.setValueAtTime(0, now);
    }
    if (host.masterGain && host.masterGain.gain.value < 0.99) {
      host.masterGain.gain.cancelScheduledValues(now);
      host.masterGain.gain.setValueAtTime(1, now);
    }
  }
  if (clearStandbySrc) {
    host.onTelemetryChange?.();
  }
}

export function computeOptimalBpmRatio(currentBpm?: number, nextBpm?: number): number | null {
  if (
    !currentBpm ||
    !nextBpm ||
    !Number.isFinite(currentBpm) ||
    !Number.isFinite(nextBpm) ||
    currentBpm <= 0 ||
    nextBpm <= 0
  ) {
    return null;
  }
  const candidates = [
    currentBpm / nextBpm,
    (currentBpm * 2) / nextBpm,
    (currentBpm * 0.5) / nextBpm,
  ];
  let best = candidates[0];
  let bestDist = Math.abs(best - 1);
  for (let i = 1; i < candidates.length; i++) {
    const dist = Math.abs(candidates[i] - 1);
    if (dist < bestDist) {
      best = candidates[i];
      bestDist = dist;
    }
  }
  return best >= 0.88 && best <= 1.14 ? best : null;
}

export function cancelAutoDjTempoRampOnHost(
  host: AutoDjRampHost,
  restoreProps = true
): void {
  if (host.autoDjRampTimer) {
    clearInterval(host.autoDjRampTimer);
    host.autoDjRampTimer = null;
  }
  host.autoDjActiveDeckId = null;
  if (restoreProps) {
    host.syncAllDeckPlaybackProps();
  }
}

export function startAutoDjTempoRampOnHost(
  host: AutoDjRampHost,
  deck: DeckInstance,
  startRatio: number,
  rampDurationSec: number
): void {
  cancelAutoDjTempoRampOnHost(host, false);
  host.autoDjActiveDeckId = deck.id;

  const applyDeckRate = (ratio: number) => {
    const clampedRate = Math.max(0.5, Math.min(2.0, host.getPlaybackRate() * ratio));
    deck.audio.playbackRate = clampedRate;
    deck.audio.preservesPitch = true;
    (deck.audio as any).webkitPreservesPitch = true;
    (deck.audio as any).mozPreservesPitch = true;
  };

  applyDeckRate(startRatio);
  const startMs = Date.now();
  const totalMs = Math.max(1000, Math.round(rampDurationSec * 1000));

  host.autoDjRampTimer = setInterval(() => {
    if (
      !host.autoDjEnabled ||
      host.autoDjActiveDeckId !== deck.id ||
      host.getActiveDeckId() !== deck.id
    ) {
      cancelAutoDjTempoRampOnHost(host, true);
      return;
    }
    const progress = Math.min(1, (Date.now() - startMs) / totalMs);
    const eased = 0.5 - 0.5 * Math.cos(progress * Math.PI);
    const currentRatio = startRatio + (1 - startRatio) * eased;

    if (progress >= 1) {
      cancelAutoDjTempoRampOnHost(host, true);
    } else {
      applyDeckRate(currentRatio);
    }
  }, 50);
}
