// ECHOLITH - Stall Guard, HTTP Error Probing, Stream Recovery & iOS 2x-Duration Anomaly Protection
import { logger } from '../logger';
import { computeStreamRetryDelayMs } from '../playbackGuard';
import type { DeckId, DeckInstance } from './types';

export interface StallRecoveryHost {
  getCtx: () => AudioContext | null;
  isDirectElementMode: () => boolean;
  isUsingElement: () => boolean;
  getActiveDeckId: () => DeckId;
  isPlaying: () => boolean;
  setPlaying: (val: boolean) => void;
  isLoadingPlayRequest: () => boolean;
  setLoadingPlayRequest: (val: boolean) => void;
  isRecoveringStall: () => boolean;
  setRecoveringStall: (val: boolean) => void;
  setTearingDown: (val: boolean) => void;
  getStallRecoverAttempts: () => number;
  setStallRecoverAttempts: (val: number) => void;
  getPlayRequestId: () => number;
  getBaseStreamUrl: () => string | null;
  setBaseStreamUrl: (url: string | null) => void;
  getLastPausedAt: () => number;
  getLastKnownElementTime: () => number;
  setLastKnownElementTime: (t: number) => void;
  setLastProgressAnchor: (t: number) => void;
  getStatusRetryReqId: () => number;
  setStatusRetryReqId: (id: number) => void;
  getLastProbedStatusForReq: () => { reqId: number; status: number } | null;
  setLastProbedStatusForReq: (val: { reqId: number; status: number } | null) => void;
  getExpectedDurationSec: () => number;
  getSyntheticEndedDeckGen: () => number;
  setSyntheticEndedDeckGen: (gen: number) => void;
  isCrossfadingOrTriggered: () => boolean;
  clearDeckStallTimer: (deck: DeckInstance | null | undefined) => void;
  assignDeckSource: (deck: DeckInstance, url: string, options?: { forceLoad?: boolean }) => number;
  clearDeckElementSource: (deck: DeckInstance) => void;
  cancelActiveTransition: (clearStandbySrc?: boolean) => void;
  syncPlaybackTicker: () => void;
  rampAntiClickGain: (targetGain: number, durationSec?: number, fromValue?: number) => void;
  emitDeckDurationIfKnown: (audio: HTMLAudioElement | null | undefined) => void;
  onBufferingChange: (buffering: boolean) => void;
  onTelemetryChange: () => void;
  onError: (message: string) => void;
  onEnded: () => void;
  onAutoplayBlocked: () => void;
}

export function isSafariDoubledDuration(
  directElementMode: boolean,
  expectedDurationSec: number,
  rawDur: number
): boolean {
  if (!directElementMode) return false;
  if (expectedDurationSec < 20 || !Number.isFinite(rawDur) || rawDur <= expectedDurationSec) {
    return false;
  }
  const ratio = rawDur / expectedDurationSec;
  // Catch YouTube DASH fMP4 doubling even when video & track metadata differ slightly (e.g. 2:39 vs 2:51 -> 5:43 = 2.155x)
  return ratio >= 1.65 && ratio <= 2.35;
}

export function resolveEffectiveElementDuration(
  directElementMode: boolean,
  expectedDurationSec: number,
  rawDur: number
): number {
  if (!Number.isFinite(rawDur) || rawDur <= 0) {
    return directElementMode && expectedDurationSec > 0 ? expectedDurationSec : 0;
  }
  if (isSafariDoubledDuration(directElementMode, expectedDurationSec, rawDur)) {
    return expectedDurationSec;
  }
  return rawDur;
}

export function maybeCompleteIosSilentTail(
  host: StallRecoveryHost,
  deck: DeckInstance,
  cur: number,
  rawDur: number
): boolean {
  if (!host.isDirectElementMode() || !host.isUsingElement() || !deck.isPlaying) return false;
  if (deck.isResetting || !deck.expectedSrc) return false;
  if (host.isCrossfadingOrTriggered()) return false;
  if (host.getSyntheticEndedDeckGen() === deck.loadGen) return true;
  const expected = host.getExpectedDurationSec();
  if (!isSafariDoubledDuration(host.isDirectElementMode(), expected, rawDur)) return false;

  // Wait a small 0.6s grace margin past the real YouTube track length so reverb/fade tails finish cleanly,
  // then advance instead of letting Safari tick silently through the bogus 2nd half (T -> 2T).
  if (cur < expected + 0.6) return false;

  host.setSyntheticEndedDeckGen(deck.loadGen);
  deck.isPlaying = false;
  host.clearDeckStallTimer(deck);
  try {
    deck.audio.pause();
  } catch {}
  host.setPlaying(false);
  host.setLoadingPlayRequest(false);
  host.syncPlaybackTicker();
  host.onEnded();
  return true;
}

export function isStreamProxyUrl(url?: string | null): boolean {
  if (!url || url.startsWith('blob:') || url.startsWith('data:')) return false;
  return (
    url.includes('/api/music/stream') ||
    url.includes('/api/music/hls/') ||
    url.includes('/api/music/sc-hls')
  );
}

export function toProgressiveStreamFallbackUrl(url?: string | null): string | null {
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

export function buildCacheBustedUrl(url: string): string | null {
  if (!url || url.startsWith('blob:') || url.startsWith('data:')) return null;
  const cleaned = url.replace(/([?&])_cb=\d+&?/g, '$1').replace(/[?&]$/, '');
  const sep = cleaned.includes('?') ? '&' : '?';
  return `${cleaned}${sep}_cb=${Date.now()}`;
}

export function getAudioBufferedEnd(audio: HTMLAudioElement): number {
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

export function classifyMediaError(
  err: MediaError | null | undefined,
  deckId: string,
  directElementMode: boolean,
  srcUrl?: string | null
): string {
  const rawMsg = (err?.message || '').trim();
  const code = err?.code ?? 0;
  logger.debug(
    `[AUDIO ENGINE] Deck ${deckId} media error (code=${code || 'unknown'}, direct=${directElementMode}): ${rawMsg || '(empty message)'}`,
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

export function formatCaughtPlaybackError(
  err: unknown,
  deckId: string,
  fallback: string
): string {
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

export function armStallGuardOnHost(
  host: StallRecoveryHost,
  deck: DeckInstance,
  expectedDeckGen: number
): void {
  if (
    deck.stallTimer ||
    deck.isResetting ||
    !deck.expectedSrc ||
    host.isRecoveringStall() ||
    host.getStallRecoverAttempts() >= 2
  ) {
    return;
  }
  if (!buildCacheBustedUrl(host.getBaseStreamUrl() || deck.expectedSrc || deck.streamUrl || '')) {
    return;
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    host.setPlaying(false);
    host.syncPlaybackTicker();
    host.onBufferingChange(false);
    host.onError('NETWORK_OFFLINE');
    return;
  }

  const anchorTime = deck.audio.currentTime;
  const initialBufferedEnd = getAudioBufferedEnd(deck.audio);
  const expectedReqId = host.getPlayRequestId();
  const isInitialStartupLoad = host.isLoadingPlayRequest() && !host.isPlaying();
  const stallTimeoutMs = host.isDirectElementMode()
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
      !host.isUsingElement() ||
      (!host.isPlaying() && !host.isLoadingPlayRequest()) ||
      deck.isResetting ||
      deck.loadGen !== expectedDeckGen ||
      host.getActiveDeckId() !== deck.id ||
      host.getPlayRequestId() !== expectedReqId
    ) {
      return;
    }
    const currentBufferedEnd = getAudioBufferedEnd(deck.audio);
    // Never tear down a deck that is already ready or actively making forward buffer progress
    if (deck.audio.readyState >= 2 || currentBufferedEnd > initialBufferedEnd + 0.5) {
      return;
    }
    const stuckAtStartup =
      host.isLoadingPlayRequest() && !host.isPlaying() && deck.audio.readyState < 2;
    if (
      Math.abs(deck.audio.currentTime - anchorTime) < 0.2 &&
      (!deck.audio.paused || stuckAtStartup)
    ) {
      void attemptDeckRecoveryOnHost(host, deck, expectedDeckGen, expectedReqId);
    }
  }, stallTimeoutMs);
}

export async function probeStreamErrorStatusOnHost(
  host: StallRecoveryHost,
  deck: DeckInstance,
  capturedDeckGen: number,
  capturedReqId: number,
  streamUrl: string
): Promise<{ status: number; retryAfter: string | null }> {
  if (typeof fetch !== 'function' || !isStreamProxyUrl(streamUrl)) {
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
      capturedReqId !== host.getPlayRequestId() ||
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

export async function executeSilentStatusRetryOnHost(
  host: StallRecoveryHost,
  deck: DeckInstance,
  expectedDeckGen: number,
  capturedReqId: number,
  sourceUrl: string,
  priorStatus: number
): Promise<void> {
  if (
    capturedReqId !== host.getPlayRequestId() ||
    expectedDeckGen !== deck.loadGen ||
    deck.isResetting ||
    !host.isUsingElement() ||
    host.getActiveDeckId() !== deck.id
  ) {
    return;
  }

  const retryUrl = buildCacheBustedUrl(sourceUrl) || sourceUrl;
  const ctx = host.getCtx();
  if (!host.isDirectElementMode() && ctx && ctx.state === 'suspended') {
    await ctx.resume().catch(() => {});
  }
  if (
    capturedReqId !== host.getPlayRequestId() ||
    expectedDeckGen !== deck.loadGen ||
    deck.isResetting
  ) {
    return;
  }

  const retryGen = host.assignDeckSource(deck, retryUrl);
  try {
    host.rampAntiClickGain(0, 0);
    await deck.audio.play();
    if (
      capturedReqId !== host.getPlayRequestId() ||
      retryGen !== deck.loadGen ||
      deck.isResetting
    ) {
      deck.audio.pause();
      deck.isPlaying = false;
      return;
    }
    deck.isPlaying = true;
    host.setPlaying(true);
    host.syncPlaybackTicker();
    host.rampAntiClickGain(1, 0.025, 0);
    host.onBufferingChange(false);
    host.emitDeckDurationIfKnown(deck.audio);
    host.onTelemetryChange();
  } catch (err: unknown) {
    const errName = err instanceof Error ? err.name : '';
    if (
      errName === 'AbortError' ||
      capturedReqId !== host.getPlayRequestId() ||
      retryGen !== deck.loadGen ||
      deck.isResetting
    ) {
      return;
    }
    deck.isPlaying = false;
    host.setPlaying(false);
    host.syncPlaybackTicker();
    if (errName === 'NotAllowedError') {
      host.onBufferingChange(false);
      host.onAutoplayBlocked();
      return;
    }
    const fallbackCode = priorStatus === 429 ? 'HTTP_429_RATE_LIMIT' : 'HTTP_503_OVERLOADED';
    void handleActiveDeckMediaFailureOnHost(host, deck, retryGen, capturedReqId, fallbackCode);
  }
}

export async function handleActiveDeckMediaFailureOnHost(
  host: StallRecoveryHost,
  deck: DeckInstance,
  capturedDeckGen: number,
  capturedReqId: number,
  normalizedCode: string
): Promise<void> {
  if (
    capturedReqId !== host.getPlayRequestId() ||
    capturedDeckGen !== deck.loadGen ||
    deck.isResetting ||
    !host.isUsingElement() ||
    host.getActiveDeckId() !== deck.id
  ) {
    return;
  }
  if (normalizedCode === 'MEDIA_ERR_ABORTED') return;
  if (deck.handledFailureGen === capturedDeckGen) return;
  deck.handledFailureGen = capturedDeckGen;

  host.clearDeckStallTimer(deck);
  const sourceUrl = host.getBaseStreamUrl() || deck.expectedSrc || deck.streamUrl;

  // Inspect lightweight HEAD status for our stream proxy before surfacing format/decoder errors
  const shouldProbeProxyStatus = Boolean(
    sourceUrl &&
      isStreamProxyUrl(sourceUrl) &&
      (normalizedCode === 'MEDIA_ERR_SRC_NOT_SUPPORTED' ||
        normalizedCode === 'MEDIA_ERR_DECODE' ||
        normalizedCode === 'HTTP_429_RATE_LIMIT' ||
        normalizedCode === 'HTTP_503_OVERLOADED' ||
        normalizedCode.includes('stream source playback error'))
  );

  if (shouldProbeProxyStatus && sourceUrl) {
    const probe = await probeStreamErrorStatusOnHost(
      host,
      deck,
      capturedDeckGen,
      capturedReqId,
      sourceUrl
    );
    if (
      capturedReqId !== host.getPlayRequestId() ||
      capturedDeckGen !== deck.loadGen ||
      deck.isResetting ||
      !host.isUsingElement() ||
      host.getActiveDeckId() !== deck.id
    ) {
      return;
    }

    const lastProbed = host.getLastProbedStatusForReq();
    const effectiveStatus =
      probe.status > 0
        ? probe.status
        : lastProbed?.reqId === capturedReqId
        ? lastProbed.status
        : 0;

    if (effectiveStatus === 429 || effectiveStatus === 503 || effectiveStatus === 504) {
      host.setLastProbedStatusForReq({ reqId: capturedReqId, status: effectiveStatus });
      if (
        (effectiveStatus === 429 || effectiveStatus === 503) &&
        host.getStatusRetryReqId() !== capturedReqId
      ) {
        host.setStatusRetryReqId(capturedReqId);
        const retryDelayMs = computeStreamRetryDelayMs(probe.retryAfter, effectiveStatus);
        host.onBufferingChange(true);
        deck.retryTimer = setTimeout(() => {
          deck.retryTimer = null;
          void executeSilentStatusRetryOnHost(
            host,
            deck,
            capturedDeckGen,
            capturedReqId,
            sourceUrl,
            effectiveStatus
          );
        }, retryDelayMs);
        return;
      }

      host.cancelActiveTransition(false);
      host.setPlaying(false);
      host.syncPlaybackTicker();
      host.onBufferingChange(false);
      host.onError(effectiveStatus === 429 ? 'HTTP_429_RATE_LIMIT' : 'HTTP_503_OVERLOADED');
      return;
    }

    if (effectiveStatus === 410) {
      host.cancelActiveTransition(false);
      host.setPlaying(false);
      host.syncPlaybackTicker();
      host.onBufferingChange(false);
      host.onError('VIDEO_UNAVAILABLE');
      return;
    }

    if (effectiveStatus === 422) {
      host.cancelActiveTransition(false);
      host.setPlaying(false);
      host.syncPlaybackTicker();
      host.onBufferingChange(false);
      host.onError('LIVE_STREAM_UNSUPPORTED');
      return;
    }
  }

  const lastPausedAt = host.getLastPausedAt();
  const expiredAfterPause = lastPausedAt > 0 && Date.now() - lastPausedAt > 4000;
  const isActiveLoadAttempt =
    capturedReqId === host.getPlayRequestId() &&
    capturedDeckGen === deck.loadGen &&
    !deck.isResetting &&
    Boolean(deck.expectedSrc);
  const canRecover = Boolean(
    sourceUrl &&
      buildCacheBustedUrl(sourceUrl) &&
      host.getStallRecoverAttempts() < 2 &&
      (host.isPlaying() || isActiveLoadAttempt || expiredAfterPause)
  );

  if (canRecover && !host.isRecoveringStall()) {
    const preferProgressiveFallback = Boolean(
      sourceUrl &&
        (sourceUrl.includes('/api/music/hls/') || sourceUrl.includes('/api/music/sc-hls')) &&
        (normalizedCode === 'MEDIA_ERR_SRC_NOT_SUPPORTED' || normalizedCode === 'MEDIA_ERR_DECODE')
    );
    void attemptDeckRecoveryOnHost(
      host,
      deck,
      capturedDeckGen,
      capturedReqId,
      preferProgressiveFallback
    );
    return;
  }

  host.cancelActiveTransition(false);
  host.setPlaying(false);
  host.setLoadingPlayRequest(false);
  host.syncPlaybackTicker();
  host.onBufferingChange(false);
  host.onError(normalizedCode);
}

export async function attemptDeckRecoveryOnHost(
  host: StallRecoveryHost,
  deck: DeckInstance,
  expectedDeckGen?: number,
  expectedReqId?: number,
  forceProgressiveFallback = false
): Promise<void> {
  if (host.isRecoveringStall()) return;
  const capturedReqId = expectedReqId ?? host.getPlayRequestId();
  const initialDeckGen = expectedDeckGen ?? deck.loadGen;
  if (
    capturedReqId !== host.getPlayRequestId() ||
    initialDeckGen !== deck.loadGen ||
    deck.isResetting ||
    host.getActiveDeckId() !== deck.id
  ) {
    return;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    host.setPlaying(false);
    host.syncPlaybackTicker();
    host.onBufferingChange(false);
    host.onError('NETWORK_OFFLINE');
    return;
  }
  const sourceUrl = host.getBaseStreamUrl() || deck.expectedSrc || deck.streamUrl;
  if (!sourceUrl || host.getStallRecoverAttempts() >= 2) {
    host.clearDeckElementSource(deck);
    host.setPlaying(false);
    host.syncPlaybackTicker();
    host.onBufferingChange(false);
    host.onError(`Deck ${deck.id} stream recovery exhausted (timeout)`);
    return;
  }

  host.setRecoveringStall(true);
  host.onBufferingChange(true);

  try {
    while (host.getStallRecoverAttempts() < 2) {
      if (host.getStallRecoverAttempts() > 0) {
        await new Promise<void>((r) => setTimeout(r, 900));
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        host.clearDeckElementSource(deck);
        host.setPlaying(false);
        host.onBufferingChange(false);
        host.onError('NETWORK_OFFLINE');
        return;
      }
      if (
        capturedReqId !== host.getPlayRequestId() ||
        deck.isResetting ||
        !host.isUsingElement() ||
        host.getActiveDeckId() !== deck.id
      ) {
        return;
      }

      const nextAttempts = host.getStallRecoverAttempts() + 1;
      host.setStallRecoverAttempts(nextAttempts);
      const resumeAt = Math.max(0, deck.audio.currentTime || host.getLastKnownElementTime() || 0);
      let recoveryBaseUrl = host.getBaseStreamUrl() || sourceUrl;
      if (
        (recoveryBaseUrl.includes('/api/music/hls/') ||
          recoveryBaseUrl.includes('/api/music/sc-hls')) &&
        (forceProgressiveFallback || nextAttempts >= 2)
      ) {
        const progressiveUrl = toProgressiveStreamFallbackUrl(recoveryBaseUrl);
        if (progressiveUrl) {
          recoveryBaseUrl = progressiveUrl;
          host.setBaseStreamUrl(progressiveUrl);
        }
      }
      const retryUrl = buildCacheBustedUrl(recoveryBaseUrl);
      if (!retryUrl) break;

      const ctx = host.getCtx();
      if (!host.isDirectElementMode() && ctx && ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      if (capturedReqId !== host.getPlayRequestId() || deck.isResetting) {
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

        host.setTearingDown(true);
        try {
          deck.audio.pause();
          recoveryGen = host.assignDeckSource(deck, retryUrl, { forceLoad: true });
        } finally {
          host.setTearingDown(false);
        }
      });

      if (
        capturedReqId !== host.getPlayRequestId() ||
        recoveryGen !== deck.loadGen ||
        deck.isResetting ||
        !host.isUsingElement() ||
        host.getActiveDeckId() !== deck.id
      ) {
        return;
      }

      if (!loaded) {
        continue;
      }

      try {
        if (
          resumeAt > 0.25 &&
          (!Number.isFinite(deck.audio.duration) || resumeAt < deck.audio.duration)
        ) {
          deck.audio.currentTime = resumeAt;
        }
        host.rampAntiClickGain(0, 0);
        await deck.audio.play();
        if (
          capturedReqId !== host.getPlayRequestId() ||
          recoveryGen !== deck.loadGen ||
          deck.isResetting
        ) {
          deck.audio.pause();
          deck.isPlaying = false;
          return;
        }
        deck.isPlaying = true;
        host.setPlaying(true);
        host.syncPlaybackTicker();
        const anchor = deck.audio.currentTime || resumeAt;
        host.setLastKnownElementTime(anchor);
        host.setLastProgressAnchor(anchor);
        host.rampAntiClickGain(1, 0.025, 0);
        host.onBufferingChange(false);
        return;
      } catch (err: unknown) {
        const errName = err instanceof Error ? err.name : '';
        if (
          errName === 'AbortError' ||
          capturedReqId !== host.getPlayRequestId() ||
          recoveryGen !== deck.loadGen ||
          deck.isResetting
        ) {
          return;
        }
      }
    }

    if (capturedReqId !== host.getPlayRequestId() || deck.isResetting) {
      return;
    }

    // Release dangling HTTP connection so server yt-dlp slot is not held after recovery fails
    host.clearDeckElementSource(deck);
    host.setPlaying(false);
    host.syncPlaybackTicker();
    host.onBufferingChange(false);
    host.onError(`Deck ${deck.id} stream failed after reconnect timeout`);
  } finally {
    host.setRecoveringStall(false);
  }
}
