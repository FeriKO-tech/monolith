// Isomorphic playback skip-debounce & deck error-guard helpers.
// Zero DOM / Node dependencies so both client audio/store and unit tests share exact behavior.

export interface AdaptiveDebouncerOptions {
  /** Minimum interval (ms) between track switches to treat a click as an immediate single click. */
  rapidWindowMs?: number;
  /** Delay (ms) to coalesce rapid consecutive track switches before starting audio/network load. */
  burstDebounceMs?: number;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

export interface AdaptiveScheduleResult {
  immediate: boolean;
  delayMs: number;
  seq: number;
}

/**
 * Adaptive track-switch debouncer:
 * - Single click (elapsed >= rapidWindowMs since previous switch): runs immediately (0ms delay).
 * - Rapid burst (elapsed < rapidWindowMs): cancels any pending load and waits burstDebounceMs
 *   after the latest click before invoking the loader callback.
 */
export class AdaptiveTrackSwitchDebouncer {
  private readonly rapidWindowMs: number;
  private readonly burstDebounceMs: number;
  private readonly nowFn: () => number;
  private lastSwitchAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;

  constructor(options?: AdaptiveDebouncerOptions) {
    this.rapidWindowMs = options?.rapidWindowMs ?? 350;
    this.burstDebounceMs = options?.burstDebounceMs ?? 260;
    this.nowFn = options?.now ?? (() => Date.now());
  }

  /** Returns true if a switch arriving right now would be treated as part of a rapid burst. */
  wouldDebounce(nowMs?: number): boolean {
    const now = nowMs ?? this.nowFn();
    return now - this.lastSwitchAt < this.rapidWindowMs;
  }

  /** Record a non-debounced switch (e.g., natural crossfade) so subsequent rapid clicks debounce cleanly. */
  markSwitch(nowMs?: number): void {
    this.cancel();
    this.lastSwitchAt = nowMs ?? this.nowFn();
  }

  /** Cancel any pending debounced track load without emitting errors. */
  cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.seq += 1;
  }

  isPending(): boolean {
    return this.timer !== null;
  }

  /**
   * Schedule track audio loading.
   * Returns whether it ran immediately (0ms) or was deferred by burstDebounceMs.
   */
  schedule(callback: () => void, nowMs?: number): AdaptiveScheduleResult {
    const now = nowMs ?? this.nowFn();
    const isRapid = now - this.lastSwitchAt < this.rapidWindowMs;
    this.lastSwitchAt = now;

    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    const currentSeq = ++this.seq;
    if (!isRapid) {
      callback();
      return { immediate: true, delayMs: 0, seq: currentSeq };
    }

    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.seq !== currentSeq) return;
      callback();
    }, this.burstDebounceMs);

    return { immediate: false, delayMs: this.burstDebounceMs, seq: currentSeq };
  }
}

export interface DeckErrorGuardInput {
  isTearingDown: boolean;
  deckIsResetting: boolean;
  isActiveDeck: boolean;
  isUsingElement: boolean;
  capturedLoadGen: number;
  currentLoadGen: number;
  attrSrc: string | null | undefined;
  currentSrc?: string | null;
  expectedSrc: string | null | undefined;
  errorCode?: number | null;
  normalizeUrl?: (url?: string | null) => string;
}

function defaultNormalizeUrl(url?: string | null): string {
  return (url || '').trim();
}

/**
 * Determines whether a media element error / rejection is a stale or teardown artifact
 * that MUST be silently ignored instead of surfacing an error toast.
 */
export function shouldIgnoreDeckMediaError(input: DeckErrorGuardInput): boolean {
  if (input.isTearingDown || input.deckIsResetting) return true;
  if (!input.isUsingElement || !input.isActiveDeck) return true;
  if (input.capturedLoadGen !== input.currentLoadGen) return true;
  if (input.errorCode === 1) return true; // MEDIA_ERR_ABORTED

  const attrSrc = (input.attrSrc || '').trim();
  const expectedSrc = (input.expectedSrc || '').trim();
  if (!attrSrc || !expectedSrc) return true;

  const norm = input.normalizeUrl ?? defaultNormalizeUrl;
  const normExpected = norm(expectedSrc);
  const normAttr = norm(attrSrc);
  if (normAttr && normExpected && normAttr !== normExpected) {
    return true;
  }

  const currentSrc = (input.currentSrc || '').trim();
  if (currentSrc) {
    const normCurrent = norm(currentSrc);
    if (normCurrent && normExpected && normCurrent !== normExpected) {
      return true;
    }
  }

  return false;
}

/**
 * Compute delay (ms) for the single silent auto-retry on HTTP 429 / 503.
 * Uses Retry-After when reasonable (clamped to [1200, 4500] ms), otherwise defaults to 1500ms.
 */
export function computeStreamRetryDelayMs(
  retryAfterHeader: string | null | undefined,
  status: number
): number {
  const defaultMs = status === 429 ? 1600 : 1400;
  if (!retryAfterHeader) return defaultMs;

  const trimmed = retryAfterHeader.trim();
  if (!trimmed) return defaultMs;

  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds > 0) {
    return Math.max(1200, Math.min(4500, Math.round(asSeconds * 1000)));
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    const diff = parsedDateMs - Date.now();
    if (diff > 0) {
      return Math.max(1200, Math.min(4500, Math.round(diff)));
    }
  }

  return defaultMs;
}
