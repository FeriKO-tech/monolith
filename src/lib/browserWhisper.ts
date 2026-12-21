// ECHOLITH - Lazy On-Device Browser Whisper STT (ONNX Runtime Web: WebGPU -> WASM q8)
// Strictly client-only with dynamic import('@huggingface/transformers') so zero ML runtime
// or model weights ever enter the initial page bundle.
'use client';

import { logger } from './logger';
import type {
  SttLanguage,
  SttLanguageSelection,
  WhisperModelQuality,
} from './voiceSearchHeuristic';

export interface WhisperModelMeta {
  quality: WhisperModelQuality;
  id: string;
  approxSizeMb: number;
}

// Strictly multilingual models ONLY (never *.en) so RU / UK / EN and mixed artist/song titles work.
export const WHISPER_MODELS: Record<WhisperModelQuality, WhisperModelMeta> = {
  tiny: {
    quality: 'tiny',
    id: 'onnx-community/whisper-tiny',
    approxSizeMb: 45,
  },
  base: {
    quality: 'base',
    id: 'onnx-community/whisper-base',
    approxSizeMb: 80,
  },
};

export type BrowserWhisperDevice = 'webgpu' | 'wasm';

export interface BrowserWhisperProgress {
  phase: 'loading_model' | 'transcribing';
  percent: number;
  approxSizeMb: number;
  cached: boolean;
}

export interface BrowserWhisperTranscribeOptions {
  audio: Float32Array | Blob;
  lang: SttLanguageSelection;
  quality?: WhisperModelQuality;
  signal?: AbortSignal;
  onProgress?: (progress: BrowserWhisperProgress) => void;
}

export interface BrowserWhisperResult {
  ok: boolean;
  text?: string;
  engine: 'browser-whisper';
  device: BrowserWhisperDevice;
  model: WhisperModelQuality;
  reason?: 'empty' | 'aborted' | 'error';
  errorDetail?: string;
}

type AsrPipelineCallable = (
  audio: Float32Array,
  options?: {
    task?: 'transcribe' | 'translate';
    language?: string;
    chunk_length_s?: number;
    stride_length_s?: number;
    return_timestamps?: boolean;
  }
) => Promise<{ text?: string } | Array<{ text?: string }>>;

interface CachedPipelineEntry {
  pipeline: AsrPipelineCallable;
  device: BrowserWhisperDevice;
}

interface ProgressEventLike {
  status?: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
}

const WHISPER_LANGUAGE_NAME: Record<SttLanguage, string> = {
  ru: 'russian',
  uk: 'ukrainian',
  en: 'english',
};

const NON_SPEECH_HALLUCINATION_RE =
  /^[\s.,!?;:\-_*~]*[\[\(]\s*(?:blank_audio|silence|music|applause|laughter|noise|inaudible|музыка|тишина|аплодисменты|смех)\s*[\]\)][\s.,!?;:\-_*~]*$/i;

const TARGET_SAMPLE_RATE = 16_000;

const loadedPipelines = new Map<WhisperModelQuality, CachedPipelineEntry>();
const inFlightLoads = new Map<
  string,
  {
    promise: Promise<CachedPipelineEntry>;
    listeners: Set<(pct: number) => void>;
    lastPercent: number;
  }
>();

let webGpuDisabledForSession = false;

export function getWhisperModelMeta(quality: WhisperModelQuality = 'tiny'): WhisperModelMeta {
  return WHISPER_MODELS[quality] || WHISPER_MODELS.tiny;
}

export function isBrowserWhisperModelCachedInMemory(quality: WhisperModelQuality = 'tiny'): boolean {
  return loadedPipelines.has(quality);
}

async function detectWebGpuSupport(): Promise<boolean> {
  if (webGpuDisabledForSession) return false;
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & {
    gpu?: { requestAdapter?: () => Promise<unknown | null> };
  };
  if (!nav.gpu || typeof nav.gpu.requestAdapter !== 'function') {
    return false;
  }
  try {
    const adapter = await Promise.race([
      nav.gpu.requestAdapter(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
    ]);
    return Boolean(adapter);
  } catch {
    return false;
  }
}

function createAbortError(): Error {
  const err = new Error('Browser Whisper aborted');
  err.name = 'AbortError';
  return err;
}

function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createAbortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function resampleFloat32Linear(
  input: Float32Array,
  fromRate: number,
  toRate: number
): Float32Array {
  if (!Number.isFinite(fromRate) || fromRate <= 0 || fromRate === toRate || input.length === 0) {
    return input;
  }
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.min(input.length - 1, Math.floor(srcPos));
    const idx1 = Math.min(input.length - 1, idx0 + 1);
    const frac = srcPos - idx0;
    output[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
  }
  return output;
}

/**
 * Pure-JS fast decoder for 16-bit PCM WAV blobs (zero AudioContext overhead for our 16 kHz mono WAV).
 * Returns null if the buffer is not a standard PCM16 WAV (caller falls back to Web Audio decodeAudioData).
 */
function parsePcm16WavTo16kFloat32(buffer: ArrayBuffer): Float32Array | null {
  if (buffer.byteLength < 44) return null;
  const view = new DataView(buffer);
  const tag = (offset: number) =>
    String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3)
    );

  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;

  let offset = 12;
  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buffer.byteLength) {
    const chunkId = tag(offset);
    const chunkSize = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;

    if (chunkId === 'fmt ' && chunkSize >= 16 && bodyStart + 16 <= buffer.byteLength) {
      audioFormat = view.getUint16(bodyStart, true);
      numChannels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitsPerSample = view.getUint16(bodyStart + 14, true);
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, buffer.byteLength - bodyStart);
      break;
    }

    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (
    audioFormat !== 1 ||
    numChannels < 1 ||
    bitsPerSample !== 16 ||
    sampleRate <= 0 ||
    dataOffset < 0 ||
    dataSize < 2
  ) {
    return null;
  }

  const bytesPerFrame = numChannels * 2;
  const frameCount = Math.floor(dataSize / bytesPerFrame);
  if (frameCount <= 0) return null;

  const mono = new Float32Array(frameCount);
  let pos = dataOffset;
  for (let i = 0; i < frameCount; i++) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      sum += view.getInt16(pos, true) / 32768;
      pos += 2;
    }
    mono[i] = numChannels > 1 ? sum / numChannels : sum;
  }

  return sampleRate === TARGET_SAMPLE_RATE
    ? mono
    : resampleFloat32Linear(mono, sampleRate, TARGET_SAMPLE_RATE);
}

async function decodeAudioInputTo16kFloat32(input: Float32Array | Blob): Promise<Float32Array> {
  if (input instanceof Float32Array) {
    return input;
  }

  const arrayBuffer = await input.arrayBuffer();
  const wavFast = parsePcm16WavTo16kFloat32(arrayBuffer);
  if (wavFast) return wavFast;

  if (typeof window === 'undefined') {
    throw new Error('Audio decoding requires browser environment');
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('AudioContext unavailable for non-WAV decoding');
  }

  const ctx = new AudioCtx({ sampleRate: TARGET_SAMPLE_RATE });
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const channels = decoded.numberOfChannels;
    const len = decoded.length;
    const mono = new Float32Array(len);
    for (let ch = 0; ch < channels; ch++) {
      const chData = decoded.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        mono[i] += chData[i] / channels;
      }
    }
    return decoded.sampleRate === TARGET_SAMPLE_RATE
      ? mono
      : resampleFloat32Linear(mono, decoded.sampleRate, TARGET_SAMPLE_RATE);
  } finally {
    await ctx.close().catch(() => {});
  }
}

async function loadWhisperPipeline(
  quality: WhisperModelQuality,
  forceWasm: boolean,
  onPercent?: (pct: number) => void,
  signal?: AbortSignal
): Promise<CachedPipelineEntry> {
  if (signal?.aborted) throw createAbortError();

  const existing = loadedPipelines.get(quality);
  if (existing && (!forceWasm || existing.device === 'wasm')) {
    onPercent?.(100);
    return existing;
  }

  const key = `${quality}:${forceWasm ? 'wasm' : 'auto'}`;
  const inFlight = inFlightLoads.get(key);
  if (inFlight) {
    if (onPercent) {
      inFlight.listeners.add(onPercent);
      onPercent(inFlight.lastPercent);
    }
    try {
      return await awaitWithAbort(inFlight.promise, signal);
    } finally {
      if (onPercent) inFlight.listeners.delete(onPercent);
    }
  }

  const listeners = new Set<(pct: number) => void>();
  if (onPercent) listeners.add(onPercent);

  const tracker = {
    promise: null as unknown as Promise<CachedPipelineEntry>,
    listeners,
    lastPercent: 0,
  };

  const notify = (pct: number) => {
    const clamped = Math.max(tracker.lastPercent, Math.min(100, Math.round(pct)));
    if (clamped === tracker.lastPercent && clamped !== 0) return;
    tracker.lastPercent = clamped;
    for (const fn of tracker.listeners) {
      try {
        fn(clamped);
      } catch {}
    }
  };

  const loadPromise = (async (): Promise<CachedPipelineEntry> => {
    const meta = getWhisperModelMeta(quality);
    // Strictly lazy dynamic import so Transformers.js & ONNX Runtime Web never enter the initial JS bundle
    const transformers = await import('@huggingface/transformers');
    const { env, pipeline } = transformers;

    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    env.useBrowserCache = true;
    if ('useWasmCache' in env) {
      env.useWasmCache = true;
    }

    const fileMap = new Map<string, { loaded: number; total: number }>();

    const handleProgress = (info: ProgressEventLike) => {
      if (!info || typeof info !== 'object') return;
      if (info.status === 'ready') {
        notify(100);
        return;
      }
      if (info.status === 'progress_total' && typeof info.progress === 'number') {
        notify(info.progress);
        return;
      }
      if (info.status === 'progress' && info.file) {
        const loaded = typeof info.loaded === 'number' ? info.loaded : 0;
        const total = typeof info.total === 'number' ? info.total : 0;
        if (total > 0) {
          fileMap.set(info.file, { loaded: Math.min(loaded, total), total });
          let sumLoaded = 0;
          let sumTotal = 0;
          for (const entry of fileMap.values()) {
            sumLoaded += entry.loaded;
            sumTotal += entry.total;
          }
          if (sumTotal > 0) {
            notify((sumLoaded / sumTotal) * 100);
          }
        } else if (typeof info.progress === 'number') {
          notify(info.progress);
        }
      } else if (info.status === 'done' && info.file) {
        const prev = fileMap.get(info.file);
        if (prev && prev.total > 0) {
          fileMap.set(info.file, { loaded: prev.total, total: prev.total });
          let sumLoaded = 0;
          let sumTotal = 0;
          for (const entry of fileMap.values()) {
            sumLoaded += entry.loaded;
            sumTotal += entry.total;
          }
          if (sumTotal > 0) {
            notify((sumLoaded / sumTotal) * 100);
          }
        }
      }
    };

    const createForDevice = async (device: BrowserWhisperDevice): Promise<CachedPipelineEntry> => {
      const asr = await pipeline('automatic-speech-recognition', meta.id, {
        device,
        dtype: 'q8',
        progress_callback: handleProgress,
      });
      return {
        pipeline: asr as unknown as AsrPipelineCallable,
        device,
      };
    };

    const canTryWebGpu = !forceWasm && (await detectWebGpuSupport());
    let entry: CachedPipelineEntry;

    if (canTryWebGpu) {
      try {
        entry = await createForDevice('webgpu');
      } catch (err) {
        logger.debug('[STT] Browser Whisper WebGPU init failed, falling back to WASM:', err);
        webGpuDisabledForSession = true;
        entry = await createForDevice('wasm');
      }
    } else {
      entry = await createForDevice('wasm');
    }

    notify(100);
    loadedPipelines.set(quality, entry);
    return entry;
  })();

  tracker.promise = loadPromise;
  inFlightLoads.set(key, tracker);

  try {
    return await awaitWithAbort(loadPromise, signal);
  } finally {
    if (onPercent) tracker.listeners.delete(onPercent);
    loadPromise.finally(() => {
      if (inFlightLoads.get(key) === tracker) {
        inFlightLoads.delete(key);
      }
    });
  }
}

function normalizeWhisperTranscript(raw: unknown): string {
  let text = '';
  if (Array.isArray(raw)) {
    text = raw
      .map((item) => (item && typeof item.text === 'string' ? item.text : ''))
      .join(' ');
  } else if (raw && typeof raw === 'object' && typeof (raw as { text?: unknown }).text === 'string') {
    text = (raw as { text: string }).text;
  }
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned || NON_SPEECH_HALLUCINATION_RE.test(cleaned)) {
    return '';
  }
  return cleaned;
}

/**
 * Lazily loads multilingual Whisper (`tiny` ~45 MB or `base` ~80 MB q8) in the browser
 * via `@huggingface/transformers`, caches weights in Cache API, and transcribes 16 kHz mono audio.
 * Automatically falls back from WebGPU to WASM on any WebGPU error.
 */
export async function transcribeWithBrowserWhisper(
  options: BrowserWhisperTranscribeOptions
): Promise<BrowserWhisperResult> {
  const quality: WhisperModelQuality = options.quality || 'tiny';
  const meta = getWhisperModelMeta(quality);
  const signal = options.signal;

  if (signal?.aborted) {
    return {
      ok: false,
      engine: 'browser-whisper',
      device: 'wasm',
      model: quality,
      reason: 'aborted',
    };
  }

  const alreadyCached = isBrowserWhisperModelCachedInMemory(quality);
  const emitProgress = (phase: 'loading_model' | 'transcribing', percent: number) => {
    if (signal?.aborted) return;
    options.onProgress?.({
      phase,
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      approxSizeMb: meta.approxSizeMb,
      cached: alreadyCached,
    });
  };

  let entry: CachedPipelineEntry;
  try {
    emitProgress('loading_model', alreadyCached ? 100 : 0);
    entry = await loadWhisperPipeline(
      quality,
      false,
      (pct) => emitProgress('loading_model', pct),
      signal
    );
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError' || signal?.aborted) {
      return {
        ok: false,
        engine: 'browser-whisper',
        device: 'wasm',
        model: quality,
        reason: 'aborted',
      };
    }
    return {
      ok: false,
      engine: 'browser-whisper',
      device: 'wasm',
      model: quality,
      reason: 'error',
      errorDetail: err instanceof Error ? err.message : 'model_load_failed',
    };
  }

  if (signal?.aborted) {
    return {
      ok: false,
      engine: 'browser-whisper',
      device: entry.device,
      model: quality,
      reason: 'aborted',
    };
  }

  emitProgress('transcribing', 100);

  const runInference = async (target: CachedPipelineEntry): Promise<string> => {
    const pcm16k = await decodeAudioInputTo16kFloat32(options.audio);
    if (signal?.aborted) throw createAbortError();
    if (pcm16k.length < TARGET_SAMPLE_RATE * 0.12) {
      return '';
    }
    const callOptions: {
      task: 'transcribe';
      chunk_length_s: number;
      stride_length_s: number;
      language?: string;
    } = {
      task: 'transcribe',
      chunk_length_s: 30,
      stride_length_s: 5,
    };
    if (options.lang !== 'auto') {
      callOptions.language = WHISPER_LANGUAGE_NAME[options.lang];
    }
    const output = await awaitWithAbort(target.pipeline(pcm16k, callOptions), signal);
    return normalizeWhisperTranscript(output);
  };

  try {
    const text = await runInference(entry);
    if (signal?.aborted) {
      return {
        ok: false,
        engine: 'browser-whisper',
        device: entry.device,
        model: quality,
        reason: 'aborted',
      };
    }
    if (!text) {
      return {
        ok: false,
        engine: 'browser-whisper',
        device: entry.device,
        model: quality,
        reason: 'empty',
      };
    }
    return {
      ok: true,
      text,
      engine: 'browser-whisper',
      device: entry.device,
      model: quality,
    };
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError' || signal?.aborted) {
      return {
        ok: false,
        engine: 'browser-whisper',
        device: entry.device,
        model: quality,
        reason: 'aborted',
      };
    }

    // If WebGPU inference failed at runtime (e.g. broken shader/driver), transparently retry once on WASM q8
    if (entry.device === 'webgpu') {
      logger.debug('[STT] Browser Whisper WebGPU inference failed, retrying on WASM:', err);
      webGpuDisabledForSession = true;
      loadedPipelines.delete(quality);
      try {
        const wasmEntry = await loadWhisperPipeline(quality, true, undefined, signal);
        const text = await runInference(wasmEntry);
        if (signal?.aborted) {
          return {
            ok: false,
            engine: 'browser-whisper',
            device: 'wasm',
            model: quality,
            reason: 'aborted',
          };
        }
        if (!text) {
          return {
            ok: false,
            engine: 'browser-whisper',
            device: 'wasm',
            model: quality,
            reason: 'empty',
          };
        }
        return {
          ok: true,
          text,
          engine: 'browser-whisper',
          device: 'wasm',
          model: quality,
        };
      } catch (wasmErr) {
        if ((wasmErr as { name?: string })?.name === 'AbortError' || signal?.aborted) {
          return {
            ok: false,
            engine: 'browser-whisper',
            device: 'wasm',
            model: quality,
            reason: 'aborted',
          };
        }
        return {
          ok: false,
          engine: 'browser-whisper',
          device: 'wasm',
          model: quality,
          reason: 'error',
          errorDetail: wasmErr instanceof Error ? wasmErr.message : 'wasm_inference_failed',
        };
      }
    }

    return {
      ok: false,
      engine: 'browser-whisper',
      device: entry.device,
      model: quality,
      reason: 'error',
      errorDetail: err instanceof Error ? err.message : 'inference_failed',
    };
  }
}
