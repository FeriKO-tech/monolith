import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyEqualPowerCrossfade,
  buildEqualPowerCurves,
  cancelActiveTransitionOnHost,
  clampCrossfadeDuration,
  clampEffectiveFadeDuration,
  computeOptimalBpmRatio,
  DEFAULT_CROSSFADE_SAMPLES,
  evaluateDeckTransitionSchedule,
  GAPLESS_CUT_LEAD_SEC,
  MAX_CROSSFADE_DURATION_SEC,
  MIN_CROSSFADE_DURATION_SEC,
  type CancelTransitionHost,
  type GainNodeLike,
} from '@/lib/audio/crossfade';

function createMockGainNode(initialValue = 1): GainNodeLike & {
  calls: {
    cancelScheduledValues: number[];
    setValueAtTime: Array<[number, number]>;
    setValueCurveAtTime: Array<[Float32Array | number[], number, number]>;
    linearRampToValueAtTime: Array<[number, number]>;
  };
} {
  const calls = {
    cancelScheduledValues: [] as number[],
    setValueAtTime: [] as Array<[number, number]>,
    setValueCurveAtTime: [] as Array<[Float32Array | number[], number, number]>,
    linearRampToValueAtTime: [] as Array<[number, number]>,
  };

  return {
    calls,
    gain: {
      value: initialValue,
      cancelScheduledValues(t: number) {
        calls.cancelScheduledValues.push(t);
      },
      setValueAtTime(v: number, t: number) {
        this.value = v;
        calls.setValueAtTime.push([v, t]);
      },
      setValueCurveAtTime(values: Float32Array | number[], startTime: number, duration: number) {
        calls.setValueCurveAtTime.push([values, startTime, duration]);
      },
      linearRampToValueAtTime(v: number, endTime: number) {
        calls.linearRampToValueAtTime.push([v, endTime]);
      },
    },
  };
}

describe('audio/crossfade', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('buildEqualPowerCurves', () => {
    it('maintains equal-power invariant cos^2 + sin^2 ~= 1 across the entire curve', () => {
      const { outCurve, inCurve } = buildEqualPowerCurves(1, DEFAULT_CROSSFADE_SAMPLES);

      expect(outCurve).toBeInstanceOf(Float32Array);
      expect(inCurve).toBeInstanceOf(Float32Array);
      expect(outCurve.length).toBe(DEFAULT_CROSSFADE_SAMPLES);
      expect(inCurve.length).toBe(DEFAULT_CROSSFADE_SAMPLES);

      expect(outCurve[0]).toBeCloseTo(1, 5);
      expect(inCurve[0]).toBeCloseTo(0, 5);
      expect(outCurve[outCurve.length - 1]).toBeCloseTo(0, 5);
      expect(inCurve[inCurve.length - 1]).toBeCloseTo(1, 5);

      for (let i = 0; i < outCurve.length; i++) {
        const powerSum = outCurve[i] * outCurve[i] + inCurve[i] * inCurve[i];
        expect(powerSum).toBeCloseTo(1, 5);
        if (i > 0) {
          expect(outCurve[i]).toBeLessThanOrEqual(outCurve[i - 1] + 1e-6);
          expect(inCurve[i]).toBeGreaterThanOrEqual(inCurve[i - 1] - 1e-6);
        }
      }
    });

    it('hits ~0.7071 (-3 dB) on both curves at exact midpoint', () => {
      const { outCurve, inCurve } = buildEqualPowerCurves(1, 65);
      expect(outCurve[32]).toBeCloseTo(Math.SQRT1_2, 5);
      expect(inCurve[32]).toBeCloseTo(Math.SQRT1_2, 5);
    });

    it('scales outgoing curve by startOut while keeping incoming curve full scale and clamping bounds', () => {
      const half = buildEqualPowerCurves(0.5, 16);
      expect(half.outCurve[0]).toBeCloseTo(0.5, 5);
      expect(half.outCurve[15]).toBeCloseTo(0, 5);
      expect(half.inCurve[0]).toBeCloseTo(0, 5);
      expect(half.inCurve[15]).toBeCloseTo(1, 5);

      const clamped = buildEqualPowerCurves(5, 1);
      expect(clamped.outCurve.length).toBe(2);
      expect(clamped.outCurve[0]).toBeCloseTo(1, 5);

      const nonFinite = buildEqualPowerCurves(Number.NaN, Number.POSITIVE_INFINITY);
      expect(nonFinite.outCurve.length).toBe(DEFAULT_CROSSFADE_SAMPLES);
      expect(nonFinite.outCurve[0]).toBeCloseTo(1, 5);
    });
  });

  describe('duration clamping boundaries', () => {
    it('clamps user crossfade duration into [0, MAX_CROSSFADE_DURATION_SEC]', () => {
      expect(clampCrossfadeDuration(-10)).toBe(0);
      expect(clampCrossfadeDuration(0)).toBe(0);
      expect(clampCrossfadeDuration(3.5)).toBe(3.5);
      expect(clampCrossfadeDuration(MAX_CROSSFADE_DURATION_SEC)).toBe(MAX_CROSSFADE_DURATION_SEC);
      expect(clampCrossfadeDuration(MAX_CROSSFADE_DURATION_SEC + 4)).toBe(MAX_CROSSFADE_DURATION_SEC);
      expect(clampCrossfadeDuration(Number.NaN)).toBe(0);
      expect(clampCrossfadeDuration(Number.POSITIVE_INFINITY)).toBe(0);
    });

    it('enforces minimum safe fade duration >= MIN_CROSSFADE_DURATION_SEC', () => {
      expect(clampEffectiveFadeDuration(-2)).toBe(MIN_CROSSFADE_DURATION_SEC);
      expect(clampEffectiveFadeDuration(0)).toBe(MIN_CROSSFADE_DURATION_SEC);
      expect(clampEffectiveFadeDuration(0.01)).toBe(MIN_CROSSFADE_DURATION_SEC);
      expect(clampEffectiveFadeDuration(0.05)).toBe(0.05);
      expect(clampEffectiveFadeDuration(4)).toBe(4);
      expect(clampEffectiveFadeDuration(Number.NaN)).toBe(MIN_CROSSFADE_DURATION_SEC);
    });
  });

  describe('applyEqualPowerCrossfade', () => {
    it('returns skipped when AudioContext is unavailable', () => {
      const outGain = createMockGainNode(1);
      const inGain = createMockGainNode(0);
      expect(applyEqualPowerCrossfade(null, outGain, inGain, 3)).toBe('skipped');
      expect(outGain.calls.setValueCurveAtTime).toHaveLength(0);
    });

    it('schedules equal-power curves at now + 0.008 with clamped duration', () => {
      const outGain = createMockGainNode(1);
      const inGain = createMockGainNode(0);

      const mode = applyEqualPowerCrossfade({ currentTime: 10 }, outGain, inGain, 0);
      expect(mode).toBe('curve');
      expect(outGain.calls.cancelScheduledValues).toEqual([10]);
      expect(inGain.calls.cancelScheduledValues).toEqual([10]);
      expect(outGain.calls.setValueAtTime).toEqual([[1, 10]]);
      expect(inGain.calls.setValueAtTime).toEqual([[0, 10]]);

      expect(outGain.calls.setValueCurveAtTime).toHaveLength(1);
      expect(inGain.calls.setValueCurveAtTime).toHaveLength(1);
      const [outCurve, outStart, outDur] = outGain.calls.setValueCurveAtTime[0];
      const [inCurve, inStart, inDur] = inGain.calls.setValueCurveAtTime[0];
      expect(outStart).toBeCloseTo(10.008, 5);
      expect(inStart).toBeCloseTo(10.008, 5);
      expect(outDur).toBe(MIN_CROSSFADE_DURATION_SEC);
      expect(inDur).toBe(MIN_CROSSFADE_DURATION_SEC);
      expect((outCurve as Float32Array).length).toBe(DEFAULT_CROSSFADE_SAMPLES);
      expect((inCurve as Float32Array).length).toBe(DEFAULT_CROSSFADE_SAMPLES);
    });

    it('falls back to linearRampToValueAtTime when setValueCurveAtTime throws', () => {
      const outGain = createMockGainNode(0.8);
      const inGain = createMockGainNode(0);
      outGain.gain.setValueCurveAtTime = () => {
        throw new Error('Curve overlap');
      };

      const mode = applyEqualPowerCrossfade({ currentTime: 5 }, outGain, inGain, 2.5);
      expect(mode).toBe('linear');
      expect(outGain.calls.linearRampToValueAtTime).toEqual([[0, 7.5]]);
      expect(inGain.calls.linearRampToValueAtTime).toEqual([[1, 7.5]]);
    });
  });

  describe('evaluateDeckTransitionSchedule', () => {
    const baseInput = {
      cur: 150,
      dur: 180,
      isPlaying: true,
      isCrossfading: false,
      directElementMode: false,
      isUsingElement: true,
      crossfadeDuration: 4,
      preloadTriggered: false,
      crossfadeTriggered: false,
      standbyReady: false,
      abLoopActive: false,
      abLoopA: null,
      abLoopB: null,
    };

    it('triggers preload at 30s remaining and crossfade when remaining <= crossfadeDuration and standby ready', () => {
      expect(evaluateDeckTransitionSchedule({ ...baseInput, cur: 149 })).toEqual({
        triggerPreload: false,
        triggerCrossfade: false,
        triggerGapless: false,
      });

      expect(evaluateDeckTransitionSchedule({ ...baseInput, cur: 150 })).toEqual({
        triggerPreload: true,
        triggerCrossfade: false,
        triggerGapless: false,
      });

      expect(
        evaluateDeckTransitionSchedule({
          ...baseInput,
          cur: 176.2,
          preloadTriggered: true,
          standbyReady: true,
        })
      ).toEqual({
        triggerPreload: false,
        triggerCrossfade: true,
        triggerGapless: false,
      });
    });

    it('waits when standby is not ready until near-end fallback threshold', () => {
      expect(
        evaluateDeckTransitionSchedule({
          ...baseInput,
          cur: 177,
          preloadTriggered: true,
          standbyReady: false,
        }).triggerCrossfade
      ).toBe(false);

      expect(
        evaluateDeckTransitionSchedule({
          ...baseInput,
          cur: 179.6,
          preloadTriggered: true,
          standbyReady: false,
        }).triggerCrossfade
      ).toBe(true);
    });

    it('triggers gapless cut when crossfade is 0 and remaining <= GAPLESS_CUT_LEAD_SEC', () => {
      expect(
        evaluateDeckTransitionSchedule({
          ...baseInput,
          crossfadeDuration: 0,
          preloadTriggered: true,
          standbyReady: true,
          cur: 180 - GAPLESS_CUT_LEAD_SEC + 0.01,
        })
      ).toEqual({
        triggerPreload: false,
        triggerCrossfade: false,
        triggerGapless: true,
      });
    });

    it('suppresses crossfade/gapless in directElementMode (iOS) and suppresses all during A-B loop', () => {
      expect(
        evaluateDeckTransitionSchedule({
          ...baseInput,
          directElementMode: true,
          preloadTriggered: true,
          standbyReady: true,
          cur: 179.95,
        })
      ).toEqual({
        triggerPreload: false,
        triggerCrossfade: false,
        triggerGapless: false,
      });

      expect(
        evaluateDeckTransitionSchedule({
          ...baseInput,
          abLoopActive: true,
          abLoopA: 10,
          abLoopB: 40,
          cur: 179.95,
          standbyReady: true,
        })
      ).toEqual({
        triggerPreload: false,
        triggerCrossfade: false,
        triggerGapless: false,
      });
    });
  });

  describe('cancelActiveTransitionOnHost', () => {
    it('safely cancels pending crossfade timer, resets flags/standby, and restores gain nodes', () => {
      vi.useFakeTimers();
      const timerCallback = vi.fn();
      const pendingTimer = setTimeout(timerCallback, 2500);

      const activeGain = createMockGainNode(0.35);
      const standbyGain = createMockGainNode(0.65);
      const masterGain = createMockGainNode(0.5);
      const cancelAutoDjTempoRamp = vi.fn();
      const resetStandbyDeck = vi.fn();
      const cancelStandbyAsyncWork = vi.fn();
      const onTelemetryChange = vi.fn();
      const pauseMock = vi.fn();

      const host: CancelTransitionHost = {
        crossfadeTimer: pendingTimer,
        isCrossfading: true,
        crossfadeTriggered: true,
        preloadTriggered: true,
        ctx: { currentTime: 42 },
        masterGain,
        activeDeck: {
          audio: { pause: vi.fn() } as unknown as HTMLAudioElement,
          isPlaying: true,
          gainNode: activeGain,
        },
        standbyDeck: {
          audio: { pause: pauseMock } as unknown as HTMLAudioElement,
          isPlaying: true,
          gainNode: standbyGain,
        },
        cancelAutoDjTempoRamp,
        resetStandbyDeck,
        cancelStandbyAsyncWork,
        onTelemetryChange,
      };

      cancelActiveTransitionOnHost(host, true);
      vi.advanceTimersByTime(5000);

      expect(timerCallback).not.toHaveBeenCalled();
      expect(host.crossfadeTimer).toBeNull();
      expect(host.isCrossfading).toBe(false);
      expect(host.crossfadeTriggered).toBe(false);
      expect(host.preloadTriggered).toBe(false);
      expect(cancelAutoDjTempoRamp).toHaveBeenCalledWith(true);
      expect(resetStandbyDeck).toHaveBeenCalledTimes(1);
      expect(cancelStandbyAsyncWork).not.toHaveBeenCalled();
      expect(onTelemetryChange).toHaveBeenCalledTimes(1);

      expect(activeGain.gain.value).toBe(1);
      expect(standbyGain.gain.value).toBe(0);
      expect(masterGain.gain.value).toBe(1);
    });

    it('pauses standby without clearing src when clearStandbySrc=false and handles null decks/ctx', () => {
      const pauseMock = vi.fn();
      const resetStandbyDeck = vi.fn();
      const cancelStandbyAsyncWork = vi.fn();
      const onTelemetryChange = vi.fn();

      const host: CancelTransitionHost = {
        crossfadeTimer: null,
        isCrossfading: true,
        crossfadeTriggered: true,
        preloadTriggered: true,
        ctx: null,
        masterGain: null,
        activeDeck: null,
        standbyDeck: {
          audio: { pause: pauseMock } as unknown as HTMLAudioElement,
          isPlaying: true,
          gainNode: null,
        },
        cancelAutoDjTempoRamp: vi.fn(),
        resetStandbyDeck,
        cancelStandbyAsyncWork,
        onTelemetryChange,
      };

      expect(() => cancelActiveTransitionOnHost(host, false)).not.toThrow();
      expect(cancelStandbyAsyncWork).toHaveBeenCalledTimes(1);
      expect(pauseMock).toHaveBeenCalledTimes(1);
      expect(host.standbyDeck?.isPlaying).toBe(false);
      expect(resetStandbyDeck).not.toHaveBeenCalled();
      expect(onTelemetryChange).not.toHaveBeenCalled();
    });
  });

  describe('computeOptimalBpmRatio', () => {
    it('matches direct, double-time, and half-time BPMs within [0.88, 1.14]', () => {
      expect(computeOptimalBpmRatio(128, 124)).toBeCloseTo(128 / 124, 5);
      expect(computeOptimalBpmRatio(70, 140)).toBeCloseTo(1, 5);
      expect(computeOptimalBpmRatio(150, 75)).toBeCloseTo(1, 5);
      expect(computeOptimalBpmRatio(100, 130)).toBeNull();
      expect(computeOptimalBpmRatio(0, 120)).toBeNull();
      expect(computeOptimalBpmRatio(undefined, 120)).toBeNull();
    });
  });
});
