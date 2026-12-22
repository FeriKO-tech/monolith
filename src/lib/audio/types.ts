// ECHOLITH - Shared Audio Engine Types, Constants & EQ Presets

export interface AudioEngineState {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  isMuted: boolean;
  playbackRate: number;
  pitchShift: number;
}

export type VisualizerMode = 'wave' | 'bars' | 'particles' | 'mesh' | 'monolith3d';
export type DSPPreset =
  | 'original'
  | 'slowed-reverb'
  | 'sped-up'
  | 'bass-boosted'
  | '8d-spatial'
  | 'custom';
export type StreamSourceType =
  | 'YT STREAM'
  | 'SOUNDCLOUD'
  | 'OFFLINE VAULT'
  | 'LOCAL FILE'
  | 'AUDIUS';

export const MAX_WAV_CLIP_SECONDS = 90;

export type DeckId = 'deckA' | 'deckB';

export type MediaStateSyncReason =
  | 'play'
  | 'pause'
  | 'seeked'
  | 'ratechange'
  | 'durationchange';

export type TransitionMode = boolean | 'crossfade' | 'gapless' | 'cut';

export interface BpmTransitionMeta {
  currentBpm?: number;
  nextBpm?: number;
}

export interface StreamTelemetrySnapshot {
  sampleRate: number;
  sampleRateHz: number;
  sourceType: StreamSourceType;
  dspActive: boolean;
  standbyReady: boolean;
  isUsingElement: boolean;
  activeSrc: string | null;
}

export interface EQBand {
  frequency: number;
  gain: number;
  type: BiquadFilterType;
  Q: number;
}

export const DEFAULT_EQ_BANDS: EQBand[] = [
  { frequency: 32, gain: 0, type: 'lowshelf', Q: 1 },
  { frequency: 64, gain: 0, type: 'peaking', Q: 1 },
  { frequency: 125, gain: 0, type: 'peaking', Q: 1 },
  { frequency: 250, gain: 0, type: 'peaking', Q: 1 },
  { frequency: 500, gain: 0, type: 'peaking', Q: 1 },
  { frequency: 1000, gain: 0, type: 'peaking', Q: 1 },
  { frequency: 2000, gain: 0, type: 'peaking', Q: 1 },
  { frequency: 4000, gain: 0, type: 'peaking', Q: 1 },
  { frequency: 8000, gain: 0, type: 'peaking', Q: 1 },
  { frequency: 16000, gain: 0, type: 'highshelf', Q: 1 },
];

export const EQ_PRESETS: Record<string, number[]> = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'sub-bass': [8, 6, 4, 2, 0, 0, 0, 0, 0, 0],
  vocal: [-2, -1, 0, 2, 5, 5, 4, 2, 0, -1],
  club: [0, 0, 2, 4, 4, 4, 3, 0, 0, 0],
  dark: [4, 3, 2, 0, -2, -3, -2, -1, 0, 0],
};

export interface DeckInstance {
  id: DeckId;
  audio: HTMLAudioElement;
  sourceNode: MediaElementAudioSourceNode | null;
  gainNode: GainNode | null;
  streamUrl: string | null;
  expectedSrc: string | null;
  loadGen: number;
  isResetting: boolean;
  isPlaying: boolean;
  stallTimer: ReturnType<typeof setTimeout> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  probeAbort: AbortController | null;
  handledFailureGen: number;
}

export interface DspNodesState {
  ctx: AudioContext | null;
  inputBus: GainNode | null;
  vocalBypassGain: GainNode | null;
  vocalWetGain: GainNode | null;
  vocalSplitter: ChannelSplitterNode | null;
  vocalBassSum: GainNode | null;
  vocalLowpass: BiquadFilterNode | null;
  vocalHighpassL: BiquadFilterNode | null;
  vocalHighpassR: BiquadFilterNode | null;
  vocalInvertR: GainNode | null;
  vocalDiffGain: GainNode | null;
  analyser: AnalyserNode | null;
  gainNode: GainNode | null;
  compressorNode: DynamicsCompressorNode | null;
  autoGainMakeupNode: GainNode | null;
  eqFilters: BiquadFilterNode[];
  convolverNode: ConvolverNode | null;
  convolverGain: GainNode | null;
  dryGain: GainNode | null;
  pannerNode: StereoPannerNode | null;
  antiClickGain: GainNode | null;
  masterGain: GainNode | null;
  bufferGainNode: GainNode | null;
  vocalCutConnected: boolean;
  reverbConnected: boolean;
  vocalDisconnectTimer: ReturnType<typeof setTimeout> | null;
  reverbDisconnectTimer: ReturnType<typeof setTimeout> | null;
  lfo8D: OscillatorNode | null;
  lfo8DGain: GainNode | null;
  frequencyData: Uint8Array<ArrayBuffer>;
  timeDomainData: Uint8Array<ArrayBuffer>;
  waveformData: Float32Array<ArrayBuffer>;
}

export interface DspParamState {
  volume: number;
  isMuted: boolean;
  playbackRate: number;
  autoGain: boolean;
  bassLimiter: boolean;
  eqGains: number[];
  reverbWet: number;
  is8D: boolean;
  vocalCut: boolean;
}
