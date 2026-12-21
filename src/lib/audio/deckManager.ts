// ECHOLITH - Dual-Deck Lifecycle, Playback Properties, URL Normalization & Preloading
import { logger } from '../logger';
import { shouldIgnoreDeckMediaError } from '../playbackGuard';
import type { DeckId, DeckInstance, MediaStateSyncReason } from './types';

export interface DeckPlaybackProps {
  playbackRate: number;
  preservesPitch: boolean;
  directElementMode: boolean;
  hasGainNode: boolean;
  volume: number;
  isMuted: boolean;
}

export interface DeckCreationHost {
  directElementMode: boolean;
  ctx: AudioContext | null;
  destinationNode: AudioNode | null;
  getPlaybackProps: () => DeckPlaybackProps;
  isUsingElement: () => boolean;
  getActiveDeckId: () => DeckId;
  isPlaying: () => boolean;
  setPlaying: (val: boolean) => void;
  isLoadingPlayRequest: () => boolean;
  setLoadingPlayRequest: (val: boolean) => void;
  isRecoveringStall: () => boolean;
  setRecoveringStall: (val: boolean) => void;
  isTearingDown: () => boolean;
  isCrossfadingOrTriggered: () => boolean;
  getPlayRequestId: () => number;
  getLastProgressAnchor: () => number;
  setLastProgressAnchor: (val: number) => void;
  setLastKnownElementTime: (val: number) => void;
  setStallRecoverAttempts: (val: number) => void;
  markIosAudioUnlocked: () => void;
  isSafariDoubledDuration: (rawDur: number) => boolean;
  resolveEffectiveElementDuration: (rawDur: number) => number;
  maybeCompleteIosSilentTail: (deck: DeckInstance, cur: number, rawDur: number) => boolean;
  checkElementAbLoop: (deck: DeckInstance, cur: number, dur: number) => boolean;
  evaluateDeckTransitions: (cur: number, dur: number) => void;
  clearDeckStallTimer: (deck: DeckInstance) => void;
  armStallGuard: (deck: DeckInstance, loadGen: number) => void;
  resetDeck: (deck: DeckInstance, options?: { clearSrc?: boolean; zeroGain?: boolean }) => void;
  classifyMediaError: (
    err: MediaError | null | undefined,
    deckId: string,
    srcUrl?: string | null
  ) => string;
  handleActiveDeckMediaFailure: (
    deck: DeckInstance,
    capturedDeckGen: number,
    capturedReqId: number,
    normalizedCode: string
  ) => void;
  syncPlaybackTicker: () => void;
  emitMediaStateSync: (reason: MediaStateSyncReason) => void;
  onDurationChange: (dur: number) => void;
  onTimeUpdate: (cur: number, dur: number) => void;
  onBufferingChange: (buffering: boolean) => void;
  onTelemetryChange: () => void;
  onEnded: () => void;
}

export interface DeckMutationHost {
  directElementMode: boolean;
  ctx: AudioContext | null;
  getPlaybackProps: () => DeckPlaybackProps;
  setSyntheticEndedDeckGen: (gen: number) => void;
  setTearingDown: (val: boolean) => void;
}

export function normalizeComparableUrl(rawUrl?: string | null): string {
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

export function isSameStreamUrl(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  return a === b || normalizeComparableUrl(a) === normalizeComparableUrl(b);
}

export function revokeBlobUrl(url: string | null): void {
  // Offline vault ObjectURLs are lifecycle-managed by offlineCache LRU; only revoke unowned local file blobs
  if (url && url.startsWith('blob:') && url.includes('#monolith-ephemeral')) {
    try {
      URL.revokeObjectURL(url);
    } catch {}
  }
}

export function emitDeckSwitchedEvent(): void {
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent('monolith-deck-switched'));
    } catch {}
  }
}

export function syncDeckPlaybackProps(audio: HTMLAudioElement, props: DeckPlaybackProps): void {
  audio.preload = 'auto';
  audio.playbackRate = props.playbackRate;
  audio.preservesPitch = props.preservesPitch;
  (audio as any).webkitPreservesPitch = props.preservesPitch;
  (audio as any).mozPreservesPitch = props.preservesPitch;
  if (props.directElementMode || !props.hasGainNode) {
    audio.volume = props.isMuted ? 0 : props.volume;
    audio.muted = props.isMuted;
  }
}

export function applyDirectElementVolume(
  deckA: DeckInstance | null,
  deckB: DeckInstance | null,
  volume: number,
  isMuted: boolean
): void {
  const target = isMuted ? 0 : volume;
  if (deckA?.audio) {
    deckA.audio.volume = target;
    deckA.audio.muted = isMuted;
  }
  if (deckB?.audio) {
    deckB.audio.volume = target;
    deckB.audio.muted = isMuted;
  }
}

export function cancelDeckAsyncWork(deck: DeckInstance | null | undefined): void {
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

export function assignDeckSource(
  host: DeckMutationHost,
  deck: DeckInstance,
  url: string,
  options?: { forceLoad?: boolean }
): number {
  cancelDeckAsyncWork(deck);
  const nextGen = ++deck.loadGen;
  host.setSyntheticEndedDeckGen(-1);
  deck.isResetting = false;
  deck.handledFailureGen = -1;
  const prevUrl = deck.streamUrl;
  deck.streamUrl = url;
  deck.expectedSrc = url;
  syncDeckPlaybackProps(deck.audio, host.getPlaybackProps());
  deck.audio.src = url;
  if (host.directElementMode) {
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
  if (prevUrl && !isSameStreamUrl(prevUrl, url)) {
    revokeBlobUrl(prevUrl);
  }
  return nextGen;
}

export function resetDeck(
  host: Pick<DeckMutationHost, 'ctx' | 'setTearingDown'>,
  deck: DeckInstance | null | undefined,
  options?: { clearSrc?: boolean; zeroGain?: boolean }
): void {
  if (!deck) return;
  cancelDeckAsyncWork(deck);
  deck.loadGen += 1;
  deck.isResetting = true;
  deck.handledFailureGen = deck.loadGen;
  deck.isPlaying = false;
  deck.expectedSrc = null;
  const deadUrl = deck.streamUrl;
  deck.streamUrl = null;
  const clearSrc = options?.clearSrc !== false;

  host.setTearingDown(true);
  try {
    deck.audio.pause();
    if (options?.zeroGain && host.ctx && deck.gainNode) {
      deck.gainNode.gain.cancelScheduledValues(host.ctx.currentTime);
      deck.gainNode.gain.setValueAtTime(0, host.ctx.currentTime);
    }
    if (clearSrc) {
      deck.audio.removeAttribute('src');
      deck.audio.load();
    }
    revokeBlobUrl(deadUrl);
  } catch {
    // Ignore media element cleanup errors during teardown
  } finally {
    host.setTearingDown(false);
  }
}

export function isStandbyDeckReady(
  deckA: DeckInstance | null,
  deckB: DeckInstance | null,
  activeDeckId: DeckId,
  expectedUrl?: string
): boolean {
  const standbyDeck = activeDeckId === 'deckA' ? deckB : deckA;
  if (!standbyDeck || !standbyDeck.streamUrl) return false;
  if (expectedUrl && !isSameStreamUrl(standbyDeck.streamUrl, expectedUrl)) return false;
  return standbyDeck.audio.readyState >= 2;
}

export function hasStandbyDeckForUrl(
  deckA: DeckInstance | null,
  deckB: DeckInstance | null,
  activeDeckId: DeckId,
  expectedUrl?: string
): boolean {
  const standbyDeck = activeDeckId === 'deckA' ? deckB : deckA;
  if (!standbyDeck || !standbyDeck.streamUrl) return false;
  if (!standbyDeck.audio.getAttribute('src') && standbyDeck.audio.readyState === 0) return false;
  if (expectedUrl && !isSameStreamUrl(standbyDeck.streamUrl, expectedUrl)) return false;
  return true;
}

export function preloadStandbyDeck(
  host: DeckMutationHost & { onTelemetryChange: () => void },
  standbyDeck: DeckInstance | null,
  url: string
): void {
  if (!standbyDeck) return;
  if (
    isSameStreamUrl(standbyDeck.streamUrl, url) &&
    (standbyDeck.audio.readyState >= 1 || Boolean(standbyDeck.audio.getAttribute('src')))
  ) {
    return;
  }

  try {
    standbyDeck.audio.pause();
    standbyDeck.isPlaying = false;
    if (host.ctx && standbyDeck.gainNode) {
      const now = host.ctx.currentTime;
      standbyDeck.gainNode.gain.cancelScheduledValues(now);
      standbyDeck.gainNode.gain.setValueAtTime(0, now);
    }
    standbyDeck.audio.preload = 'auto';
    assignDeckSource(host, standbyDeck, url);
    host.onTelemetryChange();
  } catch {}
}

export function createDeckInstance(host: DeckCreationHost, id: DeckId): DeckInstance {
  const props = host.getPlaybackProps();
  const audio = new Audio();
  if (!host.directElementMode) {
    audio.crossOrigin = 'anonymous';
  }
  audio.preload = 'auto';
  audio.preservesPitch = props.preservesPitch;
  (audio as any).playsInline = true;
  audio.setAttribute('playsinline', 'true');
  audio.setAttribute('webkit-playsinline', 'true');
  (audio as any).webkitPreservesPitch = props.preservesPitch;
  (audio as any).mozPreservesPitch = props.preservesPitch;
  audio.playbackRate = props.playbackRate;
  if (host.directElementMode) {
    audio.volume = props.isMuted ? 0 : props.volume;
    audio.muted = props.isMuted;
  }

  let gainNode: GainNode | null = null;
  let sourceNode: MediaElementAudioSourceNode | null = null;
  if (!host.directElementMode && host.ctx && host.destinationNode) {
    gainNode = host.ctx.createGain();
    gainNode.gain.value = id === 'deckA' ? 1 : 0;
    gainNode.connect(host.destinationNode);

    try {
      sourceNode = host.ctx.createMediaElementSource(audio);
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
    if (host.isUsingElement() && host.getActiveDeckId() === id) {
      const rawDur = audio.duration;
      if (Number.isFinite(rawDur) && rawDur > 0) {
        if (host.isSafariDoubledDuration(rawDur)) {
          return;
        }
        host.onDurationChange(Math.round(rawDur));
        host.emitMediaStateSync('durationchange');
      }
    }
  };

  audio.onloadedmetadata = emitDurationIfActive;
  audio.ondurationchange = emitDurationIfActive;

  audio.onplay = () => {
    if (deck.isResetting || !deck.expectedSrc) return;
    if (host.isUsingElement() && host.getActiveDeckId() === id) {
      host.emitMediaStateSync('play');
    }
  };

  audio.onpause = () => {
    if (deck.isResetting || !deck.expectedSrc) return;
    if (host.isUsingElement() && host.getActiveDeckId() === id) {
      host.emitMediaStateSync('pause');
    }
  };

  audio.onseeked = () => {
    if (deck.isResetting || !deck.expectedSrc) return;
    if (host.isUsingElement() && host.getActiveDeckId() === id) {
      host.emitMediaStateSync('seeked');
    }
  };

  audio.onratechange = () => {
    if (deck.isResetting || !deck.expectedSrc) return;
    if (host.isUsingElement() && host.getActiveDeckId() === id) {
      host.emitMediaStateSync('ratechange');
    }
  };

  audio.ontimeupdate = () => {
    if (deck.isResetting || !deck.expectedSrc) return;
    if (host.isUsingElement() && host.getActiveDeckId() === id && deck.isPlaying) {
      const cur = audio.currentTime;
      const rawDur = audio.duration || 0;
      host.setLastKnownElementTime(cur);
      if (Math.abs(cur - host.getLastProgressAnchor()) >= 0.25) {
        host.setLastProgressAnchor(cur);
        host.setStallRecoverAttempts(0);
        host.clearDeckStallTimer(deck);
      }
      if (host.maybeCompleteIosSilentTail(deck, cur, rawDur)) {
        return;
      }
      const dur = host.resolveEffectiveElementDuration(rawDur);
      if (host.checkElementAbLoop(deck, cur, dur)) {
        return;
      }
      host.onTimeUpdate(cur, dur);
      host.evaluateDeckTransitions(cur, dur);
    }
  };

  audio.onwaiting = () => {
    if (deck.isResetting || !deck.expectedSrc) return;
    if (
      host.isUsingElement() &&
      host.getActiveDeckId() === id &&
      (host.isPlaying() || host.isLoadingPlayRequest())
    ) {
      host.armStallGuard(deck, deck.loadGen);
    }
  };

  audio.onstalled = () => {
    if (deck.isResetting || !deck.expectedSrc) return;
    if (
      host.isUsingElement() &&
      host.getActiveDeckId() === id &&
      (host.isPlaying() || host.isLoadingPlayRequest())
    ) {
      host.armStallGuard(deck, deck.loadGen);
    }
  };

  audio.onplaying = () => {
    if (deck.isResetting || !deck.expectedSrc) return;
    if (host.isUsingElement() && host.getActiveDeckId() === id) {
      host.clearDeckStallTimer(deck);
      host.setLoadingPlayRequest(false);
      host.setRecoveringStall(false);
      if (host.directElementMode) {
        host.markIosAudioUnlocked();
      }
      host.onBufferingChange(false);
      host.onTelemetryChange();
      host.emitMediaStateSync('play');
    }
  };

  audio.oncanplay = () => {
    if (deck.isResetting || !deck.expectedSrc) return;
    if (host.getActiveDeckId() !== id && deck.streamUrl) {
      host.onTelemetryChange();
    }
  };

  audio.onended = () => {
    deck.isPlaying = false;
    if (deck.isResetting || !deck.expectedSrc) return;
    if (host.isUsingElement() && host.getActiveDeckId() === id) {
      if (host.isCrossfadingOrTriggered()) return;
      host.clearDeckStallTimer(deck);
      host.setPlaying(false);
      host.syncPlaybackTicker();
      host.onEnded();
    }
  };

  audio.onerror = () => {
    deck.isPlaying = false;
    const err = audio.error;
    const capturedDeckGen = deck.loadGen;
    const capturedReqId = host.getPlayRequestId();

    if (!host.isUsingElement() || host.getActiveDeckId() !== id) {
      // Silently discard failed standby pre-buffer without disrupting active deck
      if (!deck.isResetting && (deck.streamUrl || deck.expectedSrc)) {
        host.resetDeck(deck, { clearSrc: true, zeroGain: true });
        host.onTelemetryChange();
      }
      return;
    }

    if (host.isRecoveringStall()) return;

    if (
      shouldIgnoreDeckMediaError({
        isTearingDown: host.isTearingDown(),
        deckIsResetting: deck.isResetting,
        isActiveDeck: host.getActiveDeckId() === id,
        isUsingElement: host.isUsingElement(),
        capturedLoadGen: capturedDeckGen,
        currentLoadGen: deck.loadGen,
        attrSrc: audio.getAttribute('src'),
        currentSrc: audio.currentSrc,
        expectedSrc: deck.expectedSrc,
        errorCode: err?.code ?? null,
        normalizeUrl: normalizeComparableUrl,
      })
    ) {
      return;
    }

    const normalizedCode = host.classifyMediaError(
      err,
      id,
      audio.currentSrc || deck.expectedSrc || deck.streamUrl
    );
    host.handleActiveDeckMediaFailure(deck, capturedDeckGen, capturedReqId, normalizedCode);
  };

  return deck;
}
