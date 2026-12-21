// ECHOLITH - Native On-Device Speech-to-Text Wrapper for Capacitor Android/iOS
// Strictly client-only and dynamically imported so older APKs without the plugin
// and web browsers never crash or bundle native plugin code upfront.
'use client';

import type { PluginListenerHandle } from '@capacitor/core';
import type {
  SpeechRecognitionErrorEvent,
  SpeechRecognitionListeningEvent,
  SpeechRecognitionPartialResultEvent,
  SpeechRecognitionPlugin,
} from '@capgo/capacitor-speech-recognition';
import { logger } from './logger';
import { isCapacitor } from './platform';
import {
  resolveNativeSpeechLocale,
  type SttLanguageSelection,
} from './voiceSearchHeuristic';

type CapacitorWindow = Window & {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    isPluginAvailable?: (name: string) => boolean;
  };
};

export type NativeSpeechErrorKind =
  | 'permission_denied'
  | 'no_speech'
  | 'unavailable'
  | 'audio_capture'
  | 'other';

export interface NativeSpeechStartParams {
  lang: SttLanguageSelection;
  uiLocale?: string | null;
  onListeningStart?: () => void;
  onPartial?: (text: string) => void;
  onAudioLevel?: (level: number) => void;
  onFinal?: (text: string) => void;
  onError?: (kind: NativeSpeechErrorKind, detail?: string) => void;
}

export interface NativeSpeechStartResult {
  started: boolean;
  usedOnDevice?: boolean;
  permissionDenied?: boolean;
  fallbackToNext?: boolean;
}

let activeListeners: PluginListenerHandle[] = [];
let activeSessionToken = 0;
let activePluginRef: SpeechRecognitionPlugin | null = null;
let activeLatestText = '';
let activeFinalized = false;
let activeManualCancel = false;
let activeCallbacks: Pick<NativeSpeechStartParams, 'onFinal' | 'onError'> | null = null;

/**
 * Returns true ONLY inside Capacitor Android/iOS builds that actually include the native
 * SpeechRecognition plugin (older APKs without the plugin safely return false and fall back).
 */
export function isNativeSpeechPluginAvailable(): boolean {
  if (typeof window === 'undefined' || !isCapacitor()) return false;
  const cap = (window as CapacitorWindow).Capacitor;
  if (typeof cap?.isPluginAvailable !== 'function') return false;
  try {
    return Boolean(cap.isPluginAvailable('SpeechRecognition'));
  } catch {
    return false;
  }
}

async function loadSpeechRecognitionPlugin(): Promise<SpeechRecognitionPlugin | null> {
  if (!isNativeSpeechPluginAvailable()) return null;
  if (activePluginRef) return activePluginRef;
  try {
    const mod = await import('@capgo/capacitor-speech-recognition');
    if (mod?.SpeechRecognition) {
      activePluginRef = mod.SpeechRecognition;
      return activePluginRef;
    }
  } catch (err) {
    logger.debug('[STT] Native SpeechRecognition plugin unavailable, falling back:', err);
  }
  return null;
}

async function cleanupNativeListeners(plugin?: SpeechRecognitionPlugin | null): Promise<void> {
  const handles = activeListeners;
  activeListeners = [];
  await Promise.allSettled(
    handles.map(async (h) => {
      try {
        await h.remove();
      } catch {}
    })
  );
  if (plugin && typeof plugin.removeAllListeners === 'function') {
    try {
      await plugin.removeAllListeners();
    } catch {}
  }
}

function classifyNativePluginError(code?: string, message?: string): NativeSpeechErrorKind {
  const combined = `${code || ''} ${message || ''}`.toLowerCase();
  if (
    combined.includes('permission') ||
    combined.includes('denied') ||
    combined.includes('not_authorized') ||
    combined.includes('insufficient_permissions')
  ) {
    return 'permission_denied';
  }
  if (
    combined.includes('no_match') ||
    combined.includes('no_speech') ||
    combined.includes('speech_timeout') ||
    combined.includes('timeout')
  ) {
    return 'no_speech';
  }
  if (
    combined.includes('unavailable') ||
    combined.includes('not_available') ||
    combined.includes('no_recognizer') ||
    combined.includes('recognizer_busy') === false && combined.includes('service')
  ) {
    return 'unavailable';
  }
  if (combined.includes('audio') || combined.includes('busy') || combined.includes('mic')) {
    return 'audio_capture';
  }
  return 'other';
}

function extractPartialText(ev: SpeechRecognitionPartialResultEvent): string {
  const direct =
    (typeof ev?.accumulatedText === 'string' && ev.accumulatedText.trim()) ||
    (Array.isArray(ev?.matches) && typeof ev.matches[0] === 'string' && ev.matches[0].trim()) ||
    (typeof ev?.accumulated === 'string' && ev.accumulated.trim()) ||
    '';
  return direct.replace(/\s+/g, ' ').trim();
}

export async function startNativeSpeechRecognition(
  params: NativeSpeechStartParams
): Promise<NativeSpeechStartResult> {
  const plugin = await loadSpeechRecognitionPlugin();
  if (!plugin) {
    return { started: false, fallbackToNext: true };
  }

  const sessionToken = ++activeSessionToken;
  activeLatestText = '';
  activeFinalized = false;
  activeManualCancel = false;
  activeCallbacks = { onFinal: params.onFinal, onError: params.onError };

  try {
    const avail = await plugin.available();
    if (sessionToken !== activeSessionToken) return { started: false };
    if (!avail?.available) {
      return { started: false, fallbackToNext: true };
    }

    let perm = await plugin.checkPermissions();
    if (sessionToken !== activeSessionToken) return { started: false };
    if (perm?.speechRecognition !== 'granted') {
      perm = await plugin.requestPermissions();
      if (sessionToken !== activeSessionToken) return { started: false };
    }
    if (perm?.speechRecognition !== 'granted') {
      return { started: false, permissionDenied: true };
    }

    const navLang = typeof navigator !== 'undefined' ? navigator.language : null;
    const language = resolveNativeSpeechLocale(params.lang, params.uiLocale, navLang);

    let useOnDeviceRecognition = false;
    try {
      if (typeof plugin.isOnDeviceRecognitionAvailable === 'function') {
        const onDev = await plugin.isOnDeviceRecognitionAvailable({ language });
        if (sessionToken !== activeSessionToken) return { started: false };
        useOnDeviceRecognition = Boolean(onDev?.available);
      }
    } catch {
      useOnDeviceRecognition = false;
    }

    await cleanupNativeListeners(plugin);
    if (sessionToken !== activeSessionToken) return { started: false };

    const finalizeSession = async (overrideText?: string) => {
      if (activeFinalized || sessionToken !== activeSessionToken) return;
      activeFinalized = true;
      let text = (overrideText || activeLatestText || '').replace(/\s+/g, ' ').trim();
      if (!text && !activeManualCancel && typeof plugin.getLastPartialResult === 'function') {
        try {
          const cached = await plugin.getLastPartialResult();
          if (cached?.available && cached.text) {
            text = cached.text.replace(/\s+/g, ' ').trim();
          }
        } catch {}
      }
      const cbs = activeCallbacks;
      activeCallbacks = null;
      await cleanupNativeListeners(plugin);
      if (activeManualCancel) return;
      if (text) {
        cbs?.onFinal?.(text);
      } else {
        cbs?.onError?.('no_speech');
      }
    };

    const hPartial = await plugin.addListener(
      'partialResults',
      (ev: SpeechRecognitionPartialResultEvent) => {
        if (sessionToken !== activeSessionToken || activeFinalized) return;
        const text = extractPartialText(ev);
        if (text) {
          activeLatestText = text;
          params.onPartial?.(text);
        }
        if (ev?.forced) {
          void finalizeSession(text);
        }
      }
    );
    activeListeners.push(hPartial);

    const hState = await plugin.addListener(
      'listeningState',
      (ev: SpeechRecognitionListeningEvent) => {
        if (sessionToken !== activeSessionToken) return;
        const isStarted = ev?.state === 'started' || ev?.status === 'started';
        const isStopped = ev?.state === 'stopped' || ev?.status === 'stopped';
        if (isStarted) {
          params.onListeningStart?.();
        } else if (isStopped && !activeFinalized) {
          if (ev?.reason === 'error' && !activeLatestText) {
            activeFinalized = true;
            const cbs = activeCallbacks;
            activeCallbacks = null;
            void cleanupNativeListeners(plugin);
            if (!activeManualCancel) {
              cbs?.onError?.(classifyNativePluginError(ev?.errorCode), ev?.errorCode);
            }
          } else {
            void finalizeSession();
          }
        }
      }
    );
    activeListeners.push(hState);

    const hError = await plugin.addListener('error', (ev: SpeechRecognitionErrorEvent) => {
      if (sessionToken !== activeSessionToken || activeFinalized) return;
      if (activeManualCancel) {
        activeFinalized = true;
        void cleanupNativeListeners(plugin);
        return;
      }
      // If we already captured partial speech and recognizer ended with timeout/no-match, emit it
      const kind = classifyNativePluginError(ev?.code, ev?.message);
      if (kind === 'no_speech' && activeLatestText) {
        void finalizeSession(activeLatestText);
        return;
      }
      activeFinalized = true;
      const cbs = activeCallbacks;
      activeCallbacks = null;
      void cleanupNativeListeners(plugin);
      cbs?.onError?.(kind, ev?.code || ev?.message);
    });
    activeListeners.push(hError);

    if (params.onAudioLevel) {
      const hLevel = await plugin.addListener('audioLevel', (ev) => {
        if (sessionToken !== activeSessionToken || activeFinalized) return;
        if (typeof ev?.level === 'number' && Number.isFinite(ev.level)) {
          params.onAudioLevel?.(Math.max(0, Math.min(1, ev.level)));
        }
      });
      activeListeners.push(hLevel);
    }

    const startRes = await plugin.start({
      language,
      maxResults: 3,
      popup: false,
      partialResults: true,
      addPunctuation: false,
      ...(useOnDeviceRecognition ? { useOnDeviceRecognition: true } : {}),
    });

    if (sessionToken !== activeSessionToken) {
      await stopNativeSpeechSession({ force: true, cancel: true });
      return { started: false };
    }

    params.onListeningStart?.();

    const immediateMatch =
      Array.isArray(startRes?.matches) && typeof startRes.matches[0] === 'string'
        ? startRes.matches[0].trim()
        : '';
    if (immediateMatch) {
      activeLatestText = immediateMatch;
      params.onPartial?.(immediateMatch);
    }

    return { started: true, usedOnDevice: useOnDeviceRecognition };
  } catch (err) {
    await cleanupNativeListeners(plugin);
    const msg = err instanceof Error ? err.message : String(err || '');
    const kind = classifyNativePluginError('', msg);
    if (kind === 'permission_denied') {
      return { started: false, permissionDenied: true };
    }
    return { started: false, fallbackToNext: true };
  }
}

/**
 * Stops the active native speech session cleanly.
 * - `cancel: false` (user tapped Done/Stop): gracefully stops so final partial transcript is delivered.
 * - `cancel: true` / `force: true` (modal closed or tab switched): tears down listeners & audio session immediately.
 */
export async function stopNativeSpeechSession(options?: {
  force?: boolean;
  cancel?: boolean;
}): Promise<void> {
  const cancel = Boolean(options?.cancel);
  const force = Boolean(options?.force);
  const plugin = activePluginRef;

  if (cancel) {
    activeManualCancel = true;
    activeSessionToken += 1;
    activeFinalized = true;
    activeCallbacks = null;
    activeLatestText = '';
  }

  if (!plugin) return;

  try {
    if (force && typeof plugin.forceStop === 'function') {
      await plugin.forceStop({ timeout: 1500 });
    } else if (typeof plugin.stop === 'function') {
      await plugin.stop();
    }
  } catch {
    // Ignore stop errors when recognizer already stopped
  }

  if (cancel) {
    await cleanupNativeListeners(plugin);
  }
}
