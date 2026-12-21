// MONOLITH — Web Audio Engine
// Handles all audio processing: dual-deck playback, crossfade, FFT analysis, DSP effects
'use client';

import { LiveBpmTracker } from './bpmDetector';
import { logger } from './logger';
import { isIOS } from './platform';
import { computeStreamRetryDelayMs, shouldIgnoreDeckMediaError } from './playbackGuard';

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
export type DSPPreset = 'original' | 'slowed-reverb' | 'sped-up' | 'bass-boosted' | '8d-spatial' | 'custom';
export type StreamSourceType = 'YT STREAM' | 'SOUNDCLOUD' | 'OFFLINE VAULT' | 'LOCAL FILE' | 'AUDIUS';
export const MAX_WAV_CLIP_SECONDS = 90;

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

const DEFAULT_EQ_BANDS: EQBand[] = [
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

const EQ_PRESETS: Record<string, number[]> = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'sub-bass': [8, 6, 4, 2, 0, 0, 0, 0, 0, 0],
  vocal: [-2, -1, 0, 2, 5, 5, 4, 2, 0, -1],
  club: [0, 0, 2, 4, 4, 4, 3, 0, 0, 0],
  dark: [4, 3, 2, 0, -2, -3, -2, -1, 0, 0],
};

interface DeckInstance {
  id: 'deckA' | 'deckB';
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

class AudioEngine {
  private ctx: AudioContext | null = null;
  private _initPromise: Promise<void> | null = null;
  private _initialized = false;
  // iOS Direct Playback: keep <audio> attached straight to AVFoundation (no createMediaElementSource / AudioContext)
  // so playback continues reliably when minimized or locked, reusing a single unlocked element across track switches.
  private _directElementMode = false;
  private _directFreqData: Uint8Array = new Uint8Array(128);
  private _directTimeData: Uint8Array = new Uint8Array(256).fill(128);
  
  // Dual-Deck Stream System
  private deckA: DeckInstance | null = null;
  private deckB: DeckInstance | null = null;
  private activeDeckId: 'deckA' | 'deckB' = 'deckA';

  // Buffer Sources (local / demo / offline)
  private bufferSourceNode: AudioBufferSourceNode | null = null;
  private bufferGainNode: GainNode | null = null;
  private _currentBuffer: AudioBuffer | null = null;
  private _isUsingElement = false;

  // Audio Processing Nodes
  private inputBus: GainNode | null = null;
  private vocalBypassGain: GainNode | null = null;
  private vocalWetGain: GainNode | null = null;
  private vocalSplitter: ChannelSplitterNode | null = null;
  private vocalBassSum: GainNode | null = null;
  private vocalLowpass: BiquadFilterNode | null = null;
  private vocalHighpassL: BiquadFilterNode | null = null;
  private vocalHighpassR: BiquadFilterNode | null = null;
  private vocalInvertR: GainNode | null = null;
  private vocalDiffGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private gainNode: GainNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private autoGainMakeupNode: GainNode | null = null;
  private eqFilters: BiquadFilterNode[] = [];
  private convolverNode: ConvolverNode | null = null;
  private convolverGain: GainNode | null = null;
  private dryGain: GainNode | null = null;
  private pannerNode: StereoPannerNode | null = null;
  private antiClickGain: GainNode | null = null;
  private masterGain: GainNode | null = null;

  // Analysis Data Arrays & Per-Frame FFT Cache (0 allocations per frame)
  private frequencyData: Uint8Array = new Uint8Array(0);
  private timeDomainData: Uint8Array = new Uint8Array(0);
  private waveformData: Float32Array = new Float32Array(0);
  private _cachedBands = { bass: 0, mid: 0, high: 0 };
  private _lastFreqDataAt = -1;
  private _lastTimeDomainAt = -1;
  private _lastBandsAt = -1;

  // DSP & Transport State
  private _volume = 0.8;
  private _isMuted = false;
  private _playbackRate = 1;
  private _preservesPitch = false;
  private _autoGain = false;
  private _bassLimiter = false;
  private _eqGains: number[] = DEFAULT_EQ_BANDS.map((band) => band.gain);
  private _reverbWet = 0;
  private _is8D = false;
  private _vocalCut = false;
  private _vocalCutConnected = false;
  private _reverbConnected = false;
  private _vocalDisconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private _reverbDisconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private _8dLfo: OscillatorNode | null = null;
  private _8dLfoGain: GainNode | null = null;
  private _isPlaying = false;
  private _isLoadingPlayRequest = false;
  private _iosAudioUnlocked = false;
  private _playRequestId = 0;
  private _bufferOffset = 0;
  private _anchorCtxTime = 0;
  private _pauseTime = 0;
  private _clockAnchorAudioTime = 0;
  private _clockAnchorPerfMs = 0;
  private _clockAnchorDeckId: 'deckA' | 'deckB' | null = null;
  private _animFrameId: number | null = null;
  private _tickerIntervalId: ReturnType<typeof setInterval> | null = null;
  private _pauseFadeTimer: ReturnType<typeof setTimeout> | null = null;
  private _seekFadeTimer: ReturnType<typeof setTimeout> | null = null;
  private _visibilityListenerAttached = false;
  private _onlineListenerAttached = false;

  // Stall Guard & Stream Telemetry State
  private _activeSourceType: StreamSourceType = 'YT STREAM';
  private _baseStreamUrl: string | null = null;
  private _stallTimer: ReturnType<typeof setTimeout> | null = null;
  private _stallRecoverAttempts = 0;
  private _isRecoveringStall = false;
  private _isTearingDown = false;
  private _statusRetryReqId = -1;
  private _lastProbedStatusForReq: { reqId: number; status: number } | null = null;
  private _lastProgressAnchor = 0;
  private _lastKnownElementTime = 0;
  private _lastPausedAt = 0;
  private _expectedDurationSec = 0;
  private _syntheticEndedDeckGen = -1;

  // DJ Crossfade & Dual-Deck Gapless Settings & State
  private _crossfadeDuration = 0; // 0 = gapless/cut, 1-8 seconds
  private _crossfadeTriggered = false;
  private _preloadTriggered = false;
  private _isCrossfading = false;
  private _crossfadeTimer: NodeJS.Timeout | null = null;

  // Auto-DJ BPM Beatmatch State
  private _autoDjEnabled = false;
  private _autoDjRampTimer: ReturnType<typeof setInterval> | null = null;
  private _autoDjActiveDeckId: 'deckA' | 'deckB' | null = null;

  // A-B Loop State
  private _abLoopA: number | null = null;
  private _abLoopB: number | null = null;
  private _abLoopActive = false;
  private _lastAbJumpAt = 0;

  // Event Callbacks
  private _onTimeUpdate: ((time: number, duration: number) => void) | null = null;
  private _onDurationChange: ((duration: number) => void) | null = null;
  private _onBpmDetected: ((bpm: number) => void) | null = null;
  private _onEnded: (() => void) | null = null;
  private _onError: ((message: string) => void) | null = null;
  private _onAutoplayBlocked: (() => void) | null = null;
  private _onUserSeek: ((time: number) => void) | null = null;
  private _onCrossfadeTrigger: (() => void) | null = null;
  private _onGaplessTrigger: (() => void) | null = null;
  private _onPreloadTrigger: (() => void) | null = null;
  private _onBufferingChange: ((buffering: boolean) => void) | null = null;
  private _onTelemetryChange: (() => void) | null = null;
  private _seekListeners = new Set<(time: number) => void>();
  private _mediaStateListeners = new Set<
    (reason: 'play' | 'pause' | 'seeked' | 'ratechange' | 'durationchange') => void
  >();
  private _bpmTracker = new LiveBpmTracker();
  private _bpmDetectionEnabled = false;

  get isInitialized() {
    return this._initialized || this.ctx !== null;
  }

  get isDirectElementMode() {
    return this._directElementMode;
  }

  get activeAudioElement(): HTMLAudioElement | null {
    if (!this._isUsingElement) return null;
    if (this._directElementMode) return this.deckA?.audio || null;
    return this.activeDeckId === 'deckA' ? this.deckA?.audio || null : this.deckB?.audio || null;
  }

  private ensureAudioContextForBuffer(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'playback' });
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.8;
      this.frequencyData = new Uint8Array(this.analyser.frequencyBinCount);
      this.timeDomainData = new Uint8Array(this.analyser.fftSize);
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this._isMuted ? 0 : this._volume;
      this.antiClickGain = this.ctx.createGain();
      this.antiClickGain.gain.value = 1;
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 1;
      this.bufferGainNode = this.ctx.createGain();
      this.bufferGainNode.gain.value = 1;
      this.bufferGainNode.connect(this.gainNode);
      this.gainNode.connect(this.analyser);
      this.analyser.connect(this.antiClickGain);
      this.antiClickGain.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  private applyDirectElementVolume() {
    const target = this._isMuted ? 0 : this._volume;
    if (this.deckA?.audio) {
      this.deckA.audio.volume = target;
      this.deckA.audio.muted = this._isMuted;
    }
    if (this.deckB?.audio) {
      this.deckB.audio.volume = target;
      this.deckB.audio.muted = this._isMuted;
    }
  }

  private initDirectElementSync() {
    if (this._initialized || this.ctx) return;
    this._directElementMode = true;
    this.activeDeckId = 'deckA';
    this.initDecks();
    this._initialized = true;
    if (!this._visibilityListenerAttached && typeof document !== 'undefined') {
      this._visibilityListenerAttached = true;
      document.addEventListener('visibilitychange', () => {
        // Never pause playback or resume/touch AudioContext on iOS background/foreground switches
        if (this._isPlaying) {
          this.syncPlaybackTicker();
          if (!document.hidden && this.deckA?.isPlaying && this.deckA.audio) {
            this.maybeCompleteIosSilentTail(
              this.deckA,
              this.deckA.audio.currentTime || 0,
              this.deckA.audio.duration || 0
            );
          }
        }
      });
    }
    this.attachOnlineRecoveryListener();
    this.syncPlaybackTicker();
    this._onTelemetryChange?.();
  }

  /**
   * Synchronously captures iOS Safari's user-tap gesture unlock on the single deckA `<audio>`
   * element before any async work (catalog track resolution, IndexedDB offline probe, or rapid
   * skip debounce) can expire the gesture window and trigger `NotAllowedError`.
   */
  unlockIosAudioElement() {
    if (typeof window === 'undefined' || !isIOS() || this._iosAudioUnlocked) return;
    if (!this.isInitialized) {
      this.initDirectElementSync();
    }
    const deck = this.deckA;
    if (!deck || deck.streamUrl || deck.expectedSrc || !deck.audio.paused) return;
    try {
      // Valid 46-byte 1-sample silent 44.1 kHz 16-bit mono PCM WAV
      const SILENT_WAV =
        'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQIAAAAAAA==';
      deck.isResetting = true;
      deck.expectedSrc = null;
      deck.audio.src = SILENT_WAV;
      const playPromise = deck.audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            this._iosAudioUnlocked = true;
            if (!deck.expectedSrc && !deck.streamUrl) {
              try {
                deck.audio.pause();
              } catch {}
            }
          })
          .catch(() => {});
      }
    } catch {}
  }

  async init() {
    if (this._initialized || this.ctx) return;
    if (isIOS()) {
      this.initDirectElementSync();
      return;
    }
    if (this._initPromise) return this._initPromise;

    this._initPromise = Promise.resolve().then(() => {
      if (this._initialized || this.ctx) return;
      this._directElementMode = isIOS();

      if (this._directElementMode) {
        this.initDirectElementSync();
        return;
      }

      this.ctx = new AudioContext({ latencyHint: 'playback' });

      // Create analyser
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.8;
      this.frequencyData = new Uint8Array(this.analyser.frequencyBinCount);
      this.timeDomainData = new Uint8Array(this.analyser.fftSize);

      // Create gain & dynamics normalization nodes
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this._isMuted ? 0 : this._volume;
      this.compressorNode = this.ctx.createDynamicsCompressor();
      this.autoGainMakeupNode = this.ctx.createGain();
      this.applyDynamicsCurve();
      this.antiClickGain = this.ctx.createGain();
      this.antiClickGain.gain.value = 1;
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 1;

      // Create EQ filters (preserve any pre-init EQ gains)
      this.eqFilters = DEFAULT_EQ_BANDS.map((band, index) => {
        const filter = this.ctx!.createBiquadFilter();
        filter.type = band.type;
        filter.frequency.value = band.frequency;
        filter.gain.value = this._eqGains[index] ?? band.gain;
        filter.Q.value = band.Q;
        return filter;
      });

      // Create Mid/Side Vocal Cut (Karaoke) stage before EQ with click-free parallel bypass
      this.inputBus = this.ctx.createGain();
      this.inputBus.gain.value = 1;

      this.vocalBypassGain = this.ctx.createGain();
      this.vocalBypassGain.gain.value = this._vocalCut ? 0 : 1;

      this.vocalWetGain = this.ctx.createGain();
      this.vocalWetGain.gain.value = this._vocalCut ? 1 : 0;

      this.vocalSplitter = this.ctx.createChannelSplitter(2);

      this.vocalBassSum = this.ctx.createGain();
      this.vocalBassSum.gain.value = 0.5;
      this.vocalBassSum.channelCount = 1;
      this.vocalBassSum.channelCountMode = 'explicit';
      this.vocalBassSum.channelInterpretation = 'speakers';

      this.vocalLowpass = this.ctx.createBiquadFilter();
      this.vocalLowpass.type = 'lowpass';
      this.vocalLowpass.frequency.value = 150;
      this.vocalLowpass.Q.value = 0.707;

      this.vocalHighpassL = this.ctx.createBiquadFilter();
      this.vocalHighpassL.type = 'highpass';
      this.vocalHighpassL.frequency.value = 150;
      this.vocalHighpassL.Q.value = 0.707;

      this.vocalHighpassR = this.ctx.createBiquadFilter();
      this.vocalHighpassR.type = 'highpass';
      this.vocalHighpassR.frequency.value = 150;
      this.vocalHighpassR.Q.value = 0.707;

      this.vocalInvertR = this.ctx.createGain();
      this.vocalInvertR.gain.value = -1;

      this.vocalDiffGain = this.ctx.createGain();
      this.vocalDiffGain.gain.value = 1.25;

      // Create reverb (convolver) and apply saved wet/dry balance
      this.convolverNode = this.ctx.createConvolver();
      this.convolverGain = this.ctx.createGain();
      this.convolverGain.gain.value = this._reverbWet;
      this.dryGain = this.ctx.createGain();
      this.dryGain.gain.value = 1 - this._reverbWet * 0.5;

      // Create panner for 8D
      this.pannerNode = this.ctx.createStereoPanner();
      this.pannerNode.pan.value = 0;

      // Lazy-generate impulse response only when reverb is active (true bypass at reverbWet === 0)
      if (this._reverbWet > 0) {
        this.generateImpulseResponse();
      }

      // Connect DSP chain
      this.connectChain();

      // Initialize Dual-Deck Stream Architecture & Buffer Gain Node
      this.initDecks();

      // Attach automatic AudioContext wake recovery & background ticker mode on visibility change
      if (!this._visibilityListenerAttached && typeof document !== 'undefined') {
        this._visibilityListenerAttached = true;
        document.addEventListener('visibilitychange', () => {
          if (!this._directElementMode && !document.hidden && this.ctx && this.ctx.state === 'suspended') {
            this.ctx.resume().catch(() => {});
          }
          if (this._isPlaying) {
            this.syncPlaybackTicker();
          }
        });
      }
      this.attachOnlineRecoveryListener();

      this._initialized = true;
      // Ticker stays idle (0 rAF / 0 timers) until playback actually starts
      this.syncPlaybackTicker();
      this._onTelemetryChange?.();
    }).finally(() => {
      if (!this._initialized && !this.ctx) {
        this._initPromise = null;
      }
    });

    return this._initPromise;
  }

  private connectChain() {
    if (!this.ctx || !this.analyser || !this.gainNode || !this.antiClickGain || !this.masterGain) {
      return;
    }

    // Input bus -> Parallel Bypass / Mid-Side Karaoke Vocal Cut -> EQ[0]
    if (
      this.inputBus &&
      this.vocalBypassGain &&
      this.vocalWetGain &&
      this.vocalSplitter &&
      this.vocalBassSum &&
      this.vocalLowpass &&
      this.vocalHighpassL &&
      this.vocalHighpassR &&
      this.vocalInvertR &&
      this.vocalDiffGain
    ) {
      // Transparent dry bypass path
      this.inputBus.connect(this.vocalBypassGain);
      this.vocalBypassGain.connect(this.eqFilters[0]);

      // Vocal Cut internal subnet (attached to inputBus & eqFilters[0] only when _vocalCut is true)
      this.vocalSplitter.connect(this.vocalBassSum, 0);
      this.vocalSplitter.connect(this.vocalBassSum, 1);
      this.vocalBassSum.connect(this.vocalLowpass);
      this.vocalLowpass.connect(this.vocalWetGain);

      this.vocalSplitter.connect(this.vocalHighpassL, 0);
      this.vocalHighpassL.connect(this.vocalDiffGain);

      this.vocalSplitter.connect(this.vocalHighpassR, 1);
      this.vocalHighpassR.connect(this.vocalInvertR);
      this.vocalInvertR.connect(this.vocalDiffGain);

      this.vocalDiffGain.connect(this.vocalWetGain);

      if (this._vocalCut) {
        this.connectVocalCutBranch();
      }
    }

    for (let i = 0; i < this.eqFilters.length - 1; i++) {
      this.eqFilters[i].connect(this.eqFilters[i + 1]);
    }

    const lastEQ = this.eqFilters[this.eqFilters.length - 1];

    // Dry / Wet Reverb split (ConvolverNode attached only when _reverbWet > 0 for true bypass)
    lastEQ.connect(this.dryGain!);
    this.dryGain!.connect(this.pannerNode!);
    this.convolverNode!.connect(this.convolverGain!);

    if (this._reverbWet > 0) {
      this.connectReverbBranch();
    }

    // Panner -> Gain -> Auto-Gain Compressor -> Makeup -> Analyser -> Anti-Click -> Master -> Output
    this.pannerNode!.connect(this.gainNode);
    if (this.compressorNode && this.autoGainMakeupNode) {
      this.gainNode.connect(this.compressorNode);
      this.compressorNode.connect(this.autoGainMakeupNode);
      this.autoGainMakeupNode.connect(this.analyser);
    } else {
      this.gainNode.connect(this.analyser);
    }
    this.analyser.connect(this.antiClickGain);
    this.antiClickGain.connect(this.masterGain);
    this.masterGain.connect(this.ctx.destination);
  }

  private connectVocalCutBranch() {
    if (this._vocalDisconnectTimer) {
      clearTimeout(this._vocalDisconnectTimer);
      this._vocalDisconnectTimer = null;
    }
    if (
      this._vocalCutConnected ||
      !this.inputBus ||
      !this.vocalSplitter ||
      !this.vocalWetGain ||
      !this.eqFilters[0]
    ) {
      return;
    }
    this.inputBus.connect(this.vocalSplitter);
    this.vocalWetGain.connect(this.eqFilters[0]);
    this._vocalCutConnected = true;
  }

  private disconnectVocalCutBranch() {
    if (!this._vocalCutConnected) return;
    try {
      if (this.inputBus && this.vocalSplitter) {
        this.inputBus.disconnect(this.vocalSplitter);
      }
    } catch {}
    try {
      if (this.vocalWetGain && this.eqFilters[0]) {
        this.vocalWetGain.disconnect(this.eqFilters[0]);
      }
    } catch {}
    this._vocalCutConnected = false;
  }

  private connectReverbBranch() {
    if (this._reverbDisconnectTimer) {
      clearTimeout(this._reverbDisconnectTimer);
      this._reverbDisconnectTimer = null;
    }
    if (
      !this.convolverNode ||
      !this.convolverGain ||
      !this.pannerNode ||
      this.eqFilters.length === 0
    ) {
      return;
    }
    if (!this.convolverNode.buffer) {
      this.generateImpulseResponse();
    }
    if (this._reverbConnected) return;
    const lastEQ = this.eqFilters[this.eqFilters.length - 1];
    lastEQ.connect(this.convolverNode);
    this.convolverGain.connect(this.pannerNode);
    this._reverbConnected = true;
  }

  private disconnectReverbBranch() {
    if (!this._reverbConnected) return;
    const lastEQ = this.eqFilters[this.eqFilters.length - 1];
    try {
      if (lastEQ && this.convolverNode) {
        lastEQ.disconnect(this.convolverNode);
      }
    } catch {}
    try {
      if (this.convolverGain && this.pannerNode) {
        this.convolverGain.disconnect(this.pannerNode);
      }
    } catch {}
    this._reverbConnected = false;
  }

  private applyDynamicsCurve() {
    if (!this.compressorNode || !this.autoGainMakeupNode || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (this._autoGain) {
      this.compressorNode.threshold.setValueAtTime(-18, now);
      this.compressorNode.knee.setValueAtTime(18, now);
      this.compressorNode.ratio.setValueAtTime(4.2, now);
      this.compressorNode.attack.setValueAtTime(0.005, now);
      this.compressorNode.release.setValueAtTime(0.22, now);
      this.autoGainMakeupNode.gain.setValueAtTime(1.38, now);
    } else if (this._bassLimiter) {
      this.compressorNode.threshold.setValueAtTime(-2.5, now);
      this.compressorNode.knee.setValueAtTime(6, now);
      this.compressorNode.ratio.setValueAtTime(8, now);
      this.compressorNode.attack.setValueAtTime(0.002, now);
      this.compressorNode.release.setValueAtTime(0.1, now);
      this.autoGainMakeupNode.gain.setValueAtTime(1, now);
    } else {
      // Transparent pass-through
      this.compressorNode.threshold.setValueAtTime(0, now);
      this.compressorNode.knee.setValueAtTime(0, now);
      this.compressorNode.ratio.setValueAtTime(1, now);
      this.autoGainMakeupNode.gain.setValueAtTime(1, now);
    }
  }

  private initDecks() {
    if (!this._directElementMode && !this.ctx) return;

    const createDeck = (id: 'deckA' | 'deckB'): DeckInstance => {
      const audio = new Audio();
      if (!this._directElementMode) {
        audio.crossOrigin = 'anonymous';
      }
      audio.preload = 'auto';
      audio.preservesPitch = this._preservesPitch;
      (audio as any).playsInline = true;
      audio.setAttribute('playsinline', 'true');
      audio.setAttribute('webkit-playsinline', 'true');
      (audio as any).webkitPreservesPitch = this._preservesPitch;
      (audio as any).mozPreservesPitch = this._preservesPitch;
      audio.playbackRate = this._playbackRate;
      if (this._directElementMode) {
        audio.volume = this._isMuted ? 0 : this._volume;
        audio.muted = this._isMuted;
      }

      let gainNode: GainNode | null = null;
      let sourceNode: MediaElementAudioSourceNode | null = null;
      if (!this._directElementMode && this.ctx) {
        gainNode = this.ctx.createGain();
        gainNode.gain.value = id === 'deckA' ? 1 : 0;
        gainNode.connect(this.inputBus || this.eqFilters[0]);

        try {
          sourceNode = this.ctx.createMediaElementSource(audio);
          sourceNode.connect(gainNode);
        } catch (err) {
          logger.debug(`[AUDIO DECK] Failed to attach media source for ${id}:`, err);
        }
      }

      const deck: DeckInstance = {
        id,
        audio,
        sourceNode,
        gainNode,
        streamUrl: null,
        expectedSrc: null,
        loadGen: 0,
        isResetting: false,
        isPlaying: false,
        stallTimer: null,
        retryTimer: null,
        probeAbort: null,
        handledFailureGen: -1,
      };

      const emitDurationIfActive = () => {
        if (deck.isResetting || !deck.expectedSrc) return;
        if (this._isUsingElement && this.activeDeckId === id) {
          const rawDur = audio.duration;
          if (Number.isFinite(rawDur) && rawDur > 0) {
            if (this.isSafariDoubledDuration(rawDur)) {
              return;
            }
            this._onDurationChange?.(Math.round(rawDur));
            this.emitMediaStateSync('durationchange');
          }
        }
      };

      audio.onloadedmetadata = emitDurationIfActive;
      audio.ondurationchange = emitDurationIfActive;

      audio.onplay = () => {
        if (deck.isResetting || !deck.expectedSrc) return;
        if (this._isUsingElement && this.activeDeckId === id) {
          this.emitMediaStateSync('play');
        }
      };

      audio.onpause = () => {
        if (deck.isResetting || !deck.expectedSrc) return;
        if (this._isUsingElement && this.activeDeckId === id) {
          this.emitMediaStateSync('pause');
        }
      };

      audio.onseeked = () => {
        if (deck.isResetting || !deck.expectedSrc) return;
        if (this._isUsingElement && this.activeDeckId === id) {
          this.emitMediaStateSync('seeked');
        }
      };

      audio.onratechange = () => {
        if (deck.isResetting || !deck.expectedSrc) return;
        if (this._isUsingElement && this.activeDeckId === id) {
          this.emitMediaStateSync('ratechange');
        }
      };

      audio.ontimeupdate = () => {
        if (deck.isResetting || !deck.expectedSrc) return;
        if (this._isUsingElement && this.activeDeckId === id && deck.isPlaying) {
          const cur = audio.currentTime;
          const rawDur = audio.duration || 0;
          this._lastKnownElementTime = cur;
          if (Math.abs(cur - this._lastProgressAnchor) >= 0.25) {
            this._lastProgressAnchor = cur;
            this._stallRecoverAttempts = 0;
            this.clearDeckStallTimer(deck);
          }
          if (this.maybeCompleteIosSilentTail(deck, cur, rawDur)) {
            return;
          }
          const dur = this.resolveEffectiveElementDuration(rawDur);
          if (this.checkElementAbLoop(deck, cur, dur)) {
            return;
          }
          this._onTimeUpdate?.(cur, dur);
          this.evaluateDeckTransitions(cur, dur);
        }
      };

      audio.onwaiting = () => {
        if (deck.isResetting || !deck.expectedSrc) return;
        if (
          this._isUsingElement &&
          this.activeDeckId === id &&
          (this._isPlaying || this._isLoadingPlayRequest)
        ) {
          this.armStallGuard(deck, deck.loadGen);
        }
      };

      audio.onstalled = () => {
        if (deck.isResetting || !deck.expectedSrc) return;
        if (
          this._isUsingElement &&
          this.activeDeckId === id &&
          (this._isPlaying || this._isLoadingPlayRequest)
        ) {
          this.armStallGuard(deck, deck.loadGen);
        }
      };

      audio.onplaying = () => {
        if (deck.isResetting || !deck.expectedSrc) return;
        if (this._isUsingElement && this.activeDeckId === id) {
          this.clearDeckStallTimer(deck);
          this._isLoadingPlayRequest = false;
          this._isRecoveringStall = false;
          if (this._directElementMode) {
            this._iosAudioUnlocked = true;
          }
          this._onBufferingChange?.(false);
          this._onTelemetryChange?.();
          this.emitMediaStateSync('play');
        }
      };

      audio.oncanplay = () => {
        if (deck.isResetting || !deck.expectedSrc) return;
        if (this.activeDeckId !== id && deck.streamUrl) {
          this._onTelemetryChange?.();
        }
      };

      audio.onended = () => {
        deck.isPlaying = false;
        if (deck.isResetting || !deck.expectedSrc) return;
        if (this._isUsingElement && this.activeDeckId === id) {
          if (this._crossfadeTriggered || this._isCrossfading) return;
          this.clearDeckStallTimer(deck);
          this._isPlaying = false;
          this.syncPlaybackTicker();
          this._onEnded?.();
        }
      };

      audio.onerror = () => {
        deck.isPlaying = false;
        const err = audio.error;
        const capturedDeckGen = deck.loadGen;
        const capturedReqId = this._playRequestId;

        if (!this._isUsingElement || this.activeDeckId !== id) {
          // Silently discard failed standby pre-buffer without disrupting active deck
          if (!deck.isResetting && (deck.streamUrl || deck.expectedSrc)) {
            this.resetDeck(deck, { clearSrc: true, zeroGain: true });
            this._onTelemetryChange?.();
          }
          return;
        }

        if (this._isRecoveringStall) return;

        if (
          shouldIgnoreDeckMediaError({
            isTearingDown: this._isTearingDown,
            deckIsResetting: deck.isResetting,
            isActiveDeck: this.activeDeckId === id,
            isUsingElement: this._isUsingElement,
            capturedLoadGen: capturedDeckGen,
            currentLoadGen: deck.loadGen,
            attrSrc: audio.getAttribute('src'),
            currentSrc: audio.currentSrc,
            expectedSrc: deck.expectedSrc,
            errorCode: err?.code ?? null,
            normalizeUrl: (u) => this.normalizeComparableUrl(u),
          })
        ) {
          return;
        }

        const normalizedCode = this.classifyMediaError(
          err,
          id,
          audio.currentSrc || deck.expectedSrc || deck.streamUrl
        );
        void this.handleActiveDeckMediaFailure(deck, capturedDeckGen, capturedReqId, normalizedCode);
      };

      return deck;
    };

    if (this._directElementMode) {
      if (!this.deckA) {
        this.deckA = createDeck('deckA');
      }
      this.deckB = null;
      return;
    }

    this.deckA = createDeck('deckA');
    this.deckB = createDeck('deckB');

    // Buffer source gain node
    this.bufferGainNode = this.ctx!.createGain();
    this.bufferGainNode.gain.value = 1;
    this.bufferGainNode.connect(this.inputBus || this.eqFilters[0]);
  }

  private generateImpulseResponse() {
    if (!this.ctx || !this.convolverNode) return;
    const sampleRate = this.ctx.sampleRate;
    const length = sampleRate * 2.5;
    const impulse = this.ctx.createBuffer(2, length, sampleRate);

    for (let channel = 0; channel < 2; channel++) {
      const data = impulse.getChannelData(channel);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 2.5);
      }
    }
    this.convolverNode.buffer = impulse;
  }

  private checkElementAbLoop(activeDeck: DeckInstance, cur: number, dur: number): boolean {
    if (
      this._abLoopActive &&
      this._abLoopA !== null &&
      this._abLoopB !== null &&
      this._abLoopB > this._abLoopA + 0.5 &&
      cur >= this._abLoopB &&
      Date.now() - this._lastAbJumpAt > 180
    ) {
      this._lastAbJumpAt = Date.now();
      const targetA = this._abLoopA;
      activeDeck.audio.currentTime = targetA;
      this._onTimeUpdate?.(targetA, dur);
      this._seekListeners.forEach((cb) => {
        try {
          cb(targetA);
        } catch {}
      });
      return true;
    }
    return false;
  }

  private evaluateDeckTransitions(cur: number, dur: number) {
    if (
      this._abLoopActive &&
      this._abLoopA !== null &&
      this._abLoopB !== null &&
      this._abLoopB > this._abLoopA + 0.5
    ) {
      return;
    }
    if (!this._isPlaying || !Number.isFinite(dur) || dur <= 0 || this._isCrossfading) {
      return;
    }

    // 1. Pre-buffer next track onto standby deck ~30s before active track ends (fits cold yt-dlp latency)
    const preloadLeadSec = Math.max(30, this._crossfadeDuration + 4);
    if (!this._preloadTriggered && dur > preloadLeadSec + 1 && dur - cur <= preloadLeadSec) {
      this._preloadTriggered = true;
      this._onPreloadTrigger?.();
    }

    // 2. Equal-Power Crossfade trigger when remaining <= crossfadeDuration and standby is ready
    if (this._directElementMode) {
      return;
    }
    if (
      this._crossfadeDuration > 0 &&
      !this._crossfadeTriggered &&
      dur > this._crossfadeDuration + 2 &&
      dur - cur <= this._crossfadeDuration
    ) {
      const standbyDeck = this.activeDeckId === 'deckA' ? this.deckB : this.deckA;
      const standbyReady = Boolean(standbyDeck?.streamUrl && standbyDeck.audio.readyState >= 2);
      const nearEndFallback = dur - cur <= Math.min(0.45, this._crossfadeDuration * 0.25);

      if (standbyReady || nearEndFallback) {
        this._crossfadeTriggered = true;
        this._onCrossfadeTrigger?.();
      }
      return;
    }

    // 3. True Gapless transition (crossfade === 0): cut cleanly ~65ms before EOF when pre-buffered
    if (
      this._crossfadeDuration === 0 &&
      this._isUsingElement &&
      !this._crossfadeTriggered &&
      dur > 2 &&
      dur - cur <= 0.065
    ) {
      const standbyDeck = this.activeDeckId === 'deckA' ? this.deckB : this.deckA;
      if (standbyDeck?.streamUrl && standbyDeck.audio.readyState >= 2) {
        this._crossfadeTriggered = true;
        this._onGaplessTrigger?.();
      }
    }
  }

  private stopPlaybackTicker() {
    if (this._animFrameId !== null) {
      cancelAnimationFrame(this._animFrameId);
      this._animFrameId = null;
    }
    if (this._tickerIntervalId !== null) {
      clearInterval(this._tickerIntervalId);
      this._tickerIntervalId = null;
    }
  }

  private runPlaybackTickStep() {
    if (!this.isInitialized || !this._isPlaying) {
      this.stopPlaybackTicker();
      return;
    }

    if (this._isUsingElement) {
      const activeDeck = this.activeDeckId === 'deckA' ? this.deckA : this.deckB;
      if (activeDeck?.isPlaying && activeDeck.audio) {
        const cur = activeDeck.audio.currentTime;
        const rawDur = activeDeck.audio.duration || 0;
        if (this.maybeCompleteIosSilentTail(activeDeck, cur, rawDur)) {
          return;
        }
        const dur = this.resolveEffectiveElementDuration(rawDur);
        if (!this.checkElementAbLoop(activeDeck, cur, dur)) {
          this.evaluateDeckTransitions(cur, dur);
        }
      }
    } else if (this.bufferSourceNode && this._currentBuffer) {
      const cur = this.currentTime;
      const dur = this.duration;
      if (
        this._abLoopActive &&
        this._abLoopA !== null &&
        this._abLoopB !== null &&
        this._abLoopB > this._abLoopA + 0.5 &&
        cur >= this._abLoopB &&
        Date.now() - this._lastAbJumpAt > 180
      ) {
        this._lastAbJumpAt = Date.now();
        void this.playBuffer(this._currentBuffer, this._abLoopA);
      } else {
        this._onTimeUpdate?.(cur, dur);
        this.evaluateDeckTransitions(cur, dur);
      }
    }

    if (this._bpmDetectionEnabled && this.analyser && this.ctx && !this._isCrossfading) {
      const freq = this.getFrequencyData();
      const detected = this._bpmTracker.pushFrame(
        freq,
        this.ctx.sampleRate,
        this._playbackRate
      );
      if (detected !== null) {
        this._bpmDetectionEnabled = false;
        this._onBpmDetected?.(detected);
        // Downgrade from high-frequency rAF to 100ms timer once BPM locks in
        this.syncPlaybackTicker();
      }
    }
  }

  private needsHighFreqTicker(): boolean {
    if (typeof document !== 'undefined' && document.hidden) return false;
    if (!this._isUsingElement) return true;
    if (this._abLoopActive || this._bpmDetectionEnabled) return true;
    // Use tight rAF only in the final 1.2s before a gapless handoff when standby is pre-buffered
    if (this._crossfadeDuration === 0 && !this._crossfadeTriggered && this.isStandbyReady()) {
      const activeDeck = this.activeDeckId === 'deckA' ? this.deckA : this.deckB;
      const dur = activeDeck?.audio?.duration || 0;
      const cur = activeDeck?.audio?.currentTime || 0;
      if (Number.isFinite(dur) && dur > 2 && dur - cur <= 1.2) {
        return true;
      }
    }
    return false;
  }

  private syncPlaybackTicker() {
    this.sync8DLoop();

    if (!this.isInitialized || !this._isPlaying) {
      this.stopPlaybackTicker();
      return;
    }

    const useRaf = this.needsHighFreqTicker();
    if (useRaf) {
      if (this._tickerIntervalId !== null) {
        clearInterval(this._tickerIntervalId);
        this._tickerIntervalId = null;
      }
      if (this._animFrameId === null) {
        const tick = () => {
          this._animFrameId = null;
          if (!this.isInitialized || !this._isPlaying) return;
          this.runPlaybackTickStep();
          if (this._isPlaying && this.needsHighFreqTicker()) {
            this._animFrameId = requestAnimationFrame(tick);
          } else if (this._isPlaying) {
            this.syncPlaybackTicker();
          }
        };
        this._animFrameId = requestAnimationFrame(tick);
      }
    } else {
      if (this._animFrameId !== null) {
        cancelAnimationFrame(this._animFrameId);
        this._animFrameId = null;
      }
      if (this._tickerIntervalId === null) {
        this._tickerIntervalId = setInterval(() => {
          if (!this.isInitialized || !this._isPlaying) {
            this.stopPlaybackTicker();
            return;
          }
          this.runPlaybackTickStep();
          if (this._isPlaying && this.needsHighFreqTicker()) {
            this.syncPlaybackTicker();
          }
        }, 100);
      }
    }
  }

  private sync8DLoop() {
    if (this._is8D && this._isPlaying && this.ctx && this.pannerNode) {
      if (this._8dLfo) return;
      try {
        const now = this.ctx.currentTime;
        const lfo = this.ctx.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.setValueAtTime(0.19, now);

        const lfoGain = this.ctx.createGain();
        lfoGain.gain.setValueAtTime(0.95, now);

        this.pannerNode.pan.cancelScheduledValues(now);
        this.pannerNode.pan.setValueAtTime(0, now);

        lfo.connect(lfoGain);
        lfoGain.connect(this.pannerNode.pan);
        lfo.start(now);

        this._8dLfo = lfo;
        this._8dLfoGain = lfoGain;
      } catch {}
    } else {
      if (this._8dLfo) {
        try {
          this._8dLfo.stop();
          this._8dLfo.disconnect();
        } catch {}
        this._8dLfo = null;
      }
      if (this._8dLfoGain) {
        try {
          this._8dLfoGain.disconnect();
        } catch {}
        this._8dLfoGain = null;
      }
      if (this.pannerNode && this.ctx) {
        const now = this.ctx.currentTime;
        this.pannerNode.pan.cancelScheduledValues(now);
        this.pannerNode.pan.setValueAtTime(0, now);
      }
    }
  }

  /**
   * Registers the authoritative track duration (from YouTube metadata) for the active track
   * so iOS Safari Direct Playback can detect AppleCoreMedia's ~2x MP4/HE-AAC duration inflation
   * and advance cleanly instead of playing trailing silence.
   */
  setExpectedDuration(durationSec?: number | null) {
    const clean =
      typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
        ? Math.round(durationSec)
        : 0;
    this._expectedDurationSec = clean;
    this._syntheticEndedDeckGen = -1;
  }

  private isSafariDoubledDuration(rawDur: number): boolean {
    if (!this._directElementMode) return false;
    const expected = this._expectedDurationSec;
    if (expected < 20 || !Number.isFinite(rawDur) || rawDur <= expected) return false;
    const ratio = rawDur / expected;
    // Catch YouTube DASH fMP4 doubling even when video & track metadata differ slightly (e.g. 2:39 vs 2:51 -> 5:43 = 2.155x)
    return ratio >= 1.65 && ratio <= 2.35;
  }

  private resolveEffectiveElementDuration(rawDur: number): number {
    if (!Number.isFinite(rawDur) || rawDur <= 0) {
      return this._directElementMode && this._expectedDurationSec > 0
        ? this._expectedDurationSec
        : 0;
    }
    if (this.isSafariDoubledDuration(rawDur)) {
      return this._expectedDurationSec;
    }
    return rawDur;
  }

  private maybeCompleteIosSilentTail(deck: DeckInstance, cur: number, rawDur: number): boolean {
    if (!this._directElementMode || !this._isUsingElement || !deck.isPlaying) return false;
    if (deck.isResetting || !deck.expectedSrc) return false;
    if (this._crossfadeTriggered || this._isCrossfading) return false;
    if (this._syntheticEndedDeckGen === deck.loadGen) return true;
    if (!this.isSafariDoubledDuration(rawDur)) return false;

    // Wait a small 0.6s grace margin past the real YouTube track length so reverb/fade tails finish cleanly,
    // then advance instead of letting Safari tick silently through the bogus 2nd half (T -> 2T).
    if (cur < this._expectedDurationSec + 0.6) return false;

    this._syntheticEndedDeckGen = deck.loadGen;
    deck.isPlaying = false;
    this.clearDeckStallTimer(deck);
    try {
      deck.audio.pause();
    } catch {}
    this._isPlaying = false;
    this._isLoadingPlayRequest = false;
    this.syncPlaybackTicker();
    this._onEnded?.();
    return true;
  }

  private emitDeckDurationIfKnown(audio: HTMLAudioElement | null | undefined) {
    if (!audio) return;
    const rawDur = audio.duration;
    if (Number.isFinite(rawDur) && rawDur > 0) {
      if (this.isSafariDoubledDuration(rawDur)) {
        return;
      }
      this._onDurationChange?.(Math.round(rawDur));
    }
  }

  private revokeBlobUrl(url: string | null) {
    // Offline vault ObjectURLs are lifecycle-managed by offlineCache LRU; only revoke unowned local file blobs if any
    if (url && url.startsWith('blob:') && url.includes('#monolith-ephemeral')) {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }
  }

  private clearFadeTimers() {
    if (this._pauseFadeTimer) {
      clearTimeout(this._pauseFadeTimer);
      this._pauseFadeTimer = null;
    }
    if (this._seekFadeTimer) {
      clearTimeout(this._seekFadeTimer);
      this._seekFadeTimer = null;
    }
  }

  private rampAntiClickGain(targetGain: number, durationSec = 0.025, fromValue?: number) {
    if (!this.antiClickGain || !this.ctx) return;
    const now = this.ctx.currentTime;
    const clampedTarget = Math.max(0, Math.min(1, targetGain));
    const startVal =
      fromValue !== undefined
        ? Math.max(0, Math.min(1, fromValue))
        : Math.max(0, Math.min(1, this.antiClickGain.gain.value));

    this.antiClickGain.gain.cancelScheduledValues(now);
    this.antiClickGain.gain.setValueAtTime(startVal, now);
    if (durationSec <= 0) {
      this.antiClickGain.gain.setValueAtTime(clampedTarget, now);
    } else {
      this.antiClickGain.gain.linearRampToValueAtTime(clampedTarget, now + durationSec);
    }
  }

  private attachOnlineRecoveryListener() {
    if (this._onlineListenerAttached || typeof window === 'undefined') return;
    this._onlineListenerAttached = true;
    window.addEventListener('online', () => {
      if (!this._isUsingElement || !this._isPlaying || this._isRecoveringStall) return;
      const deck = this._directElementMode
        ? this.deckA
        : this.activeDeckId === 'deckA'
        ? this.deckA
        : this.deckB;
      if (!deck?.audio) return;
      const sourceUrl = this._baseStreamUrl || deck.streamUrl || '';
      if (!this.buildCacheBustedUrl(sourceUrl)) return;
      if (deck.audio.readyState < 3 || deck.audio.networkState === HTMLMediaElement.NETWORK_EMPTY) {
        this.clearStallTimer();
        this._stallRecoverAttempts = 0;
        void this.attemptDeckRecovery(deck);
      }
    });
  }

  private clearDeckStallTimer(deck: DeckInstance | null | undefined) {
    if (deck?.stallTimer) {
      clearTimeout(deck.stallTimer);
      deck.stallTimer = null;
    }
    this.clearStallTimer();
  }

  private cancelDeckAsyncWork(deck: DeckInstance | null | undefined) {
    if (!deck) return;
    if (deck.stallTimer) {
      clearTimeout(deck.stallTimer);
      deck.stallTimer = null;
    }
    if (deck.retryTimer) {
      clearTimeout(deck.retryTimer);
      deck.retryTimer = null;
    }
    if (deck.probeAbort) {
      try {
        deck.probeAbort.abort();
      } catch {}
      deck.probeAbort = null;
    }
  }

  private cancelAllDeckAsyncWork() {
    this.clearStallTimer();
    this.cancelDeckAsyncWork(this.deckA);
    this.cancelDeckAsyncWork(this.deckB);
  }

  private clearStallTimer() {
    if (this._stallTimer) {
      clearTimeout(this._stallTimer);
      this._stallTimer = null;
    }
    if (this.deckA?.stallTimer) {
      clearTimeout(this.deckA.stallTimer);
      this.deckA.stallTimer = null;
    }
    if (this.deckB?.stallTimer) {
      clearTimeout(this.deckB.stallTimer);
      this.deckB.stallTimer = null;
    }
  }

  private emitDeckSwitchedEvent() {
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('monolith-deck-switched'));
      } catch {}
    }
  }

  private normalizeComparableUrl(rawUrl?: string | null): string {
    if (!rawUrl) return '';
    if (rawUrl.startsWith('blob:') || rawUrl.startsWith('data:')) return rawUrl;
    if (typeof window !== 'undefined' && window.location?.origin) {
      try {
        return new URL(rawUrl, window.location.origin).href;
      } catch {
        return rawUrl;
      }
    }
    return rawUrl;
  }

  private isSameStreamUrl(a?: string | null, b?: string | null): boolean {
    if (!a || !b) return false;
    return a === b || this.normalizeComparableUrl(a) === this.normalizeComparableUrl(b);
  }

  private isStreamProxyUrl(url?: string | null): boolean {
    if (!url || url.startsWith('blob:') || url.startsWith('data:')) return false;
    return (
      url.includes('/api/music/stream') ||
      url.includes('/api/music/hls/') ||
      url.includes('/api/music/sc-hls')
    );
  }

  private toProgressiveStreamFallbackUrl(url?: string | null): string | null {
    if (!url) return null;
    if (url.includes('/api/music/hls/')) {
      return url.replace(/\/api\/music\/hls\/[^?]+/, '/api/music/stream');
    }
    if (url.includes('/api/music/sc-hls')) {
      try {
        const isAbs = /^https?:\/\//i.test(url);
        const parsed = new URL(url, isAbs ? undefined : 'http://localhost');
        const id = parsed.searchParams.get('id')?.trim();
        if (!id) return null;
        const sp = new URLSearchParams({ provider: 'soundcloud', id, compat: 'ios' });
        const pathAndQuery = `/api/music/stream?${sp.toString()}`;
        return isAbs ? `${parsed.origin}${pathAndQuery}` : pathAndQuery;
      } catch {
        return null;
      }
    }
    return null;
  }

  private assignDeckSource(
    deck: DeckInstance,
    url: string,
    options?: { forceLoad?: boolean }
  ): number {
    this.cancelDeckAsyncWork(deck);
    const nextGen = ++deck.loadGen;
    this._syntheticEndedDeckGen = -1;
    deck.isResetting = false;
    deck.handledFailureGen = -1;
    const prevUrl = deck.streamUrl;
    deck.streamUrl = url;
    deck.expectedSrc = url;
    this.syncDeckPlaybackProps(deck.audio);
    deck.audio.src = url;
    if (this._directElementMode) {
      // On iOS WebKit, assigning a new `src` automatically resets position to 0.
      // Never write `currentTime = 0` right after changing `src` while `readyState > 0`
      // from the previous track, as that seeks the outgoing resource mid-teardown.
      if (options?.forceLoad) {
        deck.audio.load();
      }
    } else {
      try {
        deck.audio.currentTime = 0;
      } catch {}
      deck.audio.load();
    }
    if (prevUrl && !this.isSameStreamUrl(prevUrl, url)) {
      this.revokeBlobUrl(prevUrl);
    }
    return nextGen;
  }

  private resetDeck(
    deck: DeckInstance | null | undefined,
    options?: { clearSrc?: boolean; zeroGain?: boolean }
  ): void {
    if (!deck) return;
    this.cancelDeckAsyncWork(deck);
    deck.loadGen += 1;
    deck.isResetting = true;
    deck.handledFailureGen = deck.loadGen;
    deck.isPlaying = false;
    deck.expectedSrc = null;
    const deadUrl = deck.streamUrl;
    deck.streamUrl = null;
    const clearSrc = options?.clearSrc !== false;

    this._isTearingDown = true;
    try {
      deck.audio.pause();
      if (options?.zeroGain && this.ctx && deck.gainNode) {
        deck.gainNode.gain.cancelScheduledValues(this.ctx.currentTime);
        deck.gainNode.gain.setValueAtTime(0, this.ctx.currentTime);
      }
      if (clearSrc) {
        deck.audio.removeAttribute('src');
        deck.audio.load();
      }
      this.revokeBlobUrl(deadUrl);
    } catch {
      // Ignore media element cleanup errors during teardown
    } finally {
      this._isTearingDown = false;
    }
  }

  private clearDeckElementSource(deck: DeckInstance): void {
    this.resetDeck(deck, { clearSrc: true, zeroGain: false });
  }

  /**
   * Immediately silence active and standby decks during rapid track skipping
   * without triggering phantom media error events.
   */
  prepareForTrackSwitch() {
    this._playRequestId += 1;
    this.clearFadeTimers();
    this.cancelAllDeckAsyncWork();
    this.cancelAutoDjTempoRamp(true);
    this.clearAbLoop();
    this._stallRecoverAttempts = 0;
    this._isRecoveringStall = false;
    this._lastPausedAt = 0;
    this._baseStreamUrl = null;
    this._isCrossfading = false;
    this._crossfadeTriggered = false;
    this._preloadTriggered = false;
    if (this._crossfadeTimer) {
      clearTimeout(this._crossfadeTimer);
      this._crossfadeTimer = null;
    }

    if (this._directElementMode) {
      // iOS Direct Playback: pause without clearing src so AVFoundation keeps the unlocked element
      this.resetDeck(this.deckA, { clearSrc: false, zeroGain: false });
    } else {
      this.resetDeck(this.deckA, { clearSrc: true, zeroGain: this.activeDeckId !== 'deckA' });
      this.resetDeck(this.deckB, { clearSrc: true, zeroGain: this.activeDeckId !== 'deckB' });
    }

    if (this.bufferSourceNode) {
      this.bufferSourceNode.onended = null;
      try {
        this.bufferSourceNode.stop();
        this.bufferSourceNode.disconnect();
      } catch {}
      this.bufferSourceNode = null;
    }

    this._isPlaying = false;
    this._isLoadingPlayRequest = false;
    this.syncPlaybackTicker();
    this.rampAntiClickGain(1, 0);
    this._onTelemetryChange?.();
  }

  private getAudioBufferedEnd(audio: HTMLAudioElement): number {
    try {
      const ranges = audio.buffered;
      if (!ranges || ranges.length === 0) return 0;
      const cur = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      let maxEnd = 0;
      for (let i = 0; i < ranges.length; i++) {
        const start = ranges.start(i);
        const end = ranges.end(i);
        if (cur >= start - 1 && cur <= end + 1) {
          return end;
        }
        if (end > maxEnd) maxEnd = end;
      }
      return maxEnd;
    } catch {
      return 0;
    }
  }

  private armStallGuard(deck: DeckInstance, expectedDeckGen: number) {
    if (
      deck.stallTimer ||
      deck.isResetting ||
      !deck.expectedSrc ||
      this._isRecoveringStall ||
      this._stallRecoverAttempts >= 2
    ) {
      return;
    }
    if (!this.buildCacheBustedUrl(this._baseStreamUrl || deck.expectedSrc || deck.streamUrl || '')) {
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this._isPlaying = false;
      this.syncPlaybackTicker();
      this._onBufferingChange?.(false);
      this._onError?.('NETWORK_OFFLINE');
      return;
    }

    const anchorTime = deck.audio.currentTime;
    const initialBufferedEnd = this.getAudioBufferedEnd(deck.audio);
    const expectedReqId = this._playRequestId;
    const isInitialStartupLoad = this._isLoadingPlayRequest && !this._isPlaying;
    const stallTimeoutMs = this._directElementMode
      ? isInitialStartupLoad
        ? 12_000
        : Math.max(9_000, deck.audio.readyState === 0 ? 14_000 : 10_000)
      : isInitialStartupLoad
      ? 14_000
      : deck.audio.readyState === 0
      ? 15_000
      : 10_000;
    deck.stallTimer = setTimeout(() => {
      deck.stallTimer = null;
      if (
        !this._isUsingElement ||
        (!this._isPlaying && !this._isLoadingPlayRequest) ||
        deck.isResetting ||
        deck.loadGen !== expectedDeckGen ||
        this.activeDeckId !== deck.id ||
        this._playRequestId !== expectedReqId
      ) {
        return;
      }
      const currentBufferedEnd = this.getAudioBufferedEnd(deck.audio);
      // Never tear down a deck that is already ready or actively making forward buffer progress
      if (deck.audio.readyState >= 2 || currentBufferedEnd > initialBufferedEnd + 0.5) {
        return;
      }
      const stuckAtStartup = this._isLoadingPlayRequest && !this._isPlaying && deck.audio.readyState < 2;
      if (
        Math.abs(deck.audio.currentTime - anchorTime) < 0.2 &&
        (!deck.audio.paused || stuckAtStartup)
      ) {
        void this.attemptDeckRecovery(deck, expectedDeckGen, expectedReqId);
      }
    }, stallTimeoutMs);
  }

  private async probeStreamErrorStatus(
    deck: DeckInstance,
    capturedDeckGen: number,
    capturedReqId: number,
    streamUrl: string
  ): Promise<{ status: number; retryAfter: string | null }> {
    if (typeof fetch !== 'function' || !this.isStreamProxyUrl(streamUrl)) {
      return { status: 0, retryAfter: null };
    }
    if (deck.probeAbort) {
      try {
        deck.probeAbort.abort();
      } catch {}
      deck.probeAbort = null;
    }

    const controller = new AbortController();
    deck.probeAbort = controller;
    const timeoutId = setTimeout(() => {
      try {
        controller.abort();
      } catch {}
    }, 2000);

    try {
      const res = await fetch(streamUrl, {
        method: 'HEAD',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (
        capturedReqId !== this._playRequestId ||
        capturedDeckGen !== deck.loadGen ||
        deck.isResetting
      ) {
        return { status: 0, retryAfter: null };
      }
      return {
        status: res.status,
        retryAfter: res.headers.get('Retry-After'),
      };
    } catch {
      return { status: 0, retryAfter: null };
    } finally {
      clearTimeout(timeoutId);
      if (deck.probeAbort === controller) {
        deck.probeAbort = null;
      }
    }
  }

  private async executeSilentStatusRetry(
    deck: DeckInstance,
    expectedDeckGen: number,
    capturedReqId: number,
    sourceUrl: string,
    priorStatus: number
  ): Promise<void> {
    if (
      capturedReqId !== this._playRequestId ||
      expectedDeckGen !== deck.loadGen ||
      deck.isResetting ||
      !this._isUsingElement ||
      this.activeDeckId !== deck.id
    ) {
      return;
    }

    const retryUrl = this.buildCacheBustedUrl(sourceUrl) || sourceUrl;
    if (!this._directElementMode && this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume().catch(() => {});
    }
    if (
      capturedReqId !== this._playRequestId ||
      expectedDeckGen !== deck.loadGen ||
      deck.isResetting
    ) {
      return;
    }

    const retryGen = this.assignDeckSource(deck, retryUrl);
    try {
      this.rampAntiClickGain(0, 0);
      await deck.audio.play();
      if (
        capturedReqId !== this._playRequestId ||
        retryGen !== deck.loadGen ||
        deck.isResetting
      ) {
        deck.audio.pause();
        deck.isPlaying = false;
        return;
      }
      deck.isPlaying = true;
      this._isPlaying = true;
      this.syncPlaybackTicker();
      this.rampAntiClickGain(1, 0.025, 0);
      this._onBufferingChange?.(false);
      this.emitDeckDurationIfKnown(deck.audio);
      this._onTelemetryChange?.();
    } catch (err: any) {
      if (
        err?.name === 'AbortError' ||
        capturedReqId !== this._playRequestId ||
        retryGen !== deck.loadGen ||
        deck.isResetting
      ) {
        return;
      }
      deck.isPlaying = false;
      this._isPlaying = false;
      this.syncPlaybackTicker();
      if (err?.name === 'NotAllowedError') {
        this._onBufferingChange?.(false);
        this._onAutoplayBlocked?.();
        return;
      }
      const fallbackCode = priorStatus === 429 ? 'HTTP_429_RATE_LIMIT' : 'HTTP_503_OVERLOADED';
      void this.handleActiveDeckMediaFailure(deck, retryGen, capturedReqId, fallbackCode);
    }
  }

  private async handleActiveDeckMediaFailure(
    deck: DeckInstance,
    capturedDeckGen: number,
    capturedReqId: number,
    normalizedCode: string
  ): Promise<void> {
    if (
      capturedReqId !== this._playRequestId ||
      capturedDeckGen !== deck.loadGen ||
      deck.isResetting ||
      !this._isUsingElement ||
      this.activeDeckId !== deck.id
    ) {
      return;
    }
    if (normalizedCode === 'MEDIA_ERR_ABORTED') return;
    if (deck.handledFailureGen === capturedDeckGen) return;
    deck.handledFailureGen = capturedDeckGen;

    this.clearDeckStallTimer(deck);
    const sourceUrl = this._baseStreamUrl || deck.expectedSrc || deck.streamUrl;

    // Inspect lightweight HEAD status for our stream proxy before surfacing format/decoder errors
    const shouldProbeProxyStatus = Boolean(
      sourceUrl &&
        this.isStreamProxyUrl(sourceUrl) &&
        (normalizedCode === 'MEDIA_ERR_SRC_NOT_SUPPORTED' ||
          normalizedCode === 'MEDIA_ERR_DECODE' ||
          normalizedCode === 'HTTP_429_RATE_LIMIT' ||
          normalizedCode === 'HTTP_503_OVERLOADED' ||
          normalizedCode.includes('stream source playback error'))
    );

    if (shouldProbeProxyStatus && sourceUrl) {
      const probe = await this.probeStreamErrorStatus(deck, capturedDeckGen, capturedReqId, sourceUrl);
      if (
        capturedReqId !== this._playRequestId ||
        capturedDeckGen !== deck.loadGen ||
        deck.isResetting ||
        !this._isUsingElement ||
        this.activeDeckId !== deck.id
      ) {
        return;
      }

      const effectiveStatus =
        probe.status > 0
          ? probe.status
          : this._lastProbedStatusForReq?.reqId === capturedReqId
          ? this._lastProbedStatusForReq.status
          : 0;

      if (effectiveStatus === 429 || effectiveStatus === 503 || effectiveStatus === 504) {
        this._lastProbedStatusForReq = { reqId: capturedReqId, status: effectiveStatus };
        if (
          (effectiveStatus === 429 || effectiveStatus === 503) &&
          this._statusRetryReqId !== capturedReqId
        ) {
          this._statusRetryReqId = capturedReqId;
          const retryDelayMs = computeStreamRetryDelayMs(probe.retryAfter, effectiveStatus);
          this._onBufferingChange?.(true);
          deck.retryTimer = setTimeout(() => {
            deck.retryTimer = null;
            void this.executeSilentStatusRetry(
              deck,
              capturedDeckGen,
              capturedReqId,
              sourceUrl,
              effectiveStatus
            );
          }, retryDelayMs);
          return;
        }

        this.cancelActiveTransition(false);
        this._isPlaying = false;
        this.syncPlaybackTicker();
        this._onBufferingChange?.(false);
        this._onError?.(
          effectiveStatus === 429 ? 'HTTP_429_RATE_LIMIT' : 'HTTP_503_OVERLOADED'
        );
        return;
      }

      if (effectiveStatus === 410) {
        this.cancelActiveTransition(false);
        this._isPlaying = false;
        this.syncPlaybackTicker();
        this._onBufferingChange?.(false);
        this._onError?.('VIDEO_UNAVAILABLE');
        return;
      }

      if (effectiveStatus === 422) {
        this.cancelActiveTransition(false);
        this._isPlaying = false;
        this.syncPlaybackTicker();
        this._onBufferingChange?.(false);
        this._onError?.('LIVE_STREAM_UNSUPPORTED');
        return;
      }
    }

    const expiredAfterPause =
      this._lastPausedAt > 0 && Date.now() - this._lastPausedAt > 4000;
    const isActiveLoadAttempt =
      capturedReqId === this._playRequestId &&
      capturedDeckGen === deck.loadGen &&
      !deck.isResetting &&
      Boolean(deck.expectedSrc);
    const canRecover = Boolean(
      sourceUrl &&
        this.buildCacheBustedUrl(sourceUrl) &&
        this._stallRecoverAttempts < 2 &&
        (this._isPlaying || isActiveLoadAttempt || expiredAfterPause)
    );

    if (canRecover && !this._isRecoveringStall) {
      const preferProgressiveFallback = Boolean(
        sourceUrl &&
          (sourceUrl.includes('/api/music/hls/') || sourceUrl.includes('/api/music/sc-hls')) &&
          (normalizedCode === 'MEDIA_ERR_SRC_NOT_SUPPORTED' || normalizedCode === 'MEDIA_ERR_DECODE')
      );
      void this.attemptDeckRecovery(
        deck,
        capturedDeckGen,
        capturedReqId,
        preferProgressiveFallback
      );
      return;
    }

    this.cancelActiveTransition(false);
    this._isPlaying = false;
    this._isLoadingPlayRequest = false;
    this.syncPlaybackTicker();
    this._onBufferingChange?.(false);
    this._onError?.(normalizedCode);
  }

  private classifyMediaError(
    err: MediaError | null | undefined,
    deckId: string,
    srcUrl?: string | null
  ): string {
    const rawMsg = (err?.message || '').trim();
    const code = err?.code ?? 0;
    logger.debug(
      `[AUDIO ENGINE] Deck ${deckId} media error (code=${code || 'unknown'}, direct=${this._directElementMode}): ${rawMsg || '(empty message)'}`,
      srcUrl ? srcUrl.slice(0, 180) : ''
    );
    const lower = rawMsg.toLowerCase();
    if (code === 1) {
      return 'MEDIA_ERR_ABORTED';
    }
    if (
      code === 4 ||
      lower.includes('demuxer_error') ||
      lower.includes('pipelinestatus') ||
      lower.includes('no_supported_streams') ||
      lower.includes('no supported source')
    ) {
      return 'MEDIA_ERR_SRC_NOT_SUPPORTED';
    }
    if (code === 3 || lower.includes('decode') || lower.includes('format error')) {
      return 'MEDIA_ERR_DECODE';
    }
    if (code === 2 || lower.includes('network')) {
      return 'MEDIA_ERR_NETWORK';
    }
    return `Deck ${deckId} stream source playback error (code=${code || 'unknown'})`;
  }

  private formatCaughtPlaybackError(err: unknown, deckId: string, fallback: string): string {
    const msg = err instanceof Error ? err.message : String(err || '');
    const lower = msg.toLowerCase();
    if (
      lower.includes('demuxer_error') ||
      lower.includes('pipelinestatus') ||
      lower.includes('no_supported_streams') ||
      lower.includes('no supported source') ||
      lower.includes('not supported')
    ) {
      logger.debug(`[AUDIO ENGINE] Sanitized ${deckId} exception:`, msg);
      return 'MEDIA_ERR_SRC_NOT_SUPPORTED';
    }
    if (lower.includes('decode') || lower.includes('format error')) {
      logger.debug(`[AUDIO ENGINE] Sanitized ${deckId} exception:`, msg);
      return 'MEDIA_ERR_DECODE';
    }
    return msg || fallback;
  }

  private buildCacheBustedUrl(url: string): string | null {
    if (!url || url.startsWith('blob:') || url.startsWith('data:')) return null;
    const cleaned = url.replace(/([?&])_cb=\d+&?/g, '$1').replace(/[?&]$/, '');
    const sep = cleaned.includes('?') ? '&' : '?';
    return `${cleaned}${sep}_cb=${Date.now()}`;
  }

  private async attemptDeckRecovery(
    deck: DeckInstance,
    expectedDeckGen?: number,
    expectedReqId?: number,
    forceProgressiveFallback = false
  ): Promise<void> {
    if (this._isRecoveringStall) return;
    const capturedReqId = expectedReqId ?? this._playRequestId;
    const initialDeckGen = expectedDeckGen ?? deck.loadGen;
    if (
      capturedReqId !== this._playRequestId ||
      initialDeckGen !== deck.loadGen ||
      deck.isResetting ||
      this.activeDeckId !== deck.id
    ) {
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this._isPlaying = false;
      this.syncPlaybackTicker();
      this._onBufferingChange?.(false);
      this._onError?.('NETWORK_OFFLINE');
      return;
    }
    const sourceUrl = this._baseStreamUrl || deck.expectedSrc || deck.streamUrl;
    if (!sourceUrl || this._stallRecoverAttempts >= 2) {
      this.clearDeckElementSource(deck);
      this._isPlaying = false;
      this.syncPlaybackTicker();
      this._onBufferingChange?.(false);
      this._onError?.(`Deck ${deck.id} stream recovery exhausted (timeout)`);
      return;
    }

    this._isRecoveringStall = true;
    this._onBufferingChange?.(true);

    try {
      while (this._stallRecoverAttempts < 2) {
        if (this._stallRecoverAttempts > 0) {
          await new Promise<void>((r) => setTimeout(r, 900));
        }
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          this.clearDeckElementSource(deck);
          this._isPlaying = false;
          this._onBufferingChange?.(false);
          this._onError?.('NETWORK_OFFLINE');
          return;
        }
        if (
          capturedReqId !== this._playRequestId ||
          deck.isResetting ||
          !this._isUsingElement ||
          this.activeDeckId !== deck.id
        ) {
          return;
        }

        this._stallRecoverAttempts += 1;
        const resumeAt = Math.max(0, deck.audio.currentTime || this._lastKnownElementTime || 0);
        let recoveryBaseUrl = this._baseStreamUrl || sourceUrl;
        if (
          (recoveryBaseUrl.includes('/api/music/hls/') ||
            recoveryBaseUrl.includes('/api/music/sc-hls')) &&
          (forceProgressiveFallback || this._stallRecoverAttempts >= 2)
        ) {
          const progressiveUrl = this.toProgressiveStreamFallbackUrl(recoveryBaseUrl);
          if (progressiveUrl) {
            recoveryBaseUrl = progressiveUrl;
            this._baseStreamUrl = progressiveUrl;
          }
        }
        const retryUrl = this.buildCacheBustedUrl(recoveryBaseUrl);
        if (!retryUrl) break;

        if (!this._directElementMode && this.ctx && this.ctx.state === 'suspended') {
          await this.ctx.resume().catch(() => {});
        }
        if (capturedReqId !== this._playRequestId || deck.isResetting) {
          return;
        }

        let recoveryGen = deck.loadGen;
        const loaded = await new Promise<boolean>((resolve) => {
          let done = false;
          const cleanup = () => {
            deck.audio.removeEventListener('canplay', onReady);
            deck.audio.removeEventListener('loadedmetadata', onReady);
            deck.audio.removeEventListener('error', onErr);
            clearTimeout(timer);
          };
          const finish = (ok: boolean) => {
            if (done) return;
            done = true;
            cleanup();
            resolve(ok);
          };
          const onReady = () => finish(true);
          const onErr = () => finish(false);
          const timer = setTimeout(() => finish(false), 18_000);

          deck.audio.addEventListener('canplay', onReady, { once: true });
          deck.audio.addEventListener('loadedmetadata', onReady, { once: true });
          deck.audio.addEventListener('error', onErr, { once: true });

          this._isTearingDown = true;
          try {
            deck.audio.pause();
            recoveryGen = this.assignDeckSource(deck, retryUrl, { forceLoad: true });
          } finally {
            this._isTearingDown = false;
          }
        });

        if (
          capturedReqId !== this._playRequestId ||
          recoveryGen !== deck.loadGen ||
          deck.isResetting ||
          !this._isUsingElement ||
          this.activeDeckId !== deck.id
        ) {
          return;
        }

        if (!loaded) {
          continue;
        }

        try {
          if (resumeAt > 0.25 && (!Number.isFinite(deck.audio.duration) || resumeAt < deck.audio.duration)) {
            deck.audio.currentTime = resumeAt;
          }
          this.rampAntiClickGain(0, 0);
          await deck.audio.play();
          if (
            capturedReqId !== this._playRequestId ||
            recoveryGen !== deck.loadGen ||
            deck.isResetting
          ) {
            deck.audio.pause();
            deck.isPlaying = false;
            return;
          }
          deck.isPlaying = true;
          this._isPlaying = true;
          this.syncPlaybackTicker();
          this._lastKnownElementTime = deck.audio.currentTime || resumeAt;
          this._lastProgressAnchor = this._lastKnownElementTime;
          this.rampAntiClickGain(1, 0.025, 0);
          this._onBufferingChange?.(false);
          return;
        } catch (err: any) {
          if (
            err?.name === 'AbortError' ||
            capturedReqId !== this._playRequestId ||
            recoveryGen !== deck.loadGen ||
            deck.isResetting
          ) {
            return;
          }
        }
      }

      if (capturedReqId !== this._playRequestId || deck.isResetting) {
        return;
      }

      // Release dangling HTTP connection so server yt-dlp slot is not held after recovery fails
      this.clearDeckElementSource(deck);
      this._isPlaying = false;
      this.syncPlaybackTicker();
      this._onBufferingChange?.(false);
      this._onError?.(`Deck ${deck.id} stream failed after reconnect timeout`);
    } finally {
      this._isRecoveringStall = false;
    }
  }

  private syncDeckPlaybackProps(audio: HTMLAudioElement) {
    audio.preload = 'auto';
    audio.playbackRate = this._playbackRate;
    audio.preservesPitch = this._preservesPitch;
    (audio as any).webkitPreservesPitch = this._preservesPitch;
    (audio as any).mozPreservesPitch = this._preservesPitch;
    if (this._directElementMode || !this.gainNode) {
      audio.volume = this._isMuted ? 0 : this._volume;
      audio.muted = this._isMuted;
    }
  }

  setAutoDjEnabled(enabled: boolean) {
    this._autoDjEnabled = Boolean(enabled);
    if (!this._autoDjEnabled) {
      this.cancelAutoDjTempoRamp(true);
    }
  }

  setAbLoop(loopA: number | null, loopB: number | null, active: boolean) {
    this._abLoopA = loopA;
    this._abLoopB = loopB;
    this._abLoopActive = Boolean(
      active && loopA !== null && loopB !== null && loopB > loopA + 0.5
    );
    this.syncPlaybackTicker();
  }

  clearAbLoop() {
    this._abLoopA = null;
    this._abLoopB = null;
    this._abLoopActive = false;
    this.syncPlaybackTicker();
  }

  private computeOptimalBpmRatio(currentBpm?: number, nextBpm?: number): number | null {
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

  private cancelAutoDjTempoRamp(restoreProps = true) {
    if (this._autoDjRampTimer) {
      clearInterval(this._autoDjRampTimer);
      this._autoDjRampTimer = null;
    }
    this._autoDjActiveDeckId = null;
    if (restoreProps) {
      if (this.deckA?.audio) this.syncDeckPlaybackProps(this.deckA.audio);
      if (this.deckB?.audio) this.syncDeckPlaybackProps(this.deckB.audio);
    }
  }

  private startAutoDjTempoRamp(
    deck: DeckInstance,
    startRatio: number,
    rampDurationSec: number
  ) {
    this.cancelAutoDjTempoRamp(false);
    this._autoDjActiveDeckId = deck.id;

    const applyDeckRate = (ratio: number) => {
      const clampedRate = Math.max(0.5, Math.min(2.0, this._playbackRate * ratio));
      deck.audio.playbackRate = clampedRate;
      deck.audio.preservesPitch = true;
      (deck.audio as any).webkitPreservesPitch = true;
      (deck.audio as any).mozPreservesPitch = true;
    };

    applyDeckRate(startRatio);
    const startMs = Date.now();
    const totalMs = Math.max(1000, Math.round(rampDurationSec * 1000));

    this._autoDjRampTimer = setInterval(() => {
      if (
        !this._autoDjEnabled ||
        this._autoDjActiveDeckId !== deck.id ||
        this.activeDeckId !== deck.id
      ) {
        this.cancelAutoDjTempoRamp(true);
        return;
      }
      const progress = Math.min(1, (Date.now() - startMs) / totalMs);
      // Smooth ease-in-out return to 1.0x user base playbackRate
      const eased = 0.5 - 0.5 * Math.cos(progress * Math.PI);
      const currentRatio = startRatio + (1 - startRatio) * eased;

      if (progress >= 1) {
        this.cancelAutoDjTempoRamp(true);
      } else {
        applyDeckRate(currentRatio);
      }
    }, 50);
  }

  private applyEqualPowerCrossfade(
    outgoingGain: GainNode,
    incomingGain: GainNode,
    fadeDurationSec: number
  ) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const startOut = Math.max(0, Math.min(1, outgoingGain.gain.value ?? 1));

    outgoingGain.gain.cancelScheduledValues(now);
    outgoingGain.gain.setValueAtTime(startOut, now);

    incomingGain.gain.cancelScheduledValues(now);
    incomingGain.gain.setValueAtTime(0, now);

    const effectiveDur = Math.max(0.05, fadeDurationSec);
    try {
      const samples = 64;
      const outCurve = new Float32Array(samples);
      const inCurve = new Float32Array(samples);
      for (let i = 0; i < samples; i++) {
        const t = i / (samples - 1);
        outCurve[i] = Math.cos(t * Math.PI * 0.5) * startOut;
        inCurve[i] = Math.sin(t * Math.PI * 0.5);
      }
      outgoingGain.gain.setValueCurveAtTime(outCurve, now + 0.008, effectiveDur);
      incomingGain.gain.setValueCurveAtTime(inCurve, now + 0.008, effectiveDur);
    } catch {
      outgoingGain.gain.linearRampToValueAtTime(0, now + effectiveDur);
      incomingGain.gain.linearRampToValueAtTime(1, now + effectiveDur);
    }
  }

  cancelActiveTransition(clearStandbySrc = true) {
    this.cancelAutoDjTempoRamp(true);
    if (this._crossfadeTimer) {
      clearTimeout(this._crossfadeTimer);
      this._crossfadeTimer = null;
    }
    this._isCrossfading = false;
    this._crossfadeTriggered = false;
    this._preloadTriggered = false;

    const activeDeck = this.activeDeckId === 'deckA' ? this.deckA : this.deckB;
    const standbyDeck = this.activeDeckId === 'deckA' ? this.deckB : this.deckA;

    if (standbyDeck) {
      if (clearStandbySrc) {
        this.resetDeck(standbyDeck, { clearSrc: true, zeroGain: true });
      } else {
        this.cancelDeckAsyncWork(standbyDeck);
        try {
          standbyDeck.audio.pause();
          standbyDeck.isPlaying = false;
        } catch {}
      }
    }

    if (this.ctx) {
      const now = this.ctx.currentTime;
      if (activeDeck?.gainNode) {
        activeDeck.gainNode.gain.cancelScheduledValues(now);
        activeDeck.gainNode.gain.setValueAtTime(1, now);
      }
      if (standbyDeck?.gainNode) {
        standbyDeck.gainNode.gain.cancelScheduledValues(now);
        standbyDeck.gainNode.gain.setValueAtTime(0, now);
      }
      if (this.masterGain && this.masterGain.gain.value < 0.99) {
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setValueAtTime(1, now);
      }
    }
    if (clearStandbySrc) {
      this._onTelemetryChange?.();
    }
  }

  // Crossfade & Gapless settings
  setCrossfadeDuration(sec: number) {
    this._crossfadeDuration = Math.max(0, Math.min(8, sec));
  }

  getCrossfadeDuration(): number {
    return this._crossfadeDuration;
  }

  setOnCrossfadeTrigger(cb: () => void) {
    this._onCrossfadeTrigger = cb;
  }

  setOnGaplessTrigger(cb: () => void) {
    this._onGaplessTrigger = cb;
  }

  setOnPreloadTrigger(cb: () => void) {
    this._onPreloadTrigger = cb;
  }

  resetTransitionTriggers() {
    this._crossfadeTriggered = false;
  }

  /**
   * Clear any pre-buffered standby track (e.g. when queue order changes).
   */
  clearStandbyDeck() {
    if (this._isCrossfading) return;
    const standbyDeck = this.activeDeckId === 'deckA' ? this.deckB : this.deckA;
    if (!standbyDeck) return;
    this.resetDeck(standbyDeck, { clearSrc: true, zeroGain: true });
    this._preloadTriggered = false;
    this._onTelemetryChange?.();
  }

  /**
   * Silently pre-buffer the upcoming track onto the inactive deck (~10-12s before end).
   */
  async preloadNextURL(url: string): Promise<void> {
    if (!url || this._isCrossfading || this._directElementMode) return;
    if (!this.ctx) await this.init();
    if (this._directElementMode) return;
    if (!this.deckA || !this.deckB) {
      this.initDecks();
    }

    const standbyDeck = this.activeDeckId === 'deckA' ? this.deckB : this.deckA;
    if (!standbyDeck) return;

    if (
      this.isSameStreamUrl(standbyDeck.streamUrl, url) &&
      (standbyDeck.audio.readyState >= 1 || Boolean(standbyDeck.audio.getAttribute('src')))
    ) {
      return;
    }

    try {
      standbyDeck.audio.pause();
      standbyDeck.isPlaying = false;
      if (this.ctx && standbyDeck.gainNode) {
        const now = this.ctx.currentTime;
        standbyDeck.gainNode.gain.cancelScheduledValues(now);
        standbyDeck.gainNode.gain.setValueAtTime(0, now);
      }
      standbyDeck.audio.preload = 'auto';
      this.assignDeckSource(standbyDeck, url);
      this._onTelemetryChange?.();
    } catch {}
  }

  setSourceType(sourceType: StreamSourceType) {
    if (this._activeSourceType !== sourceType) {
      this._activeSourceType = sourceType;
      this._onTelemetryChange?.();
    }
  }

  hasActiveSource(): boolean {
    if (this._isUsingElement) {
      const activeDeck = this.activeDeckId === 'deckA' ? this.deckA : this.deckB;
      return Boolean(activeDeck?.streamUrl);
    }
    return Boolean(this._currentBuffer);
  }

  isStandbyReady(expectedUrl?: string): boolean {
    const standbyDeck = this.activeDeckId === 'deckA' ? this.deckB : this.deckA;
    if (!standbyDeck || !standbyDeck.streamUrl) return false;
    if (expectedUrl && !this.isSameStreamUrl(standbyDeck.streamUrl, expectedUrl)) return false;
    return standbyDeck.audio.readyState >= 2;
  }

  hasStandbyForUrl(expectedUrl?: string): boolean {
    const standbyDeck = this.activeDeckId === 'deckA' ? this.deckB : this.deckA;
    if (!standbyDeck || !standbyDeck.streamUrl) return false;
    if (!standbyDeck.audio.getAttribute('src') && standbyDeck.audio.readyState === 0) return false;
    if (expectedUrl && !this.isSameStreamUrl(standbyDeck.streamUrl, expectedUrl)) return false;
    return true;
  }

  // Play URL through Dual-Deck with Equal-Power Crossfade, Auto-DJ BPM Beatmatch, Gapless Swap, or Instant Cut
  async playURL(
    url: string,
    transitionMode: boolean | 'crossfade' | 'gapless' | 'cut' = false,
    bpmMeta?: { currentBpm?: number; nextBpm?: number }
  ) {
    // Bump monotonic request token BEFORE any await so overlapping playURL calls supersede cleanly
    const reqId = ++this._playRequestId;
    const wasPlayingBeforeSwitch = this._isPlaying;
    this._isPlaying = false;
    this._isLoadingPlayRequest = false;
    this.syncPlaybackTicker();

    // On iOS Direct Mode, initialize synchronously BEFORE any await so activeDeck.audio.play()
    // stays inside the user's synchronous tap gesture without losing Safari's autoplay unlock.
    if (!this.isInitialized) {
      if (isIOS()) {
        this.initDirectElementSync();
      } else {
        await this.init();
      }
    }
    if (reqId !== this._playRequestId) return;
    if (!this._directElementMode && this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    if (reqId !== this._playRequestId) return;

    this.clearAbLoop();
    this.cancelAutoDjTempoRamp(true);
    this.clearFadeTimers();
    this.cancelAllDeckAsyncWork();
    this._stallRecoverAttempts = 0;
    this._isRecoveringStall = false;
    this._lastPausedAt = 0;
    this._lastProgressAnchor = 0;
    this._lastKnownElementTime = 0;
    this._lastProbedStatusForReq = null;
    this._baseStreamUrl = url;

    const mode: 'crossfade' | 'gapless' | 'cut' =
      transitionMode === true
        ? 'crossfade'
        : transitionMode === false
        ? 'cut'
        : transitionMode;

    // Stop and silence buffer node if it was running
    if (this.bufferSourceNode) {
      this.bufferSourceNode.onended = null;
      try {
        this.bufferSourceNode.stop();
        this.bufferSourceNode.disconnect();
      } catch {}
      this.bufferSourceNode = null;
    }

    this._isUsingElement = true;
    this._currentBuffer = null;

    if (!this.deckA || (!this._directElementMode && !this.deckB)) {
      this.initDecks();
    }

    // iOS Direct Playback: always reuse the single user-unlocked deckA <audio> element
    // in place (never swap to a second unactivated element or clear src before setting nextUrl)
    // so AVFoundation continues playback & auto-advance seamlessly when locked/backgrounded.
    if (this._directElementMode && this.deckA) {
      this.activeDeckId = 'deckA';
      this._crossfadeTriggered = false;
      this._preloadTriggered = false;
      this._isCrossfading = false;
      const activeDeck = this.deckA;
      let activeDeckGen: number;

      if (
        activeDeck.isResetting ||
        !this.isSameStreamUrl(activeDeck.streamUrl, url) ||
        !this.isSameStreamUrl(activeDeck.audio.src, url)
      ) {
        activeDeckGen = this.assignDeckSource(activeDeck, url);
      } else {
        activeDeckGen = ++activeDeck.loadGen;
        activeDeck.isResetting = false;
        activeDeck.handledFailureGen = -1;
        activeDeck.expectedSrc = url;
        this.syncDeckPlaybackProps(activeDeck.audio);
        try {
          activeDeck.audio.currentTime = 0;
        } catch {}
      }

      try {
        this._isLoadingPlayRequest = true;
        this.armStallGuard(activeDeck, activeDeckGen);
        await activeDeck.audio.play();
        if (
          reqId !== this._playRequestId ||
          activeDeckGen !== activeDeck.loadGen ||
          activeDeck.isResetting
        ) {
          activeDeck.audio.pause();
          activeDeck.isPlaying = false;
          return;
        }
        this._isLoadingPlayRequest = false;
        this._iosAudioUnlocked = true;
        activeDeck.isPlaying = true;
        this._isPlaying = true;
        this.syncPlaybackTicker();
        this.emitDeckDurationIfKnown(activeDeck.audio);
        this._onTelemetryChange?.();
        this.emitDeckSwitchedEvent();
      } catch (err: any) {
        if (reqId === this._playRequestId) {
          this._isLoadingPlayRequest = false;
        }
        if (
          err?.name === 'AbortError' ||
          reqId !== this._playRequestId ||
          activeDeckGen !== activeDeck.loadGen ||
          activeDeck.isResetting
        ) {
          return;
        }
        activeDeck.isPlaying = false;
        this._isPlaying = false;
        this.syncPlaybackTicker();
        if (err?.name === 'NotAllowedError') {
          this._onAutoplayBlocked?.();
          return;
        }
        const formatted = this.formatCaughtPlaybackError(
          err,
          activeDeck.id,
          'Audio stream could not be loaded'
        );
        void this.handleActiveDeckMediaFailure(activeDeck, activeDeckGen, reqId, formatted);
      }
      return;
    }

    const fadeDuration = this._crossfadeDuration;
    const shouldCrossfade = mode === 'crossfade' && fadeDuration > 0 && wasPlayingBeforeSwitch;
    const incomingDeckId: 'deckA' | 'deckB' = this.activeDeckId === 'deckA' ? 'deckB' : 'deckA';
    const outgoingDeck = this.activeDeckId === 'deckA' ? this.deckA! : this.deckB!;
    const incomingDeck = incomingDeckId === 'deckA' ? this.deckA! : this.deckB!;

    // Keep standby deck's active request alive even when readyState === 0 so cold yt-dlp isn't aborted at EOF
    const standbyMatchesUrl =
      !incomingDeck.isResetting && this.isSameStreamUrl(incomingDeck.streamUrl, url);
    const standbyHasActiveRequest =
      standbyMatchesUrl &&
      (incomingDeck.audio.readyState > 0 || Boolean(incomingDeck.audio.getAttribute('src')));
    const standbyAlreadyBuffered = standbyMatchesUrl && incomingDeck.audio.readyState >= 2;

    if (shouldCrossfade) {
      // Cancel any earlier crossfade timer before starting new fade
      if (this._crossfadeTimer) {
        clearTimeout(this._crossfadeTimer);
        this._crossfadeTimer = null;
      }

      let incomingDeckGen: number;
      if (!standbyAlreadyBuffered && !standbyHasActiveRequest) {
        incomingDeckGen = this.assignDeckSource(incomingDeck, url);
      } else {
        incomingDeckGen = ++incomingDeck.loadGen;
        incomingDeck.isResetting = false;
        incomingDeck.handledFailureGen = -1;
        incomingDeck.expectedSrc = url;
        this.syncDeckPlaybackProps(incomingDeck.audio);
        if (incomingDeck.audio.readyState > 0 && incomingDeck.audio.currentTime > 0.25) {
          incomingDeck.audio.currentTime = 0;
        }
      }

      const now = this.ctx!.currentTime;
      if (this.masterGain && this.masterGain.gain.value < 0.99) {
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setValueAtTime(1, now);
      }

      this._isCrossfading = true;
      if (outgoingDeck.gainNode && incomingDeck.gainNode) {
        this.applyEqualPowerCrossfade(outgoingDeck.gainNode, incomingDeck.gainNode, fadeDuration);
      }

      const autoDjRatio = this._autoDjEnabled
        ? this.computeOptimalBpmRatio(bpmMeta?.currentBpm, bpmMeta?.nextBpm)
        : null;

      this.activeDeckId = incomingDeckId;
      this._crossfadeTriggered = false;
      this._preloadTriggered = false;

      if (autoDjRatio !== null && Math.abs(autoDjRatio - 1) > 0.004) {
        this.startAutoDjTempoRamp(incomingDeck, autoDjRatio, fadeDuration + 4);
      } else {
        this.cancelAutoDjTempoRamp(false);
        this.syncDeckPlaybackProps(incomingDeck.audio);
      }

      try {
        this.rampAntiClickGain(1, 0.025);
        await incomingDeck.audio.play();
        if (
          reqId !== this._playRequestId ||
          incomingDeckGen !== incomingDeck.loadGen ||
          incomingDeck.isResetting
        ) {
          incomingDeck.audio.pause();
          incomingDeck.isPlaying = false;
          return;
        }
        incomingDeck.isPlaying = true;
        this._isPlaying = true;
        this.syncPlaybackTicker();
        this.emitDeckDurationIfKnown(incomingDeck.audio);
        this._onTelemetryChange?.();
        this.emitDeckSwitchedEvent();
      } catch (err: any) {
        if (
          err?.name === 'AbortError' ||
          reqId !== this._playRequestId ||
          incomingDeckGen !== incomingDeck.loadGen ||
          incomingDeck.isResetting
        ) {
          return;
        }
        this.cancelActiveTransition(false);
        this._isPlaying = false;
        this.syncPlaybackTicker();
        if (err?.name === 'NotAllowedError') {
          this._onAutoplayBlocked?.();
          return;
        }
        const formatted = this.formatCaughtPlaybackError(
          err,
          incomingDeck.id,
          'Crossfade deck audio stream error'
        );
        void this.handleActiveDeckMediaFailure(incomingDeck, incomingDeckGen, reqId, formatted);
        return;
      }

      // Schedule clean shutdown of outgoing deck after equal-power fade completes
      this._crossfadeTimer = setTimeout(() => {
        this._isCrossfading = false;
        this._crossfadeTimer = null;
        if (outgoingDeck.id === this.activeDeckId) return;
        this.resetDeck(outgoingDeck, { clearSrc: true, zeroGain: true });
        this._onTelemetryChange?.();
        this.emitDeckSwitchedEvent();
      }, fadeDuration * 1000 + 90);

      return;
    }

    // Gapless Transition (crossfade === 0, standby pre-buffered, OR standby already loading this exact URL):
    // reuse incomingDeck without aborting its in-flight cold yt-dlp request.
    if (
      mode === 'gapless' ||
      (mode === 'crossfade' && fadeDuration === 0) ||
      standbyAlreadyBuffered ||
      standbyHasActiveRequest
    ) {
      this.cancelAutoDjTempoRamp(true);
      if (this._crossfadeTimer) {
        clearTimeout(this._crossfadeTimer);
        this._crossfadeTimer = null;
      }
      this._isCrossfading = false;

      let incomingDeckGen: number;
      if (!standbyAlreadyBuffered && !standbyHasActiveRequest) {
        incomingDeckGen = this.assignDeckSource(incomingDeck, url);
      } else {
        incomingDeckGen = ++incomingDeck.loadGen;
        incomingDeck.isResetting = false;
        incomingDeck.handledFailureGen = -1;
        incomingDeck.expectedSrc = url;
        this.syncDeckPlaybackProps(incomingDeck.audio);
        if (incomingDeck.audio.readyState > 0 && incomingDeck.audio.currentTime > 0.25) {
          incomingDeck.audio.currentTime = 0;
        }
      }

      const now = this.ctx!.currentTime;
      if (this.masterGain && this.masterGain.gain.value < 0.99) {
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setValueAtTime(1, now);
      }

      if (incomingDeck.gainNode) {
        incomingDeck.gainNode.gain.cancelScheduledValues(now);
        incomingDeck.gainNode.gain.setValueAtTime(1, now);
      }

      this.resetDeck(outgoingDeck, { clearSrc: true, zeroGain: true });

      this.activeDeckId = incomingDeckId;
      this._crossfadeTriggered = false;
      this._preloadTriggered = false;

      try {
        this.rampAntiClickGain(1, 0.025);
        await incomingDeck.audio.play();
        if (
          reqId !== this._playRequestId ||
          incomingDeckGen !== incomingDeck.loadGen ||
          incomingDeck.isResetting
        ) {
          incomingDeck.audio.pause();
          incomingDeck.isPlaying = false;
          return;
        }
        incomingDeck.isPlaying = true;
        this._isPlaying = true;
        this.syncPlaybackTicker();
        this.emitDeckDurationIfKnown(incomingDeck.audio);
        this._onTelemetryChange?.();
        this.emitDeckSwitchedEvent();
      } catch (err: any) {
        if (
          err?.name === 'AbortError' ||
          reqId !== this._playRequestId ||
          incomingDeckGen !== incomingDeck.loadGen ||
          incomingDeck.isResetting
        ) {
          return;
        }
        this._isPlaying = false;
        this.syncPlaybackTicker();
        if (err?.name === 'NotAllowedError') {
          this._onAutoplayBlocked?.();
          return;
        }
        const formatted = this.formatCaughtPlaybackError(
          err,
          incomingDeck.id,
          'Gapless deck audio stream error'
        );
        void this.handleActiveDeckMediaFailure(incomingDeck, incomingDeckGen, reqId, formatted);
      }
      return;
    }

    // Instant Cut / Manual Track Change: cancel crossfade, zero deck bleed & apply 25ms anti-click fade-in
    this.cancelActiveTransition(true);
    const activeDeck = this.activeDeckId === 'deckA' ? this.deckA! : this.deckB!;
    let activeDeckGen: number;

    if (
      activeDeck.isResetting ||
      !this.isSameStreamUrl(activeDeck.streamUrl, url) ||
      !this.isSameStreamUrl(activeDeck.audio.src, url)
    ) {
      activeDeckGen = this.assignDeckSource(activeDeck, url);
    } else {
      activeDeckGen = ++activeDeck.loadGen;
      activeDeck.isResetting = false;
      activeDeck.handledFailureGen = -1;
      activeDeck.expectedSrc = url;
      this.syncDeckPlaybackProps(activeDeck.audio);
      activeDeck.audio.currentTime = 0;
    }

    try {
      this._isLoadingPlayRequest = true;
      this.armStallGuard(activeDeck, activeDeckGen);
      this.rampAntiClickGain(0, 0);
      await activeDeck.audio.play();
      if (
        reqId !== this._playRequestId ||
        activeDeckGen !== activeDeck.loadGen ||
        activeDeck.isResetting
      ) {
        activeDeck.audio.pause();
        activeDeck.isPlaying = false;
        return;
      }
      this._isLoadingPlayRequest = false;
      activeDeck.isPlaying = true;
      this._isPlaying = true;
      this.syncPlaybackTicker();
      this.rampAntiClickGain(1, 0.025, 0);
      this.emitDeckDurationIfKnown(activeDeck.audio);
      this._onTelemetryChange?.();
    } catch (err: any) {
      if (reqId === this._playRequestId) {
        this._isLoadingPlayRequest = false;
      }
      if (
        err?.name === 'AbortError' ||
        reqId !== this._playRequestId ||
        activeDeckGen !== activeDeck.loadGen ||
        activeDeck.isResetting
      ) {
        return;
      }
      activeDeck.isPlaying = false;
      this._isPlaying = false;
      this.syncPlaybackTicker();
      if (err?.name === 'NotAllowedError') {
        this._onAutoplayBlocked?.();
        return;
      }
      const formatted = this.formatCaughtPlaybackError(
        err,
        activeDeck.id,
        'Audio stream could not be loaded'
      );
      void this.handleActiveDeckMediaFailure(activeDeck, activeDeckGen, reqId, formatted);
    }
  }

  // Play AudioBuffer (for procedural/demo tracks & decoded files)
  async playBuffer(buffer: AudioBuffer, startFrom = 0) {
    if (!this.isInitialized) await this.init();
    const ctx = this.ensureAudioContextForBuffer();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const reqId = ++this._playRequestId;

    // Cancel any active crossfade, Auto-DJ tempo ramp, and clear A-B loop on track switch
    if (this._isUsingElement || this._currentBuffer !== buffer) {
      this.clearAbLoop();
    }
    this.cancelActiveTransition(true);
    if (this._isUsingElement) {
      this.resetDeck(this.deckA, { clearSrc: true, zeroGain: false });
      this.resetDeck(this.deckB, { clearSrc: true, zeroGain: false });
      this._isUsingElement = false;
    }

    // Stop and clean previous buffer source
    if (this.bufferSourceNode) {
      this.bufferSourceNode.onended = null;
      try {
        this.bufferSourceNode.stop();
        this.bufferSourceNode.disconnect();
      } catch {}
      this.bufferSourceNode = null;
    }

    this._currentBuffer = buffer;
    this._crossfadeTriggered = false;

    const source = this.ctx!.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = this._playbackRate;
    source.onended = () => {
      if (this.bufferSourceNode !== source || !this._isPlaying) return;
      this._isPlaying = false;
      this.syncPlaybackTicker();
      this._onEnded?.();
    };

    const now = this.ctx!.currentTime;
    if (this.masterGain && this.masterGain.gain.value < 0.99) {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(1, now);
    }
    if (this.bufferGainNode) {
      this.bufferGainNode.gain.cancelScheduledValues(now);
      this.bufferGainNode.gain.setValueAtTime(1, now);
      source.connect(this.bufferGainNode);
    } else {
      source.connect(this.inputBus || this.eqFilters[0]);
    }

    this.bufferSourceNode = source;

    if (Number.isFinite(buffer.duration) && buffer.duration > 0) {
      this._onDurationChange?.(Math.round(buffer.duration));
    }

    const safeStart = Math.max(0, Math.min(startFrom, buffer.duration));
    try {
      this.rampAntiClickGain(0, 0);
      source.start(0, safeStart);
      if (reqId === this._playRequestId) {
        this._bufferOffset = safeStart;
        this._anchorCtxTime = this.ctx!.currentTime;
        this._pauseTime = safeStart;
        this._isPlaying = true;
        this.syncPlaybackTicker();
        this.rampAntiClickGain(1, 0.025, 0);
        this._onTelemetryChange?.();
      }
    } catch {
      if (reqId !== this._playRequestId) return;
      this._isPlaying = false;
      this.syncPlaybackTicker();
      this._onError?.('Failed to play audio buffer');
    }
  }

  // Play File (drag & drop)
  async playFile(file: File) {
    if (!this.isInitialized) await this.init();
    this.setSourceType('LOCAL FILE');
    if (this._directElementMode) {
      const objectUrl = `${URL.createObjectURL(file)}#monolith-ephemeral`;
      await this.playURL(objectUrl, 'cut');
      return;
    }
    const ctx = this.ensureAudioContextForBuffer();
    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    await this.playBuffer(audioBuffer);
  }

  pause() {
    this.cancelAutoDjTempoRamp(true);
    this.cancelActiveTransition(false);
    this.cancelAllDeckAsyncWork();
    if (this._pauseFadeTimer) {
      clearTimeout(this._pauseFadeTimer);
      this._pauseFadeTimer = null;
    }

    this._lastPausedAt = Date.now();

    if (!this._isUsingElement && this.bufferSourceNode && this.ctx && this._isPlaying) {
      this._pauseTime =
        this._bufferOffset + (this.ctx.currentTime - this._anchorCtxTime) * this._playbackRate;
    }

    const wasPlaying = this._isPlaying;
    this._isPlaying = false;
    this._isLoadingPlayRequest = false;
    this.syncPlaybackTicker();

    const performHardPause = () => {
      if (this._isPlaying) return;
      if (this._isUsingElement) {
        const activeDeck = this.activeDeckId === 'deckA' ? this.deckA : this.deckB;
        if (activeDeck) {
          activeDeck.audio.pause();
          activeDeck.isPlaying = false;
          this._lastKnownElementTime = activeDeck.audio.currentTime || this._lastKnownElementTime;
        }
      } else if (this.bufferSourceNode) {
        this.bufferSourceNode.onended = null;
        try {
          this.bufferSourceNode.stop();
          this.bufferSourceNode.disconnect();
        } catch {}
        this.bufferSourceNode = null;
      }
    };

    if (wasPlaying && this.antiClickGain && this.ctx) {
      this.rampAntiClickGain(0, 0.025);
      this._pauseFadeTimer = setTimeout(() => {
        this._pauseFadeTimer = null;
        performHardPause();
      }, 28);
    } else {
      performHardPause();
    }
  }

  async resume(buffer?: AudioBuffer, currentTime = 0) {
    if (!this.isInitialized) await this.init();
    this.clearFadeTimers();
    if (!this._directElementMode && this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    if (!this._directElementMode && this.ctx) {
      const now = this.ctx.currentTime;
      if (this.masterGain && this.masterGain.gain.value < 0.99) {
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setValueAtTime(1, now);
      }
    }

    if (this._isUsingElement) {
      const activeDeck = this._directElementMode
        ? this.deckA
        : this.activeDeckId === 'deckA'
        ? this.deckA
        : this.deckB;
      const idleDeck = this._directElementMode
        ? null
        : this.activeDeckId === 'deckA'
        ? this.deckB
        : this.deckA;
      if (!this._directElementMode && this.ctx && activeDeck?.gainNode && idleDeck?.gainNode) {
        const now = this.ctx.currentTime;
        activeDeck.gainNode.gain.cancelScheduledValues(now);
        activeDeck.gainNode.gain.setValueAtTime(1, now);
        idleDeck.gainNode.gain.cancelScheduledValues(now);
        idleDeck.gainNode.gain.setValueAtTime(0, now);
      }
      if (activeDeck?.audio) {
        try {
          this.rampAntiClickGain(0, 0);
          await activeDeck.audio.play();
          activeDeck.isPlaying = true;
          this._isPlaying = true;
          this.syncPlaybackTicker();
          this.rampAntiClickGain(1, 0.025, 0);
        } catch (err: any) {
          if (err?.name === 'AbortError') return;
          if (err?.name === 'NotAllowedError') {
            this._isPlaying = false;
            this.syncPlaybackTicker();
            this._onAutoplayBlocked?.();
            return;
          }
          const sourceUrl = this._baseStreamUrl || activeDeck.streamUrl;
          if (sourceUrl && this.buildCacheBustedUrl(sourceUrl) && this._stallRecoverAttempts < 2) {
            await this.attemptDeckRecovery(activeDeck);
            return;
          }
          this._onError?.('Failed to resume stream playback');
        }
      }
    } else if (buffer || this._currentBuffer) {
      const resumeFrom = currentTime > 0 ? currentTime : this._pauseTime;
      await this.playBuffer(buffer || this._currentBuffer!, resumeFrom);
    }
  }

  stop() {
    this._playRequestId += 1;
    this.clearFadeTimers();
    this.cancelAllDeckAsyncWork();
    this.cancelAutoDjTempoRamp(true);
    this.clearAbLoop();
    this._stallRecoverAttempts = 0;
    this._isRecoveringStall = false;
    this._lastPausedAt = 0;
    this._expectedDurationSec = 0;
    this._syntheticEndedDeckGen = -1;
    this._lastProbedStatusForReq = null;
    this._baseStreamUrl = null;
    this.cancelActiveTransition(true);
    this._isTearingDown = true;

    try {
      this.resetDeck(this.deckA, { clearSrc: true, zeroGain: false });
      this.resetDeck(this.deckB, { clearSrc: true, zeroGain: false });

      if (this.bufferSourceNode) {
        this.bufferSourceNode.onended = null;
        try {
          this.bufferSourceNode.stop();
          this.bufferSourceNode.disconnect();
        } catch {}
        this.bufferSourceNode = null;
      }
    } finally {
      this._isTearingDown = false;
    }

    this._pauseTime = 0;
    this._bufferOffset = 0;
    this._lastKnownElementTime = 0;
    this._lastProgressAnchor = 0;
    this._crossfadeTriggered = false;
    this._preloadTriggered = false;
    this._isCrossfading = false;
    this._isPlaying = false;
    this._isLoadingPlayRequest = false;
    this.syncPlaybackTicker();
    this.rampAntiClickGain(1, 0);
    this._onTelemetryChange?.();
  }

  seek(time: number, buffer?: AudioBuffer, isRemoteSync = false) {
    this.cancelActiveTransition(true);
    this.cancelAutoDjTempoRamp(true);
    this.clearStallTimer();
    this._stallRecoverAttempts = 0;
    this._lastProgressAnchor = time;
    this._lastKnownElementTime = time;
    if (this._bpmDetectionEnabled) {
      this._bpmTracker.reset();
    }

    if (this._seekFadeTimer) {
      clearTimeout(this._seekFadeTimer);
      this._seekFadeTimer = null;
    }

    const applySeek = () => {
      if (this._isUsingElement) {
        const activeDeck = this.activeDeckId === 'deckA' ? this.deckA : this.deckB;
        if (activeDeck?.audio) {
          activeDeck.audio.currentTime = time;
        }
      } else if (this.bufferSourceNode && (buffer || this._currentBuffer)) {
        this.playBuffer(buffer || this._currentBuffer!, time);
        return;
      } else {
        this._pauseTime = time;
        this._bufferOffset = time;
      }
      if (this._isPlaying) {
        this.rampAntiClickGain(1, 0.025, 0);
      } else {
        this.rampAntiClickGain(1, 0);
      }
    };

    if (this._isPlaying && this.antiClickGain && this.ctx) {
      this.rampAntiClickGain(0, 0.025);
      this._seekFadeTimer = setTimeout(() => {
        this._seekFadeTimer = null;
        applySeek();
      }, 25);
    } else {
      applySeek();
    }

    this._seekListeners.forEach((cb) => {
      try {
        cb(time);
      } catch {}
    });

    if (!isRemoteSync) {
      this._onUserSeek?.(time);
    }
  }

  // Volume & Master Controls (25ms linear micro-ramp eliminates headphone clicks; direct on iOS)
  setVolume(vol: number) {
    this._volume = Math.max(0, Math.min(1, vol));
    if (this._directElementMode || !this.gainNode || !this.ctx) {
      this.applyDirectElementVolume();
      return;
    }
    const target = this._isMuted ? 0 : this._volume;
    const now = this.ctx.currentTime;
    this.gainNode.gain.cancelScheduledValues(now);
    this.gainNode.gain.setValueAtTime(this.gainNode.gain.value, now);
    this.gainNode.gain.linearRampToValueAtTime(target, now + 0.025);
  }

  toggleMute(): boolean {
    this._isMuted = !this._isMuted;
    if (this._directElementMode || !this.gainNode || !this.ctx) {
      this.applyDirectElementVolume();
      return this._isMuted;
    }
    const target = this._isMuted ? 0 : this._volume;
    const now = this.ctx.currentTime;
    this.gainNode.gain.cancelScheduledValues(now);
    this.gainNode.gain.setValueAtTime(this.gainNode.gain.value, now);
    this.gainNode.gain.linearRampToValueAtTime(target, now + 0.025);
    return this._isMuted;
  }

  // Playback Rate / Speed
  setPlaybackRate(rate: number) {
    this.cancelAutoDjTempoRamp(false);
    this._playbackRate = Math.max(0.25, Math.min(4, rate));

    if (this.deckA?.audio) this.deckA.audio.playbackRate = this._playbackRate;
    if (this.deckB?.audio) this.deckB.audio.playbackRate = this._playbackRate;

    if (!this._isUsingElement && this.bufferSourceNode && this.ctx && this._isPlaying) {
      this._bufferOffset = this._bufferOffset + (this.ctx.currentTime - this._anchorCtxTime) * this.bufferSourceNode.playbackRate.value;
      this._anchorCtxTime = this.ctx.currentTime;
      this.bufferSourceNode.playbackRate.setValueAtTime(this._playbackRate, this.ctx.currentTime);
    }
    this._onTelemetryChange?.();
  }

  getPlaybackRate(): number {
    return this._playbackRate;
  }

  setPreservesPitch(enabled: boolean) {
    this._preservesPitch = enabled;
    for (const deck of [this.deckA, this.deckB]) {
      if (deck?.audio) {
        deck.audio.preservesPitch = enabled;
        (deck.audio as any).webkitPreservesPitch = enabled;
        (deck.audio as any).mozPreservesPitch = enabled;
      }
    }
  }

  get preservesPitch(): boolean {
    return this._preservesPitch;
  }

  setAutoGain(enabled: boolean) {
    this._autoGain = enabled;
    this.applyDynamicsCurve();
    this._onTelemetryChange?.();
  }

  get autoGain(): boolean {
    return this._autoGain;
  }

  // Click-free Mid/Side Karaoke Vocal Cut toggle (preserves <150Hz mono bass, cancels center vocals)
  setVocalCut(enabled: boolean) {
    const next = Boolean(enabled);
    this._vocalCut = next;
    if (this.ctx && this.vocalBypassGain && this.vocalWetGain) {
      if (next) {
        this.connectVocalCutBranch();
      }
      const now = this.ctx.currentTime;
      const rampSec = 0.03;
      this.vocalBypassGain.gain.cancelScheduledValues(now);
      this.vocalBypassGain.gain.setValueAtTime(this.vocalBypassGain.gain.value, now);
      this.vocalBypassGain.gain.linearRampToValueAtTime(next ? 0 : 1, now + rampSec);

      this.vocalWetGain.gain.cancelScheduledValues(now);
      this.vocalWetGain.gain.setValueAtTime(this.vocalWetGain.gain.value, now);
      this.vocalWetGain.gain.linearRampToValueAtTime(next ? 1 : 0, now + rampSec);

      if (!next && this._vocalCutConnected) {
        if (this._vocalDisconnectTimer) clearTimeout(this._vocalDisconnectTimer);
        this._vocalDisconnectTimer = setTimeout(() => {
          this._vocalDisconnectTimer = null;
          if (!this._vocalCut) {
            this.disconnectVocalCutBranch();
          }
        }, 60);
      }
    }
    this._onTelemetryChange?.();
  }

  get vocalCut(): boolean {
    return this._vocalCut;
  }

  /**
   * Smoothly ramp master output gain (used for Sleep Timer fade-out & clean restore).
   */
  rampMasterGain(targetGain: number, durationSec = 0.25) {
    const clamped = Math.max(0, Math.min(1, targetGain));
    if (this._directElementMode || !this.masterGain || !this.ctx) {
      if (this.deckA?.audio) {
        this.deckA.audio.volume = this._isMuted ? 0 : this._volume * clamped;
      }
      return;
    }
    const now = this.ctx.currentTime;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
    if (durationSec <= 0) {
      this.masterGain.gain.setValueAtTime(clamped, now);
    } else {
      this.masterGain.gain.linearRampToValueAtTime(clamped, now + durationSec);
    }
  }

  // EQ Controls
  setEQBand(index: number, gain: number) {
    if (index < 0 || index >= this._eqGains.length) return;
    this._eqGains[index] = gain;
    if (index < this.eqFilters.length && this.ctx) {
      this.eqFilters[index].gain.setValueAtTime(gain, this.ctx.currentTime);
    }
    this._onTelemetryChange?.();
  }

  setEQPreset(presetName: string): number[] | null {
    const gains = EQ_PRESETS[presetName];
    if (!gains) return null;
    this._eqGains = [...gains];
    if (this.ctx) {
      gains.forEach((gain, i) => {
        if (this.eqFilters[i]) {
          this.eqFilters[i].gain.setValueAtTime(gain, this.ctx!.currentTime);
        }
      });
    }
    this._onTelemetryChange?.();
    return gains;
  }

  // Reverb Controls
  setReverbWet(wet: number) {
    this._reverbWet = Math.max(0, Math.min(1, wet));
    if (this.convolverGain && this.dryGain && this.ctx) {
      if (this._reverbWet > 0) {
        this.connectReverbBranch();
      }
      this.convolverGain.gain.setValueAtTime(this._reverbWet, this.ctx.currentTime);
      this.dryGain.gain.setValueAtTime(1 - this._reverbWet * 0.5, this.ctx.currentTime);
      if (this._reverbWet === 0 && this._reverbConnected) {
        if (this._reverbDisconnectTimer) clearTimeout(this._reverbDisconnectTimer);
        this._reverbDisconnectTimer = setTimeout(() => {
          this._reverbDisconnectTimer = null;
          if (this._reverbWet === 0) {
            this.disconnectReverbBranch();
          }
        }, 40);
      }
    }
    this._onTelemetryChange?.();
  }

  // 8D Spatial Audio (Web Audio OscillatorNode LFO -> StereoPannerNode; 0% JS CPU & works in background)
  toggle8D(enabled?: boolean): boolean {
    this._is8D = enabled !== undefined ? enabled : !this._is8D;
    this.sync8DLoop();
    this._onTelemetryChange?.();
    return this._is8D;
  }

  // Master DSP Presets
  applyDSPPreset(preset: DSPPreset) {
    switch (preset) {
      case 'original':
        this._bassLimiter = false;
        this.applyDynamicsCurve();
        this.setPlaybackRate(1);
        this.setPreservesPitch(true);
        this.setReverbWet(0);
        this.toggle8D(false);
        this.setEQPreset('flat');
        break;
      case 'slowed-reverb':
        this._bassLimiter = false;
        this.applyDynamicsCurve();
        this.setPlaybackRate(0.84);
        this.setPreservesPitch(false);
        this.setReverbWet(0.38);
        this.toggle8D(false);
        this.setEQPreset('dark');
        break;
      case 'sped-up':
        this._bassLimiter = false;
        this.applyDynamicsCurve();
        this.setPlaybackRate(1.22);
        this.setPreservesPitch(false);
        this.setReverbWet(0);
        this.toggle8D(false);
        this.setEQPreset('flat');
        break;
      case 'bass-boosted':
        this._bassLimiter = true;
        this.applyDynamicsCurve();
        this.setPlaybackRate(1);
        this.setPreservesPitch(true);
        this.setReverbWet(0.08);
        this.toggle8D(false);
        this.setEQPreset('sub-bass');
        break;
      case '8d-spatial':
        this._bassLimiter = false;
        this.applyDynamicsCurve();
        this.setPlaybackRate(1);
        this.setPreservesPitch(true);
        this.setReverbWet(0.3);
        this.toggle8D(true);
        this.setEQPreset('flat');
        break;
      case 'custom':
        this._bassLimiter = false;
        this.applyDynamicsCurve();
        this._onTelemetryChange?.();
        break;
    }
  }

  // Smooth zero-allocation visual pulse when iOS Direct Playback bypasses AnalyserNode
  private fillDirectPlaybackVisualData(nowMs: number, mode: 'freq' | 'time') {
    const t = nowMs * 0.001 * Math.max(0.5, this._playbackRate);
    if (mode === 'freq') {
      const out = this._directFreqData;
      if (!this._isPlaying) {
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
    const out = this._directTimeData;
    if (!this._isPlaying) {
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

  // FFT & Visualizer Data Extraction (per-frame cached with 5ms TTL to avoid frame beating on 60/90/120Hz displays, 0 allocations)
  getFrequencyData(): Uint8Array {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this.analyser && (!this._directElementMode || !this._isUsingElement)) {
      if (this._lastFreqDataAt < 0 || now - this._lastFreqDataAt >= 5) {
        this.analyser.getByteFrequencyData(this.frequencyData as any);
        this._lastFreqDataAt = now;
      }
      return this.frequencyData;
    }
    if (this._directElementMode) {
      if (this._lastFreqDataAt < 0 || now - this._lastFreqDataAt >= 5) {
        this.fillDirectPlaybackVisualData(now, 'freq');
        this._lastFreqDataAt = now;
      }
      return this._directFreqData;
    }
    return this.frequencyData;
  }

  getTimeDomainData(): Uint8Array {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this.analyser && (!this._directElementMode || !this._isUsingElement)) {
      if (this._lastTimeDomainAt < 0 || now - this._lastTimeDomainAt >= 5) {
        this.analyser.getByteTimeDomainData(this.timeDomainData as any);
        this._lastTimeDomainAt = now;
      }
      return this.timeDomainData;
    }
    if (this._directElementMode) {
      if (this._lastTimeDomainAt < 0 || now - this._lastTimeDomainAt >= 5) {
        this.fillDirectPlaybackVisualData(now, 'time');
        this._lastTimeDomainAt = now;
      }
      return this._directTimeData;
    }
    return this.timeDomainData;
  }

  getWaveformData(): Float32Array {
    if (this.analyser) {
      if (this.waveformData.length !== this.analyser.fftSize) {
        this.waveformData = new Float32Array(this.analyser.fftSize);
      }
      this.analyser.getFloatTimeDomainData(this.waveformData as any);
    }
    return this.waveformData;
  }

  getFrequencyBands(): { bass: number; mid: number; high: number } {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this._lastBandsAt >= 0 && now - this._lastBandsAt < 5) {
      return this._cachedBands;
    }
    this._lastBandsAt = now;

    const data = this.getFrequencyData();
    if (!data || data.length === 0) {
      this._cachedBands.bass = 0;
      this._cachedBands.mid = 0;
      this._cachedBands.high = 0;
      return this._cachedBands;
    }

    const len = data.length;
    // Bass: 0 to ~12% (20Hz - ~250Hz)
    let bassSum = 0;
    const bassEnd = Math.max(1, Math.floor(len * 0.12));
    for (let i = 0; i < bassEnd; i++) bassSum += data[i];
    const bass = bassSum / (bassEnd * 255);

    // Mid: ~12% to ~50% (250Hz - ~4kHz)
    let midSum = 0;
    const midEnd = Math.max(bassEnd + 1, Math.floor(len * 0.5));
    for (let i = bassEnd; i < midEnd; i++) midSum += data[i];
    const mid = midSum / ((midEnd - bassEnd) * 255);

    // High: ~50% to end (4kHz - ~20kHz)
    let highSum = 0;
    for (let i = midEnd; i < len; i++) highSum += data[i];
    const high = highSum / ((len - midEnd) * 255);

    this._cachedBands.bass = bass;
    this._cachedBands.mid = mid;
    this._cachedBands.high = high;
    return this._cachedBands;
  }

  getCurrentTime(): number {
    return this.currentTime;
  }

  /**
   * Returns estimated Web Audio hardware output pipeline latency in seconds
   * (baseLatency + outputLatency, clamped to [0, 0.35s]). Returns 0 on iOS direct mode.
   */
  getOutputLatencySec(): number {
    if (!this.ctx || !this._isPlaying) return 0;
    const base =
      typeof this.ctx.baseLatency === 'number' && Number.isFinite(this.ctx.baseLatency)
        ? this.ctx.baseLatency
        : 0;
    const out =
      typeof (this.ctx as AudioContext & { outputLatency?: number }).outputLatency === 'number' &&
      Number.isFinite((this.ctx as AudioContext & { outputLatency?: number }).outputLatency)
        ? (this.ctx as AudioContext & { outputLatency?: number }).outputLatency!
        : 0;
    const total = base + out;
    return Number.isFinite(total) && total > 0 ? Math.min(0.35, total) : 0;
  }

  /**
   * High-precision 60-144Hz interpolated playback clock for lyrics & karaoke sync.
   * Eliminates Chromium/WebKit HTMLAudioElement.currentTime 50-150ms quantization jumps
   * while immediately snapping on seeks, deck switches, pauses, or buffer stalls.
   */
  getPreciseCurrentTime(): number {
    if (!this._isUsingElement) {
      return this.currentTime;
    }
    const activeDeck = this.activeDeckId === 'deckA' ? this.deckA : this.deckB;
    const audio = activeDeck?.audio;
    if (!audio) return 0;

    const raw = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

    if (!this._isPlaying || audio.paused || audio.readyState < 3) {
      this._clockAnchorAudioTime = raw;
      this._clockAnchorPerfMs = nowMs;
      this._clockAnchorDeckId = this.activeDeckId;
      return raw;
    }

    const rate = Math.max(0.25, Math.min(4, this._playbackRate || 1));

    if (
      this._clockAnchorDeckId !== this.activeDeckId ||
      this._clockAnchorPerfMs <= 0 ||
      raw !== this._clockAnchorAudioTime
    ) {
      this._clockAnchorAudioTime = raw;
      this._clockAnchorPerfMs = nowMs;
      this._clockAnchorDeckId = this.activeDeckId;
      return raw;
    }

    const elapsedSec = Math.max(0, (nowMs - this._clockAnchorPerfMs) / 1000) * rate;
    // Cap inter-tick interpolation at 260ms so audio stalls never run lyrics forward
    const interp = this._clockAnchorAudioTime + Math.min(0.26, elapsedSec);
    const maxDur = this.duration;
    return maxDur > 0 ? Math.min(maxDur, interp) : interp;
  }

  // Getters
  get isPlaying() {
    return this._isPlaying;
  }

  get currentTime() {
    if (this._isUsingElement) {
      const activeDeck = this.activeDeckId === 'deckA' ? this.deckA : this.deckB;
      return activeDeck?.audio ? activeDeck.audio.currentTime : 0;
    }
    if (!this.ctx || !this._isPlaying) return this._pauseTime;
    return this._bufferOffset + (this.ctx.currentTime - this._anchorCtxTime) * this._playbackRate;
  }

  get duration() {
    if (this._isUsingElement) {
      const activeDeck = this.activeDeckId === 'deckA' ? this.deckA : this.deckB;
      return activeDeck?.audio
        ? this.resolveEffectiveElementDuration(activeDeck.audio.duration || 0)
        : 0;
    }
    return this._currentBuffer ? this._currentBuffer.duration : 0;
  }

  get volume() {
    return this._volume;
  }

  get isMuted() {
    return this._isMuted;
  }

  get playbackRate() {
    return this._playbackRate;
  }

  get is8D() {
    return this._is8D;
  }

  get reverbWet() {
    return this._reverbWet;
  }

  getStreamTelemetry(): StreamTelemetrySnapshot {
    const sampleRate = this.ctx?.sampleRate || 48000;
    const activeSrc = this.activeAudioElement?.currentSrc || this.activeAudioElement?.src || null;
    const hasEq =
      this.eqFilters.length > 0
        ? this.eqFilters.some((f) => Math.abs(f.gain.value) > 0.05)
        : this._eqGains.some((g) => Math.abs(g) > 0.05);
    const dspActive = Boolean(
      hasEq ||
        this._reverbWet > 0.01 ||
        this._is8D ||
        this._vocalCut ||
        this._autoGain ||
        this._bassLimiter ||
        Math.abs(this._playbackRate - 1) > 0.005
    );
    const standbyReady = this.isStandbyReady();

    let sourceType: StreamSourceType = this._activeSourceType;
    if (!this._isUsingElement && this._currentBuffer) {
      sourceType = 'LOCAL FILE';
    } else if (activeSrc?.startsWith('blob:')) {
      sourceType = 'OFFLINE VAULT';
    }

    return {
      sampleRate,
      sampleRateHz: sampleRate,
      sourceType,
      dspActive,
      standbyReady,
      isUsingElement: this._isUsingElement,
      activeSrc,
    };
  }

  // Event Listeners
  setOnBufferingChange(cb: (buffering: boolean) => void) {
    this._onBufferingChange = cb;
  }

  setOnTelemetryChange(cb: () => void) {
    this._onTelemetryChange = cb;
  }

  setOnTimeUpdate(cb: (time: number, duration: number) => void) {
    this._onTimeUpdate = cb;
  }

  setOnDurationChange(cb: (duration: number) => void) {
    this._onDurationChange = cb;
  }

  setOnBpmDetected(cb: (bpm: number) => void) {
    this._onBpmDetected = cb;
  }

  setBpmDetectionActive(enabled: boolean, reset = true) {
    this._bpmDetectionEnabled = enabled;
    if (reset || !enabled) {
      this._bpmTracker.reset();
    }
    this.syncPlaybackTicker();
  }

  setOnEnded(cb: () => void) {
    this._onEnded = cb;
  }

  onEnded(cb: () => void) {
    this.setOnEnded(cb);
  }

  setOnError(cb: (message: string) => void) {
    this._onError = cb;
  }

  setOnAutoplayBlocked(cb: () => void) {
    this._onAutoplayBlocked = cb;
  }

  setOnUserSeek(cb: (time: number) => void) {
    this._onUserSeek = cb;
  }

  private emitMediaStateSync(
    reason: 'play' | 'pause' | 'seeked' | 'ratechange' | 'durationchange'
  ) {
    this._mediaStateListeners.forEach((cb) => {
      try {
        cb(reason);
      } catch {}
    });
  }

  addSeekListener(cb: (time: number) => void): () => void {
    this._seekListeners.add(cb);
    return () => {
      this._seekListeners.delete(cb);
    };
  }

  addMediaStateListener(
    cb: (reason: 'play' | 'pause' | 'seeked' | 'ratechange' | 'durationchange') => void
  ): () => void {
    this._mediaStateListeners.add(cb);
    return () => {
      this._mediaStateListeners.delete(cb);
    };
  }

  // Audio File Decoder (Blob to AudioBuffer)
  async decodeFile(fileOrBlob: Blob): Promise<AudioBuffer> {
    if (!this.isInitialized) await this.init();
    const ctx = this.ensureAudioContextForBuffer();
    const arrayBuffer = await fileOrBlob.arrayBuffer();
    return await ctx.decodeAudioData(arrayBuffer);
  }

  async decodeAudioData(arrayBuffer: ArrayBuffer): Promise<AudioBuffer> {
    if (!this.isInitialized) await this.init();
    const ctx = this.ensureAudioContextForBuffer();
    return await ctx.decodeAudioData(arrayBuffer);
  }

  private connectOfflineSourceWithVocalCut(
    offlineCtx: OfflineAudioContext,
    source: AudioBufferSourceNode,
    targetNode: AudioNode
  ) {
    if (!this._vocalCut) {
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

  // Master Offline WAV Render (Applies DSP chain in OfflineAudioContext)
  async renderProcessedWAV(
    sourceBuffer: AudioBuffer,
    onProgress?: (progress: number) => void
  ): Promise<Blob> {
    const rate = this._playbackRate;
    const targetLength = Math.ceil(sourceBuffer.length / rate);
    const offlineCtx = new OfflineAudioContext(2, targetLength, sourceBuffer.sampleRate);

    const source = offlineCtx.createBufferSource();
    source.buffer = sourceBuffer;
    source.playbackRate.value = rate;

    // EQ chain
    const filters = DEFAULT_EQ_BANDS.map((band, i) => {
      const f = offlineCtx.createBiquadFilter();
      f.type = band.type;
      f.frequency.value = band.frequency;
      f.gain.value = this.eqFilters[i]?.gain.value ?? this._eqGains[i] ?? 0;
      f.Q.value = band.Q;
      return f;
    });

    for (let i = 0; i < filters.length - 1; i++) {
      filters[i].connect(filters[i + 1]);
    }

    const lastFilter = filters[filters.length - 1];

    // Reverb split
    const dry = offlineCtx.createGain();
    dry.gain.value = 1 - this._reverbWet * 0.5;

    const wet = offlineCtx.createGain();
    wet.gain.value = this._reverbWet;

    const convolver = offlineCtx.createConvolver();
    if (this._reverbWet > 0 && this.convolverNode && !this.convolverNode.buffer) {
      this.generateImpulseResponse();
    }
    if (this.convolverNode?.buffer) {
      convolver.buffer = this.convolverNode.buffer;
    }

    lastFilter.connect(dry);
    lastFilter.connect(convolver);
    convolver.connect(wet);

    const master = offlineCtx.createGain();
    master.gain.value = 1;

    dry.connect(master);
    wet.connect(master);
    master.connect(offlineCtx.destination);

    this.connectOfflineSourceWithVocalCut(offlineCtx, source, filters[0]);
    source.start(0);

    onProgress?.(0.3);
    const renderedBuffer = await offlineCtx.startRendering();
    onProgress?.(0.8);

    const wavBlob = audioBufferToWavBlob(renderedBuffer);
    onProgress?.(1.0);
    return wavBlob;
  }

  // Render an A-B clip [startSec..endSec] (max MAX_WAV_CLIP_SECONDS = 90s) with the FULL active DSP chain to 16-bit WAV
  async renderProcessedClipWAV(
    sourceBuffer: AudioBuffer,
    startSec: number,
    endSec: number,
    onProgress?: (progress: number) => void
  ): Promise<Blob> {
    const rate = Math.max(0.25, Math.min(4, this._playbackRate || 1));
    const safeStart = Math.max(0, Math.min(Math.max(0, sourceBuffer.duration - 0.5), startSec));
    const safeEnd = Math.max(
      safeStart + 0.5,
      Math.min(sourceBuffer.duration, safeStart + MAX_WAV_CLIP_SECONDS, endSec)
    );
    const clipDurationSec = safeEnd - safeStart;
    // Extra 1.5s tail when reverb is wet so decay doesn't hard-clip
    const tailSec = this._reverbWet > 0.02 ? 1.5 : 0.1;
    const outputSeconds = clipDurationSec / rate + tailSec;
    const targetLength = Math.max(1, Math.ceil(outputSeconds * sourceBuffer.sampleRate));

    const offlineCtx = new OfflineAudioContext(2, targetLength, sourceBuffer.sampleRate);
    const source = offlineCtx.createBufferSource();
    source.buffer = sourceBuffer;
    source.playbackRate.value = rate;

    // 10-band EQ chain
    const filters = DEFAULT_EQ_BANDS.map((band, i) => {
      const f = offlineCtx.createBiquadFilter();
      f.type = band.type;
      f.frequency.value = band.frequency;
      f.gain.value = this.eqFilters[i]?.gain.value ?? this._eqGains[i] ?? 0;
      f.Q.value = band.Q;
      return f;
    });
    for (let i = 0; i < filters.length - 1; i++) {
      filters[i].connect(filters[i + 1]);
    }
    const lastFilter = filters[filters.length - 1];

    // Stereo Reverb split
    const dry = offlineCtx.createGain();
    dry.gain.value = 1 - this._reverbWet * 0.5;

    const wet = offlineCtx.createGain();
    wet.gain.value = this._reverbWet;

    const convolver = offlineCtx.createConvolver();
    if (this._reverbWet > 0 && this.convolverNode && !this.convolverNode.buffer) {
      this.generateImpulseResponse();
    }
    if (this.convolverNode?.buffer) {
      convolver.buffer = this.convolverNode.buffer;
    }

    lastFilter.connect(dry);
    lastFilter.connect(convolver);
    convolver.connect(wet);

    // Dynamics / Auto-Gain / Sub-Bass Limiter
    const mixBus = offlineCtx.createGain();
    mixBus.gain.value = 1;
    dry.connect(mixBus);
    wet.connect(mixBus);

    if (this._autoGain || this._bassLimiter) {
      const comp = offlineCtx.createDynamicsCompressor();
      const makeup = offlineCtx.createGain();
      if (this._autoGain) {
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

    this.connectOfflineSourceWithVocalCut(offlineCtx, source, filters[0]);
    source.start(0, safeStart, clipDurationSec);

    onProgress?.(0.35);
    const renderedBuffer = await offlineCtx.startRendering();
    onProgress?.(0.85);

    const wavBlob = audioBufferToWavBlob(renderedBuffer);
    onProgress?.(1.0);
    return wavBlob;
  }
}

// Convert AudioBuffer to 16-bit PCM WAV Blob
function audioBufferToWavBlob(buffer: AudioBuffer): Blob {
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

  // Interleave channels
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

// Singleton Instance
export const audioEngine = new AudioEngine();
export default audioEngine;
