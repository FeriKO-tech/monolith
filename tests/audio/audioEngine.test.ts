import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockIsIOS } = vi.hoisted(() => ({
  mockIsIOS: vi.fn(() => false),
}));

vi.mock('@/lib/platform', () => ({
  isIOS: mockIsIOS,
}));

class FakeAudioParam {
  value: number;
  lastScheduledValue: number;
  constructor(initial = 0) {
    this.value = initial;
    this.lastScheduledValue = initial;
  }
  setValueAtTime(v: number): this {
    this.value = v;
    this.lastScheduledValue = v;
    return this;
  }
  linearRampToValueAtTime(v: number): this {
    this.value = v;
    this.lastScheduledValue = v;
    return this;
  }
  setTargetAtTime(v: number): this {
    this.value = v;
    this.lastScheduledValue = v;
    return this;
  }
  setValueCurveAtTime(values: Float32Array | number[]): this {
    if (values.length > 0) {
      const last = values[values.length - 1];
      this.value = last;
      this.lastScheduledValue = last;
    }
    return this;
  }
  cancelScheduledValues(): this {
    return this;
  }
}

class FakeAudioNode {
  connections: unknown[] = [];
  channelCount = 2;
  channelCountMode = 'max';
  channelInterpretation = 'speakers';
  connect(dest: unknown): unknown {
    this.connections.push(dest);
    return dest;
  }
  disconnect(dest?: unknown): void {
    if (dest === undefined) {
      this.connections = [];
      return;
    }
    this.connections = this.connections.filter((c) => c !== dest);
  }
}

class FakeGainNode extends FakeAudioNode {
  gain = new FakeAudioParam(1);
}

class FakeBiquadFilterNode extends FakeAudioNode {
  type: BiquadFilterType = 'peaking';
  frequency = new FakeAudioParam(1000);
  gain = new FakeAudioParam(0);
  Q = new FakeAudioParam(1);
}

class FakeDynamicsCompressorNode extends FakeAudioNode {
  threshold = new FakeAudioParam(0);
  knee = new FakeAudioParam(0);
  ratio = new FakeAudioParam(1);
  attack = new FakeAudioParam(0.003);
  release = new FakeAudioParam(0.25);
}

class FakeConvolverNode extends FakeAudioNode {
  buffer: AudioBuffer | null = null;
}

class FakeStereoPannerNode extends FakeAudioNode {
  pan = new FakeAudioParam(0);
}

class FakeOscillatorNode extends FakeAudioNode {
  type: OscillatorType = 'sine';
  frequency = new FakeAudioParam(440);
  started = false;
  stopped = false;
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopped = true;
  }
}

class FakeAnalyserNode extends FakeAudioNode {
  fftSize = 2048;
  smoothingTimeConstant = 0.8;
  get frequencyBinCount(): number {
    return this.fftSize / 2;
  }
  getByteFrequencyData(arr: Uint8Array): void {
    arr.fill(64);
  }
  getByteTimeDomainData(arr: Uint8Array): void {
    arr.fill(128);
  }
  getFloatTimeDomainData(arr: Float32Array): void {
    arr.fill(0.1);
  }
}

class FakeAudioBuffer {
  numberOfChannels: number;
  length: number;
  sampleRate: number;
  duration: number;
  private channels: Float32Array[];
  constructor(channels: number, length: number, sampleRate: number) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: channels }, () => new Float32Array(length));
  }
  getChannelData(index: number): Float32Array {
    return this.channels[index] ?? new Float32Array(this.length);
  }
}

class FakeAudioBufferSourceNode extends FakeAudioNode {
  buffer: AudioBuffer | null = null;
  playbackRate = new FakeAudioParam(1);
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stopped = false;
  start(_when?: number, offset = 0): void {
    this.startedAt = offset;
  }
  stop(): void {
    this.stopped = true;
  }
}

class FakeAudioContext {
  currentTime = 1;
  state: AudioContextState = 'running';
  sampleRate = 48000;
  baseLatency = 0.01;
  destination = new FakeAudioNode();
  createdOscillators: FakeOscillatorNode[] = [];
  createdBufferSources: FakeAudioBufferSourceNode[] = [];

  async resume(): Promise<void> {
    this.state = 'running';
  }
  createGain(): FakeGainNode {
    return new FakeGainNode();
  }
  createBiquadFilter(): FakeBiquadFilterNode {
    return new FakeBiquadFilterNode();
  }
  createDynamicsCompressor(): FakeDynamicsCompressorNode {
    return new FakeDynamicsCompressorNode();
  }
  createConvolver(): FakeConvolverNode {
    return new FakeConvolverNode();
  }
  createStereoPanner(): FakeStereoPannerNode {
    return new FakeStereoPannerNode();
  }
  createChannelSplitter(): FakeAudioNode {
    return new FakeAudioNode();
  }
  createAnalyser(): FakeAnalyserNode {
    return new FakeAnalyserNode();
  }
  createOscillator(): FakeOscillatorNode {
    const osc = new FakeOscillatorNode();
    this.createdOscillators.push(osc);
    return osc;
  }
  createMediaElementSource(): FakeAudioNode {
    return new FakeAudioNode();
  }
  createBuffer(channels: number, length: number, sampleRate: number): FakeAudioBuffer {
    return new FakeAudioBuffer(channels, length, sampleRate);
  }
  createBufferSource(): FakeAudioBufferSourceNode {
    const src = new FakeAudioBufferSourceNode();
    this.createdBufferSources.push(src);
    return src;
  }
  async decodeAudioData(): Promise<FakeAudioBuffer> {
    return new FakeAudioBuffer(2, 48000 * 30, 48000);
  }
}

class FakeAudioElement {
  static instances: FakeAudioElement[] = [];
  static nextPlayImpl: ((el: FakeAudioElement) => Promise<void>) | null = null;

  private _src = '';
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Set<() => void>>();
  currentTime = 0;
  duration = 180;
  paused = true;
  readyState = 4;
  networkState = 1;
  volume = 1;
  muted = false;
  playbackRate = 1;
  preservesPitch = false;
  webkitPreservesPitch = false;
  mozPreservesPitch = false;
  crossOrigin: string | null = null;
  preload = 'auto';
  playsInline = false;
  error: MediaError | null = null;
  buffered = {
    length: 0,
    start: () => 0,
    end: () => 0,
  };

  playCalls = 0;
  pauseCalls = 0;
  loadCalls = 0;

  onloadedmetadata: (() => void) | null = null;
  ondurationchange: (() => void) | null = null;
  onplay: (() => void) | null = null;
  onpause: (() => void) | null = null;
  onseeked: (() => void) | null = null;
  onratechange: (() => void) | null = null;
  ontimeupdate: (() => void) | null = null;
  onwaiting: (() => void) | null = null;
  onstalled: (() => void) | null = null;
  onplaying: (() => void) | null = null;
  oncanplay: (() => void) | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor() {
    FakeAudioElement.instances.push(this);
  }

  get src(): string {
    return this._src;
  }
  set src(val: string) {
    this._src = val;
    if (val) this.attrs.set('src', val);
    else this.attrs.delete('src');
  }
  get currentSrc(): string {
    return this._src;
  }

  setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
    if (name === 'src') this._src = val;
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === 'src') this._src = '';
  }

  addEventListener(type: string, cb: () => void, options?: { once?: boolean }): void {
    const wrapped = options?.once
      ? () => {
          this.removeEventListener(type, wrapped);
          cb();
        }
      : cb;
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(wrapped);
  }

  removeEventListener(type: string, cb: () => void): void {
    this.listeners.get(type)?.delete(cb);
  }

  emitEvent(type: string): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const cb of Array.from(set)) {
      cb();
    }
  }

  load(): void {
    this.loadCalls += 1;
    if (this._src) {
      queueMicrotask(() => {
        this.emitEvent('loadedmetadata');
        this.emitEvent('canplay');
      });
    }
  }

  async play(): Promise<void> {
    this.playCalls += 1;
    if (FakeAudioElement.nextPlayImpl) {
      const impl = FakeAudioElement.nextPlayImpl;
      FakeAudioElement.nextPlayImpl = null;
      await impl(this);
      return;
    }
    this.paused = false;
    this.onplay?.();
    this.onplaying?.();
  }

  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
    this.onpause?.();
  }
}

class StubCustomEvent<T = unknown> {
  type: string;
  detail?: T;
  constructor(type: string, init?: { detail?: T }) {
    this.type = type;
    this.detail = init?.detail;
  }
}

describe('audioEngine - DSP graph, dual-deck transitions, controls, recovery, and iOS direct mode', () => {
  let contexts: FakeAudioContext[];
  let revokedBlobUrls: string[];
  let rafId = 0;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    mockIsIOS.mockReturnValue(false);
    FakeAudioElement.instances = [];
    FakeAudioElement.nextPlayImpl = null;
    contexts = [];
    revokedBlobUrls = [];
    rafId = 0;

    const TrackedAudioContext = class extends FakeAudioContext {
      constructor() {
        super();
        contexts.push(this);
      }
    };

    vi.stubGlobal('AudioContext', TrackedAudioContext);
    vi.stubGlobal('Audio', FakeAudioElement);
    vi.stubGlobal('HTMLMediaElement', { NETWORK_EMPTY: 0 });
    vi.stubGlobal('CustomEvent', StubCustomEvent);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafId += 1;
      setTimeout(() => cb(Date.now()), 16);
      return rafId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      clearTimeout(id);
    });
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('document', {
      hidden: false,
      addEventListener: vi.fn(),
    });
    vi.stubGlobal('window', {
      location: { origin: 'https://echolith.web.app' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    });

    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedBlobUrls.push(url);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function createEngine() {
    const mod = await import('@/lib/audioEngine');
    return mod.audioEngine;
  }

  it('initializes full DSP graph and dual decks idempotently, and handles play/pause/resume/seek/stop cleanly', async () => {
    const engine = await createEngine();
    expect(engine.isInitialized).toBe(false);

    await engine.init();
    await engine.init(); // idempotent
    expect(engine.isInitialized).toBe(true);
    expect(engine.isDirectElementMode).toBe(false);
    expect(contexts).toHaveLength(1);
    expect(FakeAudioElement.instances).toHaveLength(2);

    const onDuration = vi.fn();
    const onUserSeek = vi.fn();
    const seekListener = vi.fn();
    const unsubSeek = engine.addSeekListener(seekListener);
    engine.setOnDurationChange(onDuration);
    engine.setOnUserSeek(onUserSeek);

    const ephemeralBlob = 'blob:https://echolith.web.app/local-1#monolith-ephemeral';
    await engine.playURL(ephemeralBlob, 'cut');

    expect(engine.isPlaying).toBe(true);
    expect(engine.activeAudioElement).toBe(FakeAudioElement.instances[0]);
    expect(onDuration).toHaveBeenCalledWith(180);

    // Seek updates audio element after anti-click 25ms fade and notifies listeners
    engine.seek(42.5);
    expect(seekListener).toHaveBeenCalledWith(42.5);
    expect(onUserSeek).toHaveBeenCalledWith(42.5);
    vi.advanceTimersByTime(30);
    expect(FakeAudioElement.instances[0].currentTime).toBe(42.5);

    // Unsubscribed seek listener must not fire again; remote seek skips onUserSeek
    unsubSeek();
    engine.seek(55, undefined, true);
    expect(seekListener).toHaveBeenCalledTimes(1);
    expect(onUserSeek).toHaveBeenCalledTimes(1);

    // Pause performs 28ms anti-click fade then hard pauses deck
    engine.pause();
    expect(engine.isPlaying).toBe(false);
    vi.advanceTimersByTime(35);
    expect(FakeAudioElement.instances[0].paused).toBe(true);

    // Resume restarts active deck
    await engine.resume();
    expect(engine.isPlaying).toBe(true);
    expect(FakeAudioElement.instances[0].paused).toBe(false);

    // Stop resets decks, revokes ephemeral local blob URL, and stops playback
    engine.stop();
    expect(engine.isPlaying).toBe(false);
    expect(engine.hasActiveSource()).toBe(false);
    expect(revokedBlobUrls).toContain(ephemeralBlob);
  });

  it('switches decks cleanly on gapless and equal-power crossfade transitions with standby preloading', async () => {
    const engine = await createEngine();
    await engine.init();

    const deckA = FakeAudioElement.instances[0];
    const deckB = FakeAudioElement.instances[1];

    await engine.playURL('https://monolith-node.duckdns.org/api/music/stream?id=track1', 'cut');
    expect(engine.activeAudioElement).toBe(deckA);

    // Preload next track onto standby deckB
    await engine.preloadNextURL('https://monolith-node.duckdns.org/api/music/stream?id=track2');
    expect(engine.hasStandbyForUrl('https://monolith-node.duckdns.org/api/music/stream?id=track2')).toBe(true);
    expect(engine.isStandbyReady('https://monolith-node.duckdns.org/api/music/stream?id=track2')).toBe(true);

    // Crossfade transition (3s) switches active deck from deckA -> deckB
    engine.setCrossfadeDuration(3);
    expect(engine.getCrossfadeDuration()).toBe(3);

    await engine.playURL('https://monolith-node.duckdns.org/api/music/stream?id=track2', true);
    expect(engine.activeAudioElement).toBe(deckB);
    expect(engine.isPlaying).toBe(true);

    // After crossfade finishes (3090ms), outgoing deckA is cleared
    vi.advanceTimersByTime(3200);
    expect(deckA.getAttribute('src')).toBeNull();

    // Gapless switch back to deckA
    engine.setCrossfadeDuration(0);
    await engine.preloadNextURL('https://monolith-node.duckdns.org/api/music/stream?id=track3');
    await engine.playURL('https://monolith-node.duckdns.org/api/music/stream?id=track3', 'gapless');
    expect(engine.activeAudioElement).toBe(deckA);
    expect(deckB.getAttribute('src')).toBeNull();

    // Preload and clear standby deck
    await engine.preloadNextURL('https://monolith-node.duckdns.org/api/music/stream?id=track4');
    expect(engine.hasStandbyForUrl('https://monolith-node.duckdns.org/api/music/stream?id=track4')).toBe(true);
    engine.clearStandbyDeck();
    expect(engine.hasStandbyForUrl()).toBe(false);

    engine.stop();
  });

  it('applies volume, mute, playbackRate, EQ, reverb, vocal cut, 8D spatial LFO, and DSP presets', async () => {
    const engine = await createEngine();
    await engine.init();
    await engine.playURL('https://monolith-node.duckdns.org/api/music/stream?id=dsp1', 'cut');

    engine.setVolume(0.5);
    expect(engine.volume).toBe(0.5);
    expect(engine.toggleMute()).toBe(true);
    expect(engine.isMuted).toBe(true);
    expect(engine.toggleMute()).toBe(false);

    engine.setPlaybackRate(10); // clamps to 4
    expect(engine.getPlaybackRate()).toBe(4);
    engine.setPlaybackRate(0.05); // clamps to 0.25
    expect(engine.getPlaybackRate()).toBe(0.25);

    engine.setPreservesPitch(true);
    expect(engine.preservesPitch).toBe(true);

    engine.setAutoGain(true);
    expect(engine.autoGain).toBe(true);

    engine.setVocalCut(true);
    expect(engine.vocalCut).toBe(true);
    engine.setVocalCut(false);
    expect(engine.vocalCut).toBe(false);

    engine.setEQBand(0, 6);
    expect(engine.setEQPreset('dark')).toHaveLength(10);
    expect(engine.setEQPreset('nonexistent-preset')).toBeNull();

    engine.applyDSPPreset('slowed-reverb');
    expect(engine.playbackRate).toBe(0.84);
    expect(engine.reverbWet).toBe(0.38);

    engine.applyDSPPreset('sped-up');
    expect(engine.playbackRate).toBe(1.22);

    engine.applyDSPPreset('bass-boosted');
    expect(engine.reverbWet).toBe(0.08);

    engine.applyDSPPreset('8d-spatial');
    expect(engine.is8D).toBe(true);
    expect(contexts[0].createdOscillators.length).toBeGreaterThanOrEqual(1);
    expect(contexts[0].createdOscillators[0].started).toBe(true);

    engine.applyDSPPreset('original');
    expect(engine.is8D).toBe(false);
    expect(engine.playbackRate).toBe(1);
    expect(engine.reverbWet).toBe(0);
    expect(contexts[0].createdOscillators[0].stopped).toBe(true);

    const telemetry = engine.getStreamTelemetry();
    expect(telemetry.sampleRateHz).toBe(48000);
    expect(telemetry.isUsingElement).toBe(true);

    expect(engine.getFrequencyData().length).toBeGreaterThan(0);
    expect(engine.getTimeDomainData().length).toBeGreaterThan(0);
    const bands = engine.getFrequencyBands();
    expect(bands.bass).toBeGreaterThanOrEqual(0);

    engine.stop();
  });

  it('handles NotAllowedError, AbortError, proxy 503 silent retry, and stall timeout recovery without unhandled errors', async () => {
    const engine = await createEngine();
    await engine.init();

    const onAutoplayBlocked = vi.fn();
    const onError = vi.fn();
    engine.setOnAutoplayBlocked(onAutoplayBlocked);
    engine.setOnError(onError);

    // 1) NotAllowedError -> triggers autoplay blocked callback, not onError
    FakeAudioElement.nextPlayImpl = async () => {
      const err = new Error('User gesture required');
      err.name = 'NotAllowedError';
      throw err;
    };
    await engine.playURL('https://monolith-node.duckdns.org/api/music/stream?id=blocked', 'cut');
    expect(onAutoplayBlocked).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(engine.isPlaying).toBe(false);

    // 2) AbortError -> silently ignored
    FakeAudioElement.nextPlayImpl = async () => {
      const err = new Error('Interrupted by new load');
      err.name = 'AbortError';
      throw err;
    };
    await engine.playURL('https://monolith-node.duckdns.org/api/music/stream?id=aborted', 'cut');
    expect(onError).not.toHaveBeenCalled();
    expect(onAutoplayBlocked).toHaveBeenCalledTimes(1);

    // 3) Media error on stream proxy with HEAD 503 -> silent cache-busted retry succeeds
    const mockFetch = vi.fn().mockResolvedValue({
      status: 503,
      headers: new Headers({ 'Retry-After': '1' }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const streamUrl = 'https://monolith-node.duckdns.org/api/music/stream?provider=youtube&id=retryme';
    await engine.playURL(streamUrl, 'cut');
    const deckA = FakeAudioElement.instances[0];

    deckA.error = { code: 4, message: 'MEDIA_ERR_SRC_NOT_SUPPORTED' } as MediaError;
    deckA.onerror?.();
    await vi.advanceTimersByTimeAsync(1500);

    expect(mockFetch).toHaveBeenCalledWith(
      streamUrl,
      expect.objectContaining({ method: 'HEAD', cache: 'no-store' })
    );
    expect(deckA.src).toContain('_cb=');
    expect(onError).not.toHaveBeenCalled();

    // 4) Stall guard triggers cache-busted recovery when readyState < 2 and time stays frozen
    deckA.readyState = 1;
    deckA.currentTime = 12;
    const prevSrc = deckA.src;
    deckA.onwaiting?.();
    await vi.advanceTimersByTimeAsync(11_000);
    await vi.advanceTimersByTimeAsync(500);
    expect(deckA.src).not.toBe(prevSrc);
    expect(deckA.src).toContain('_cb=');

    engine.stop();
  });

  it('runs iOS direct element mode without AudioContext and clamps/terminates Safari 2x-duration silent tails', async () => {
    mockIsIOS.mockReturnValue(true);
    const engine = await createEngine();

    const onDuration = vi.fn();
    const onEnded = vi.fn();
    engine.setOnDurationChange(onDuration);
    engine.setOnEnded(onEnded);
    engine.setExpectedDuration(159);

    await engine.playURL('https://monolith-node.duckdns.org/api/music/stream?provider=youtube&id=ios1&compat=ios', 'cut');

    // Direct mode: single <audio> element, zero AudioContext instantiated
    expect(engine.isDirectElementMode).toBe(true);
    expect(contexts).toHaveLength(0);
    expect(FakeAudioElement.instances).toHaveLength(1);

    const deckA = FakeAudioElement.instances[0];
    // Simulate Safari reporting ~2x duration (318s instead of 159s)
    deckA.duration = 318;
    deckA.ondurationchange?.();
    // Bogus 318 must NOT be emitted to UI/store, and engine.duration reports clamped 159
    expect(onDuration).not.toHaveBeenCalledWith(318);
    expect(engine.duration).toBe(159);

    // Before expected + 0.6s grace margin -> track keeps playing
    deckA.currentTime = 159.2;
    deckA.ontimeupdate?.();
    expect(onEnded).not.toHaveBeenCalled();
    expect(engine.isPlaying).toBe(true);

    // Past expected + 0.6s grace margin -> cuts silent tail and fires onEnded exactly once
    deckA.currentTime = 159.8;
    deckA.ontimeupdate?.();
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(engine.isPlaying).toBe(false);
    expect(deckA.paused).toBe(true);

    // Repeated ticks must not double-fire onEnded
    deckA.currentTime = 162;
    deckA.ontimeupdate?.();
    expect(onEnded).toHaveBeenCalledTimes(1);

    // Direct visual fallback works without AnalyserNode
    expect(engine.getFrequencyData().length).toBe(128);
    expect(engine.getTimeDomainData().length).toBe(256);

    engine.stop();
  });

  it('plays AudioBuffer sources with A-B loop jump, ended callback, and clean stop', async () => {
    const engine = await createEngine();
    await engine.init();

    const onEnded = vi.fn();
    engine.setOnEnded(onEnded);

    const fakeBuf = new FakeAudioBuffer(2, 48000 * 60, 48000) as unknown as AudioBuffer;
    await engine.playBuffer(fakeBuf, 5);
    expect(engine.isPlaying).toBe(true);
    expect(engine.duration).toBe(60);

    const srcNode = contexts[0].createdBufferSources[0];
    expect(srcNode.startedAt).toBe(5);

    engine.setAbLoop(10, 20, true);
    engine.clearAbLoop();

    // Natural buffer end triggers onEnded
    srcNode.onended?.();
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(engine.isPlaying).toBe(false);

    engine.stop();
  });

  it('primes Web Audio decks safely without pausing or resetting an active blob: deck if SILENT_WAV resolves late', async () => {
    const engine = await createEngine();

    const silentResolvers: Array<() => void> = [];
    let callNum = 0;

    // Defer SILENT_WAV play() promise on deckA to simulate slow data: URI decode in WebKit
    FakeAudioElement.nextPlayImpl = async () => {
      callNum += 1;
      await new Promise<void>((res) => {
        silentResolvers.push(res);
      });
    };

    // Synchronously prime inside click gesture
    engine.primeForUserGesture();
    expect(engine.isInitialized).toBe(true);
    expect(FakeAudioElement.instances).toHaveLength(2);
    const deckA = FakeAudioElement.instances[0];
    const deckB = FakeAudioElement.instances[1];

    // Second prime call while priming must be a no-op (never re-trigger play on same deck)
    const deckAPlayCallsAfterFirstPrime = deckA.playCalls;
    engine.primeForUserGesture();
    expect(deckA.playCalls).toBe(deckAPlayCallsAfterFirstPrime);

    // Real offline blob: URL loads and starts playing BEFORE SILENT_WAV settles
    const blobUrl = 'blob:https://echolith.web.app/offline-track-1';
    await engine.playURL(blobUrl, 'cut');
    expect(engine.isPlaying).toBe(true);
    expect(deckA.src).toBe(blobUrl);
    expect(deckA.paused).toBe(false);

    // Now stale SILENT_WAV promise from deckA resolves late: MUST NOT pause or touch deckA
    const pauseCallsBefore = deckA.pauseCalls;
    for (const resolveSilent of silentResolvers) {
      resolveSilent();
    }
    await Promise.resolve();
    await Promise.resolve();

    expect(callNum).toBe(1);
    expect(deckA.src).toBe(blobUrl);
    expect(deckA.paused).toBe(false);
    expect(deckA.pauseCalls).toBe(pauseCallsBefore);
    expect(deckB.paused).toBe(true);
    expect(engine.isPlaying).toBe(true);

    engine.stop();
  });
});
