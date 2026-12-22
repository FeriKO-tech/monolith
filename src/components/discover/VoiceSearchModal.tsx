'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence, useDragControls } from 'framer-motion';
import {
  Mic,
  AudioLines,
  Upload,
  X,
  Loader2,
  Play,
  Search,
  Sparkles,
  AlertCircle,
  RotateCcw,
  Square,
  Quote,
} from 'lucide-react';
import { useMonolithStore, type TrackItem } from '@/lib/store';
import { resolveApiUrl, isLocalOrigin } from '@/lib/streamNode';
import {
  classifyNativeSpeechError,
  getSpeechRecognitionLocale,
  normalizeSttLanguageSelection,
  parseTranscribeApiResponse,
  routeVoiceTranscript,
  selectSpeakSttEngine,
  type SpeakEngineContext,
  type SpeakEnginePreference,
  type SttLanguage,
  type SttLanguageSelection,
  type VoiceSearchRouteDecision,
  type WhisperModelQuality,
} from '@/lib/voiceSearchHeuristic';
import {
  isNativeSpeechPluginAvailable,
  startNativeSpeechRecognition,
  stopNativeSpeechSession,
} from '@/lib/nativeSpeech';
import type { BrowserWhisperProgress } from '@/lib/browserWhisper';
import { getCapacitorPlatform, isDesktopApp } from '@/lib/platform';
import { useMediaQuery } from '@/hooks/useClientEnv';
import { pickBestTrackMatch } from '@/lib/trackMatchScore';
import { triggerHaptic } from '@/lib/haptics';
import { CoverArt } from '@/components/ui/CoverArt';
import { useTranslation } from '@/lib/i18n';

interface VoiceSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmitQuery: (query: string, mode: 'search' | 'lyrics') => void;
}

type VoiceModalTab = 'speak' | 'recognize';

interface RecognizedTrackState {
  title: string;
  artist: string;
  album?: string;
  coverUrl?: string;
  playableTrack: TrackItem | null;
}

interface SpeechErrorState {
  message: string;
  tone: 'error' | 'hint';
  suggestRecognizeTab?: boolean;
}

type RecognizeFailureKind =
  | 'not_found'
  | 'engine_unavailable'
  | 'busy'
  | 'too_large'
  | 'node_offline'
  | 'mic_insecure_context'
  | 'mic_denied'
  | 'mic_not_found'
  | 'mic_busy'
  | 'mic_unavailable'
  | 'mic_other';

interface RecognizeErrorState {
  kind: RecognizeFailureKind;
  detail?: string;
}

const MAX_UPLOAD_BYTES = Math.floor(2.5 * 1024 * 1024);
const RECORD_MAX_SECONDS = 7;
const PCM_FALLBACK_TARGET_RATE = 16_000;
const NATIVE_SPEECH_BROKEN_STORAGE_KEY = 'monolith_native_speech_broken_v1';
const VOICE_STT_LANG_STORAGE_KEY = 'monolith_voice_stt_lang_v1';
const VOICE_STT_ENGINE_STORAGE_KEY = 'monolith_voice_stt_engine_v1';
const VOICE_WHISPER_MODEL_STORAGE_KEY = 'monolith_voice_whisper_model_v1';

function detectHintSttLanguage(uiLocale: string): SttLanguage {
  const normUi = (uiLocale || '').trim().toLowerCase();
  if (normUi.startsWith('ru')) return 'ru';
  if (normUi.startsWith('uk') || normUi.startsWith('ua')) return 'uk';
  if (typeof navigator !== 'undefined') {
    const langs = [
      ...(Array.isArray(navigator.languages) ? navigator.languages : []),
      navigator.language || '',
    ];
    for (const entry of langs) {
      const lower = (entry || '').trim().toLowerCase();
      if (lower.startsWith('ru')) return 'ru';
      if (lower.startsWith('uk') || lower.startsWith('ua')) return 'uk';
    }
  }
  return 'en';
}

function loadSavedSpeechLang(): SttLanguageSelection {
  if (typeof window === 'undefined') return 'auto';
  try {
    const saved = localStorage.getItem(VOICE_STT_LANG_STORAGE_KEY);
    if (saved) return normalizeSttLanguageSelection(saved);
  } catch {}
  return 'auto';
}

function loadSavedSpeakEnginePref(): SpeakEnginePreference {
  if (typeof window === 'undefined') return 'on_device';
  try {
    const saved = localStorage.getItem(VOICE_STT_ENGINE_STORAGE_KEY);
    if (saved === 'server' || saved === 'on_device') return saved;
  } catch {}
  return 'on_device';
}

function loadSavedWhisperModel(): WhisperModelQuality {
  if (typeof window === 'undefined') return 'tiny';
  try {
    const saved = localStorage.getItem(VOICE_WHISPER_MODEL_STORAGE_KEY);
    if (saved === 'base' || saved === 'tiny') return saved;
  } catch {}
  return 'tiny';
}

let nativeSpeechBrokenInMemory = false;

function isNativeSpeechBroken(): boolean {
  if (nativeSpeechBrokenInMemory) return true;
  if (typeof window === 'undefined') return false;
  try {
    if (sessionStorage.getItem(NATIVE_SPEECH_BROKEN_STORAGE_KEY) === '1') {
      nativeSpeechBrokenInMemory = true;
      return true;
    }
  } catch {}
  return false;
}

function markNativeSpeechBroken(): void {
  nativeSpeechBrokenInMemory = true;
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(NATIVE_SPEECH_BROKEN_STORAGE_KEY, '1');
  } catch {}
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onresult: ((event: {
    resultIndex: number;
    results: ArrayLike<{
      isFinal: boolean;
      0?: { transcript?: string };
    }>;
  }) => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function pickRecorderMimeType(): string {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return '';
  const ua = navigator.userAgent || '';
  const isSafariLike = /Safari/i.test(ua) && !/Chrome|Chromium|Android/i.test(ua);
  const candidates = isSafariLike
    ? ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
    : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {}
  }
  return '';
}

function downsampleMonoFloat32(
  chunks: Float32Array[],
  inputSampleRate: number,
  targetSampleRate: number
): Float32Array {
  let totalLength = 0;
  for (const c of chunks) totalLength += c.length;
  if (totalLength === 0) return new Float32Array(0);

  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }

  if (!Number.isFinite(inputSampleRate) || inputSampleRate <= targetSampleRate) {
    return merged;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outLength = Math.max(1, Math.floor(merged.length / ratio));
  const out = new Float32Array(outLength);

  let outIdx = 0;
  let inOffset = 0;
  while (outIdx < outLength) {
    const nextOffset = Math.min(merged.length, Math.round((outIdx + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let i = inOffset; i < nextOffset; i++) {
      sum += merged[i];
      count += 1;
    }
    out[outIdx] = count > 0 ? sum / count : merged[Math.min(inOffset, merged.length - 1)];
    outIdx += 1;
    inOffset = nextOffset;
  }
  return out;
}

function conditionSpeechSamples(samples: Float32Array, sampleRate: number): Float32Array {
  if (samples.length === 0) return samples;

  // 1. 80 Hz 1-pole high-pass filter removes DC offset and low-frequency mic rumble
  const rc = 1 / (2 * Math.PI * 80);
  const dt = 1 / Math.max(8_000, sampleRate);
  const alpha = rc / (rc + dt);
  const filtered = new Float32Array(samples.length);
  let prevIn = samples[0];
  let prevOut = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const cur = samples[i];
    const y = alpha * (prevOut + cur - prevIn);
    prevIn = cur;
    prevOut = y;
    filtered[i] = y;
    const abs = Math.abs(y);
    if (abs > peak) peak = abs;
  }

  // 2. Trim dead leading/trailing silence while keeping 180 ms speech padding
  let trimmed: Float32Array = filtered;
  if (peak > 0.012 && filtered.length > sampleRate * 0.45) {
    const threshold = Math.max(0.008, peak * 0.045);
    let firstActive = -1;
    let lastActive = -1;
    for (let i = 0; i < filtered.length; i++) {
      if (Math.abs(filtered[i]) >= threshold) {
        if (firstActive === -1) firstActive = i;
        lastActive = i;
      }
    }
    if (firstActive !== -1 && lastActive > firstActive) {
      const pad = Math.round(sampleRate * 0.18);
      const start = Math.max(0, firstActive - pad);
      const end = Math.min(filtered.length, lastActive + pad);
      if (end - start >= Math.round(sampleRate * 0.25)) {
        trimmed = filtered.subarray(start, end);
      }
    }
  }

  // 3. Gentle peak normalization for quiet microphones (never amplify pure silence)
  if (peak >= 0.008 && peak < 0.72) {
    const gain = Math.min(10, 0.8 / peak);
    const out = new Float32Array(trimmed.length);
    for (let i = 0; i < trimmed.length; i++) {
      const scaled = trimmed[i] * gain;
      out[i] = Math.abs(scaled) > 0.96 ? Math.tanh(scaled) : scaled;
    }
    return out;
  }

  return trimmed;
}

/**
 * Lightweight 16-bit mono PCM -> WAV encoder (~160-224 KB for 5-7s @ 16 kHz)
 * with speech conditioning (80 Hz HPF + silence trim + gentle peak gain) for high STT accuracy.
 */
function encodeMonoPcmToWavBlob(
  chunks: Float32Array[],
  inputSampleRate: number,
  targetSampleRate = PCM_FALLBACK_TARGET_RATE,
  enhanceForSpeech = false
): Blob {
  const effectiveRate =
    Number.isFinite(inputSampleRate) && inputSampleRate > 0
      ? Math.min(inputSampleRate, targetSampleRate)
      : targetSampleRate;
  const downsampled = downsampleMonoFloat32(chunks, inputSampleRate, effectiveRate);
  const samples = enhanceForSpeech
    ? conditionSpeechSamples(downsampled, effectiveRate)
    : downsampled;
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (pos: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(pos + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, Math.round(effectiveRate), true);
  view.setUint32(28, Math.round(effectiveRate) * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let pos = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    pos += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function buildSpeakEngineContext(params: {
  nativeCapacitorFailed: boolean;
  browserWhisperFailed: boolean;
  webSpeechBroken: boolean;
  preference: SpeakEnginePreference;
  overrides?: Partial<SpeakEngineContext>;
}): SpeakEngineContext {
  const capPlatform = getCapacitorPlatform();
  const inNativeShell = capPlatform !== 'web' || isDesktopApp();
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number })
      : undefined;
  const deviceMemoryGb =
    typeof nav?.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory)
      ? nav.deviceMemory
      : null;
  const ua = nav?.userAgent || '';
  const isMobileDevice =
    capPlatform === 'android' ||
    capPlatform === 'ios' ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(ua);

  return {
    hasNativeCapacitorSpeech: isNativeSpeechPluginAvailable(),
    nativeCapacitorFailed: params.nativeCapacitorFailed,
    isNativeShell: inNativeShell,
    hasWebSpeechApi: Boolean(getSpeechRecognitionCtor()),
    webSpeechBroken: params.webSpeechBroken,
    preference: params.preference,
    deviceMemoryGb,
    isMobileDevice,
    browserWhisperFailed: params.browserWhisperFailed,
    ...params.overrides,
  };
}

export const VoiceSearchModal: React.FC<VoiceSearchModalProps> = ({
  isOpen,
  onClose,
  onSubmitQuery,
}) => {
  if (!isOpen || typeof document === 'undefined') return null;
  return <VoiceSearchModalContent onClose={onClose} onSubmitQuery={onSubmitQuery} />;
};

const VoiceSearchModalContent: React.FC<Omit<VoiceSearchModalProps, 'isOpen'>> = ({
  onClose,
  onSubmitQuery,
}) => {
  const { t, locale } = useTranslation();
  const dragControls = useDragControls();
  const playTrack = useMonolithStore((s) => s.playTrack);
  const streamNodeStatus = useMonolithStore((s) => s.streamNodeStatus);

  const isMobileViewport = useMediaQuery('(max-width: 767px)', false);
  const [activeTab, setActiveTab] = useState<VoiceModalTab>('speak');
  const [speechLang, setSpeechLang] = useState<SttLanguageSelection>(() => loadSavedSpeechLang());
  const [speakEnginePref, setSpeakEnginePref] = useState<SpeakEnginePreference>(() =>
    loadSavedSpeakEnginePref()
  );
  const [whisperModel, setWhisperModel] = useState<WhisperModelQuality>(() =>
    loadSavedWhisperModel()
  );
  const [webSpeechBrokenUi, setWebSpeechBrokenUi] = useState<boolean>(() =>
    isNativeSpeechBroken()
  );
  const [nativeCapFailedUi, setNativeCapFailedUi] = useState(false);
  const [browserWhisperFailedUi, setBrowserWhisperFailedUi] = useState(false);

  // Tab 1: Voice-to-Text state (Native Capacitor -> Web Speech -> Browser Whisper -> Server STT)
  const [isListeningSpeech, setIsListeningSpeech] = useState(false);
  const [isListeningNativeCap, setIsListeningNativeCap] = useState(false);
  const [isRecordingSpeakFallback, setIsRecordingSpeakFallback] = useState(false);
  const [isTranscribingSpeech, setIsTranscribingSpeech] = useState(false);
  const [whisperProgress, setWhisperProgress] = useState<BrowserWhisperProgress | null>(null);
  const [speakElapsedSec, setSpeakElapsedSec] = useState(0);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [speechDecision, setSpeechDecision] = useState<VoiceSearchRouteDecision | null>(null);
  const [speechError, setSpeechError] = useState<SpeechErrorState | null>(null);

  // Tab 2: Audio Recognition / Voice Note state (completely isolated from Tab 1)
  const [isRecordingAudio, setIsRecordingAudio] = useState(false);
  const [recordElapsedSec, setRecordElapsedSec] = useState(0);
  const [isAnalyzingAudio, setIsAnalyzingAudio] = useState(false);
  const [recognized, setRecognized] = useState<RecognizedTrackState | null>(null);
  const [recognizeError, setRecognizeError] = useState<RecognizeErrorState | null>(null);

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const manualSpeechStopRef = useRef(false);
  const isListeningNativeCapRef = useRef(false);
  const nativeCapacitorFailedRef = useRef(false);
  const browserWhisperFailedRef = useRef(false);
  const speakDispatchTargetRef = useRef<'browser_whisper' | 'server_stt'>('server_stt');
  const autoRouteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const micAudioCtxRef = useRef<AudioContext | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const pcmProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const pcmSinkGainRef = useRef<GainNode | null>(null);
  const pcmChunksRef = useRef<Float32Array[]>([]);
  const pcmActiveRef = useRef(false);
  const pcmSampleRateRef = useRef(44_100);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordAutoStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pcmTailStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const requestAbortRef = useRef<AbortController | null>(null);
  const shouldUploadOnStopRef = useRef(true);
  const recordingPurposeRef = useRef<'speak' | 'recognize'>('recognize');

  const pauseActivePlaybackIfNeeded = useCallback(() => {
    const state = useMonolithStore.getState();
    if (state.isPlaying) {
      void state.togglePlay();
    }
  }, []);

  const getSpeakEngineContext = useCallback(
    (overrides?: Partial<SpeakEngineContext>): SpeakEngineContext =>
      buildSpeakEngineContext({
        nativeCapacitorFailed: nativeCapacitorFailedRef.current || nativeCapFailedUi,
        browserWhisperFailed: browserWhisperFailedRef.current || browserWhisperFailedUi,
        webSpeechBroken: isNativeSpeechBroken() || webSpeechBrokenUi,
        preference: speakEnginePref,
        overrides,
      }),
    [browserWhisperFailedUi, nativeCapFailedUi, speakEnginePref, webSpeechBrokenUi]
  );

  const stopWebSpeechRecognition = useCallback(() => {
    manualSpeechStopRef.current = true;
    if (autoRouteTimerRef.current) {
      clearTimeout(autoRouteTimerRef.current);
      autoRouteTimerRef.current = null;
    }
    try {
      recognitionRef.current?.abort();
    } catch {}
    recognitionRef.current = null;
    setIsListeningSpeech(false);
  }, []);

  const stopAllSpeechSessions = useCallback(
    (options?: { cancelNative?: boolean; forceNative?: boolean }) => {
      stopWebSpeechRecognition();
      if (isListeningNativeCapRef.current || options?.cancelNative) {
        const shouldCancel = options?.cancelNative !== false;
        if (shouldCancel) {
          isListeningNativeCapRef.current = false;
          setIsListeningNativeCap(false);
          setIsListeningSpeech(false);
        }
        void stopNativeSpeechSession({
          force: Boolean(options?.forceNative),
          cancel: shouldCancel,
        });
      }
    },
    [stopWebSpeechRecognition]
  );

  const cleanupMicResources = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (recordTimerRef.current) {
      clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (recordAutoStopRef.current) {
      clearTimeout(recordAutoStopRef.current);
      recordAutoStopRef.current = null;
    }
    if (pcmTailStopTimerRef.current) {
      clearTimeout(pcmTailStopTimerRef.current);
      pcmTailStopTimerRef.current = null;
    }
    if (pcmProcessorRef.current) {
      try {
        pcmProcessorRef.current.onaudioprocess = null;
        pcmProcessorRef.current.disconnect();
      } catch {}
      pcmProcessorRef.current = null;
    }
    if (pcmSinkGainRef.current) {
      try {
        pcmSinkGainRef.current.disconnect();
      } catch {}
      pcmSinkGainRef.current = null;
    }
    pcmActiveRef.current = false;
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((tr) => {
        try {
          tr.stop();
        } catch {}
      });
      mediaStreamRef.current = null;
    }
    micAnalyserRef.current = null;
    if (micAudioCtxRef.current) {
      micAudioCtxRef.current.close().catch(() => {});
      micAudioCtxRef.current = null;
    }
  }, []);

  const abortHardwareOnly = useCallback(() => {
    manualSpeechStopRef.current = true;
    if (autoRouteTimerRef.current) {
      clearTimeout(autoRouteTimerRef.current);
      autoRouteTimerRef.current = null;
    }
    try {
      recognitionRef.current?.abort();
    } catch {}
    recognitionRef.current = null;
    isListeningNativeCapRef.current = false;
    void stopNativeSpeechSession({ force: true, cancel: true });
    shouldUploadOnStopRef.current = false;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {}
    }
    mediaRecorderRef.current = null;
    pcmChunksRef.current = [];
    recordChunksRef.current = [];
    cleanupMicResources();
    requestAbortRef.current?.abort();
    requestAbortRef.current = null;
  }, [cleanupMicResources]);

  const abortAllActivity = useCallback(() => {
    stopAllSpeechSessions({ cancelNative: true, forceNative: true });
    shouldUploadOnStopRef.current = false;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {}
    }
    mediaRecorderRef.current = null;
    pcmChunksRef.current = [];
    recordChunksRef.current = [];
    cleanupMicResources();
    requestAbortRef.current?.abort();
    requestAbortRef.current = null;
    setIsRecordingSpeakFallback(false);
    setIsTranscribingSpeech(false);
    setWhisperProgress(null);
    setIsRecordingAudio(false);
    setIsAnalyzingAudio(false);
  }, [cleanupMicResources, stopAllSpeechSessions]);

  useEffect(() => {
    return () => {
      abortHardwareOnly();
    };
  }, [abortHardwareOnly]);

  const handleSwitchTab = useCallback(
    (nextTab: VoiceModalTab) => {
      abortAllActivity();
      setSpeechError(null);
      setRecognizeError(null);
      setSpeakElapsedSec(0);
      setRecordElapsedSec(0);
      setActiveTab(nextTab);
    },
    [abortAllActivity]
  );

  const handleClose = () => {
    abortAllActivity();
    onClose();
  };

  const applyFinalTranscript = useCallback(
    (rawText: string) => {
      const cleaned = rawText.replace(/\s+/g, ' ').trim();
      if (!cleaned) {
        setSpeechError({
          message: t('voiceSearch.speechNoSpeechError'),
          tone: 'hint',
        });
        return;
      }
      setLiveTranscript(cleaned);
      const decision = routeVoiceTranscript(cleaned);
      setSpeechDecision(decision);
      if (decision.normalizedQuery) {
        triggerHaptic('medium');
        autoRouteTimerRef.current = setTimeout(() => {
          onSubmitQuery(decision.normalizedQuery, decision.mode);
          onClose();
        }, 700);
      }
    },
    [onClose, onSubmitQuery, t]
  );

  // --- Server STT for Universal Speak Fallback (Brave / Opera / Firefox / WebView2 / Android) ---
  const sendAudioBlobForTranscription = useCallback(
    async (blob: Blob, filename: string) => {
      if (blob.size <= 0) {
        setSpeechError({
          message: t('voiceSearch.speechNoSpeechError'),
          tone: 'hint',
        });
        return;
      }
      if (!isLocalOrigin() && streamNodeStatus === 'offline') {
        setSpeechError({
          message: t('voiceSearch.nodeOfflineError'),
          tone: 'error',
        });
        return;
      }

      const controller = new AbortController();
      requestAbortRef.current = controller;
      setWhisperProgress(null);
      setIsTranscribingSpeech(true);
      setSpeechError(null);
      let didClientTimeout = false;
      const clientTimeoutId = setTimeout(() => {
        didClientTimeout = true;
        controller.abort();
      }, 22_000);

      try {
        const form = new FormData();
        form.append('audio', blob, filename);
        form.append('lang', speechLang);
        form.append('hintLang', detectHintSttLanguage(locale));

        const res = await fetch(resolveApiUrl('/api/music/transcribe'), {
          method: 'POST',
          body: form,
          signal: controller.signal,
        });

        if (res.status === 413) {
          setSpeechError({
            message: t('voiceSearch.fileTooLargeError'),
            tone: 'error',
          });
          return;
        }

        const rawJson = await res.json().catch(() => null);
        const parsed = parseTranscribeApiResponse(rawJson);

        if (controller.signal.aborted) return;

        if (parsed.ok && parsed.text) {
          applyFinalTranscript(parsed.text);
          return;
        }

        if (parsed.reason === 'empty') {
          setSpeechError({
            message: t('voiceSearch.speechNoSpeechError'),
            tone: 'hint',
          });
          return;
        }
        if (parsed.reason === 'engine_unavailable') {
          setSpeechError({
            message: t('voiceSearch.speechServerUnavailable'),
            tone: 'hint',
            suggestRecognizeTab: true,
          });
          return;
        }
        if (parsed.reason === 'timeout') {
          setSpeechError({
            message: t('voiceSearch.speechTimeoutError'),
            tone: 'hint',
          });
          return;
        }
        setSpeechError({
          message: t('voiceSearch.speechStartFailedError', { code: 'transcribe_error' }),
          tone: 'error',
          suggestRecognizeTab: true,
        });
      } catch (err) {
        if (didClientTimeout || (err as { name?: string })?.name !== 'AbortError') {
          setSpeechError({
            message: t('voiceSearch.speechTimeoutError'),
            tone: 'hint',
          });
        }
      } finally {
        clearTimeout(clientTimeoutId);
        if (requestAbortRef.current === controller) {
          requestAbortRef.current = null;
        }
        setIsTranscribingSpeech(false);
      }
    },
    [applyFinalTranscript, locale, speechLang, streamNodeStatus, t]
  );

  // --- Lazy On-Device Browser Whisper STT (Brave / Opera / Firefox / Electron, 0 server load) ---
  const runBrowserWhisperTranscription = useCallback(
    async (blob: Blob, filename: string) => {
      if (blob.size <= 0) {
        setSpeechError({
          message: t('voiceSearch.speechNoSpeechError'),
          tone: 'hint',
        });
        return;
      }

      const controller = new AbortController();
      requestAbortRef.current = controller;
      setIsTranscribingSpeech(true);
      setSpeechError(null);
      const approxSizeMb = whisperModel === 'base' ? 80 : 45;
      setWhisperProgress({
        phase: 'loading_model',
        percent: 0,
        approxSizeMb,
        cached: false,
      });

      let fallbackToServer = false;
      try {
        // Strictly lazy dynamic import so Transformers.js never enters the initial JS bundle
        const { transcribeWithBrowserWhisper } = await import('@/lib/browserWhisper');
        if (controller.signal.aborted) return;

        const result = await transcribeWithBrowserWhisper({
          audio: blob,
          lang: speechLang,
          quality: whisperModel,
          signal: controller.signal,
          onProgress: (info) => {
            if (!controller.signal.aborted) {
              setWhisperProgress(info);
            }
          },
        });

        if (controller.signal.aborted || result.reason === 'aborted') return;

        if (result.ok && result.text) {
          applyFinalTranscript(result.text);
          return;
        }

        if (result.reason === 'empty') {
          setSpeechError({
            message: t('voiceSearch.speechNoSpeechError'),
            tone: 'hint',
          });
          return;
        }

        // Model download/WASM/WebGPU failed -> remember and fall back seamlessly with the SAME recorded audio!
        browserWhisperFailedRef.current = true;
        setBrowserWhisperFailedUi(true);
        fallbackToServer = true;
      } catch {
        if (controller.signal.aborted) return;
        browserWhisperFailedRef.current = true;
        setBrowserWhisperFailedUi(true);
        fallbackToServer = true;
      } finally {
        if (requestAbortRef.current === controller) {
          requestAbortRef.current = null;
        }
        setWhisperProgress(null);
        if (!fallbackToServer) {
          setIsTranscribingSpeech(false);
        }
      }

      if (fallbackToServer && !controller.signal.aborted) {
        await sendAudioBlobForTranscription(blob, filename);
      }
    },
    [applyFinalTranscript, sendAudioBlobForTranscription, speechLang, t, whisperModel]
  );

  // --- TAB 2: Server Music Fingerprinting (/api/music/recognize) ---
  const sendAudioBlobForRecognition = useCallback(
    async (blob: Blob, filename: string) => {
      if (blob.size <= 0) {
        setRecognizeError({ kind: 'not_found' });
        return;
      }
      if (blob.size > MAX_UPLOAD_BYTES) {
        setRecognizeError({ kind: 'too_large' });
        return;
      }
      if (!isLocalOrigin() && streamNodeStatus === 'offline') {
        setRecognizeError({ kind: 'node_offline' });
        return;
      }

      const controller = new AbortController();
      requestAbortRef.current = controller;
      setIsAnalyzingAudio(true);
      setRecognized(null);
      setRecognizeError(null);

      try {
        const form = new FormData();
        form.append('audio', blob, filename);

        const res = await fetch(resolveApiUrl('/api/music/recognize'), {
          method: 'POST',
          body: form,
          signal: controller.signal,
        });

        if (res.status === 413) {
          setRecognizeError({ kind: 'too_large' });
          return;
        }

        const data = (await res.json()) as {
          matched?: boolean;
          reason?: string;
          title?: string;
          artist?: string;
          album?: string;
          coverUrl?: string;
        };

        if (!data?.matched || !data.title) {
          if (data?.reason === 'engine_unavailable') {
            setRecognizeError({ kind: 'engine_unavailable' });
          } else if (data?.reason === 'busy') {
            setRecognizeError({ kind: 'busy' });
          } else {
            setRecognizeError({ kind: 'not_found' });
          }
          return;
        }

        const title = data.title.trim();
        const artist = (data.artist || 'Unknown Artist').trim();
        const searchQuery = `${artist} - ${title}`;

        let playableTrack: TrackItem | null = null;
        try {
          const searchRes = await fetch(
            resolveApiUrl(
              `/api/music/search?q=${encodeURIComponent(searchQuery)}&provider=all&limit=6`
            ),
            { signal: controller.signal }
          );
          if (searchRes.ok) {
            const searchData = await searchRes.json();
            const tracks: TrackItem[] = Array.isArray(searchData?.tracks)
              ? searchData.tracks
              : [];
            if (tracks.length > 0) {
              playableTrack =
                pickBestTrackMatch(
                  { title, artist, durationSec: 0 },
                  tracks,
                  { relaxed: true }
                ) || tracks[0];
            }
          }
        } catch {}

        if (controller.signal.aborted) return;

        triggerHaptic('medium');
        setRecognized({
          title,
          artist,
          album: data.album,
          coverUrl: data.coverUrl || playableTrack?.coverUrl,
          playableTrack,
        });
      } catch (err) {
        if ((err as { name?: string })?.name !== 'AbortError') {
          setRecognizeError({ kind: 'not_found' });
        }
      } finally {
        if (requestAbortRef.current === controller) {
          requestAbortRef.current = null;
        }
        setIsAnalyzingAudio(false);
      }
    },
    [streamNodeStatus]
  );

  const drawLiveMicVisualizer = useCallback(() => {
    const canvas = canvasRef.current;
    const analyser = micAnalyserRef.current;
    if (!canvas || !analyser) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bins = new Uint8Array(analyser.frequencyBinCount);
    const accent =
      getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() ||
      '#8B5CF6';

    const renderFrame = () => {
      if (!micAnalyserRef.current) return;
      analyser.getByteFrequencyData(bins);
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const barCount = 28;
      const gap = 3;
      const barWidth = Math.max(2, (w - gap * (barCount - 1)) / barCount);

      for (let i = 0; i < barCount; i++) {
        const idx = Math.floor((i / barCount) * Math.min(bins.length, 48));
        const val = bins[idx] / 255;
        const barHeight = Math.max(4, val * (h - 6));
        const x = i * (barWidth + gap);
        const y = (h - barHeight) / 2;

        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.35 + val * 0.65;
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barHeight, 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      rafRef.current = requestAnimationFrame(renderFrame);
    };

    rafRef.current = requestAnimationFrame(renderFrame);
  }, []);

  const dispatchRecordedBlob = useCallback(
    (purpose: 'speak' | 'recognize', blob: Blob, filename: string) => {
      if (purpose === 'speak') {
        if (speakDispatchTargetRef.current === 'browser_whisper') {
          void runBrowserWhisperTranscription(blob, filename);
        } else {
          void sendAudioBlobForTranscription(blob, filename);
        }
      } else {
        void sendAudioBlobForRecognition(blob, filename);
      }
    },
    [runBrowserWhisperTranscription, sendAudioBlobForRecognition, sendAudioBlobForTranscription]
  );

  const flushPcmRecordingNow = useCallback(() => {
    if (!pcmActiveRef.current) return;
    const capturedChunks = pcmChunksRef.current;
    const sampleRate = pcmSampleRateRef.current;
    const purpose = recordingPurposeRef.current;
    pcmChunksRef.current = [];
    pcmActiveRef.current = false;
    setIsRecordingSpeakFallback(false);
    setIsRecordingAudio(false);
    cleanupMicResources();

    if (!shouldUploadOnStopRef.current || capturedChunks.length === 0) return;
    const wavBlob = encodeMonoPcmToWavBlob(
      capturedChunks,
      sampleRate,
      PCM_FALLBACK_TARGET_RATE,
      purpose === 'speak'
    );
    dispatchRecordedBlob(purpose, wavBlob, 'recording.wav');
  }, [cleanupMicResources, dispatchRecordedBlob]);

  const stopMicCaptureNow = useCallback(() => {
    if (recordTimerRef.current) {
      clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (recordAutoStopRef.current) {
      clearTimeout(recordAutoStopRef.current);
      recordAutoStopRef.current = null;
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {}
      return;
    }

    if (pcmActiveRef.current) {
      if (pcmTailStopTimerRef.current) return;
      // Keep capturing for 140 ms on manual Speak stop so the user's final syllable is never clipped
      if (recordingPurposeRef.current === 'speak' && shouldUploadOnStopRef.current) {
        pcmTailStopTimerRef.current = setTimeout(() => {
          pcmTailStopTimerRef.current = null;
          flushPcmRecordingNow();
        }, 140);
      } else {
        flushPcmRecordingNow();
      }
    }
  }, [flushPcmRecordingNow]);

  const startUniversalMicRecording = useCallback(
    async (
      purpose: 'speak' | 'recognize',
      options?: { fromAsyncFallback?: boolean; target?: 'browser_whisper' | 'server_stt' }
    ) => {
      pauseActivePlaybackIfNeeded();
      recordingPurposeRef.current = purpose;
      if (purpose === 'speak') {
        speakDispatchTargetRef.current = options?.target ?? 'server_stt';
      }
      shouldUploadOnStopRef.current = true;
      recordChunksRef.current = [];
      pcmChunksRef.current = [];

      if (purpose === 'speak') {
        setSpeechError(null);
        setSpeechDecision(null);
        setLiveTranscript('');
        setSpeakElapsedSec(0);
      } else {
        setRecognizeError(null);
        setRecognized(null);
        setRecordElapsedSec(0);
      }

      const reportMicFailure = (kind: RecognizeFailureKind, detail?: string) => {
        if (purpose === 'speak') {
          if (kind === 'mic_denied' && options?.fromAsyncFallback) {
            // Mobile Safari / some browsers require getUserMedia directly inside a tap gesture
            setSpeechError({
              message: t('voiceSearch.speechTapAgainHint'),
              tone: 'hint',
            });
            return;
          }
          let message = t('voiceSearch.speechStartFailedError', { code: detail || kind });
          if (kind === 'mic_insecure_context') message = t('voiceSearch.micInsecureContextError');
          else if (kind === 'mic_denied') message = t('voiceSearch.speechPermissionDenied');
          else if (kind === 'mic_not_found') message = t('voiceSearch.micNotFoundError');
          else if (kind === 'mic_busy') message = t('voiceSearch.micBusyError');
          else if (kind === 'mic_unavailable') message = t('voiceSearch.speechAudioCaptureError');
          setSpeechError({ message, tone: 'error' });
        } else {
          setRecognizeError({ kind, detail });
        }
      };

      if (typeof window !== 'undefined' && window.isSecureContext === false) {
        reportMicFailure('mic_insecure_context');
        return;
      }

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        reportMicFailure('mic_unavailable');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio:
            purpose === 'speak'
              ? {
                  echoCancellation: true,
                  noiseSuppression: true,
                  autoGainControl: true,
                }
              : {
                  echoCancellation: false,
                  noiseSuppression: false,
                  autoGainControl: false,
                },
        });
        mediaStreamRef.current = stream;

        let micCtx: AudioContext | null = null;
        let micSource: MediaStreamAudioSourceNode | null = null;
        try {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          if (AudioCtx) {
            micCtx = new AudioCtx();
            if (micCtx.state === 'suspended') {
              await micCtx.resume().catch(() => {});
            }
            micSource = micCtx.createMediaStreamSource(stream);
            const analyser = micCtx.createAnalyser();
            analyser.fftSize = 128;
            micSource.connect(analyser);
            micAudioCtxRef.current = micCtx;
            micAnalyserRef.current = analyser;
            pcmSampleRateRef.current = micCtx.sampleRate || 44_100;
          }
        } catch {}

        // For Tab 1 (Speak), prefer direct 16 kHz mono PCM -> WAV capture so the server
        // encodes FLAC in ~1 ms in pure Node.js without spawning 15-20s ffmpeg on 1/8 OCPU.
        // For Tab 2 (Recognize / Shazam), keep MediaRecorder first as before.
        const preferDirectPcmWav =
          purpose === 'speak' &&
          Boolean(micCtx && micSource && typeof micCtx.createScriptProcessor === 'function');

        let startedMediaRecorder = false;
        if (!preferDirectPcmWav && typeof MediaRecorder !== 'undefined') {
          try {
            const mimeType = pickRecorderMimeType();
            const recorder = mimeType
              ? new MediaRecorder(stream, { mimeType })
              : new MediaRecorder(stream);
            mediaRecorderRef.current = recorder;

            recorder.ondataavailable = (ev) => {
              if (ev.data && ev.data.size > 0) {
                recordChunksRef.current.push(ev.data);
              }
            };

            recorder.onstop = () => {
              setIsRecordingSpeakFallback(false);
              setIsRecordingAudio(false);
              const chunks = recordChunksRef.current;
              recordChunksRef.current = [];
              const finalMime = recorder.mimeType || mimeType || 'audio/webm';
              cleanupMicResources();

              if (!shouldUploadOnStopRef.current || chunks.length === 0) return;
              const ext = finalMime.includes('mp4')
                ? 'm4a'
                : finalMime.includes('ogg')
                ? 'ogg'
                : 'webm';
              const blob = new Blob(chunks, { type: finalMime });
              dispatchRecordedBlob(purpose, blob, `recording.${ext}`);
            };

            recorder.start(250);
            startedMediaRecorder = true;
          } catch {
            mediaRecorderRef.current = null;
            startedMediaRecorder = false;
          }
        }

        if (!startedMediaRecorder) {
          if (!micCtx || !micSource) {
            cleanupMicResources();
            reportMicFailure('mic_unavailable');
            return;
          }
          const processor = micCtx.createScriptProcessor(4096, 1, 1);
          const silentSink = micCtx.createGain();
          silentSink.gain.value = 0;

          pcmChunksRef.current = [];
          pcmActiveRef.current = true;
          processor.onaudioprocess = (ev) => {
            if (!pcmActiveRef.current) return;
            const inputData = ev.inputBuffer.getChannelData(0);
            if (inputData && inputData.length > 0) {
              pcmChunksRef.current.push(new Float32Array(inputData));
            }
          };

          micSource.connect(processor);
          processor.connect(silentSink);
          silentSink.connect(micCtx.destination);
          pcmProcessorRef.current = processor;
          pcmSinkGainRef.current = silentSink;
        }

        if (purpose === 'speak') {
          setIsRecordingSpeakFallback(true);
        } else {
          setIsRecordingAudio(true);
          requestAnimationFrame(() => drawLiveMicVisualizer());
        }
        triggerHaptic('medium');

        const startedAt = Date.now();
        recordTimerRef.current = setInterval(() => {
          const elapsed = Math.min(
            RECORD_MAX_SECONDS,
            Math.floor((Date.now() - startedAt) / 1000)
          );
          if (purpose === 'speak') {
            setSpeakElapsedSec(elapsed);
          } else {
            setRecordElapsedSec(elapsed);
          }
        }, 250);

        recordAutoStopRef.current = setTimeout(() => {
          stopMicCaptureNow();
        }, RECORD_MAX_SECONDS * 1000);
      } catch (err) {
        cleanupMicResources();
        const name = ((err as { name?: string })?.name || '').trim();
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          reportMicFailure('mic_denied');
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          reportMicFailure('mic_not_found');
        } else if (name === 'NotReadableError' || name === 'TrackStartError') {
          reportMicFailure('mic_busy');
        } else {
          reportMicFailure('mic_other', name || 'UnknownError');
        }
      }
    },
    [
      cleanupMicResources,
      dispatchRecordedBlob,
      drawLiveMicVisualizer,
      pauseActivePlaybackIfNeeded,
      stopMicCaptureNow,
      t,
    ]
  );

  const handleSelectSpeechLang = (next: SttLanguageSelection) => {
    setSpeechLang(next);
    try {
      localStorage.setItem(VOICE_STT_LANG_STORAGE_KEY, next);
    } catch {}
  };

  const handleSelectSpeakEnginePref = (next: SpeakEnginePreference) => {
    setSpeakEnginePref(next);
    try {
      localStorage.setItem(VOICE_STT_ENGINE_STORAGE_KEY, next);
    } catch {}
  };

  const handleSelectWhisperModel = (next: WhisperModelQuality) => {
    setWhisperModel(next);
    try {
      localStorage.setItem(VOICE_WHISPER_MODEL_STORAGE_KEY, next);
    } catch {}
  };

  // --- TAB 1: Unified Smart Speak Controller (Capacitor Native -> Web Speech -> Browser Whisper -> Server) ---
  const startSpeakFlow = () => {
    stopAllSpeechSessions({ cancelNative: true, forceNative: true });
    setSpeechError(null);
    setSpeechDecision(null);
    setLiveTranscript('');
    setWhisperProgress(null);

    const engine = selectSpeakSttEngine(getSpeakEngineContext());

    if (engine === 'native_capacitor') {
      pauseActivePlaybackIfNeeded();
      isListeningNativeCapRef.current = true;
      setIsListeningNativeCap(true);
      setIsListeningSpeech(true);

      const fallbackFromNativeCap = () => {
        isListeningNativeCapRef.current = false;
        setIsListeningNativeCap(false);
        setIsListeningSpeech(false);
        nativeCapacitorFailedRef.current = true;
        setNativeCapFailedUi(true);
        const nextEngine = selectSpeakSttEngine(
          getSpeakEngineContext({ nativeCapacitorFailed: true })
        );
        void startUniversalMicRecording('speak', {
          fromAsyncFallback: true,
          target: nextEngine === 'browser_whisper' ? 'browser_whisper' : 'server_stt',
        });
      };

      void startNativeSpeechRecognition({
        lang: speechLang,
        uiLocale: locale,
        onListeningStart: () => {
          setIsListeningSpeech(true);
          triggerHaptic('light');
        },
        onPartial: (text) => {
          setLiveTranscript(text);
        },
        onFinal: (text) => {
          isListeningNativeCapRef.current = false;
          setIsListeningNativeCap(false);
          setIsListeningSpeech(false);
          applyFinalTranscript(text);
        },
        onError: (kind) => {
          isListeningNativeCapRef.current = false;
          setIsListeningNativeCap(false);
          setIsListeningSpeech(false);
          if (kind === 'permission_denied') {
            setSpeechError({
              message: t('voiceSearch.speechPermissionDenied'),
              tone: 'error',
            });
            return;
          }
          if (kind === 'no_speech') {
            setSpeechError({
              message: t('voiceSearch.speechNoSpeechError'),
              tone: 'hint',
            });
            return;
          }
          if (kind === 'audio_capture') {
            setSpeechError({
              message: t('voiceSearch.speechAudioCaptureError'),
              tone: 'error',
            });
            return;
          }
          fallbackFromNativeCap();
        },
      }).then((res) => {
        if (res.started) return;
        isListeningNativeCapRef.current = false;
        setIsListeningNativeCap(false);
        setIsListeningSpeech(false);
        if (res.permissionDenied) {
          setSpeechError({
            message: t('voiceSearch.speechPermissionDenied'),
            tone: 'error',
          });
        } else if (res.fallbackToNext) {
          fallbackFromNativeCap();
        }
      });
      return;
    }

    if (engine === 'browser_whisper' || engine === 'server_stt') {
      void startUniversalMicRecording('speak', { target: engine });
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      const nextEngine = selectSpeakSttEngine(
        getSpeakEngineContext({ hasWebSpeechApi: false })
      );
      void startUniversalMicRecording('speak', {
        target: nextEngine === 'browser_whisper' ? 'browser_whisper' : 'server_stt',
      });
      return;
    }

    pauseActivePlaybackIfNeeded();
    manualSpeechStopRef.current = false;

    const fallbackFromWebSpeech = (fromAsyncFallback: boolean) => {
      markNativeSpeechBroken();
      setWebSpeechBrokenUi(true);
      const nextEngine = selectSpeakSttEngine(getSpeakEngineContext({ webSpeechBroken: true }));
      void startUniversalMicRecording('speak', {
        fromAsyncFallback,
        target: nextEngine === 'browser_whisper' ? 'browser_whisper' : 'server_stt',
      });
    };

    try {
      const rec = new Ctor();
      const effectiveNativeLang =
        speechLang === 'auto' ? detectHintSttLanguage(locale) : speechLang;
      rec.lang = getSpeechRecognitionLocale(effectiveNativeLang);
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;
      recognitionRef.current = rec;

      let latestFinal = '';
      let latestAny = '';
      let switchedToFallback = false;

      rec.onstart = () => {
        setIsListeningSpeech(true);
        triggerHaptic('light');
      };

      rec.onresult = (event) => {
        let interim = '';
        let finalStr = '';
        for (let i = 0; i < event.results.length; i++) {
          const item = event.results[i];
          const text = item?.[0]?.transcript || '';
          if (item?.isFinal) {
            finalStr += text;
          } else {
            interim += text;
          }
        }
        const combined = (finalStr || interim).trim();
        if (combined) {
          latestAny = combined;
          setLiveTranscript(combined);
        }
        if (finalStr.trim()) {
          latestFinal = finalStr.trim();
        }
      };

      rec.onerror = (event) => {
        setIsListeningSpeech(false);
        if (manualSpeechStopRef.current) return;

        const classified = classifyNativeSpeechError(event?.error);
        if (classified.action === 'ignore') return;

        if (classified.markNativeBroken) {
          switchedToFallback = true;
          recognitionRef.current = null;
          // Seamlessly switch the exact same mic button to Browser Whisper or Server STT
          fallbackFromWebSpeech(true);
          return;
        }

        if (classified.action === 'permission_denied') {
          setSpeechError({
            message: t('voiceSearch.speechPermissionDenied'),
            tone: 'error',
          });
          return;
        }

        if (classified.action === 'audio_capture') {
          setSpeechError({
            message: t('voiceSearch.speechAudioCaptureError'),
            tone: 'error',
          });
          return;
        }

        if (classified.action === 'no_speech') {
          setSpeechError({
            message: t('voiceSearch.speechNoSpeechError'),
            tone: 'hint',
          });
          return;
        }

        // Any unexpected Web Speech error -> remember & seamlessly switch to next STT engine
        switchedToFallback = true;
        recognitionRef.current = null;
        fallbackFromWebSpeech(true);
      };

      rec.onend = () => {
        setIsListeningSpeech(false);
        if (manualSpeechStopRef.current || switchedToFallback) return;
        const chosen = (latestFinal || latestAny).trim();
        if (!chosen) return;
        applyFinalTranscript(chosen);
      };

      rec.start();
    } catch {
      setIsListeningSpeech(false);
      fallbackFromWebSpeech(false);
    }
  };

  const handleSpeakMicButtonClick = () => {
    if (isTranscribingSpeech) return;
    if (isListeningSpeech) {
      if (isListeningNativeCapRef.current) {
        void stopNativeSpeechSession({ cancel: false });
      } else {
        stopWebSpeechRecognition();
      }
      return;
    }
    if (isRecordingSpeakFallback) {
      stopMicCaptureNow();
      return;
    }
    startSpeakFlow();
  };

  const handleManualSpeechRoute = (mode: 'search' | 'lyrics') => {
    if (autoRouteTimerRef.current) {
      clearTimeout(autoRouteTimerRef.current);
      autoRouteTimerRef.current = null;
    }
    const q = (speechDecision?.normalizedQuery || liveTranscript).trim();
    if (!q) return;
    onSubmitQuery(q, mode);
    handleClose();
  };

  const handleVoiceNoteFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setRecognizeError(null);
    if (file.size > MAX_UPLOAD_BYTES) {
      setRecognizeError({ kind: 'too_large' });
      return;
    }
    void sendAudioBlobForRecognition(file, file.name || 'voice-note.ogg');
  };

  const handlePlayRecognized = () => {
    if (!recognized) return;
    const query = `${recognized.artist} - ${recognized.title}`;
    if (recognized.playableTrack) {
      void playTrack(recognized.playableTrack, 0, [recognized.playableTrack]);
    }
    onSubmitQuery(query, 'search');
    handleClose();
  };

  const handleOpenRecognizedInSearch = () => {
    if (!recognized) return;
    onSubmitQuery(`${recognized.artist} - ${recognized.title}`, 'search');
    handleClose();
  };

  const isSpeakActive = isListeningSpeech || isRecordingSpeakFallback;
  const speakRemainingSec = Math.max(0, RECORD_MAX_SECONDS - speakElapsedSec);
  const recognizeRemainingSec = Math.max(0, RECORD_MAX_SECONDS - recordElapsedSec);
  const activeSpeakEngine = selectSpeakSttEngine(
    buildSpeakEngineContext({
      nativeCapacitorFailed: nativeCapFailedUi,
      browserWhisperFailed: browserWhisperFailedUi,
      webSpeechBroken: isNativeSpeechBroken() || webSpeechBrokenUi,
      preference: speakEnginePref,
    })
  );
  const showSpeakEngineToggle = !isSpeakActive && activeSpeakEngine !== 'native_capacitor';
  const showWhisperQualityToggle =
    showSpeakEngineToggle &&
    speakEnginePref === 'on_device' &&
    activeSpeakEngine === 'browser_whisper';

  const renderRecognizeErrorTitle = (err: RecognizeErrorState): string => {
    switch (err.kind) {
      case 'engine_unavailable':
        return t('voiceSearch.engineUnavailableTitle');
      case 'not_found':
        return t('voiceSearch.notFoundTitle');
      case 'busy':
        return t('voiceSearch.busyError');
      case 'too_large':
        return t('voiceSearch.fileTooLargeError');
      case 'node_offline':
        return t('voiceSearch.nodeOfflineError');
      case 'mic_insecure_context':
        return t('voiceSearch.micInsecureContextError');
      case 'mic_denied':
        return t('voiceSearch.micPermissionDenied');
      case 'mic_not_found':
        return t('voiceSearch.micNotFoundError');
      case 'mic_busy':
        return t('voiceSearch.micBusyError');
      case 'mic_other':
        return t('voiceSearch.micDetailedError', { reason: err.detail || 'Error' });
      case 'mic_unavailable':
      default:
        return t('voiceSearch.micUnavailableError');
    }
  };

  return createPortal(
    <AnimatePresence>
      <div className="fixed inset-0 z-[140] isolate flex items-end md:items-center justify-center p-0 md:p-4">
        {/* Layer 1: Dedicated Backdrop */}
        <div
          className="absolute inset-0 z-0 bg-black/75 backdrop-blur-sm"
          onClick={handleClose}
          aria-hidden="true"
        />

        {/* Layer 2: Opaque Solid Bottom Sheet / Modal Card */}
        <motion.div
          initial={
            isMobileViewport
              ? { y: '100%', opacity: 1, scale: 1 }
              : { scale: 0.95, opacity: 0, y: 0 }
          }
          animate={{ y: 0, scale: 1, opacity: 1 }}
          exit={
            isMobileViewport
              ? { y: '100%', opacity: 1, scale: 1 }
              : { scale: 0.95, opacity: 0, y: 0 }
          }
          transition={{ type: 'spring', damping: 28, stiffness: 320 }}
          drag={isMobileViewport ? 'y' : false}
          dragControls={dragControls}
          dragListener={false}
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0, bottom: 0.45 }}
          onDragEnd={(_, info) => {
            if (isMobileViewport && (info.offset.y > 110 || info.velocity.y > 420)) {
              handleClose();
            }
          }}
          className="relative z-10 w-full md:max-w-md bg-[#12121a] border border-white/15 rounded-t-[24px] md:rounded-2xl shadow-2xl text-white opacity-100 overflow-hidden flex flex-col max-h-[88dvh] pb-[calc(1.5rem+env(safe-area-inset-bottom))] md:pb-0"
        >
          {/* Mobile Drag Handle */}
          <div
            onPointerDown={(e) => {
              if (isMobileViewport) dragControls.start(e);
            }}
            className="md:hidden flex justify-center pt-2.5 pb-1 cursor-grab active:cursor-grabbing touch-none"
          >
            <div className="w-11 h-1.5 rounded-full bg-white/25" />
          </div>

          {/* Header */}
          <div className="px-5 py-3.5 border-b border-white/10 flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <Mic className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <h2 className="font-display font-bold text-base text-white truncate">
                {t('voiceSearch.modalTitle')}
              </h2>
            </div>
            <button
              type="button"
              onClick={handleClose}
              className="p-2 rounded-lg text-white/60 hover:text-white hover:bg-white/10 transition-colors"
              aria-label={t('common.close')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* 2 Tabs: Speak vs Recognize / Audio (sized to never truncate at 360px+) */}
          <div className="px-4 sm:px-5 pt-3.5 shrink-0">
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-black/55 border border-white/10">
              <button
                type="button"
                onClick={() => handleSwitchTab('speak')}
                className={`flex items-center justify-center gap-1.5 py-2 px-2 sm:px-3 rounded-lg text-xs font-mono whitespace-nowrap transition-all ${
                  activeTab === 'speak'
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                    : 'text-white/65 hover:text-white'
                }`}
              >
                <Mic className="w-3.5 h-3.5 shrink-0" />
                <span>{t('voiceSearch.tabSpeak')}</span>
              </button>
              <button
                type="button"
                onClick={() => handleSwitchTab('recognize')}
                className={`flex items-center justify-center gap-1.5 py-2 px-2 sm:px-3 rounded-lg text-xs font-mono whitespace-nowrap transition-all ${
                  activeTab === 'recognize'
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                    : 'text-white/65 hover:text-white'
                }`}
              >
                <AudioLines className="w-3.5 h-3.5 shrink-0" />
                <span>{t('voiceSearch.tabRecognize')}</span>
              </button>
            </div>
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto px-5 py-5">
            {activeTab === 'speak' ? (
              <div className="flex flex-col items-center text-center space-y-4">
                {isTranscribingSpeech ? (
                  <div className="w-full py-7 px-4 flex flex-col items-center gap-3 rounded-2xl bg-[var(--accent)]/12 border border-[var(--border-active)]">
                    <Loader2 className="w-8 h-8 text-[var(--accent)] animate-spin" />
                    <span className="text-xs font-mono text-white text-center leading-relaxed">
                      {whisperProgress
                        ? whisperProgress.phase === 'transcribing'
                          ? t('voiceSearch.whisperLocalTranscribing')
                          : whisperProgress.percent > 0
                          ? t('voiceSearch.whisperDownloadingModel', {
                              sizeMb: whisperProgress.approxSizeMb,
                              percent: whisperProgress.percent,
                            })
                          : t('voiceSearch.whisperInitializing')
                        : t('voiceSearch.transcribingSpeech')}
                    </span>
                    {whisperProgress && whisperProgress.phase === 'loading_model' && (
                      <div className="w-full max-w-[240px] h-1.5 rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
                          style={{ width: `${Math.max(4, whisperProgress.percent)}%` }}
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    {/* Pulsing Neon Mic Button (works seamlessly in every browser via native or server STT) */}
                    <div className="relative py-2">
                      {isSpeakActive && (
                        <>
                          <span className="absolute inset-0 rounded-full bg-[var(--accent)]/30 animate-ping" />
                          <span className="absolute -inset-2 rounded-full border border-[var(--accent)]/50 animate-pulse" />
                        </>
                      )}
                      <button
                        type="button"
                        onClick={handleSpeakMicButtonClick}
                        className={`relative w-20 h-20 rounded-full flex items-center justify-center transition-all active:scale-95 ${
                          isSpeakActive
                            ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[0_0_32px_rgba(var(--accent-rgb),0.65)]'
                            : 'bg-white/[0.08] hover:bg-white/[0.14] border border-[var(--border-active)] text-white'
                        }`}
                        aria-label={t('voiceSearch.tabSpeak')}
                      >
                        {isSpeakActive ? (
                          <Square className="w-7 h-7 fill-current" />
                        ) : (
                          <Mic className="w-8 h-8 text-[var(--accent)]" />
                        )}
                      </button>
                    </div>

                    {/* Animated Voice Waveform Bars while listening */}
                    {isSpeakActive && (
                      <div className="flex items-center justify-center gap-1 h-6" aria-hidden="true">
                        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
                          <motion.span
                            key={i}
                            animate={{ height: ['20%', '100%', '30%'] }}
                            transition={{
                              duration: 0.65 + (i % 3) * 0.14,
                              repeat: Infinity,
                              ease: 'easeInOut',
                              delay: i * 0.08,
                            }}
                            className="w-1 rounded-full bg-[var(--accent)]"
                          />
                        ))}
                      </div>
                    )}

                    <p className="text-xs font-mono text-white/80">
                      {isRecordingSpeakFallback
                        ? t('voiceSearch.speechRecordingCountdown', { sec: speakRemainingSec })
                        : isListeningSpeech
                        ? t('voiceSearch.listeningNow')
                        : t('voiceSearch.tapToSpeak')}
                    </p>

                    {/* Speech Recognition Language Selector (Auto RU/EN, RU, EN, UK) */}
                    {!isSpeakActive && (
                      <div className="flex flex-col items-center gap-2 w-full">
                        <div className="inline-flex items-center gap-1 p-1 rounded-full bg-white/[0.06] border border-white/10">
                          {(
                            [
                              { id: 'auto', label: t('voiceSearch.speechLangAuto') },
                              { id: 'ru', label: 'RU' },
                              { id: 'en', label: 'EN' },
                              { id: 'uk', label: 'UK' },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => handleSelectSpeechLang(opt.id)}
                              className={`px-2.5 py-1 rounded-full text-xs font-mono uppercase tracking-wider transition-all ${
                                speechLang === opt.id
                                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold'
                                  : 'text-white/60 hover:text-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>

                        {/* Compact STT Engine Toggle (Web / Electron): On device (unlimited) vs Via server */}
                        {showSpeakEngineToggle && (
                          <div className="inline-flex flex-wrap items-center justify-center gap-1 p-1 rounded-xl bg-white/[0.05] border border-white/10 max-w-full">
                            {(
                              [
                                { id: 'on_device', label: t('voiceSearch.engineOnDevice') },
                                { id: 'server', label: t('voiceSearch.engineServer') },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => handleSelectSpeakEnginePref(opt.id)}
                                className={`px-2.5 py-1 rounded-lg text-xs font-mono transition-all whitespace-nowrap ${
                                  speakEnginePref === opt.id
                                    ? 'bg-white/15 text-white font-bold border border-white/15'
                                    : 'text-white/70 hover:text-white border border-transparent'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        )}

                        {/* Compact Browser Whisper Quality Toggle (only when Browser Whisper is active) */}
                        {showWhisperQualityToggle && (
                          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-black/40 border border-white/10">
                            {(
                              [
                                { id: 'tiny', label: t('voiceSearch.whisperFast') },
                                { id: 'base', label: t('voiceSearch.whisperAccurate') },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => handleSelectWhisperModel(opt.id)}
                                className={`px-2 py-0.5 rounded-md text-xs font-mono transition-all whitespace-nowrap ${
                                  whisperModel === opt.id
                                    ? 'bg-[var(--accent)]/25 text-white font-bold border border-[var(--border-active)]'
                                    : 'text-white/70 hover:text-white border border-transparent'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Done / Stop button when recording in fallback mode or active native Capacitor STT */}
                    {(isRecordingSpeakFallback ||
                      (isListeningSpeech && isListeningNativeCap)) && (
                      <button
                        type="button"
                        onClick={
                          isRecordingSpeakFallback
                            ? stopMicCaptureNow
                            : () => void stopNativeSpeechSession({ cancel: false })
                        }
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] active:scale-95 transition-transform"
                      >
                        <Square className="w-3.5 h-3.5 fill-current" />
                        <span>{t('voiceSearch.stopSpeechBtn')}</span>
                      </button>
                    )}
                  </>
                )}

                {/* Live / Transcribed Text Preview */}
                {liveTranscript && (
                  <div className="w-full p-3.5 rounded-2xl bg-black/55 border border-[var(--border-active)] space-y-2.5 text-left">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-white leading-snug">
                        &quot;{liveTranscript}&quot;
                      </span>
                      {speechDecision && (
                        <span className="shrink-0 px-2 py-0.5 rounded-full bg-[var(--accent)]/20 border border-[var(--border-active)] text-xs font-mono font-bold text-[var(--accent)]">
                          {speechDecision.mode === 'lyrics'
                            ? t('voiceSearch.routedToLyrics')
                            : t('voiceSearch.routedToSearch')}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleManualSpeechRoute('search')}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] text-xs font-mono text-white transition-colors"
                      >
                        <Search className="w-3.5 h-3.5" />
                        <span className="truncate">{t('voiceSearch.searchByTitleBtn')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleManualSpeechRoute('lyrics')}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-[var(--accent)]/20 hover:bg-[var(--accent)]/30 border border-[var(--border-active)] text-xs font-mono text-white transition-colors"
                      >
                        <Quote className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span className="truncate">{t('voiceSearch.searchByLyricsBtn')}</span>
                      </button>
                    </div>
                  </div>
                )}

                {speechError && !isSpeakActive && !isTranscribingSpeech && (
                  <div
                    className={`w-full p-3.5 rounded-xl border text-xs text-left space-y-2.5 ${
                      speechError.tone === 'hint'
                        ? 'bg-amber-500/12 border-amber-400/35 text-amber-100'
                        : 'bg-rose-500/15 border-rose-500/40 text-rose-100'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <AlertCircle
                        className={`w-4 h-4 shrink-0 mt-0.5 ${
                          speechError.tone === 'hint' ? 'text-amber-400' : 'text-rose-400'
                        }`}
                      />
                      <span className="leading-relaxed">{speechError.message}</span>
                    </div>
                    {speechError.suggestRecognizeTab && (
                      <button
                        type="button"
                        onClick={() => handleSwitchTab('recognize')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.12] hover:bg-white/[0.18] text-white font-mono text-xs font-bold transition-colors"
                      >
                        <AudioLines className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('voiceSearch.switchToRecognizeBtn')}</span>
                      </button>
                    )}
                  </div>
                )}

                <p className="text-xs font-mono text-white/70 leading-relaxed">
                  {t('voiceSearch.speakHint')}
                </p>
              </div>
            ) : (
              /* TAB 2: Audio Recognition / Voice Note Upload */
              <div className="space-y-4">
                {recognized ? (
                  <div className="space-y-4">
                    <div className="p-4 rounded-2xl bg-[var(--accent)]/14 border border-[var(--border-active)] space-y-3">
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--accent)]/20 text-xs font-mono font-bold text-[var(--accent)] uppercase tracking-wider">
                        <Sparkles className="w-3 h-3" />
                        <span>{t('voiceSearch.matchFoundBadge')}</span>
                      </div>
                      <div className="flex items-center gap-3.5">
                        <CoverArt
                          seed={recognized.title.length * 41}
                          coverUrl={recognized.coverUrl}
                          size={68}
                          className="rounded-xl shrink-0"
                          alt={recognized.title}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-base font-display font-black text-white truncate">
                            {recognized.title}
                          </div>
                          <div className="text-xs font-medium text-white/80 truncate mt-0.5">
                            {recognized.artist}
                          </div>
                          {recognized.album && (
                            <div className="text-xs font-mono text-white/70 truncate mt-1">
                              {recognized.album}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2">
                      {recognized.playableTrack && (
                        <button
                          type="button"
                          onClick={handlePlayRecognized}
                          className="flex-1 flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] hover:opacity-95 transition-all"
                        >
                          <Play className="w-4 h-4 fill-current" />
                          <span>{t('voiceSearch.playMatchNowBtn')}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleOpenRecognizedInSearch}
                        className="flex-1 flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/15 text-xs font-mono font-bold text-white transition-colors"
                      >
                        <Search className="w-3.5 h-3.5" />
                        <span>{t('voiceSearch.openInSearchBtn')}</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setRecognized(null);
                        setRecognizeError(null);
                      }}
                      className="w-full py-2 text-xs font-mono text-white/60 hover:text-white flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>{t('voiceSearch.tryAgainBtn')}</span>
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col items-center text-center space-y-4">
                    <div className="space-y-1">
                      <h3 className="text-sm font-bold text-white">
                        {t('voiceSearch.recognizeTitle')}
                      </h3>
                      <p className="text-xs font-mono text-white/60 leading-relaxed">
                        {t('voiceSearch.recognizeHint')}
                      </p>
                    </div>

                    {/* Live Recording / Analyzing Area */}
                    {isAnalyzingAudio ? (
                      <div className="w-full py-6 flex flex-col items-center gap-3 rounded-2xl bg-[var(--accent)]/12 border border-[var(--border-active)]">
                        <Loader2 className="w-8 h-8 text-[var(--accent)] animate-spin" />
                        <span className="text-xs font-mono text-white">
                          {t('voiceSearch.analyzingAudio')}
                        </span>
                      </div>
                    ) : isRecordingAudio ? (
                      <div className="w-full p-4 rounded-2xl bg-black/55 border border-[var(--border-active)] space-y-3">
                        <canvas
                          ref={canvasRef}
                          width={320}
                          height={56}
                          className="w-full h-14 block"
                        />
                        <div className="text-xs font-mono font-bold text-[var(--accent)]">
                          {t('voiceSearch.recordingCountdown', { sec: recognizeRemainingSec })}
                        </div>
                        <button
                          type="button"
                          disabled={recordElapsedSec < 2}
                          onClick={stopMicCaptureNow}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs disabled:opacity-40 transition-all"
                        >
                          <Square className="w-3.5 h-3.5 fill-current" />
                          <span>{t('voiceSearch.stopAndIdentifyBtn')}</span>
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void startUniversalMicRecording('recognize')}
                        className="w-full py-4 px-5 rounded-2xl bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-sm shadow-[var(--glow-shadow)] hover:opacity-95 active:scale-[0.99] transition-all flex items-center justify-center gap-2.5"
                      >
                        <AudioLines className="w-5 h-5" />
                        <span>{t('voiceSearch.recordBtn')}</span>
                      </button>
                    )}

                    {/* Upload Audio / Voice Note button: ALWAYS visible and active regardless of mic state */}
                    {!isAnalyzingAudio && (
                      <label className="w-full py-3.5 px-4 rounded-2xl bg-white/[0.06] hover:bg-white/[0.1] border border-dashed border-white/25 hover:border-[var(--border-active)] text-xs font-mono text-white cursor-pointer transition-colors flex flex-col items-center gap-1">
                        <span className="flex items-center gap-2 font-bold">
                          <Upload className="w-4 h-4 text-[var(--accent)]" />
                          <span>{t('voiceSearch.uploadVoiceNoteBtn')}</span>
                        </span>
                        <span className="text-xs text-white/70">
                          {t('voiceSearch.uploadHint')}
                        </span>
                        <input
                          type="file"
                          accept="audio/*,.ogg,.opus,.m4a,.mp3,.wav"
                          onChange={handleVoiceNoteFileChange}
                          className="hidden"
                        />
                      </label>
                    )}

                    {/* Clean Error / Fallback Cards */}
                    {recognizeError && !isAnalyzingAudio && !isRecordingAudio && (
                      <div className="w-full p-3.5 rounded-2xl bg-amber-500/10 border border-amber-400/35 text-left space-y-1.5">
                        <div className="flex items-start gap-2 text-xs font-bold text-amber-100">
                          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                          <span className="leading-relaxed">
                            {renderRecognizeErrorTitle(recognizeError)}
                          </span>
                        </div>
                        {recognizeError.kind === 'engine_unavailable' && (
                          <p className="text-xs font-mono text-white/65 leading-relaxed pl-6">
                            {t('voiceSearch.engineUnavailableDesc')}
                          </p>
                        )}
                        {recognizeError.kind === 'not_found' && (
                          <p className="text-xs font-mono text-white/65 leading-relaxed pl-6">
                            {t('voiceSearch.notFoundDesc')}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </motion.div>
      </div>
    </AnimatePresence>,
    document.body
  );
};
