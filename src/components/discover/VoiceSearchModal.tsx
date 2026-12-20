'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence, useDragControls } from 'framer-motion';
import {
  Mic,
  MicOff,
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
  classifyVoiceTranscript,
  getSpeechRecognitionLocale,
  type VoiceSearchRouteDecision,
} from '@/lib/voiceSearchHeuristic';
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

type RecognizeFailureReason =
  | 'not_found'
  | 'engine_unavailable'
  | 'busy'
  | 'too_large'
  | 'node_offline'
  | 'mic_denied'
  | 'mic_unavailable';

const MAX_UPLOAD_BYTES = Math.floor(2.5 * 1024 * 1024);
const RECORD_MAX_SECONDS = 7;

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
    ? ['audio/mp4', 'audio/aac', 'audio/webm;codecs=opus', 'audio/webm']
    : ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {}
  }
  return '';
}

export const VoiceSearchModal: React.FC<VoiceSearchModalProps> = ({
  isOpen,
  onClose,
  onSubmitQuery,
}) => {
  const { t, locale } = useTranslation();
  const dragControls = useDragControls();
  const playTrack = useMonolithStore((s) => s.playTrack);
  const streamNodeStatus = useMonolithStore((s) => s.streamNodeStatus);

  const [isMobileViewport, setIsMobileViewport] = useState(false);
  const [activeTab, setActiveTab] = useState<VoiceModalTab>('speak');
  const [speechSupported, setSpeechSupported] = useState(true);

  // Tab 1: Voice-to-Text state
  const [isListeningSpeech, setIsListeningSpeech] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [speechDecision, setSpeechDecision] = useState<VoiceSearchRouteDecision | null>(null);
  const [speechError, setSpeechError] = useState<string | null>(null);

  // Tab 2: Audio Recognition / Voice Note state
  const [isRecordingAudio, setIsRecordingAudio] = useState(false);
  const [recordElapsedSec, setRecordElapsedSec] = useState(0);
  const [isAnalyzingAudio, setIsAnalyzingAudio] = useState(false);
  const [recognized, setRecognized] = useState<RecognizedTrackState | null>(null);
  const [recognizeError, setRecognizeError] = useState<RecognizeFailureReason | null>(null);

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const autoRouteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const micAudioCtxRef = useRef<AudioContext | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordAutoStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const recognizeAbortRef = useRef<AbortController | null>(null);
  const shouldUploadOnStopRef = useRef(true);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setSpeechSupported(Boolean(getSpeechRecognitionCtor()));
    const mq = window.matchMedia('(max-width: 767px)');
    const update = () => setIsMobileViewport(mq.matches);
    update();
    mq.addEventListener?.('change', update);
    return () => mq.removeEventListener?.('change', update);
  }, []);

  const stopSpeechRecognition = useCallback(() => {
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

  const abortAllActivity = useCallback(() => {
    stopSpeechRecognition();
    shouldUploadOnStopRef.current = false;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {}
    }
    mediaRecorderRef.current = null;
    cleanupMicResources();
    recognizeAbortRef.current?.abort();
    recognizeAbortRef.current = null;
    setIsRecordingAudio(false);
    setIsAnalyzingAudio(false);
  }, [cleanupMicResources, stopSpeechRecognition]);

  useEffect(() => {
    if (!isOpen) {
      abortAllActivity();
      setLiveTranscript('');
      setSpeechDecision(null);
      setSpeechError(null);
      setRecognized(null);
      setRecognizeError(null);
      setRecordElapsedSec(0);
    }
    return () => {
      abortAllActivity();
    };
  }, [isOpen, abortAllActivity]);

  const handleClose = () => {
    abortAllActivity();
    onClose();
  };

  // --- TAB 1: Web Speech API Voice-to-Text ---
  const startSpeechListening = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setSpeechSupported(false);
      return;
    }

    stopSpeechRecognition();
    setSpeechError(null);
    setSpeechDecision(null);
    setLiveTranscript('');

    try {
      const rec = new Ctor();
      rec.lang = getSpeechRecognitionLocale(locale);
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;
      recognitionRef.current = rec;

      let latestFinal = '';
      let latestAny = '';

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
        const code = event?.error || '';
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setSpeechError(t('voiceSearch.micPermissionDenied'));
        } else if (code !== 'aborted' && code !== 'no-speech') {
          setSpeechError(t('voiceSearch.micUnavailableError'));
        }
      };

      rec.onend = () => {
        setIsListeningSpeech(false);
        const chosen = (latestFinal || latestAny).trim();
        if (!chosen) return;
        const decision = classifyVoiceTranscript(chosen);
        setSpeechDecision(decision);
        if (decision.normalizedQuery) {
          triggerHaptic('medium');
          autoRouteTimerRef.current = setTimeout(() => {
            onSubmitQuery(decision.normalizedQuery, decision.mode);
            onClose();
          }, 700);
        }
      };

      rec.start();
    } catch {
      setIsListeningSpeech(false);
      setSpeechError(t('voiceSearch.micUnavailableError'));
    }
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

  // --- TAB 2: Audio Recognition (Mic 7s + Voice Note Upload) ---
  const sendAudioBlobForRecognition = useCallback(
    async (blob: Blob, filename: string) => {
      if (blob.size <= 0) {
        setRecognizeError('not_found');
        return;
      }
      if (blob.size > MAX_UPLOAD_BYTES) {
        setRecognizeError('too_large');
        return;
      }
      if (!isLocalOrigin() && streamNodeStatus === 'offline') {
        setRecognizeError('node_offline');
        return;
      }

      const controller = new AbortController();
      recognizeAbortRef.current = controller;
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
          setRecognizeError('too_large');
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
            setRecognizeError('engine_unavailable');
          } else if (data?.reason === 'busy') {
            setRecognizeError('busy');
          } else {
            setRecognizeError('not_found');
          }
          return;
        }

        const title = data.title.trim();
        const artist = (data.artist || 'Unknown Artist').trim();
        const searchQuery = `${artist} - ${title}`;

        // Resolve best playable track via unified search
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
        } catch {
          // Non-fatal: user can still open in search
        }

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
          setRecognizeError('not_found');
        }
      } finally {
        if (recognizeAbortRef.current === controller) {
          recognizeAbortRef.current = null;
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

  const stopAudioRecordingNow = useCallback(() => {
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
    }
  }, []);

  const startAudioRecording = async () => {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setRecognizeError('mic_unavailable');
      return;
    }

    setRecognizeError(null);
    setRecognized(null);
    setRecordElapsedSec(0);
    recordChunksRef.current = [];
    shouldUploadOnStopRef.current = true;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      mediaStreamRef.current = stream;

      // Setup live mic-only AudioContext visualizer (independent of playback audioEngine)
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 128;
          source.connect(analyser);
          micAudioCtxRef.current = ctx;
          micAnalyserRef.current = analyser;
        }
      } catch {}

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
        setIsRecordingAudio(false);
        const chunks = recordChunksRef.current;
        recordChunksRef.current = [];
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        cleanupMicResources();

        if (!shouldUploadOnStopRef.current || chunks.length === 0) return;
        const ext = finalMime.includes('mp4') ? 'm4a' : finalMime.includes('ogg') ? 'ogg' : 'webm';
        const blob = new Blob(chunks, { type: finalMime });
        void sendAudioBlobForRecognition(blob, `recording.${ext}`);
      };

      recorder.start(250);
      setIsRecordingAudio(true);
      triggerHaptic('medium');
      requestAnimationFrame(() => drawLiveMicVisualizer());

      const startedAt = Date.now();
      recordTimerRef.current = setInterval(() => {
        const elapsed = Math.min(
          RECORD_MAX_SECONDS,
          Math.floor((Date.now() - startedAt) / 1000)
        );
        setRecordElapsedSec(elapsed);
      }, 250);

      recordAutoStopRef.current = setTimeout(() => {
        stopAudioRecordingNow();
      }, RECORD_MAX_SECONDS * 1000);
    } catch (err) {
      cleanupMicResources();
      const name = (err as { name?: string })?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setRecognizeError('mic_denied');
      } else {
        setRecognizeError('mic_unavailable');
      }
    }
  };

  const handleVoiceNoteFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      setRecognizeError('too_large');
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

  if (!isOpen) return null;

  const remainingSec = Math.max(0, RECORD_MAX_SECONDS - recordElapsedSec);

  return (
    <AnimatePresence>
      <div
        className="fixed inset-0 z-[85] flex items-end md:items-center justify-center md:p-4 bg-black/80 backdrop-blur-md"
        onClick={(e) => {
          if (e.target === e.currentTarget) handleClose();
        }}
      >
        <motion.div
          initial={isMobileViewport ? { y: '100%' } : { scale: 0.95, opacity: 0 }}
          animate={isMobileViewport ? { y: 0 } : { scale: 1, opacity: 1 }}
          exit={isMobileViewport ? { y: '100%' } : { scale: 0.95, opacity: 0 }}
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
          className="w-full md:max-w-md rounded-t-3xl md:rounded-[var(--radius-lg)] bg-[#0b0b12]/95 border-t md:border border-[var(--border-active)] shadow-[var(--glow-shadow)] overflow-hidden flex flex-col max-h-[88dvh] pb-[max(0.75rem,env(safe-area-inset-bottom))] md:pb-0"
        >
          {/* Mobile Drag Handle */}
          <div
            onPointerDown={(e) => {
              if (isMobileViewport) dragControls.start(e);
            }}
            className="md:hidden flex justify-center pt-2.5 pb-1 cursor-grab active:cursor-grabbing touch-none"
          >
            <div className="w-11 h-1.5 rounded-full bg-white/20" />
          </div>

          {/* Header */}
          <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <Mic className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <h2 className="font-display font-bold text-base text-white truncate">
                {t('voiceSearch.modalTitle')}
              </h2>
            </div>
            <button
              type="button"
              onClick={handleClose}
              className="p-2 rounded-[var(--radius-sm)] text-white/50 hover:text-white hover:bg-white/[0.08] transition-colors"
              aria-label={t('common.close')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* 2 Tabs: Speak vs Recognize / Voice Note */}
          <div className="px-5 pt-3.5 shrink-0">
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-black/50 border border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => {
                  abortAllActivity();
                  setActiveTab('speak');
                }}
                className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-mono transition-all ${
                  activeTab === 'speak'
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                    : 'text-white/60 hover:text-white'
                }`}
              >
                <Mic className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t('voiceSearch.tabSpeak')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  abortAllActivity();
                  setActiveTab('recognize');
                }}
                className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-mono transition-all ${
                  activeTab === 'recognize'
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                    : 'text-white/60 hover:text-white'
                }`}
              >
                <AudioLines className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t('voiceSearch.tabRecognize')}</span>
              </button>
            </div>
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto px-5 py-5">
            {activeTab === 'speak' ? (
              !speechSupported ? (
                <div className="py-4 text-center space-y-4">
                  <div className="w-12 h-12 mx-auto rounded-2xl bg-white/[0.05] border border-white/10 flex items-center justify-center text-white/50">
                    <MicOff className="w-6 h-6" />
                  </div>
                  <div className="space-y-1.5">
                    <h3 className="text-sm font-bold text-white">
                      {t('voiceSearch.speechUnsupportedTitle')}
                    </h3>
                    <p className="text-xs font-mono text-white/55 leading-relaxed">
                      {t('voiceSearch.speechUnsupportedDesc')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('recognize')}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)]"
                  >
                    <AudioLines className="w-4 h-4" />
                    <span>{t('voiceSearch.switchToRecognizeBtn')}</span>
                  </button>
                </div>
              ) : (
                <div className="flex flex-col items-center text-center space-y-4">
                  {/* Pulsing Neon Mic Button */}
                  <div className="relative py-2">
                    {isListeningSpeech && (
                      <>
                        <span className="absolute inset-0 rounded-full bg-[var(--accent)]/25 animate-ping" />
                        <span className="absolute -inset-2 rounded-full border border-[var(--accent)]/40 animate-pulse" />
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (isListeningSpeech) {
                          stopSpeechRecognition();
                        } else {
                          startSpeechListening();
                        }
                      }}
                      className={`relative w-20 h-20 rounded-full flex items-center justify-center transition-all active:scale-95 ${
                        isListeningSpeech
                          ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[0_0_32px_rgba(var(--accent-rgb),0.65)]'
                          : 'bg-white/[0.07] hover:bg-white/[0.12] border border-[var(--border-active)] text-white'
                      }`}
                      aria-label={t('voiceSearch.tabSpeak')}
                    >
                      {isListeningSpeech ? (
                        <Square className="w-7 h-7 fill-current" />
                      ) : (
                        <Mic className="w-8 h-8 text-[var(--accent)]" />
                      )}
                    </button>
                  </div>

                  {/* Animated Voice Waveform Bars */}
                  {isListeningSpeech && (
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

                  <p className="text-xs font-mono text-white/70">
                    {isListeningSpeech
                      ? t('voiceSearch.listeningNow')
                      : t('voiceSearch.tapToSpeak')}
                  </p>

                  {/* Live Transcript Preview */}
                  {liveTranscript && (
                    <div className="w-full p-3.5 rounded-2xl bg-black/50 border border-[var(--border-active)] space-y-2.5 text-left">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-white leading-snug">
                          &quot;{liveTranscript}&quot;
                        </span>
                        {speechDecision && (
                          <span className="shrink-0 px-2 py-0.5 rounded-full bg-[var(--accent)]/20 border border-[var(--border-active)] text-[10px] font-mono font-bold text-[var(--accent)]">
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
                          className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-white/[0.07] hover:bg-white/[0.14] text-xs font-mono text-white transition-colors"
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

                  {speechError && (
                    <div className="w-full p-3 rounded-xl bg-rose-500/12 border border-rose-500/35 flex items-start gap-2 text-xs text-rose-200 text-left">
                      <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                      <span>{speechError}</span>
                    </div>
                  )}

                  <p className="text-[11px] font-mono text-white/45 leading-relaxed">
                    {t('voiceSearch.speakHint')}
                  </p>
                </div>
              )
            ) : (
              /* TAB 2: Audio Recognition / Voice Note Upload */
              <div className="space-y-4">
                {recognized ? (
                  <div className="space-y-4">
                    <div className="p-4 rounded-2xl bg-[var(--accent)]/12 border border-[var(--border-active)] space-y-3">
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--accent)]/20 text-[10px] font-mono font-bold text-[var(--accent)] uppercase tracking-wider">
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
                          <div className="text-xs font-medium text-white/75 truncate mt-0.5">
                            {recognized.artist}
                          </div>
                          {recognized.album && (
                            <div className="text-[10px] font-mono text-white/45 truncate mt-1">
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
                        className="flex-1 flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] border border-white/15 text-xs font-mono font-bold text-white transition-colors"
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
                      className="w-full py-2 text-xs font-mono text-white/55 hover:text-white flex items-center justify-center gap-1.5 transition-colors"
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
                      <p className="text-[11px] font-mono text-white/55 leading-relaxed">
                        {t('voiceSearch.recognizeHint')}
                      </p>
                    </div>

                    {/* Live Recording / Analyzing Area */}
                    {isAnalyzingAudio ? (
                      <div className="w-full py-6 flex flex-col items-center gap-3 rounded-2xl bg-[var(--accent)]/10 border border-[var(--border-active)]">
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
                          {t('voiceSearch.recordingCountdown', { sec: remainingSec })}
                        </div>
                        <button
                          type="button"
                          disabled={recordElapsedSec < 2}
                          onClick={stopAudioRecordingNow}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs disabled:opacity-40 transition-all"
                        >
                          <Square className="w-3.5 h-3.5 fill-current" />
                          <span>{t('voiceSearch.stopAndIdentifyBtn')}</span>
                        </button>
                      </div>
                    ) : (
                      <div className="w-full space-y-3">
                        <button
                          type="button"
                          onClick={() => void startAudioRecording()}
                          className="w-full py-4 px-5 rounded-2xl bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-sm shadow-[var(--glow-shadow)] hover:opacity-95 active:scale-[0.99] transition-all flex items-center justify-center gap-2.5"
                        >
                          <AudioLines className="w-5 h-5" />
                          <span>{t('voiceSearch.recordBtn')}</span>
                        </button>

                        <label className="w-full py-3.5 px-4 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] border border-dashed border-white/20 hover:border-[var(--border-active)] text-xs font-mono text-white/85 cursor-pointer transition-colors flex flex-col items-center gap-1">
                          <span className="flex items-center gap-2 font-bold">
                            <Upload className="w-4 h-4 text-[var(--accent)]" />
                            <span>{t('voiceSearch.uploadVoiceNoteBtn')}</span>
                          </span>
                          <span className="text-[10px] text-white/45">
                            {t('voiceSearch.uploadHint')}
                          </span>
                          <input
                            type="file"
                            accept="audio/*,.ogg,.opus,.m4a,.mp3,.wav"
                            onChange={handleVoiceNoteFileChange}
                            className="hidden"
                          />
                        </label>
                      </div>
                    )}

                    {/* Clean Error / Fallback Cards */}
                    {recognizeError && !isAnalyzingAudio && !isRecordingAudio && (
                      <div className="w-full p-3.5 rounded-2xl bg-white/[0.04] border border-amber-400/30 text-left space-y-1.5">
                        <div className="flex items-center gap-2 text-xs font-bold text-amber-200">
                          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                          <span>
                            {recognizeError === 'engine_unavailable'
                              ? t('voiceSearch.engineUnavailableTitle')
                              : recognizeError === 'not_found'
                              ? t('voiceSearch.notFoundTitle')
                              : recognizeError === 'busy'
                              ? t('voiceSearch.busyError')
                              : recognizeError === 'too_large'
                              ? t('voiceSearch.fileTooLargeError')
                              : recognizeError === 'node_offline'
                              ? t('voiceSearch.nodeOfflineError')
                              : recognizeError === 'mic_denied'
                              ? t('voiceSearch.micPermissionDenied')
                              : t('voiceSearch.micUnavailableError')}
                          </span>
                        </div>
                        {recognizeError === 'engine_unavailable' && (
                          <p className="text-[11px] font-mono text-white/60 leading-relaxed pl-6">
                            {t('voiceSearch.engineUnavailableDesc')}
                          </p>
                        )}
                        {recognizeError === 'not_found' && (
                          <p className="text-[11px] font-mono text-white/60 leading-relaxed pl-6">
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
    </AnimatePresence>
  );
};
