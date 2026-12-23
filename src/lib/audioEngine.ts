// ECHOLITH - Web Audio Engine Orchestrator & Public Facade
// Delegates DSP graph, equal-power crossfade, stall recovery, and dual-deck management to src/lib/audio/*.
'use client';

import { LiveBpmTracker } from './bpmDetector';
import { isIOS } from './platform';
import { getErrorName } from './typeGuards';
import {
  DEFAULT_EQ_BANDS,
  MAX_WAV_CLIP_SECONDS,
  type AudioEngineState,
  type BpmTransitionMeta,
  type DeckId,
  type DeckInstance,
  type DspParamState,
  type DSPPreset,
  type EQBand,
  type MediaStateSyncReason,
  type StreamSourceType,
  type StreamTelemetrySnapshot,
  type TransitionMode,
  type VisualizerMode,
} from './audio/types';
import {
  applyDynamicsCurve,
  applyEqBandOnGraph,
  applyEqPresetOnGraph,
  applyReverbWetTransition,
  applyVocalCutTransition,
  computeFrequencyBandsFromData,
  createEmptyDspNodes,
  ensureAudioContextForBuffer,
  fillDirectPlaybackVisualData,
  hasWebAudioContextSupport,
  initFullDspGraph,
  rampAntiClickGain,
  rampMasterGainNode,
  rampVolumeGain,
  renderProcessedClipWavWithChain,
  renderProcessedWavWithChain,
  sync8DLoop,
} from './audio/dspChain';
import {
  applyEqualPowerCrossfade,
  cancelActiveTransitionOnHost,
  cancelAutoDjTempoRampOnHost,
  clampCrossfadeDuration,
  computeOptimalBpmRatio,
  evaluateDeckTransitionSchedule,
  startAutoDjTempoRampOnHost,
  type AutoDjRampHost,
  type CancelTransitionHost,
} from './audio/crossfade';
import {
  armStallGuardOnHost,
  attemptDeckRecoveryOnHost,
  buildCacheBustedUrl,
  classifyMediaError,
  formatCaughtPlaybackError,
  handleActiveDeckMediaFailureOnHost,
  isSafariDoubledDuration,
  maybeCompleteIosSilentTail,
  resolveEffectiveElementDuration,
  type StallRecoveryHost,
} from './audio/stallRecovery';
import {
  applyDirectElementVolume,
  assignDeckSource,
  cancelDeckAsyncWork,
  createDeckInstance,
  emitDeckSwitchedEvent,
  hasStandbyDeckForUrl,
  isSameStreamUrl,
  isStandbyDeckReady,
  preloadStandbyDeck,
  resetDeck,
  syncDeckPlaybackProps,
  type DeckCreationHost,
  type DeckMutationHost,
  type DeckPlaybackProps,
} from './audio/deckManager';

export {
  MAX_WAV_CLIP_SECONDS,
  type AudioEngineState,
  type DSPPreset,
  type EQBand,
  type StreamSourceType,
  type StreamTelemetrySnapshot,
  type VisualizerMode,
};

class AudioEngine {
  private _nodes = createEmptyDspNodes();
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
  private activeDeckId: DeckId = 'deckA';

  // Buffer Sources (local / demo / offline)
  private bufferSourceNode: AudioBufferSourceNode | null = null;
  private _currentBuffer: AudioBuffer | null = null;
  private _isUsingElement = false;

  // Per-Frame FFT Cache (0 allocations per frame)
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
  private _isPlaying = false;
  private _isLoadingPlayRequest = false;
  private _iosAudioUnlocked = false;
  private _webAudioDecksUnlocked = false;
  private _primingDecks = new WeakSet<DeckInstance>();
  private _playRequestId = 0;
  private _bufferOffset = 0;
  private _anchorCtxTime = 0;
  private _pauseTime = 0;
  private _clockAnchorAudioTime = 0;
  private _clockAnchorPerfMs = 0;
  private _clockAnchorDeckId: DeckId | null = null;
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
  private _crossfadeTimer: ReturnType<typeof setTimeout> | null = null;

  // Auto-DJ BPM Beatmatch State
  private _autoDjEnabled = false;
  private _autoDjRampTimer: ReturnType<typeof setInterval> | null = null;
  private _autoDjActiveDeckId: DeckId | null = null;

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
  private _mediaStateListeners = new Set<(reason: MediaStateSyncReason) => void>();
  private _bpmTracker = new LiveBpmTracker();
  private _bpmDetectionEnabled = false;

  get isInitialized() {
    return this._initialized || this._nodes.ctx !== null;
  }

  get isDirectElementMode() {
    return this._directElementMode;
  }

  get activeAudioElement(): HTMLAudioElement | null {
    if (!this._isUsingElement) return null;
    if (this._directElementMode) return this.deckA?.audio || null;
    return this.activeDeckId === 'deckA' ? this.deckA?.audio || null : this.deckB?.audio || null;
  }

  private getDspParams(): DspParamState {
    return {
      volume: this._volume,
      isMuted: this._isMuted,
      playbackRate: this._playbackRate,
      autoGain: this._autoGain,
      bassLimiter: this._bassLimiter,
      eqGains: this._eqGains,
      reverbWet: this._reverbWet,
      is8D: this._is8D,
      vocalCut: this._vocalCut,
    };
  }

  private getDeckPlaybackProps(): DeckPlaybackProps {
    return {
      playbackRate: this._playbackRate,
      preservesPitch: this._preservesPitch,
      directElementMode: this._directElementMode,
      hasGainNode: Boolean(this._nodes.gainNode),
      volume: this._volume,
      isMuted: this._isMuted,
    };
  }

  private getDeckMutationHost(): DeckMutationHost {
    return {
      directElementMode: this._directElementMode,
      ctx: this._nodes.ctx,
      getPlaybackProps: () => this.getDeckPlaybackProps(),
      setSyntheticEndedDeckGen: (gen) => {
        this._syntheticEndedDeckGen = gen;
      },
      setTearingDown: (val) => {
        this._isTearingDown = val;
      },
    };
  }

  private getStallRecoveryHost(): StallRecoveryHost {
    return {
      getCtx: () => this._nodes.ctx,
      isDirectElementMode: () => this._directElementMode,
      isUsingElement: () => this._isUsingElement,
      getActiveDeckId: () => this.activeDeckId,
      isPlaying: () => this._isPlaying,
      setPlaying: (val) => {
        this._isPlaying = val;
      },
      isLoadingPlayRequest: () => this._isLoadingPlayRequest,
      setLoadingPlayRequest: (val) => {
        this._isLoadingPlayRequest = val;
      },
      isRecoveringStall: () => this._isRecoveringStall,
      setRecoveringStall: (val) => {
        this._isRecoveringStall = val;
      },
      setTearingDown: (val) => {
        this._isTearingDown = val;
      },
      getStallRecoverAttempts: () => this._stallRecoverAttempts,
      setStallRecoverAttempts: (val) => {
        this._stallRecoverAttempts = val;
      },
      getPlayRequestId: () => this._playRequestId,
      getBaseStreamUrl: () => this._baseStreamUrl,
      setBaseStreamUrl: (url) => {
        this._baseStreamUrl = url;
      },
      getLastPausedAt: () => this._lastPausedAt,
      getLastKnownElementTime: () => this._lastKnownElementTime,
      setLastKnownElementTime: (t) => {
        this._lastKnownElementTime = t;
      },
      setLastProgressAnchor: (t) => {
        this._lastProgressAnchor = t;
      },
      getStatusRetryReqId: () => this._statusRetryReqId,
      setStatusRetryReqId: (id) => {
        this._statusRetryReqId = id;
      },
      getLastProbedStatusForReq: () => this._lastProbedStatusForReq,
      setLastProbedStatusForReq: (val) => {
        this._lastProbedStatusForReq = val;
      },
      getExpectedDurationSec: () => this._expectedDurationSec,
      getSyntheticEndedDeckGen: () => this._syntheticEndedDeckGen,
      setSyntheticEndedDeckGen: (gen) => {
        this._syntheticEndedDeckGen = gen;
      },
      isCrossfadingOrTriggered: () => this._crossfadeTriggered || this._isCrossfading,
      clearDeckStallTimer: (deck) => this.clearDeckStallTimer(deck),
      assignDeckSource: (deck, url, opts) =>
        assignDeckSource(this.getDeckMutationHost(), deck, url, opts),
      clearDeckElementSource: (deck) =>
        resetDeck(this.getDeckMutationHost(), deck, { clearSrc: true, zeroGain: false }),
      cancelActiveTransition: (clearStandby) => this.cancelActiveTransition(clearStandby),
      syncPlaybackTicker: () => this.syncPlaybackTicker(),
      rampAntiClickGain: (target, dur, fromVal) =>
        rampAntiClickGain(this._nodes, target, dur, fromVal),
      emitDeckDurationIfKnown: (audio) => this.emitDeckDurationIfKnown(audio),
      onBufferingChange: (buffering) => this._onBufferingChange?.(buffering),
      onTelemetryChange: () => this._onTelemetryChange?.(),
      onError: (msg) => this._onError?.(msg),
      onEnded: () => this._onEnded?.(),
      onAutoplayBlocked: () => this._onAutoplayBlocked?.(),
    };
  }

  private getAutoDjHost(): AutoDjRampHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const engine = this;
    return {
      get autoDjEnabled() {
        return engine._autoDjEnabled;
      },
      get autoDjRampTimer() {
        return engine._autoDjRampTimer;
      },
      set autoDjRampTimer(val) {
        engine._autoDjRampTimer = val;
      },
      get autoDjActiveDeckId() {
        return engine._autoDjActiveDeckId;
      },
      set autoDjActiveDeckId(val) {
        engine._autoDjActiveDeckId = val;
      },
      getActiveDeckId: () => this.activeDeckId,
      getPlaybackRate: () => this._playbackRate,
      syncAllDeckPlaybackProps: () => {
        const props = this.getDeckPlaybackProps();
        if (this.deckA?.audio) syncDeckPlaybackProps(this.deckA.audio, props);
        if (this.deckB?.audio) syncDeckPlaybackProps(this.deckB.audio, props);
      },
    };
  }

  private initDirectElementSync() {
    if (this._initialized || this._nodes.ctx) return;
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
            maybeCompleteIosSilentTail(
              this.getStallRecoveryHost(),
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
   * Race-free user-gesture unlock on a single idle deck element.
   * Uses a per-deck loadGen fence and _primingDecks guard so concurrent assignDeckSource()
   * (for example fast IndexedDB blob: loads) can never be paused or left with isResetting=true
   * when the silent unlock promise settles later.
   */
  private primeDeckElement(deck: DeckInstance | null, onUnlocked: () => void): void {
    if (
      !deck ||
      this._primingDecks.has(deck) ||
      deck.streamUrl ||
      deck.expectedSrc ||
      !deck.audio.paused
    ) {
      return;
    }
    const SILENT_WAV =
      'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQIAAAAAAA==';
    const primeGen = ++deck.loadGen;
    this._primingDecks.add(deck);
    deck.isResetting = true;
    deck.expectedSrc = null;

    const finalizePrime = (succeeded: boolean) => {
      this._primingDecks.delete(deck);
      if (succeeded) {
        onUnlocked();
      }
      if (
        deck.loadGen !== primeGen ||
        deck.expectedSrc !== null ||
        deck.streamUrl !== null ||
        deck.audio.src !== SILENT_WAV
      ) {
        return;
      }
      try {
        deck.audio.pause();
      } catch {}
      deck.isResetting = false;
    };

    try {
      deck.audio.src = SILENT_WAV;
      const playPromise = deck.audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise.then(
          () => finalizePrime(true),
          () => finalizePrime(false)
        );
      } else {
        finalizePrime(true);
      }
    } catch {
      finalizePrime(false);
    }
  }

  /**
   * Synchronously captures iOS Safari's user-tap gesture unlock on the single deckA `<audio>`
   * element before any async work can expire the gesture window and trigger `NotAllowedError`.
   */
  unlockIosAudioElement() {
    if (typeof window === 'undefined' || !isIOS() || this._iosAudioUnlocked) return;
    if (!this.isInitialized) {
      this.initDirectElementSync();
    }
    this.primeDeckElement(this.deckA, () => {
      this._iosAudioUnlocked = true;
    });
  }

  /**
   * Synchronously initializes Web Audio / HTMLAudio decks and captures user-gesture
   * playback unlock before async steps (IndexedDB offline lookup, catalog resolve,
   * rapid-skip debounce) can expire user activation in Safari / WebKit.
   */
  primeForUserGesture() {
    if (typeof window === 'undefined') return;
    if (isIOS()) {
      this.unlockIosAudioElement();
      return;
    }
    if (!this._initialized && !this._nodes.ctx) {
      this.initWebAudioSync();
    }
    if (!this._directElementMode && this._nodes.ctx && this._nodes.ctx.state === 'suspended') {
      void this._nodes.ctx.resume().catch(() => {});
    }
    if (this._webAudioDecksUnlocked) return;
    for (const deck of [this.deckA, this.deckB]) {
      this.primeDeckElement(deck, () => {
        this._webAudioDecksUnlocked = true;
      });
    }
  }

  private initWebAudioSync(): void {
    if (this._initialized || this._nodes.ctx) return;
    this._directElementMode = isIOS() || !hasWebAudioContextSupport();

    if (this._directElementMode) {
      this.initDirectElementSync();
      return;
    }

    initFullDspGraph(this._nodes, this.getDspParams());
    this.initDecks();

    if (!this._visibilityListenerAttached && typeof document !== 'undefined') {
      this._visibilityListenerAttached = true;
      document.addEventListener('visibilitychange', () => {
        if (
          !this._directElementMode &&
          !document.hidden &&
          this._nodes.ctx &&
          this._nodes.ctx.state === 'suspended'
        ) {
          this._nodes.ctx.resume().catch(() => {});
        }
        if (this._isPlaying) {
          this.syncPlaybackTicker();
        }
      });
    }
    this.attachOnlineRecoveryListener();

    this._initialized = true;
    this.syncPlaybackTicker();
    this._onTelemetryChange?.();
  }

  async init() {
    if (this._initialized || this._nodes.ctx) return;
    if (isIOS() || !hasWebAudioContextSupport()) {
      this.initDirectElementSync();
      return;
    }
    if (this._initPromise) return this._initPromise;

    this._initPromise = Promise.resolve()
      .then(() => {
        this.initWebAudioSync();
      })
      .finally(() => {
        if (!this._initialized && !this._nodes.ctx) {
          this._initPromise = null;
        }
      });

    return this._initPromise;
  }

  private initDecks() {
    if (!this._directElementMode && !this._nodes.ctx) return;

    const creationHost: DeckCreationHost = {
      directElementMode: this._directElementMode,
      ctx: this._nodes.ctx,
      destinationNode: this._nodes.inputBus || this._nodes.eqFilters[0] || null,
      getPlaybackProps: () => this.getDeckPlaybackProps(),
      isUsingElement: () => this._isUsingElement,
      getActiveDeckId: () => this.activeDeckId,
      isPlaying: () => this._isPlaying,
      setPlaying: (val) => {
        this._isPlaying = val;
      },
      isLoadingPlayRequest: () => this._isLoadingPlayRequest,
      setLoadingPlayRequest: (val) => {
        this._isLoadingPlayRequest = val;
      },
      isRecoveringStall: () => this._isRecoveringStall,
      setRecoveringStall: (val) => {
        this._isRecoveringStall = val;
      },
      isTearingDown: () => this._isTearingDown,
      isCrossfadingOrTriggered: () => this._crossfadeTriggered || this._isCrossfading,
      getPlayRequestId: () => this._playRequestId,
      getLastProgressAnchor: () => this._lastProgressAnchor,
      setLastProgressAnchor: (val) => {
        this._lastProgressAnchor = val;
      },
      setLastKnownElementTime: (val) => {
        this._lastKnownElementTime = val;
      },
      setStallRecoverAttempts: (val) => {
        this._stallRecoverAttempts = val;
      },
      markIosAudioUnlocked: () => {
        this._iosAudioUnlocked = true;
      },
      isSafariDoubledDuration: (rawDur) =>
        isSafariDoubledDuration(this._directElementMode, this._expectedDurationSec, rawDur),
      resolveEffectiveElementDuration: (rawDur) =>
        resolveEffectiveElementDuration(this._directElementMode, this._expectedDurationSec, rawDur),
      maybeCompleteIosSilentTail: (deck, cur, rawDur) =>
        maybeCompleteIosSilentTail(this.getStallRecoveryHost(), deck, cur, rawDur),
      checkElementAbLoop: (deck, cur, dur) => this.checkElementAbLoop(deck, cur, dur),
      evaluateDeckTransitions: (cur, dur) => this.evaluateDeckTransitions(cur, dur),
      clearDeckStallTimer: (deck) => this.clearDeckStallTimer(deck),
      armStallGuard: (deck, loadGen) =>
        armStallGuardOnHost(this.getStallRecoveryHost(), deck, loadGen),
      resetDeck: (deck, opts) => resetDeck(this.getDeckMutationHost(), deck, opts),
      classifyMediaError: (err, deckId, srcUrl) =>
        classifyMediaError(err, deckId, this._directElementMode, srcUrl),
      handleActiveDeckMediaFailure: (deck, capturedDeckGen, capturedReqId, normalizedCode) => {
        void handleActiveDeckMediaFailureOnHost(
          this.getStallRecoveryHost(),
          deck,
          capturedDeckGen,
          capturedReqId,
          normalizedCode
        );
      },
      syncPlaybackTicker: () => this.syncPlaybackTicker(),
      emitMediaStateSync: (reason) => this.emitMediaStateSync(reason),
      onDurationChange: (dur) => this._onDurationChange?.(dur),
      onTimeUpdate: (cur, dur) => this._onTimeUpdate?.(cur, dur),
      onBufferingChange: (buffering) => this._onBufferingChange?.(buffering),
      onTelemetryChange: () => this._onTelemetryChange?.(),
      onEnded: () => this._onEnded?.(),
    };

    if (this._directElementMode) {
      if (!this.deckA) {
        this.deckA = createDeckInstance(creationHost, 'deckA');
      }
      this.deckB = null;
      return;
    }

    this.deckA = createDeckInstance(creationHost, 'deckA');
    this.deckB = createDeckInstance(creationHost, 'deckB');

    this._nodes.bufferGainNode = this._nodes.ctx!.createGain();
    this._nodes.bufferGainNode.gain.value = 1;
    this._nodes.bufferGainNode.connect(this._nodes.inputBus || this._nodes.eqFilters[0]);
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
    const standbyDeck = this.activeDeckId === 'deckA' ? this.deckB : this.deckA;
    const standbyReady = Boolean(standbyDeck?.streamUrl && standbyDeck.audio.readyState >= 2);
    const decision = evaluateDeckTransitionSchedule({
      cur,
      dur,
      isPlaying: this._isPlaying,
      isCrossfading: this._isCrossfading,
      directElementMode: this._directElementMode,
      isUsingElement: this._isUsingElement,
      crossfadeDuration: this._crossfadeDuration,
      preloadTriggered: this._preloadTriggered,
      crossfadeTriggered: this._crossfadeTriggered,
      standbyReady,
      abLoopActive: this._abLoopActive,
      abLoopA: this._abLoopA,
      abLoopB: this._abLoopB,
    });

    if (decision.triggerPreload) {
      this._preloadTriggered = true;
      this._onPreloadTrigger?.();
    }
    if (decision.triggerCrossfade) {
      this._crossfadeTriggered = true;
      this._onCrossfadeTrigger?.();
    } else if (decision.triggerGapless) {
      this._crossfadeTriggered = true;
      this._onGaplessTrigger?.();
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
        if (maybeCompleteIosSilentTail(this.getStallRecoveryHost(), activeDeck, cur, rawDur)) {
          return;
        }
        const dur = resolveEffectiveElementDuration(
          this._directElementMode,
          this._expectedDurationSec,
          rawDur
        );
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

    if (this._bpmDetectionEnabled && this._nodes.analyser && this._nodes.ctx && !this._isCrossfading) {
      const freq = this.getFrequencyData();
      const detected = this._bpmTracker.pushFrame(
        freq,
        this._nodes.ctx.sampleRate,
        this._playbackRate
      );
      if (detected !== null) {
        this._bpmDetectionEnabled = false;
        this._onBpmDetected?.(detected);
        this.syncPlaybackTicker();
      }
    }
  }

  private needsHighFreqTicker(): boolean {
    if (typeof document !== 'undefined' && document.hidden) return false;
    if (!this._isUsingElement) return true;
    if (this._abLoopActive || this._bpmDetectionEnabled) return true;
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
    sync8DLoop(this._nodes, this._is8D, this._isPlaying);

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

  setExpectedDuration(durationSec?: number | null) {
    const clean =
      typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
        ? Math.round(durationSec)
        : 0;
    this._expectedDurationSec = clean;
    this._syntheticEndedDeckGen = -1;
  }

  private emitDeckDurationIfKnown(audio: HTMLAudioElement | null | undefined) {
    if (!audio) return;
    const rawDur = audio.duration;
    if (Number.isFinite(rawDur) && rawDur > 0) {
      if (isSafariDoubledDuration(this._directElementMode, this._expectedDurationSec, rawDur)) {
        return;
      }
      this._onDurationChange?.(Math.round(rawDur));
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
      if (!buildCacheBustedUrl(sourceUrl)) return;
      if (deck.audio.readyState < 3 || deck.audio.networkState === HTMLMediaElement.NETWORK_EMPTY) {
        this.clearStallTimer();
        this._stallRecoverAttempts = 0;
        void attemptDeckRecoveryOnHost(this.getStallRecoveryHost(), deck);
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

  private cancelAllDeckAsyncWork() {
    this.clearStallTimer();
    cancelDeckAsyncWork(this.deckA);
    cancelDeckAsyncWork(this.deckB);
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

  prepareForTrackSwitch() {
    this._playRequestId += 1;
    this.clearFadeTimers();
    this.cancelAllDeckAsyncWork();
    cancelAutoDjTempoRampOnHost(this.getAutoDjHost(), true);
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

    const mutHost = this.getDeckMutationHost();
    if (this._directElementMode) {
      resetDeck(mutHost, this.deckA, { clearSrc: false, zeroGain: false });
    } else {
      resetDeck(mutHost, this.deckA, { clearSrc: true, zeroGain: this.activeDeckId !== 'deckA' });
      resetDeck(mutHost, this.deckB, { clearSrc: true, zeroGain: this.activeDeckId !== 'deckB' });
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
    rampAntiClickGain(this._nodes, 1, 0);
    this._onTelemetryChange?.();
  }

  setAutoDjEnabled(enabled: boolean) {
    this._autoDjEnabled = Boolean(enabled);
    if (!this._autoDjEnabled) {
      cancelAutoDjTempoRampOnHost(this.getAutoDjHost(), true);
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

  cancelActiveTransition(clearStandbySrc = true) {
    const activeDeck = this.activeDeckId === 'deckA' ? this.deckA : this.deckB;
    const standbyDeck = this.activeDeckId === 'deckA' ? this.deckB : this.deckA;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;

    const host: CancelTransitionHost = {
      get crossfadeTimer() {
        return self._crossfadeTimer;
      },
      set crossfadeTimer(val) {
        self._crossfadeTimer = val;
      },
      get isCrossfading() {
        return self._isCrossfading;
      },
      set isCrossfading(val) {
        self._isCrossfading = val;
      },
      get crossfadeTriggered() {
        return self._crossfadeTriggered;
      },
      set crossfadeTriggered(val) {
        self._crossfadeTriggered = val;
      },
      get preloadTriggered() {
        return self._preloadTriggered;
      },
      set preloadTriggered(val) {
        self._preloadTriggered = val;
      },
      ctx: this._nodes.ctx,
      masterGain: this._nodes.masterGain,
      activeDeck,
      standbyDeck,
      cancelAutoDjTempoRamp: (restoreProps) =>
        cancelAutoDjTempoRampOnHost(this.getAutoDjHost(), restoreProps),
      resetStandbyDeck: () => {
        if (standbyDeck) {
          resetDeck(this.getDeckMutationHost(), standbyDeck, { clearSrc: true, zeroGain: true });
        }
      },
      cancelStandbyAsyncWork: () => cancelDeckAsyncWork(standbyDeck),
      onTelemetryChange: () => this._onTelemetryChange?.(),
    };

    cancelActiveTransitionOnHost(host, clearStandbySrc);
  }

  setCrossfadeDuration(sec: number) {
    this._crossfadeDuration = clampCrossfadeDuration(sec);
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

  clearStandbyDeck() {
    if (this._isCrossfading) return;
    const standbyDeck = this.activeDeckId === 'deckA' ? this.deckB : this.deckA;
    if (!standbyDeck) return;
    resetDeck(this.getDeckMutationHost(), standbyDeck, { clearSrc: true, zeroGain: true });
    this._preloadTriggered = false;
    this._onTelemetryChange?.();
  }

  async preloadNextURL(url: string): Promise<void> {
    if (!url || this._isCrossfading || this._directElementMode) return;
    if (!this._nodes.ctx) await this.init();
    if (this._directElementMode) return;
    if (!this.deckA || !this.deckB) {
      this.initDecks();
    }

    const standbyDeck = this.activeDeckId === 'deckA' ? this.deckB : this.deckA;
    preloadStandbyDeck(
      {
        ...this.getDeckMutationHost(),
        onTelemetryChange: () => this._onTelemetryChange?.(),
      },
      standbyDeck,
      url
    );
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
    return isStandbyDeckReady(this.deckA, this.deckB, this.activeDeckId, expectedUrl);
  }

  hasStandbyForUrl(expectedUrl?: string): boolean {
    return hasStandbyDeckForUrl(this.deckA, this.deckB, this.activeDeckId, expectedUrl);
  }

  async playURL(
    url: string,
    transitionMode: TransitionMode = false,
    bpmMeta?: BpmTransitionMeta
  ) {
    const reqId = ++this._playRequestId;
    const wasPlayingBeforeSwitch = this._isPlaying;
    this._isPlaying = false;
    this._isLoadingPlayRequest = false;
    this.syncPlaybackTicker();

    // Initialize synchronously BEFORE any await so activeDeck.audio.play() stays inside
    // the user's tap/click gesture across iOS Safari, macOS Safari, and Linux WebKitGTK.
    if (!this.isInitialized) {
      if (isIOS() || !hasWebAudioContextSupport()) {
        this.initDirectElementSync();
      } else {
        this.initWebAudioSync();
      }
    }
    if (reqId !== this._playRequestId) return;
    if (!this._directElementMode && this._nodes.ctx && this._nodes.ctx.state === 'suspended') {
      await Promise.race([
        this._nodes.ctx.resume().catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, 400)),
      ]);
    }
    if (reqId !== this._playRequestId) return;

    this.clearAbLoop();
    cancelAutoDjTempoRampOnHost(this.getAutoDjHost(), true);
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

    const mutHost = this.getDeckMutationHost();
    const recoveryHost = this.getStallRecoveryHost();

    // iOS Direct Playback: always reuse the single user-unlocked deckA <audio> element in place
    if (this._directElementMode && this.deckA) {
      this.activeDeckId = 'deckA';
      this._crossfadeTriggered = false;
      this._preloadTriggered = false;
      this._isCrossfading = false;
      const activeDeck = this.deckA;
      let activeDeckGen: number;

      if (
        activeDeck.isResetting ||
        !isSameStreamUrl(activeDeck.streamUrl, url) ||
        !isSameStreamUrl(activeDeck.audio.src, url)
      ) {
        activeDeckGen = assignDeckSource(mutHost, activeDeck, url);
      } else {
        activeDeckGen = ++activeDeck.loadGen;
        activeDeck.isResetting = false;
        activeDeck.handledFailureGen = -1;
        activeDeck.expectedSrc = url;
        syncDeckPlaybackProps(activeDeck.audio, this.getDeckPlaybackProps());
        try {
          activeDeck.audio.currentTime = 0;
        } catch {}
      }

      try {
        this._isLoadingPlayRequest = true;
        armStallGuardOnHost(recoveryHost, activeDeck, activeDeckGen);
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
        emitDeckSwitchedEvent();
      } catch (err: unknown) {
        if (reqId === this._playRequestId) {
          this._isLoadingPlayRequest = false;
        }
        const errName = getErrorName(err);
        if (
          errName === 'AbortError' ||
          reqId !== this._playRequestId ||
          activeDeckGen !== activeDeck.loadGen ||
          activeDeck.isResetting
        ) {
          return;
        }
        activeDeck.isPlaying = false;
        this._isPlaying = false;
        this.syncPlaybackTicker();
        if (errName === 'NotAllowedError') {
          this._onAutoplayBlocked?.();
          return;
        }
        const formatted = formatCaughtPlaybackError(
          err,
          activeDeck.id,
          'Audio stream could not be loaded'
        );
        void handleActiveDeckMediaFailureOnHost(
          recoveryHost,
          activeDeck,
          activeDeckGen,
          reqId,
          formatted
        );
      }
      return;
    }

    const fadeDuration = this._crossfadeDuration;
    const shouldCrossfade = mode === 'crossfade' && fadeDuration > 0 && wasPlayingBeforeSwitch;
    const incomingDeckId: DeckId = this.activeDeckId === 'deckA' ? 'deckB' : 'deckA';
    const outgoingDeck = this.activeDeckId === 'deckA' ? this.deckA! : this.deckB!;
    const incomingDeck = incomingDeckId === 'deckA' ? this.deckA! : this.deckB!;

    const standbyMatchesUrl =
      !incomingDeck.isResetting && isSameStreamUrl(incomingDeck.streamUrl, url);
    const standbyHasActiveRequest =
      standbyMatchesUrl &&
      (incomingDeck.audio.readyState > 0 || Boolean(incomingDeck.audio.getAttribute('src')));
    const standbyAlreadyBuffered = standbyMatchesUrl && incomingDeck.audio.readyState >= 2;

    if (shouldCrossfade) {
      if (this._crossfadeTimer) {
        clearTimeout(this._crossfadeTimer);
        this._crossfadeTimer = null;
      }

      let incomingDeckGen: number;
      if (!standbyAlreadyBuffered && !standbyHasActiveRequest) {
        incomingDeckGen = assignDeckSource(mutHost, incomingDeck, url);
      } else {
        incomingDeckGen = ++incomingDeck.loadGen;
        incomingDeck.isResetting = false;
        incomingDeck.handledFailureGen = -1;
        incomingDeck.expectedSrc = url;
        syncDeckPlaybackProps(incomingDeck.audio, this.getDeckPlaybackProps());
        if (incomingDeck.audio.readyState > 0 && incomingDeck.audio.currentTime > 0.25) {
          incomingDeck.audio.currentTime = 0;
        }
      }

      const now = this._nodes.ctx!.currentTime;
      if (this._nodes.masterGain && this._nodes.masterGain.gain.value < 0.99) {
        this._nodes.masterGain.gain.cancelScheduledValues(now);
        this._nodes.masterGain.gain.setValueAtTime(1, now);
      }

      this._isCrossfading = true;
      if (outgoingDeck.gainNode && incomingDeck.gainNode) {
        applyEqualPowerCrossfade(
          this._nodes.ctx,
          outgoingDeck.gainNode,
          incomingDeck.gainNode,
          fadeDuration
        );
      }

      const autoDjRatio = this._autoDjEnabled
        ? computeOptimalBpmRatio(bpmMeta?.currentBpm, bpmMeta?.nextBpm)
        : null;

      this.activeDeckId = incomingDeckId;
      this._crossfadeTriggered = false;
      this._preloadTriggered = false;

      if (autoDjRatio !== null && Math.abs(autoDjRatio - 1) > 0.004) {
        startAutoDjTempoRampOnHost(
          this.getAutoDjHost(),
          incomingDeck,
          autoDjRatio,
          fadeDuration + 4
        );
      } else {
        cancelAutoDjTempoRampOnHost(this.getAutoDjHost(), false);
        syncDeckPlaybackProps(incomingDeck.audio, this.getDeckPlaybackProps());
      }

      try {
        rampAntiClickGain(this._nodes, 1, 0.025);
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
        this._webAudioDecksUnlocked = true;
        incomingDeck.isPlaying = true;
        this._isPlaying = true;
        this.syncPlaybackTicker();
        this.emitDeckDurationIfKnown(incomingDeck.audio);
        this._onTelemetryChange?.();
        emitDeckSwitchedEvent();
      } catch (err: unknown) {
        const errName = getErrorName(err);
        if (
          errName === 'AbortError' ||
          reqId !== this._playRequestId ||
          incomingDeckGen !== incomingDeck.loadGen ||
          incomingDeck.isResetting
        ) {
          return;
        }
        this.cancelActiveTransition(false);
        this._isPlaying = false;
        this.syncPlaybackTicker();
        if (errName === 'NotAllowedError') {
          this._onAutoplayBlocked?.();
          return;
        }
        const formatted = formatCaughtPlaybackError(
          err,
          incomingDeck.id,
          'Crossfade deck audio stream error'
        );
        void handleActiveDeckMediaFailureOnHost(
          recoveryHost,
          incomingDeck,
          incomingDeckGen,
          reqId,
          formatted
        );
        return;
      }

      this._crossfadeTimer = setTimeout(() => {
        this._isCrossfading = false;
        this._crossfadeTimer = null;
        if (outgoingDeck.id === this.activeDeckId) return;
        resetDeck(this.getDeckMutationHost(), outgoingDeck, { clearSrc: true, zeroGain: true });
        this._onTelemetryChange?.();
        emitDeckSwitchedEvent();
      }, fadeDuration * 1000 + 90);

      return;
    }

    // Gapless Transition
    if (
      mode === 'gapless' ||
      (mode === 'crossfade' && fadeDuration === 0) ||
      standbyAlreadyBuffered ||
      standbyHasActiveRequest
    ) {
      cancelAutoDjTempoRampOnHost(this.getAutoDjHost(), true);
      if (this._crossfadeTimer) {
        clearTimeout(this._crossfadeTimer);
        this._crossfadeTimer = null;
      }
      this._isCrossfading = false;

      let incomingDeckGen: number;
      if (!standbyAlreadyBuffered && !standbyHasActiveRequest) {
        incomingDeckGen = assignDeckSource(mutHost, incomingDeck, url);
      } else {
        incomingDeckGen = ++incomingDeck.loadGen;
        incomingDeck.isResetting = false;
        incomingDeck.handledFailureGen = -1;
        incomingDeck.expectedSrc = url;
        syncDeckPlaybackProps(incomingDeck.audio, this.getDeckPlaybackProps());
        if (incomingDeck.audio.readyState > 0 && incomingDeck.audio.currentTime > 0.25) {
          incomingDeck.audio.currentTime = 0;
        }
      }

      const now = this._nodes.ctx!.currentTime;
      if (this._nodes.masterGain && this._nodes.masterGain.gain.value < 0.99) {
        this._nodes.masterGain.gain.cancelScheduledValues(now);
        this._nodes.masterGain.gain.setValueAtTime(1, now);
      }

      if (incomingDeck.gainNode) {
        incomingDeck.gainNode.gain.cancelScheduledValues(now);
        incomingDeck.gainNode.gain.setValueAtTime(1, now);
      }

      resetDeck(mutHost, outgoingDeck, { clearSrc: true, zeroGain: true });

      this.activeDeckId = incomingDeckId;
      this._crossfadeTriggered = false;
      this._preloadTriggered = false;

      try {
        rampAntiClickGain(this._nodes, 1, 0.025);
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
        this._webAudioDecksUnlocked = true;
        incomingDeck.isPlaying = true;
        this._isPlaying = true;
        this.syncPlaybackTicker();
        this.emitDeckDurationIfKnown(incomingDeck.audio);
        this._onTelemetryChange?.();
        emitDeckSwitchedEvent();
      } catch (err: unknown) {
        const errName = getErrorName(err);
        if (
          errName === 'AbortError' ||
          reqId !== this._playRequestId ||
          incomingDeckGen !== incomingDeck.loadGen ||
          incomingDeck.isResetting
        ) {
          return;
        }
        this._isPlaying = false;
        this.syncPlaybackTicker();
        if (errName === 'NotAllowedError') {
          this._onAutoplayBlocked?.();
          return;
        }
        const formatted = formatCaughtPlaybackError(
          err,
          incomingDeck.id,
          'Gapless deck audio stream error'
        );
        void handleActiveDeckMediaFailureOnHost(
          recoveryHost,
          incomingDeck,
          incomingDeckGen,
          reqId,
          formatted
        );
      }
      return;
    }

    // Instant Cut / Manual Track Change
    this.cancelActiveTransition(true);
    const activeDeck = this.activeDeckId === 'deckA' ? this.deckA! : this.deckB!;
    let activeDeckGen: number;

    if (
      activeDeck.isResetting ||
      !isSameStreamUrl(activeDeck.streamUrl, url) ||
      !isSameStreamUrl(activeDeck.audio.src, url)
    ) {
      activeDeckGen = assignDeckSource(mutHost, activeDeck, url);
    } else {
      activeDeckGen = ++activeDeck.loadGen;
      activeDeck.isResetting = false;
      activeDeck.handledFailureGen = -1;
      activeDeck.expectedSrc = url;
      syncDeckPlaybackProps(activeDeck.audio, this.getDeckPlaybackProps());
      activeDeck.audio.currentTime = 0;
    }

    try {
      this._isLoadingPlayRequest = true;
      armStallGuardOnHost(recoveryHost, activeDeck, activeDeckGen);
      rampAntiClickGain(this._nodes, 0, 0);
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
      this._webAudioDecksUnlocked = true;
      activeDeck.isPlaying = true;
      this._isPlaying = true;
      this.syncPlaybackTicker();
      rampAntiClickGain(this._nodes, 1, 0.025, 0);
      this.emitDeckDurationIfKnown(activeDeck.audio);
      this._onTelemetryChange?.();
    } catch (err: unknown) {
      if (reqId === this._playRequestId) {
        this._isLoadingPlayRequest = false;
      }
      const errName = getErrorName(err);
      if (
        errName === 'AbortError' ||
        reqId !== this._playRequestId ||
        activeDeckGen !== activeDeck.loadGen ||
        activeDeck.isResetting
      ) {
        return;
      }
      activeDeck.isPlaying = false;
      this._isPlaying = false;
      this.syncPlaybackTicker();
      if (errName === 'NotAllowedError') {
        this._onAutoplayBlocked?.();
        return;
      }
      const formatted = formatCaughtPlaybackError(
        err,
        activeDeck.id,
        'Audio stream could not be loaded'
      );
      void handleActiveDeckMediaFailureOnHost(
        recoveryHost,
        activeDeck,
        activeDeckGen,
        reqId,
        formatted
      );
    }
  }

  async playBuffer(buffer: AudioBuffer, startFrom = 0) {
    if (!this.isInitialized) await this.init();
    const ctx = ensureAudioContextForBuffer(this._nodes, {
      volume: this._volume,
      isMuted: this._isMuted,
    });
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const reqId = ++this._playRequestId;

    if (this._isUsingElement || this._currentBuffer !== buffer) {
      this.clearAbLoop();
    }
    this.cancelActiveTransition(true);
    if (this._isUsingElement) {
      const mutHost = this.getDeckMutationHost();
      resetDeck(mutHost, this.deckA, { clearSrc: true, zeroGain: false });
      resetDeck(mutHost, this.deckB, { clearSrc: true, zeroGain: false });
      this._isUsingElement = false;
    }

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

    const source = this._nodes.ctx!.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = this._playbackRate;
    source.onended = () => {
      if (this.bufferSourceNode !== source || !this._isPlaying) return;
      this._isPlaying = false;
      this.syncPlaybackTicker();
      this._onEnded?.();
    };

    const now = this._nodes.ctx!.currentTime;
    if (this._nodes.masterGain && this._nodes.masterGain.gain.value < 0.99) {
      this._nodes.masterGain.gain.cancelScheduledValues(now);
      this._nodes.masterGain.gain.setValueAtTime(1, now);
    }
    if (this._nodes.bufferGainNode) {
      this._nodes.bufferGainNode.gain.cancelScheduledValues(now);
      this._nodes.bufferGainNode.gain.setValueAtTime(1, now);
      source.connect(this._nodes.bufferGainNode);
    } else {
      source.connect(this._nodes.inputBus || this._nodes.eqFilters[0]);
    }

    this.bufferSourceNode = source;

    if (Number.isFinite(buffer.duration) && buffer.duration > 0) {
      this._onDurationChange?.(Math.round(buffer.duration));
    }

    const safeStart = Math.max(0, Math.min(startFrom, buffer.duration));
    try {
      rampAntiClickGain(this._nodes, 0, 0);
      source.start(0, safeStart);
      if (reqId === this._playRequestId) {
        this._bufferOffset = safeStart;
        this._anchorCtxTime = this._nodes.ctx!.currentTime;
        this._pauseTime = safeStart;
        this._isPlaying = true;
        this.syncPlaybackTicker();
        rampAntiClickGain(this._nodes, 1, 0.025, 0);
        this._onTelemetryChange?.();
      }
    } catch {
      if (reqId !== this._playRequestId) return;
      this._isPlaying = false;
      this.syncPlaybackTicker();
      this._onError?.('Failed to play audio buffer');
    }
  }

  async playFile(file: File) {
    if (!this.isInitialized) await this.init();
    this.setSourceType('LOCAL FILE');
    if (this._directElementMode) {
      const objectUrl = `${URL.createObjectURL(file)}#monolith-ephemeral`;
      await this.playURL(objectUrl, 'cut');
      return;
    }
    const ctx = ensureAudioContextForBuffer(this._nodes, {
      volume: this._volume,
      isMuted: this._isMuted,
    });
    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    await this.playBuffer(audioBuffer);
  }

  pause() {
    cancelAutoDjTempoRampOnHost(this.getAutoDjHost(), true);
    this.cancelActiveTransition(false);
    this.cancelAllDeckAsyncWork();
    if (this._pauseFadeTimer) {
      clearTimeout(this._pauseFadeTimer);
      this._pauseFadeTimer = null;
    }

    this._lastPausedAt = Date.now();

    if (!this._isUsingElement && this.bufferSourceNode && this._nodes.ctx && this._isPlaying) {
      this._pauseTime =
        this._bufferOffset +
        (this._nodes.ctx.currentTime - this._anchorCtxTime) * this._playbackRate;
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

    if (wasPlaying && this._nodes.antiClickGain && this._nodes.ctx) {
      rampAntiClickGain(this._nodes, 0, 0.025);
      this._pauseFadeTimer = setTimeout(() => {
        this._pauseFadeTimer = null;
        performHardPause();
      }, 28);
    } else {
      performHardPause();
    }
  }

  async resume(buffer?: AudioBuffer, currentTime = 0) {
    if (!this.isInitialized) {
      if (isIOS() || !hasWebAudioContextSupport()) {
        this.initDirectElementSync();
      } else {
        this.initWebAudioSync();
      }
    }
    this.clearFadeTimers();
    if (!this._directElementMode && this._nodes.ctx && this._nodes.ctx.state === 'suspended') {
      await Promise.race([
        this._nodes.ctx.resume().catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, 400)),
      ]);
    }

    if (!this._directElementMode && this._nodes.ctx) {
      const now = this._nodes.ctx.currentTime;
      if (this._nodes.masterGain && this._nodes.masterGain.gain.value < 0.99) {
        this._nodes.masterGain.gain.cancelScheduledValues(now);
        this._nodes.masterGain.gain.setValueAtTime(1, now);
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
      if (
        !this._directElementMode &&
        this._nodes.ctx &&
        activeDeck?.gainNode &&
        idleDeck?.gainNode
      ) {
        const now = this._nodes.ctx.currentTime;
        activeDeck.gainNode.gain.cancelScheduledValues(now);
        activeDeck.gainNode.gain.setValueAtTime(1, now);
        idleDeck.gainNode.gain.cancelScheduledValues(now);
        idleDeck.gainNode.gain.setValueAtTime(0, now);
      }
      if (activeDeck?.audio) {
        try {
          rampAntiClickGain(this._nodes, 0, 0);
          await activeDeck.audio.play();
          activeDeck.isPlaying = true;
          this._isPlaying = true;
          this.syncPlaybackTicker();
          rampAntiClickGain(this._nodes, 1, 0.025, 0);
        } catch (err: unknown) {
          const errName = getErrorName(err);
          if (errName === 'AbortError') return;
          if (errName === 'NotAllowedError') {
            this._isPlaying = false;
            this.syncPlaybackTicker();
            this._onAutoplayBlocked?.();
            return;
          }
          const sourceUrl = this._baseStreamUrl || activeDeck.streamUrl;
          if (sourceUrl && buildCacheBustedUrl(sourceUrl) && this._stallRecoverAttempts < 2) {
            await attemptDeckRecoveryOnHost(this.getStallRecoveryHost(), activeDeck);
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
    cancelAutoDjTempoRampOnHost(this.getAutoDjHost(), true);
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
      const mutHost = this.getDeckMutationHost();
      resetDeck(mutHost, this.deckA, { clearSrc: true, zeroGain: false });
      resetDeck(mutHost, this.deckB, { clearSrc: true, zeroGain: false });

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
    rampAntiClickGain(this._nodes, 1, 0);
    this._onTelemetryChange?.();
  }

  seek(time: number, buffer?: AudioBuffer, isRemoteSync = false) {
    this.cancelActiveTransition(true);
    cancelAutoDjTempoRampOnHost(this.getAutoDjHost(), true);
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
        void this.playBuffer(buffer || this._currentBuffer!, time);
        return;
      } else {
        this._pauseTime = time;
        this._bufferOffset = time;
      }
      if (this._isPlaying) {
        rampAntiClickGain(this._nodes, 1, 0.025, 0);
      } else {
        rampAntiClickGain(this._nodes, 1, 0);
      }
    };

    if (this._isPlaying && this._nodes.antiClickGain && this._nodes.ctx) {
      rampAntiClickGain(this._nodes, 0, 0.025);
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

  setVolume(vol: number) {
    this._volume = Math.max(0, Math.min(1, vol));
    if (this._directElementMode || !this._nodes.gainNode || !this._nodes.ctx) {
      applyDirectElementVolume(this.deckA, this.deckB, this._volume, this._isMuted);
      return;
    }
    rampVolumeGain(this._nodes, this._isMuted ? 0 : this._volume);
  }

  toggleMute(): boolean {
    this._isMuted = !this._isMuted;
    if (this._directElementMode || !this._nodes.gainNode || !this._nodes.ctx) {
      applyDirectElementVolume(this.deckA, this.deckB, this._volume, this._isMuted);
      return this._isMuted;
    }
    rampVolumeGain(this._nodes, this._isMuted ? 0 : this._volume);
    return this._isMuted;
  }

  setPlaybackRate(rate: number) {
    cancelAutoDjTempoRampOnHost(this.getAutoDjHost(), false);
    this._playbackRate = Math.max(0.25, Math.min(4, rate));

    if (this.deckA?.audio) this.deckA.audio.playbackRate = this._playbackRate;
    if (this.deckB?.audio) this.deckB.audio.playbackRate = this._playbackRate;

    if (!this._isUsingElement && this.bufferSourceNode && this._nodes.ctx && this._isPlaying) {
      this._bufferOffset =
        this._bufferOffset +
        (this._nodes.ctx.currentTime - this._anchorCtxTime) *
          this.bufferSourceNode.playbackRate.value;
      this._anchorCtxTime = this._nodes.ctx.currentTime;
      this.bufferSourceNode.playbackRate.setValueAtTime(
        this._playbackRate,
        this._nodes.ctx.currentTime
      );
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
        deck.audio.webkitPreservesPitch = enabled;
        deck.audio.mozPreservesPitch = enabled;
      }
    }
  }

  get preservesPitch(): boolean {
    return this._preservesPitch;
  }

  setAutoGain(enabled: boolean) {
    this._autoGain = enabled;
    applyDynamicsCurve(this._nodes, {
      autoGain: this._autoGain,
      bassLimiter: this._bassLimiter,
    });
    this._onTelemetryChange?.();
  }

  get autoGain(): boolean {
    return this._autoGain;
  }

  setVocalCut(enabled: boolean) {
    const next = Boolean(enabled);
    this._vocalCut = next;
    applyVocalCutTransition(this._nodes, next, () => this._vocalCut);
    this._onTelemetryChange?.();
  }

  get vocalCut(): boolean {
    return this._vocalCut;
  }

  rampMasterGain(targetGain: number, durationSec = 0.25) {
    const clamped = Math.max(0, Math.min(1, targetGain));
    if (this._directElementMode || !this._nodes.masterGain || !this._nodes.ctx) {
      if (this.deckA?.audio) {
        this.deckA.audio.volume = this._isMuted ? 0 : this._volume * clamped;
      }
      return;
    }
    rampMasterGainNode(this._nodes, clamped, durationSec);
  }

  setEQBand(index: number, gain: number) {
    if (index < 0 || index >= this._eqGains.length) return;
    this._eqGains[index] = gain;
    applyEqBandOnGraph(this._nodes, index, gain);
    this._onTelemetryChange?.();
  }

  setEQPreset(presetName: string): number[] | null {
    const gains = applyEqPresetOnGraph(this._nodes, presetName);
    if (!gains) return null;
    this._eqGains = [...gains];
    this._onTelemetryChange?.();
    return gains;
  }

  setReverbWet(wet: number) {
    this._reverbWet = Math.max(0, Math.min(1, wet));
    applyReverbWetTransition(this._nodes, this._reverbWet, () => this._reverbWet);
    this._onTelemetryChange?.();
  }

  toggle8D(enabled?: boolean): boolean {
    this._is8D = enabled !== undefined ? enabled : !this._is8D;
    sync8DLoop(this._nodes, this._is8D, this._isPlaying);
    this._onTelemetryChange?.();
    return this._is8D;
  }

  applyDSPPreset(preset: DSPPreset) {
    switch (preset) {
      case 'original':
        this._bassLimiter = false;
        applyDynamicsCurve(this._nodes, { autoGain: this._autoGain, bassLimiter: false });
        this.setPlaybackRate(1);
        this.setPreservesPitch(true);
        this.setReverbWet(0);
        this.toggle8D(false);
        this.setEQPreset('flat');
        break;
      case 'slowed-reverb':
        this._bassLimiter = false;
        applyDynamicsCurve(this._nodes, { autoGain: this._autoGain, bassLimiter: false });
        this.setPlaybackRate(0.84);
        this.setPreservesPitch(false);
        this.setReverbWet(0.38);
        this.toggle8D(false);
        this.setEQPreset('dark');
        break;
      case 'sped-up':
        this._bassLimiter = false;
        applyDynamicsCurve(this._nodes, { autoGain: this._autoGain, bassLimiter: false });
        this.setPlaybackRate(1.22);
        this.setPreservesPitch(false);
        this.setReverbWet(0);
        this.toggle8D(false);
        this.setEQPreset('flat');
        break;
      case 'bass-boosted':
        this._bassLimiter = true;
        applyDynamicsCurve(this._nodes, { autoGain: this._autoGain, bassLimiter: true });
        this.setPlaybackRate(1);
        this.setPreservesPitch(true);
        this.setReverbWet(0.08);
        this.toggle8D(false);
        this.setEQPreset('sub-bass');
        break;
      case '8d-spatial':
        this._bassLimiter = false;
        applyDynamicsCurve(this._nodes, { autoGain: this._autoGain, bassLimiter: false });
        this.setPlaybackRate(1);
        this.setPreservesPitch(true);
        this.setReverbWet(0.3);
        this.toggle8D(true);
        this.setEQPreset('flat');
        break;
      case 'custom':
        this._bassLimiter = false;
        applyDynamicsCurve(this._nodes, { autoGain: this._autoGain, bassLimiter: false });
        this._onTelemetryChange?.();
        break;
    }
  }

  getFrequencyData(): Uint8Array {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this._nodes.analyser && (!this._directElementMode || !this._isUsingElement)) {
      if (this._lastFreqDataAt < 0 || now - this._lastFreqDataAt >= 5) {
        this._nodes.analyser.getByteFrequencyData(this._nodes.frequencyData);
        this._lastFreqDataAt = now;
      }
      return this._nodes.frequencyData;
    }
    if (this._directElementMode) {
      if (this._lastFreqDataAt < 0 || now - this._lastFreqDataAt >= 5) {
        fillDirectPlaybackVisualData(
          now,
          'freq',
          this._isPlaying,
          this._playbackRate,
          this._directFreqData,
          this._directTimeData
        );
        this._lastFreqDataAt = now;
      }
      return this._directFreqData;
    }
    return this._nodes.frequencyData;
  }

  getTimeDomainData(): Uint8Array {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this._nodes.analyser && (!this._directElementMode || !this._isUsingElement)) {
      if (this._lastTimeDomainAt < 0 || now - this._lastTimeDomainAt >= 5) {
        this._nodes.analyser.getByteTimeDomainData(this._nodes.timeDomainData);
        this._lastTimeDomainAt = now;
      }
      return this._nodes.timeDomainData;
    }
    if (this._directElementMode) {
      if (this._lastTimeDomainAt < 0 || now - this._lastTimeDomainAt >= 5) {
        fillDirectPlaybackVisualData(
          now,
          'time',
          this._isPlaying,
          this._playbackRate,
          this._directFreqData,
          this._directTimeData
        );
        this._lastTimeDomainAt = now;
      }
      return this._directTimeData;
    }
    return this._nodes.timeDomainData;
  }

  getWaveformData(): Float32Array {
    if (this._nodes.analyser) {
      if (this._nodes.waveformData.length !== this._nodes.analyser.fftSize) {
        this._nodes.waveformData = new Float32Array(this._nodes.analyser.fftSize);
      }
      this._nodes.analyser.getFloatTimeDomainData(this._nodes.waveformData);
    }
    return this._nodes.waveformData;
  }

  getFrequencyBands(): { bass: number; mid: number; high: number } {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this._lastBandsAt >= 0 && now - this._lastBandsAt < 5) {
      return this._cachedBands;
    }
    this._lastBandsAt = now;
    return computeFrequencyBandsFromData(this.getFrequencyData(), this._cachedBands);
  }

  getCurrentTime(): number {
    return this.currentTime;
  }

  getOutputLatencySec(): number {
    const ctx = this._nodes.ctx;
    if (!ctx || !this._isPlaying) return 0;
    const base =
      typeof ctx.baseLatency === 'number' && Number.isFinite(ctx.baseLatency) ? ctx.baseLatency : 0;
    const out =
      typeof (ctx as AudioContext & { outputLatency?: number }).outputLatency === 'number' &&
      Number.isFinite((ctx as AudioContext & { outputLatency?: number }).outputLatency)
        ? (ctx as AudioContext & { outputLatency?: number }).outputLatency!
        : 0;
    const total = base + out;
    return Number.isFinite(total) && total > 0 ? Math.min(0.35, total) : 0;
  }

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
    const interp = this._clockAnchorAudioTime + Math.min(0.26, elapsedSec);
    const maxDur = this.duration;
    return maxDur > 0 ? Math.min(maxDur, interp) : interp;
  }

  get isPlaying() {
    return this._isPlaying;
  }

  get currentTime() {
    if (this._isUsingElement) {
      const activeDeck = this.activeDeckId === 'deckA' ? this.deckA : this.deckB;
      return activeDeck?.audio ? activeDeck.audio.currentTime : 0;
    }
    if (!this._nodes.ctx || !this._isPlaying) return this._pauseTime;
    return (
      this._bufferOffset +
      (this._nodes.ctx.currentTime - this._anchorCtxTime) * this._playbackRate
    );
  }

  get duration() {
    if (this._isUsingElement) {
      const activeDeck = this.activeDeckId === 'deckA' ? this.deckA : this.deckB;
      return activeDeck?.audio
        ? resolveEffectiveElementDuration(
            this._directElementMode,
            this._expectedDurationSec,
            activeDeck.audio.duration || 0
          )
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
    const sampleRate = this._nodes.ctx?.sampleRate || 48000;
    const activeSrc = this.activeAudioElement?.currentSrc || this.activeAudioElement?.src || null;
    const hasEq =
      this._nodes.eqFilters.length > 0
        ? this._nodes.eqFilters.some((f) => Math.abs(f.gain.value) > 0.05)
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

  private emitMediaStateSync(reason: MediaStateSyncReason) {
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

  addMediaStateListener(cb: (reason: MediaStateSyncReason) => void): () => void {
    this._mediaStateListeners.add(cb);
    return () => {
      this._mediaStateListeners.delete(cb);
    };
  }

  async decodeFile(fileOrBlob: Blob): Promise<AudioBuffer> {
    if (!this.isInitialized) await this.init();
    const ctx = ensureAudioContextForBuffer(this._nodes, {
      volume: this._volume,
      isMuted: this._isMuted,
    });
    const arrayBuffer = await fileOrBlob.arrayBuffer();
    return await ctx.decodeAudioData(arrayBuffer);
  }

  async decodeAudioData(arrayBuffer: ArrayBuffer): Promise<AudioBuffer> {
    if (!this.isInitialized) await this.init();
    const ctx = ensureAudioContextForBuffer(this._nodes, {
      volume: this._volume,
      isMuted: this._isMuted,
    });
    return await ctx.decodeAudioData(arrayBuffer);
  }

  async renderProcessedWAV(
    sourceBuffer: AudioBuffer,
    onProgress?: (progress: number) => void
  ): Promise<Blob> {
    return renderProcessedWavWithChain(this._nodes, this.getDspParams(), sourceBuffer, onProgress);
  }

  async renderProcessedClipWAV(
    sourceBuffer: AudioBuffer,
    startSec: number,
    endSec: number,
    onProgress?: (progress: number) => void
  ): Promise<Blob> {
    return renderProcessedClipWavWithChain(
      this._nodes,
      this.getDspParams(),
      sourceBuffer,
      startSec,
      endSec,
      onProgress
    );
  }
}

export const audioEngine = new AudioEngine();
export default audioEngine;
