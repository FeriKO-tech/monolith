// ECHOLITH - Web Audio DSP Graph, Effects Processing, FFT Analysis & Offline WAV Rendering
import {
  DEFAULT_EQ_BANDS,
  EQ_PRESETS,
  MAX_WAV_CLIP_SECONDS,
  type DspNodesState,
  type DspParamState,
} from './types';

export function createEmptyDspNodes(): DspNodesState {
  return {
    ctx: null,
    inputBus: null,
    vocalBypassGain: null,
    vocalWetGain: null,
    vocalSplitter: null,
    vocalBassSum: null,
    vocalLowpass: null,
    vocalHighpassL: null,
    vocalHighpassR: null,
    vocalInvertR: null,
    vocalDiffGain: null,
    analyser: null,
    gainNode: null,
    compressorNode: null,
    autoGainMakeupNode: null,
    eqFilters: [],
    convolverNode: null,
    convolverGain: null,
    dryGain: null,
    pannerNode: null,
    antiClickGain: null,
    masterGain: null,
    bufferGainNode: null,
    vocalCutConnected: false,
    reverbConnected: false,
    vocalDisconnectTimer: null,
    reverbDisconnectTimer: null,
    lfo8D: null,
    lfo8DGain: null,
    frequencyData: new Uint8Array(0),
    timeDomainData: new Uint8Array(0),
    waveformData: new Float32Array(0),
  };
}

export function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as typeof globalThis & {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return g.AudioContext || g.webkitAudioContext || null;
}

export function hasWebAudioContextSupport(): boolean {
  return getAudioContextConstructor() !== null;
}

export function ensureAudioContextForBuffer(
  nodes: DspNodesState,
  params: Pick<DspParamState, 'volume' | 'isMuted'>
): AudioContext {
  if (!nodes.ctx) {
    const AudioCtxCtor = getAudioContextConstructor();
    if (!AudioCtxCtor) {
      throw new Error('Web Audio API is unavailable in this browser');
    }
    nodes.ctx = new AudioCtxCtor({ latencyHint: 'playback' });
    nodes.analyser = nodes.ctx.createAnalyser();
    nodes.analyser.fftSize = 2048;
    nodes.analyser.smoothingTimeConstant = 0.8;
    nodes.frequencyData = new Uint8Array(nodes.analyser.frequencyBinCount);
    nodes.timeDomainData = new Uint8Array(nodes.analyser.fftSize);
    nodes.gainNode = nodes.ctx.createGain();
    nodes.gainNode.gain.value = params.isMuted ? 0 : params.volume;
    nodes.antiClickGain = nodes.ctx.createGain();
    nodes.antiClickGain.gain.value = 1;
    nodes.masterGain = nodes.ctx.createGain();
    nodes.masterGain.gain.value = 1;
    nodes.bufferGainNode = nodes.ctx.createGain();
    nodes.bufferGainNode.gain.value = 1;
    nodes.bufferGainNode.connect(nodes.gainNode);
    nodes.gainNode.connect(nodes.analyser);
    nodes.analyser.connect(nodes.antiClickGain);
    nodes.antiClickGain.connect(nodes.masterGain);
    nodes.masterGain.connect(nodes.ctx.destination);
  }
  return nodes.ctx;
}

export function generateImpulseResponse(nodes: DspNodesState): void {
  if (!nodes.ctx || !nodes.convolverNode) return;
  const sampleRate = nodes.ctx.sampleRate;
  const length = sampleRate * 2.5;
  const impulse = nodes.ctx.createBuffer(2, length, sampleRate);

  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 2.5);
    }
  }
  nodes.convolverNode.buffer = impulse;
}

export function applyDynamicsCurve(
  nodes: DspNodesState,
  params: Pick<DspParamState, 'autoGain' | 'bassLimiter'>
): void {
  if (!nodes.compressorNode || !nodes.autoGainMakeupNode || !nodes.ctx) return;
  const now = nodes.ctx.currentTime;
  if (params.autoGain) {
    nodes.compressorNode.threshold.setValueAtTime(-18, now);
    nodes.compressorNode.knee.setValueAtTime(18, now);
    nodes.compressorNode.ratio.setValueAtTime(4.2, now);
    nodes.compressorNode.attack.setValueAtTime(0.005, now);
    nodes.compressorNode.release.setValueAtTime(0.22, now);
    nodes.autoGainMakeupNode.gain.setValueAtTime(1.38, now);
  } else if (params.bassLimiter) {
    nodes.compressorNode.threshold.setValueAtTime(-2.5, now);
    nodes.compressorNode.knee.setValueAtTime(6, now);
    nodes.compressorNode.ratio.setValueAtTime(8, now);
    nodes.compressorNode.attack.setValueAtTime(0.002, now);
    nodes.compressorNode.release.setValueAtTime(0.1, now);
    nodes.autoGainMakeupNode.gain.setValueAtTime(1, now);
  } else {
    nodes.compressorNode.threshold.setValueAtTime(0, now);
    nodes.compressorNode.knee.setValueAtTime(0, now);
    nodes.compressorNode.ratio.setValueAtTime(1, now);
    nodes.autoGainMakeupNode.gain.setValueAtTime(1, now);
  }
}

export function connectVocalCutBranch(nodes: DspNodesState): void {
  if (nodes.vocalDisconnectTimer) {
    clearTimeout(nodes.vocalDisconnectTimer);
    nodes.vocalDisconnectTimer = null;
  }
  if (
    nodes.vocalCutConnected ||
    !nodes.inputBus ||
    !nodes.vocalSplitter ||
    !nodes.vocalWetGain ||
    !nodes.eqFilters[0]
  ) {
    return;
  }
  nodes.inputBus.connect(nodes.vocalSplitter);
  nodes.vocalWetGain.connect(nodes.eqFilters[0]);
  nodes.vocalCutConnected = true;
}

export function disconnectVocalCutBranch(nodes: DspNodesState): void {
  if (!nodes.vocalCutConnected) return;
  try {
    if (nodes.inputBus && nodes.vocalSplitter) {
      nodes.inputBus.disconnect(nodes.vocalSplitter);
    }
  } catch {}
  try {
    if (nodes.vocalWetGain && nodes.eqFilters[0]) {
      nodes.vocalWetGain.disconnect(nodes.eqFilters[0]);
    }
  } catch {}
  nodes.vocalCutConnected = false;
}

export function connectReverbBranch(nodes: DspNodesState): void {
  if (nodes.reverbDisconnectTimer) {
    clearTimeout(nodes.reverbDisconnectTimer);
    nodes.reverbDisconnectTimer = null;
  }
  if (
    !nodes.convolverNode ||
    !nodes.convolverGain ||
    !nodes.pannerNode ||
    nodes.eqFilters.length === 0
  ) {
    return;
  }
  if (!nodes.convolverNode.buffer) {
    generateImpulseResponse(nodes);
  }
  if (nodes.reverbConnected) return;
  const lastEQ = nodes.eqFilters[nodes.eqFilters.length - 1];
  lastEQ.connect(nodes.convolverNode);
  nodes.convolverGain.connect(nodes.pannerNode);
  nodes.reverbConnected = true;
}

export function disconnectReverbBranch(nodes: DspNodesState): void {
  if (!nodes.reverbConnected) return;
  const lastEQ = nodes.eqFilters[nodes.eqFilters.length - 1];
  try {
    if (lastEQ && nodes.convolverNode) {
      lastEQ.disconnect(nodes.convolverNode);
    }
  } catch {}
  try {
    if (nodes.convolverGain && nodes.pannerNode) {
      nodes.convolverGain.disconnect(nodes.pannerNode);
    }
  } catch {}
  nodes.reverbConnected = false;
}

export function connectDspChain(
  nodes: DspNodesState,
  params: Pick<DspParamState, 'vocalCut' | 'reverbWet'>
): void {
  if (!nodes.ctx || !nodes.analyser || !nodes.gainNode || !nodes.antiClickGain || !nodes.masterGain) {
    return;
  }

  // Input bus -> Parallel Bypass / Mid-Side Karaoke Vocal Cut -> EQ[0]
  if (
    nodes.inputBus &&
    nodes.vocalBypassGain &&
    nodes.vocalWetGain &&
    nodes.vocalSplitter &&
    nodes.vocalBassSum &&
    nodes.vocalLowpass &&
    nodes.vocalHighpassL &&
    nodes.vocalHighpassR &&
    nodes.vocalInvertR &&
    nodes.vocalDiffGain
  ) {
    nodes.inputBus.connect(nodes.vocalBypassGain);
    nodes.vocalBypassGain.connect(nodes.eqFilters[0]);

    nodes.vocalSplitter.connect(nodes.vocalBassSum, 0);
    nodes.vocalSplitter.connect(nodes.vocalBassSum, 1);
    nodes.vocalBassSum.connect(nodes.vocalLowpass);
    nodes.vocalLowpass.connect(nodes.vocalWetGain);

    nodes.vocalSplitter.connect(nodes.vocalHighpassL, 0);
    nodes.vocalHighpassL.connect(nodes.vocalDiffGain);

    nodes.vocalSplitter.connect(nodes.vocalHighpassR, 1);
    nodes.vocalHighpassR.connect(nodes.vocalInvertR);
    nodes.vocalInvertR.connect(nodes.vocalDiffGain);

    nodes.vocalDiffGain.connect(nodes.vocalWetGain);

    if (params.vocalCut) {
      connectVocalCutBranch(nodes);
    }
  }

  for (let i = 0; i < nodes.eqFilters.length - 1; i++) {
    nodes.eqFilters[i].connect(nodes.eqFilters[i + 1]);
  }

  const lastEQ = nodes.eqFilters[nodes.eqFilters.length - 1];

  // Dry / Wet Reverb split (ConvolverNode attached only when reverbWet > 0 for true bypass)
  lastEQ.connect(nodes.dryGain!);
  nodes.dryGain!.connect(nodes.pannerNode!);
  nodes.convolverNode!.connect(nodes.convolverGain!);

  if (params.reverbWet > 0) {
    connectReverbBranch(nodes);
  }

  // Panner -> Gain -> Auto-Gain Compressor -> Makeup -> Analyser -> Anti-Click -> Master -> Output
  nodes.pannerNode!.connect(nodes.gainNode);
  if (nodes.compressorNode && nodes.autoGainMakeupNode) {
    nodes.gainNode.connect(nodes.compressorNode);
    nodes.compressorNode.connect(nodes.autoGainMakeupNode);
    nodes.autoGainMakeupNode.connect(nodes.analyser);
  } else {
    nodes.gainNode.connect(nodes.analyser);
  }
  nodes.analyser.connect(nodes.antiClickGain);
  nodes.antiClickGain.connect(nodes.masterGain);
  nodes.masterGain.connect(nodes.ctx.destination);
}

export function initFullDspGraph(nodes: DspNodesState, params: DspParamState): void {
  const AudioCtxCtor = getAudioContextConstructor();
  if (!AudioCtxCtor) {
    throw new Error('Web Audio API is unavailable in this browser');
  }
  nodes.ctx = new AudioCtxCtor({ latencyHint: 'playback' });

  nodes.analyser = nodes.ctx.createAnalyser();
  nodes.analyser.fftSize = 2048;
  nodes.analyser.smoothingTimeConstant = 0.8;
  nodes.frequencyData = new Uint8Array(nodes.analyser.frequencyBinCount);
  nodes.timeDomainData = new Uint8Array(nodes.analyser.fftSize);

  nodes.gainNode = nodes.ctx.createGain();
  nodes.gainNode.gain.value = params.isMuted ? 0 : params.volume;
  nodes.compressorNode = nodes.ctx.createDynamicsCompressor();
  nodes.autoGainMakeupNode = nodes.ctx.createGain();
  applyDynamicsCurve(nodes, params);
  nodes.antiClickGain = nodes.ctx.createGain();
  nodes.antiClickGain.gain.value = 1;
  nodes.masterGain = nodes.ctx.createGain();
  nodes.masterGain.gain.value = 1;

  nodes.eqFilters = DEFAULT_EQ_BANDS.map((band, index) => {
    const filter = nodes.ctx!.createBiquadFilter();
    filter.type = band.type;
    filter.frequency.value = band.frequency;
    filter.gain.value = params.eqGains[index] ?? band.gain;
    filter.Q.value = band.Q;
    return filter;
  });

  // Mid/Side Vocal Cut (Karaoke) stage before EQ with click-free parallel bypass
  nodes.inputBus = nodes.ctx.createGain();
  nodes.inputBus.gain.value = 1;

  nodes.vocalBypassGain = nodes.ctx.createGain();
  nodes.vocalBypassGain.gain.value = params.vocalCut ? 0 : 1;

  nodes.vocalWetGain = nodes.ctx.createGain();
  nodes.vocalWetGain.gain.value = params.vocalCut ? 1 : 0;

  nodes.vocalSplitter = nodes.ctx.createChannelSplitter(2);

  nodes.vocalBassSum = nodes.ctx.createGain();
  nodes.vocalBassSum.gain.value = 0.5;
  nodes.vocalBassSum.channelCount = 1;
  nodes.vocalBassSum.channelCountMode = 'explicit';
  nodes.vocalBassSum.channelInterpretation = 'speakers';

  nodes.vocalLowpass = nodes.ctx.createBiquadFilter();
  nodes.vocalLowpass.type = 'lowpass';
  nodes.vocalLowpass.frequency.value = 150;
  nodes.vocalLowpass.Q.value = 0.707;

  nodes.vocalHighpassL = nodes.ctx.createBiquadFilter();
  nodes.vocalHighpassL.type = 'highpass';
  nodes.vocalHighpassL.frequency.value = 150;
  nodes.vocalHighpassL.Q.value = 0.707;

  nodes.vocalHighpassR = nodes.ctx.createBiquadFilter();
  nodes.vocalHighpassR.type = 'highpass';
  nodes.vocalHighpassR.frequency.value = 150;
  nodes.vocalHighpassR.Q.value = 0.707;

  nodes.vocalInvertR = nodes.ctx.createGain();
  nodes.vocalInvertR.gain.value = -1;

  nodes.vocalDiffGain = nodes.ctx.createGain();
  nodes.vocalDiffGain.gain.value = 1.25;

  nodes.convolverNode = nodes.ctx.createConvolver();
  nodes.convolverGain = nodes.ctx.createGain();
  nodes.convolverGain.gain.value = params.reverbWet;
  nodes.dryGain = nodes.ctx.createGain();
  nodes.dryGain.gain.value = 1 - params.reverbWet * 0.5;

  nodes.pannerNode = nodes.ctx.createStereoPanner();
  nodes.pannerNode.pan.value = 0;

  if (params.reverbWet > 0) {
    generateImpulseResponse(nodes);
  }

  connectDspChain(nodes, params);
}

export function sync8DLoop(nodes: DspNodesState, is8D: boolean, isPlaying: boolean): void {
  if (is8D && isPlaying && nodes.ctx && nodes.pannerNode) {
    if (nodes.lfo8D) return;
    try {
      const now = nodes.ctx.currentTime;
      const lfo = nodes.ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(0.19, now);

      const lfoGain = nodes.ctx.createGain();
      lfoGain.gain.setValueAtTime(0.95, now);

      nodes.pannerNode.pan.cancelScheduledValues(now);
      nodes.pannerNode.pan.setValueAtTime(0, now);

      lfo.connect(lfoGain);
      lfoGain.connect(nodes.pannerNode.pan);
      lfo.start(now);

      nodes.lfo8D = lfo;
      nodes.lfo8DGain = lfoGain;
    } catch {}
  } else {
    if (nodes.lfo8D) {
      try {
        nodes.lfo8D.stop();
        nodes.lfo8D.disconnect();
      } catch {}
      nodes.lfo8D = null;
    }
    if (nodes.lfo8DGain) {
      try {
        nodes.lfo8DGain.disconnect();
      } catch {}
      nodes.lfo8DGain = null;
    }
    if (nodes.pannerNode && nodes.ctx) {
      const now = nodes.ctx.currentTime;
      nodes.pannerNode.pan.cancelScheduledValues(now);
      nodes.pannerNode.pan.setValueAtTime(0, now);
    }
  }
}

export function rampAntiClickGain(
  nodes: DspNodesState,
  targetGain: number,
  durationSec = 0.025,
  fromValue?: number
): void {
  if (!nodes.antiClickGain || !nodes.ctx) return;
  const now = nodes.ctx.currentTime;
  const clampedTarget = Math.max(0, Math.min(1, targetGain));
  const startVal =
    fromValue !== undefined
      ? Math.max(0, Math.min(1, fromValue))
      : Math.max(0, Math.min(1, nodes.antiClickGain.gain.value));

  nodes.antiClickGain.gain.cancelScheduledValues(now);
  nodes.antiClickGain.gain.setValueAtTime(startVal, now);
  if (durationSec <= 0) {
    nodes.antiClickGain.gain.setValueAtTime(clampedTarget, now);
  } else {
    nodes.antiClickGain.gain.linearRampToValueAtTime(clampedTarget, now + durationSec);
  }
}

export function rampVolumeGain(nodes: DspNodesState, target: number): void {
  if (!nodes.gainNode || !nodes.ctx) return;
  const now = nodes.ctx.currentTime;
  nodes.gainNode.gain.cancelScheduledValues(now);
  nodes.gainNode.gain.setValueAtTime(nodes.gainNode.gain.value, now);
  nodes.gainNode.gain.linearRampToValueAtTime(target, now + 0.025);
}

export function rampMasterGainNode(
  nodes: DspNodesState,
  clampedTarget: number,
  durationSec = 0.25
): void {
  if (!nodes.masterGain || !nodes.ctx) return;
  const now = nodes.ctx.currentTime;
  nodes.masterGain.gain.cancelScheduledValues(now);
  nodes.masterGain.gain.setValueAtTime(nodes.masterGain.gain.value, now);
  if (durationSec <= 0) {
    nodes.masterGain.gain.setValueAtTime(clampedTarget, now);
  } else {
    nodes.masterGain.gain.linearRampToValueAtTime(clampedTarget, now + durationSec);
  }
}

export function applyVocalCutTransition(
  nodes: DspNodesState,
  enabled: boolean,
  getCurrentVocalCut: () => boolean
): void {
  if (!nodes.ctx || !nodes.vocalBypassGain || !nodes.vocalWetGain) return;
  if (enabled) {
    connectVocalCutBranch(nodes);
  }
  const now = nodes.ctx.currentTime;
  const rampSec = 0.03;
  nodes.vocalBypassGain.gain.cancelScheduledValues(now);
  nodes.vocalBypassGain.gain.setValueAtTime(nodes.vocalBypassGain.gain.value, now);
  nodes.vocalBypassGain.gain.linearRampToValueAtTime(enabled ? 0 : 1, now + rampSec);

  nodes.vocalWetGain.gain.cancelScheduledValues(now);
  nodes.vocalWetGain.gain.setValueAtTime(nodes.vocalWetGain.gain.value, now);
  nodes.vocalWetGain.gain.linearRampToValueAtTime(enabled ? 1 : 0, now + rampSec);

  if (!enabled && nodes.vocalCutConnected) {
    if (nodes.vocalDisconnectTimer) clearTimeout(nodes.vocalDisconnectTimer);
    nodes.vocalDisconnectTimer = setTimeout(() => {
      nodes.vocalDisconnectTimer = null;
      if (!getCurrentVocalCut()) {
        disconnectVocalCutBranch(nodes);
      }
    }, 60);
  }
}

export function applyReverbWetTransition(
  nodes: DspNodesState,
  wet: number,
  getCurrentReverbWet: () => number
): void {
  if (!nodes.convolverGain || !nodes.dryGain || !nodes.ctx) return;
  if (wet > 0) {
    connectReverbBranch(nodes);
  }
  nodes.convolverGain.gain.setValueAtTime(wet, nodes.ctx.currentTime);
  nodes.dryGain.gain.setValueAtTime(1 - wet * 0.5, nodes.ctx.currentTime);
  if (wet === 0 && nodes.reverbConnected) {
    if (nodes.reverbDisconnectTimer) clearTimeout(nodes.reverbDisconnectTimer);
    nodes.reverbDisconnectTimer = setTimeout(() => {
      nodes.reverbDisconnectTimer = null;
      if (getCurrentReverbWet() === 0) {
        disconnectReverbBranch(nodes);
      }
    }, 40);
  }
}

export function applyEqBandOnGraph(nodes: DspNodesState, index: number, gain: number): void {
  if (index >= 0 && index < nodes.eqFilters.length && nodes.ctx) {
    nodes.eqFilters[index].gain.setValueAtTime(gain, nodes.ctx.currentTime);
  }
}

export function applyEqPresetOnGraph(nodes: DspNodesState, presetName: string): number[] | null {
  const gains = EQ_PRESETS[presetName];
  if (!gains) return null;
  if (nodes.ctx) {
    gains.forEach((gain, i) => {
      if (nodes.eqFilters[i]) {
        nodes.eqFilters[i].gain.setValueAtTime(gain, nodes.ctx!.currentTime);
      }
    });
  }
  return gains;
}

export function fillDirectPlaybackVisualData(
  nowMs: number,
  mode: 'freq' | 'time',
  isPlaying: boolean,
  playbackRate: number,
  directFreqData: Uint8Array,
  directTimeData: Uint8Array
): Uint8Array {
  const t = nowMs * 0.001 * Math.max(0.5, playbackRate);
  if (mode === 'freq') {
    const out = directFreqData;
    if (!isPlaying) {
      out.fill(0);
      return out;
    }
    const len = out.length;
    const beat = 0.5 + 0.5 * Math.sin(t * 4.2 + Math.sin(t * 1.3) * 0.8);
    for (let i = 0; i < len; i++) {
      const n = i / len;
      const slope = Math.pow(1 - n, 1.35);
      const wave =
        0.42 +
        0.32 * beat * (1 - n * 0.6) +
        0.26 * Math.sin(t * 3.1 + i * 0.34) * Math.cos(t * 1.9 - i * 0.14);
      out[i] = Math.max(0, Math.min(255, Math.round(wave * slope * 215)));
    }
    return out;
  }
  const out = directTimeData;
  if (!isPlaying) {
    out.fill(128);
    return out;
  }
  const len = out.length;
  for (let i = 0; i < len; i++) {
    const norm = i / len;
    const env = Math.sin(norm * Math.PI);
    const val =
      (Math.sin(t * 5.2 + norm * Math.PI * 6) * 0.52 +
        Math.sin(t * 8.6 - norm * Math.PI * 11) * 0.28 +
        Math.cos(t * 2.7 + norm * Math.PI * 3) * 0.2) *
      env *
      48;
    out[i] = Math.max(0, Math.min(255, Math.round(128 + val)));
  }
  return out;
}

export function computeFrequencyBandsFromData(
  data: Uint8Array | null,
  out: { bass: number; mid: number; high: number }
): { bass: number; mid: number; high: number } {
  if (!data || data.length === 0) {
    out.bass = 0;
    out.mid = 0;
    out.high = 0;
    return out;
  }

  const len = data.length;
  let bassSum = 0;
  const bassEnd = Math.max(1, Math.floor(len * 0.12));
  for (let i = 0; i < bassEnd; i++) bassSum += data[i];
  const bass = bassSum / (bassEnd * 255);

  let midSum = 0;
  const midEnd = Math.max(bassEnd + 1, Math.floor(len * 0.5));
  for (let i = bassEnd; i < midEnd; i++) midSum += data[i];
  const mid = midSum / ((midEnd - bassEnd) * 255);

  let highSum = 0;
  for (let i = midEnd; i < len; i++) highSum += data[i];
  const high = highSum / ((len - midEnd) * 255);

  out.bass = bass;
  out.mid = mid;
  out.high = high;
  return out;
}

export function connectOfflineSourceWithVocalCut(
  offlineCtx: OfflineAudioContext,
  source: AudioBufferSourceNode,
  targetNode: AudioNode,
  vocalCut: boolean
): void {
  if (!vocalCut) {
    source.connect(targetNode);
    return;
  }
  const splitter = offlineCtx.createChannelSplitter(2);
  const bassSum = offlineCtx.createGain();
  bassSum.gain.value = 0.5;
  bassSum.channelCount = 1;
  bassSum.channelCountMode = 'explicit';
  bassSum.channelInterpretation = 'speakers';

  const lp = offlineCtx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 150;
  lp.Q.value = 0.707;

  const hpL = offlineCtx.createBiquadFilter();
  hpL.type = 'highpass';
  hpL.frequency.value = 150;
  hpL.Q.value = 0.707;

  const hpR = offlineCtx.createBiquadFilter();
  hpR.type = 'highpass';
  hpR.frequency.value = 150;
  hpR.Q.value = 0.707;

  const invR = offlineCtx.createGain();
  invR.gain.value = -1;

  const diffGain = offlineCtx.createGain();
  diffGain.gain.value = 1.25;

  source.connect(splitter);
  splitter.connect(bassSum, 0);
  splitter.connect(bassSum, 1);
  bassSum.connect(lp);
  lp.connect(targetNode);

  splitter.connect(hpL, 0);
  hpL.connect(diffGain);

  splitter.connect(hpR, 1);
  hpR.connect(invR);
  invR.connect(diffGain);

  diffGain.connect(targetNode);
}

export function audioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const format = 1; // PCM
  const bitDepth = 16;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;

  const dataLength = buffer.length * blockAlign;
  const bufferLength = 44 + dataLength;

  const arrayBuffer = new ArrayBuffer(bufferLength);
  const view = new DataView(arrayBuffer);

  function writeString(offset: number, str: string) {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  }

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, format, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(36, 'data');
  view.setUint32(40, dataLength, true);

  const channels = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  let offset = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let c = 0; c < numChannels; c++) {
      let sample = channels[c][i];
      sample = Math.max(-1, Math.min(1, sample));
      const intSample = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      view.setInt16(offset, intSample, true);
      offset += 2;
    }
  }

  return new Blob([view], { type: 'audio/wav' });
}

export async function renderProcessedWavWithChain(
  nodes: DspNodesState,
  params: DspParamState,
  sourceBuffer: AudioBuffer,
  onProgress?: (progress: number) => void
): Promise<Blob> {
  const rate = params.playbackRate;
  const targetLength = Math.ceil(sourceBuffer.length / rate);
  const offlineCtx = new OfflineAudioContext(2, targetLength, sourceBuffer.sampleRate);

  const source = offlineCtx.createBufferSource();
  source.buffer = sourceBuffer;
  source.playbackRate.value = rate;

  const filters = DEFAULT_EQ_BANDS.map((band, i) => {
    const f = offlineCtx.createBiquadFilter();
    f.type = band.type;
    f.frequency.value = band.frequency;
    f.gain.value = nodes.eqFilters[i]?.gain.value ?? params.eqGains[i] ?? 0;
    f.Q.value = band.Q;
    return f;
  });

  for (let i = 0; i < filters.length - 1; i++) {
    filters[i].connect(filters[i + 1]);
  }

  const lastFilter = filters[filters.length - 1];

  const dry = offlineCtx.createGain();
  dry.gain.value = 1 - params.reverbWet * 0.5;

  const wet = offlineCtx.createGain();
  wet.gain.value = params.reverbWet;

  const convolver = offlineCtx.createConvolver();
  if (params.reverbWet > 0 && nodes.convolverNode && !nodes.convolverNode.buffer) {
    generateImpulseResponse(nodes);
  }
  if (nodes.convolverNode?.buffer) {
    convolver.buffer = nodes.convolverNode.buffer;
  }

  lastFilter.connect(dry);
  lastFilter.connect(convolver);
  convolver.connect(wet);

  const master = offlineCtx.createGain();
  master.gain.value = 1;

  dry.connect(master);
  wet.connect(master);
  master.connect(offlineCtx.destination);

  connectOfflineSourceWithVocalCut(offlineCtx, source, filters[0], params.vocalCut);
  source.start(0);

  onProgress?.(0.3);
  const renderedBuffer = await offlineCtx.startRendering();
  onProgress?.(0.8);

  const wavBlob = audioBufferToWavBlob(renderedBuffer);
  onProgress?.(1.0);
  return wavBlob;
}

export async function renderProcessedClipWavWithChain(
  nodes: DspNodesState,
  params: DspParamState,
  sourceBuffer: AudioBuffer,
  startSec: number,
  endSec: number,
  onProgress?: (progress: number) => void
): Promise<Blob> {
  const rate = Math.max(0.25, Math.min(4, params.playbackRate || 1));
  const safeStart = Math.max(0, Math.min(Math.max(0, sourceBuffer.duration - 0.5), startSec));
  const safeEnd = Math.max(
    safeStart + 0.5,
    Math.min(sourceBuffer.duration, safeStart + MAX_WAV_CLIP_SECONDS, endSec)
  );
  const clipDurationSec = safeEnd - safeStart;
  const tailSec = params.reverbWet > 0.02 ? 1.5 : 0.1;
  const outputSeconds = clipDurationSec / rate + tailSec;
  const targetLength = Math.max(1, Math.ceil(outputSeconds * sourceBuffer.sampleRate));

  const offlineCtx = new OfflineAudioContext(2, targetLength, sourceBuffer.sampleRate);
  const source = offlineCtx.createBufferSource();
  source.buffer = sourceBuffer;
  source.playbackRate.value = rate;

  const filters = DEFAULT_EQ_BANDS.map((band, i) => {
    const f = offlineCtx.createBiquadFilter();
    f.type = band.type;
    f.frequency.value = band.frequency;
    f.gain.value = nodes.eqFilters[i]?.gain.value ?? params.eqGains[i] ?? 0;
    f.Q.value = band.Q;
    return f;
  });
  for (let i = 0; i < filters.length - 1; i++) {
    filters[i].connect(filters[i + 1]);
  }
  const lastFilter = filters[filters.length - 1];

  const dry = offlineCtx.createGain();
  dry.gain.value = 1 - params.reverbWet * 0.5;

  const wet = offlineCtx.createGain();
  wet.gain.value = params.reverbWet;

  const convolver = offlineCtx.createConvolver();
  if (params.reverbWet > 0 && nodes.convolverNode && !nodes.convolverNode.buffer) {
    generateImpulseResponse(nodes);
  }
  if (nodes.convolverNode?.buffer) {
    convolver.buffer = nodes.convolverNode.buffer;
  }

  lastFilter.connect(dry);
  lastFilter.connect(convolver);
  convolver.connect(wet);

  const mixBus = offlineCtx.createGain();
  mixBus.gain.value = 1;
  dry.connect(mixBus);
  wet.connect(mixBus);

  if (params.autoGain || params.bassLimiter) {
    const comp = offlineCtx.createDynamicsCompressor();
    const makeup = offlineCtx.createGain();
    if (params.autoGain) {
      comp.threshold.value = -24;
      comp.knee.value = 18;
      comp.ratio.value = 4.5;
      comp.attack.value = 0.004;
      comp.release.value = 0.18;
      makeup.gain.value = 1.25;
    } else {
      comp.threshold.value = -6;
      comp.knee.value = 8;
      comp.ratio.value = 12;
      comp.attack.value = 0.002;
      comp.release.value = 0.08;
      makeup.gain.value = 1.0;
    }
    mixBus.connect(comp);
    comp.connect(makeup);
    makeup.connect(offlineCtx.destination);
  } else {
    mixBus.connect(offlineCtx.destination);
  }

  connectOfflineSourceWithVocalCut(offlineCtx, source, filters[0], params.vocalCut);
  source.start(0, safeStart, clipDurationSec);

  onProgress?.(0.35);
  const renderedBuffer = await offlineCtx.startRendering();
  onProgress?.(0.85);

  const wavBlob = audioBufferToWavBlob(renderedBuffer);
  onProgress?.(1.0);
  return wavBlob;
}
