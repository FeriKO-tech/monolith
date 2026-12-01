// MONOLITH — Procedural Offline Ambience Soundscape Engine (Pure Web Audio API)
'use client';

export type AmbienceLayerId = 'rain' | 'vinyl' | 'brown' | 'train' | 'fire';

export interface AmbienceStateSnapshot {
  layer: AmbienceLayerId | null;
  volume: number; // 0..1
}

interface ActiveVoiceHandle {
  layer: AmbienceLayerId;
  gain: GainNode;
  cleanup: () => void;
}

const VOLUME_STORAGE_KEY = 'monolith_ambience_volume_v1';
const FADE_DURATION_SEC = 0.3;

function loadStoredVolume(): number {
  if (typeof window === 'undefined') return 0.35;
  try {
    const raw = localStorage.getItem(VOLUME_STORAGE_KEY);
    if (!raw) return 0.35;
    const parsed = Number.parseFloat(raw);
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.min(1, parsed));
    }
  } catch {}
  return 0.35;
}

function saveStoredVolume(vol: number): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(VOLUME_STORAGE_KEY, String(Number(vol.toFixed(3))));
  } catch {}
}

/**
 * Seamless loop crossfade on tail/head edges of a generated noise buffer so loop points never click.
 */
function applySeamlessLoopFade(data: Float32Array, fadeSamples: number): void {
  const safeFade = Math.min(fadeSamples, Math.floor(data.length / 6));
  if (safeFade <= 1) return;
  for (let i = 0; i < safeFade; i++) {
    const t = i / safeFade;
    const tailIdx = data.length - safeFade + i;
    data[i] = data[i] * t + data[tailIdx] * (1 - t);
  }
}

function createPinkNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * durationSec);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  const fadeSamples = Math.floor(ctx.sampleRate * 0.25);

  for (let ch = 0; ch < 2; ch++) {
    const out = buffer.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const sample = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
      out[i] = Math.max(-1, Math.min(1, sample));
    }
    applySeamlessLoopFade(out, fadeSamples);
  }
  return buffer;
}

function createBrownNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * durationSec);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  const fadeSamples = Math.floor(ctx.sampleRate * 0.3);

  for (let ch = 0; ch < 2; ch++) {
    const out = buffer.getChannelData(ch);
    let last = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      out[i] = Math.max(-1, Math.min(1, last * 3.4));
    }
    applySeamlessLoopFade(out, fadeSamples);
  }
  return buffer;
}

function createShortWhiteNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
  const length = Math.max(64, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const out = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    out[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

class AmbienceEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeVoice: ActiveVoiceHandle | null = null;
  private pendingDisposeTimers = new Set<ReturnType<typeof setTimeout>>();
  private listeners = new Set<(state: AmbienceStateSnapshot) => void>();

  private _layer: AmbienceLayerId | null = null;
  private _volume: number = loadStoredVolume();

  // Cached reusable buffers per AudioContext
  private pinkBuffer: AudioBuffer | null = null;
  private brownBuffer: AudioBuffer | null = null;
  private burstBuffer: AudioBuffer | null = null;

  getState(): AmbienceStateSnapshot {
    return {
      layer: this._layer,
      volume: this._volume,
    };
  }

  subscribe(listener: (state: AmbienceStateSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getState();
    this.listeners.forEach((cb) => {
      try {
        cb(snap);
      } catch {}
    });
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this._volume;
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private getPinkBuffer(ctx: AudioContext): AudioBuffer {
    if (!this.pinkBuffer || this.pinkBuffer.sampleRate !== ctx.sampleRate) {
      this.pinkBuffer = createPinkNoiseBuffer(ctx, 8);
    }
    return this.pinkBuffer;
  }

  private getBrownBuffer(ctx: AudioContext): AudioBuffer {
    if (!this.brownBuffer || this.brownBuffer.sampleRate !== ctx.sampleRate) {
      this.brownBuffer = createBrownNoiseBuffer(ctx, 8);
    }
    return this.brownBuffer;
  }

  private getBurstBuffer(ctx: AudioContext): AudioBuffer {
    if (!this.burstBuffer || this.burstBuffer.sampleRate !== ctx.sampleRate) {
      this.burstBuffer = createShortWhiteNoiseBuffer(ctx, 0.2);
    }
    return this.burstBuffer;
  }

  private fadeOutAndDisposeVoice(voice: ActiveVoiceHandle, suspendIfIdle: boolean): void {
    const ctx = this.ctx;
    if (ctx) {
      const now = ctx.currentTime;
      try {
        voice.gain.gain.cancelScheduledValues(now);
        voice.gain.gain.setValueAtTime(voice.gain.gain.value, now);
        voice.gain.gain.linearRampToValueAtTime(0, now + FADE_DURATION_SEC);
      } catch {}
    }

    const timer = setTimeout(() => {
      this.pendingDisposeTimers.delete(timer);
      try {
        voice.cleanup();
      } catch {}
      try {
        voice.gain.disconnect();
      } catch {}
      if (suspendIfIdle && !this.activeVoice && this.ctx && this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
    }, Math.round(FADE_DURATION_SEC * 1000) + 40);

    this.pendingDisposeTimers.add(timer);
  }

  private buildVoice(ctx: AudioContext, layer: AmbienceLayerId): ActiveVoiceHandle {
    const voiceGain = ctx.createGain();
    voiceGain.gain.setValueAtTime(0, ctx.currentTime);
    voiceGain.connect(this.masterGain!);

    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    let stopped = false;

    const scheduleTimer = (fn: () => void, ms: number) => {
      if (stopped) return;
      const t = setTimeout(() => {
        if (!stopped) fn();
      }, ms);
      timers.push(t);
    };

    if (layer === 'rain') {
      // Soft window rain: pink noise -> bandpass (600-2400Hz) + gentle LFO intensity/cutoff sway
      const src = ctx.createBufferSource();
      src.buffer = this.getPinkBuffer(ctx);
      src.loop = true;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1300;
      bp.Q.value = 0.55;

      const shelf = ctx.createBiquadFilter();
      shelf.type = 'highshelf';
      shelf.frequency.value = 4200;
      shelf.gain.value = -4;

      const lfoGainNode = ctx.createGain();
      lfoGainNode.gain.value = 0.72;

      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.11;

      const lfoFreqDepth = ctx.createGain();
      lfoFreqDepth.gain.value = 280;

      const lfoAmpDepth = ctx.createGain();
      lfoAmpDepth.gain.value = 0.1;

      lfo.connect(lfoFreqDepth);
      lfoFreqDepth.connect(bp.frequency);
      lfo.connect(lfoAmpDepth);
      lfoAmpDepth.connect(lfoGainNode.gain);

      src.connect(bp);
      bp.connect(shelf);
      shelf.connect(lfoGainNode);
      lfoGainNode.connect(voiceGain);

      src.start();
      lfo.start();
      sources.push(src, lfo);
      nodes.push(bp, shelf, lfoGainNode, lfoFreqDepth, lfoAmpDepth);
    } else if (layer === 'vinyl') {
      // Warm vinyl surface hiss + subtle low turntable rumble + soft organic dust crackles
      const hiss = ctx.createBufferSource();
      hiss.buffer = this.getPinkBuffer(ctx);
      hiss.loop = true;

      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 1350;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 7200;

      const hissGain = ctx.createGain();
      hissGain.gain.value = 0.22;

      const rumble = ctx.createBufferSource();
      rumble.buffer = this.getBrownBuffer(ctx);
      rumble.loop = true;
      const rumbleLp = ctx.createBiquadFilter();
      rumbleLp.type = 'lowpass';
      rumbleLp.frequency.value = 110;
      const rumbleGain = ctx.createGain();
      rumbleGain.gain.value = 0.14;

      hiss.connect(hp);
      hp.connect(lp);
      lp.connect(hissGain);
      hissGain.connect(voiceGain);

      rumble.connect(rumbleLp);
      rumbleLp.connect(rumbleGain);
      rumbleGain.connect(voiceGain);

      hiss.start();
      rumble.start();
      sources.push(hiss, rumble);
      nodes.push(hp, lp, hissGain, rumbleLp, rumbleGain);

      // Random soft dust ticks/crackles
      const burstBuf = this.getBurstBuffer(ctx);
      const spawnTick = () => {
        if (stopped || ctx.state !== 'running') return;
        const now = ctx.currentTime;
        const tickSrc = ctx.createBufferSource();
        tickSrc.buffer = burstBuf;

        const tickBp = ctx.createBiquadFilter();
        tickBp.type = 'bandpass';
        tickBp.frequency.value = 2600 + Math.random() * 3800;
        tickBp.Q.value = 1.6;

        const tickEnv = ctx.createGain();
        const peak = 0.08 + Math.random() * 0.22;
        const dur = 0.004 + Math.random() * 0.009;
        tickEnv.gain.setValueAtTime(0.0001, now);
        tickEnv.gain.linearRampToValueAtTime(peak, now + 0.0012);
        tickEnv.gain.exponentialRampToValueAtTime(0.0001, now + dur);

        const panner = ctx.createStereoPanner();
        panner.pan.value = (Math.random() * 2 - 1) * 0.6;

        tickSrc.connect(tickBp);
        tickBp.connect(tickEnv);
        tickEnv.connect(panner);
        panner.connect(voiceGain);

        tickSrc.start(now, Math.random() * 0.12, dur + 0.01);
        tickSrc.onended = () => {
          try {
            tickSrc.disconnect();
            tickBp.disconnect();
            tickEnv.disconnect();
            panner.disconnect();
          } catch {}
        };

        const nextDelay = Math.random() < 0.25 ? 55 + Math.random() * 110 : 180 + Math.random() * 540;
        scheduleTimer(spawnTick, nextDelay);
      };
      scheduleTimer(spawnTick, 160);
    } else if (layer === 'brown') {
      // Deep velvet brown noise for focus & sleep (lowpass ~280 Hz)
      const src = ctx.createBufferSource();
      src.buffer = this.getBrownBuffer(ctx);
      src.loop = true;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 280;
      lp.Q.value = 0.7;

      const level = ctx.createGain();
      level.gain.value = 0.85;

      src.connect(lp);
      lp.connect(level);
      level.connect(voiceGain);

      src.start();
      sources.push(src);
      nodes.push(lp, level);
    } else if (layer === 'train') {
      // Soft night train cabin hum + gentle rhythmic rail clack (ba-dum ... ba-dum)
      const hum = ctx.createBufferSource();
      hum.buffer = this.getBrownBuffer(ctx);
      hum.loop = true;

      const humLp = ctx.createBiquadFilter();
      humLp.type = 'lowpass';
      humLp.frequency.value = 175;
      humLp.Q.value = 0.8;

      const humGain = ctx.createGain();
      humGain.gain.value = 0.72;

      const air = ctx.createBufferSource();
      air.buffer = this.getPinkBuffer(ctx);
      air.loop = true;
      const airBp = ctx.createBiquadFilter();
      airBp.type = 'bandpass';
      airBp.frequency.value = 420;
      airBp.Q.value = 1.2;
      const airGain = ctx.createGain();
      airGain.gain.value = 0.14;

      hum.connect(humLp);
      humLp.connect(humGain);
      humGain.connect(voiceGain);

      air.connect(airBp);
      airBp.connect(airGain);
      airGain.connect(voiceGain);

      hum.start();
      air.start();
      sources.push(hum, air);
      nodes.push(humLp, humGain, airBp, airGain);

      // Soft rhythmic rail-joint double clack
      const burstBuf = this.getBurstBuffer(ctx);
      const triggerClack = (atTime: number, strength: number) => {
        const clackSrc = ctx.createBufferSource();
        clackSrc.buffer = burstBuf;

        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 230 + Math.random() * 70;
        bp.Q.value = 2.2;

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.0001, atTime);
        env.gain.linearRampToValueAtTime(strength, atTime + 0.01);
        env.gain.exponentialRampToValueAtTime(0.0001, atTime + 0.11);

        clackSrc.connect(bp);
        bp.connect(env);
        env.connect(voiceGain);

        clackSrc.start(atTime, 0, 0.13);
        clackSrc.onended = () => {
          try {
            clackSrc.disconnect();
            bp.disconnect();
            env.disconnect();
          } catch {}
        };
      };

      const scheduleRailBeat = () => {
        if (stopped || ctx.state !== 'running') return;
        const now = ctx.currentTime + 0.02;
        // Double wheel axle rhythm: da-dum ... da-dum
        triggerClack(now, 0.24);
        triggerClack(now + 0.17, 0.19);
        triggerClack(now + 0.56, 0.22);
        triggerClack(now + 0.73, 0.16);
        scheduleTimer(scheduleRailBeat, 1650 + Math.random() * 90);
      };
      scheduleTimer(scheduleRailBeat, 350);
    } else if (layer === 'fire') {
      // Cozy fireplace: warm flickering rumble + soft stereo wood crackles & sparks
      const rumble = ctx.createBufferSource();
      rumble.buffer = this.getBrownBuffer(ctx);
      rumble.loop = true;

      const rumbleLp = ctx.createBiquadFilter();
      rumbleLp.type = 'lowpass';
      rumbleLp.frequency.value = 200;

      const flickerGain = ctx.createGain();
      flickerGain.gain.value = 0.62;

      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.32;
      const lfoDepth = ctx.createGain();
      lfoDepth.gain.value = 0.16;
      lfo.connect(lfoDepth);
      lfoDepth.connect(flickerGain.gain);

      rumble.connect(rumbleLp);
      rumbleLp.connect(flickerGain);
      flickerGain.connect(voiceGain);

      rumble.start();
      lfo.start();
      sources.push(rumble, lfo);
      nodes.push(rumbleLp, flickerGain, lfoDepth);

      const burstBuf = this.getBurstBuffer(ctx);
      const spawnSpark = () => {
        if (stopped || ctx.state !== 'running') return;
        const now = ctx.currentTime;
        const isPop = Math.random() < 0.35;

        const sparkSrc = ctx.createBufferSource();
        sparkSrc.buffer = burstBuf;

        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = isPop ? 1400 + Math.random() * 1400 : 2800 + Math.random() * 2600;
        bp.Q.value = isPop ? 1.8 : 2.8;

        const env = ctx.createGain();
        const peak = isPop ? 0.2 + Math.random() * 0.22 : 0.08 + Math.random() * 0.14;
        const dur = isPop ? 0.022 + Math.random() * 0.024 : 0.008 + Math.random() * 0.015;
        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(peak, now + 0.002);
        env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

        const panner = ctx.createStereoPanner();
        panner.pan.value = (Math.random() * 2 - 1) * 0.55;

        sparkSrc.connect(bp);
        bp.connect(env);
        env.connect(panner);
        panner.connect(voiceGain);

        sparkSrc.start(now, Math.random() * 0.12, dur + 0.015);
        sparkSrc.onended = () => {
          try {
            sparkSrc.disconnect();
            bp.disconnect();
            env.disconnect();
            panner.disconnect();
          } catch {}
        };

        const nextDelay = Math.random() < 0.3 ? 70 + Math.random() * 130 : 190 + Math.random() * 440;
        scheduleTimer(spawnSpark, nextDelay);
      };
      scheduleTimer(spawnSpark, 140);
    }

    // Smooth 300ms fade-in
    const now = ctx.currentTime;
    voiceGain.gain.linearRampToValueAtTime(1, now + FADE_DURATION_SEC);

    return {
      layer,
      gain: voiceGain,
      cleanup: () => {
        stopped = true;
        timers.forEach((t) => clearTimeout(t));
        sources.forEach((s) => {
          try {
            s.stop();
          } catch {}
          try {
            s.disconnect();
          } catch {}
        });
        nodes.forEach((n) => {
          try {
            n.disconnect();
          } catch {}
        });
      },
    };
  }

  setLayer(layer: AmbienceLayerId | null): void {
    const nextLayer = layer;
    if (this._layer === nextLayer) {
      if (nextLayer && this._volume > 0 && !this.activeVoice) {
        // Recover if previously stopped at volume 0
      } else {
        return;
      }
    }

    this._layer = nextLayer;
    this.emit();

    const prevVoice = this.activeVoice;
    this.activeVoice = null;

    if (!nextLayer || this._volume <= 0.001) {
      if (prevVoice) {
        this.fadeOutAndDisposeVoice(prevVoice, true);
      } else if (this.ctx && this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    this.masterGain.gain.cancelScheduledValues(ctx.currentTime);
    this.masterGain.gain.setValueAtTime(this._volume, ctx.currentTime);

    if (prevVoice) {
      this.fadeOutAndDisposeVoice(prevVoice, false);
    }

    this.activeVoice = this.buildVoice(ctx, nextLayer);
  }

  setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0));
    this._volume = clamped;
    saveStoredVolume(clamped);
    this.emit();

    if (clamped <= 0.001) {
      if (this.activeVoice) {
        const prev = this.activeVoice;
        this.activeVoice = null;
        this.fadeOutAndDisposeVoice(prev, true);
      } else if (this.ctx && this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
      return;
    }

    if (this._layer && !this.activeVoice) {
      const ctx = this.ensureContext();
      if (ctx && this.masterGain) {
        this.masterGain.gain.cancelScheduledValues(ctx.currentTime);
        this.masterGain.gain.setValueAtTime(clamped, ctx.currentTime);
        this.activeVoice = this.buildVoice(ctx, this._layer);
      }
      return;
    }

    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.linearRampToValueAtTime(clamped, now + 0.06);
    }
  }

  stop(): void {
    this.setLayer(null);
  }
}

export const ambienceEngine = new AmbienceEngine();
export default ambienceEngine;
