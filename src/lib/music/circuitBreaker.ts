// ECHOLITH - Reusable 3-State Circuit Breaker (closed -> open -> half-open) for Music Providers

export type CircuitBreakerState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerConfig {
  /** Number of consecutive tripping failures before opening the circuit (default: 4). */
  failureThreshold?: number;
  /** Cooldown window in ms before transitioning from open to half-open (default: 30000). */
  cooldownMs?: number;
  /** Custom predicate to decide whether an error trips the circuit breaker. */
  shouldTrip?: (err: unknown) => boolean;
  /** Optional clock override for deterministic unit tests. */
  now?: () => number;
}

export interface CircuitBreakerSnapshot {
  providerId: string;
  state: CircuitBreakerState;
  consecutiveFailures: number;
  totalFailures: number;
  totalSuccesses: number;
  totalShortCircuits: number;
  lastFailureAt: number | null;
  lastSuccessAt: number | null;
  openedAt: number | null;
  nextAttemptAt: number | null;
}

export class CircuitBreakerOpenError extends Error {
  readonly code = 'CIRCUIT_OPEN';
  readonly providerId: string;
  readonly retryAfterMs: number;

  constructor(providerId: string, retryAfterMs: number) {
    super(`Circuit breaker is open for provider "${providerId}" (retry in ${retryAfterMs}ms)`);
    this.name = 'CircuitBreakerOpenError';
    this.providerId = providerId;
    this.retryAfterMs = Math.max(0, retryAfterMs);
  }
}

export function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { name?: unknown; code?: unknown };
  if (rec.name === 'AbortError' || rec.code === 'ABORT_ERR') {
    return true;
  }
  return false;
}

export function extractHttpStatusFromError(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const rec = err as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
  const raw = rec.status ?? rec.statusCode ?? rec.response?.status;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 100 && raw <= 599) {
    return Math.trunc(raw);
  }
  return null;
}

/**
 * Default trip policy:
 * - Never trips on AbortError (caller cancelled the request) or CircuitBreakerOpenError.
 * - Never trips on 4xx client/validation errors (except 408 Request Timeout and 429 Too Many Requests).
 * - Trips on 5xx upstream failures, 408/429, TimeoutError, network failures, and unexpected runtime errors.
 */
export function defaultShouldTripError(err: unknown): boolean {
  if (err instanceof CircuitBreakerOpenError) return false;
  if (isAbortLikeError(err)) return false;

  const status = extractHttpStatusFromError(err);
  if (status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return false;
  }

  return true;
}

export class CircuitBreaker {
  readonly providerId: string;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly shouldTrip: (err: unknown) => boolean;
  private readonly nowFn: () => number;

  private state: CircuitBreakerState = 'closed';
  private consecutiveFailures = 0;
  private totalFailures = 0;
  private totalSuccesses = 0;
  private totalShortCircuits = 0;
  private lastFailureAt: number | null = null;
  private lastSuccessAt: number | null = null;
  private openedAt: number | null = null;
  private halfOpenProbeInFlight = false;

  constructor(providerId: string, config?: CircuitBreakerConfig) {
    this.providerId = providerId;
    this.failureThreshold = Math.max(1, Math.trunc(config?.failureThreshold ?? 4));
    this.cooldownMs = Math.max(100, Math.trunc(config?.cooldownMs ?? 30_000));
    this.shouldTrip = config?.shouldTrip ?? defaultShouldTripError;
    this.nowFn = config?.now ?? (() => Date.now());
  }

  private evaluateState(now: number): CircuitBreakerState {
    if (this.state === 'open' && this.openedAt !== null) {
      if (now >= this.openedAt + this.cooldownMs) {
        this.state = 'half-open';
        this.halfOpenProbeInFlight = false;
      }
    }
    return this.state;
  }

  getState(now = this.nowFn()): CircuitBreakerState {
    return this.evaluateState(now);
  }

  canAttempt(now = this.nowFn()): boolean {
    const current = this.evaluateState(now);
    if (current === 'closed') return true;
    if (current === 'half-open') return !this.halfOpenProbeInFlight;
    return false;
  }

  recordSuccess(now = this.nowFn()): void {
    this.totalSuccesses += 1;
    this.lastSuccessAt = now;
    this.consecutiveFailures = 0;
    this.openedAt = null;
    this.halfOpenProbeInFlight = false;
    this.state = 'closed';
  }

  recordFailure(
    err?: unknown,
    options?: { shouldTrip?: (err: unknown) => boolean; now?: number }
  ): void {
    const predicate = options?.shouldTrip ?? this.shouldTrip;
    if (err !== undefined && !predicate(err)) {
      // Non-tripping error (e.g. AbortError or 4xx validation): release half-open slot without tripping
      if (this.state === 'half-open') {
        this.halfOpenProbeInFlight = false;
      }
      return;
    }

    const now = options?.now ?? this.nowFn();
    this.totalFailures += 1;
    this.lastFailureAt = now;

    const current = this.evaluateState(now);
    if (current === 'half-open') {
      this.halfOpenProbeInFlight = false;
      this.state = 'open';
      this.openedAt = now;
      this.consecutiveFailures += 1;
      return;
    }

    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.state = 'open';
      this.openedAt = now;
      this.halfOpenProbeInFlight = false;
    }
  }

  async execute<T>(
    fn: () => Promise<T>,
    options?: { shouldTrip?: (err: unknown) => boolean }
  ): Promise<T> {
    const now = this.nowFn();
    const current = this.evaluateState(now);

    if (current === 'open') {
      this.totalShortCircuits += 1;
      const retryAfterMs =
        this.openedAt !== null ? Math.max(0, this.openedAt + this.cooldownMs - now) : this.cooldownMs;
      throw new CircuitBreakerOpenError(this.providerId, retryAfterMs);
    }

    let claimedHalfOpenSlot = false;
    if (current === 'half-open') {
      if (this.halfOpenProbeInFlight) {
        this.totalShortCircuits += 1;
        throw new CircuitBreakerOpenError(this.providerId, Math.min(1000, this.cooldownMs));
      }
      this.halfOpenProbeInFlight = true;
      claimedHalfOpenSlot = true;
    }

    try {
      const result = await fn();
      this.recordSuccess(this.nowFn());
      return result;
    } catch (err) {
      this.recordFailure(err, { shouldTrip: options?.shouldTrip, now: this.nowFn() });
      throw err;
    } finally {
      if (claimedHalfOpenSlot && this.state === 'half-open') {
        this.halfOpenProbeInFlight = false;
      }
    }
  }

  getSnapshot(now = this.nowFn()): CircuitBreakerSnapshot {
    const state = this.evaluateState(now);
    const nextAttemptAt =
      state === 'open' && this.openedAt !== null ? this.openedAt + this.cooldownMs : null;
    return {
      providerId: this.providerId,
      state,
      consecutiveFailures: this.consecutiveFailures,
      totalFailures: this.totalFailures,
      totalSuccesses: this.totalSuccesses,
      totalShortCircuits: this.totalShortCircuits,
      lastFailureAt: this.lastFailureAt,
      lastSuccessAt: this.lastSuccessAt,
      openedAt: this.openedAt,
      nextAttemptAt,
    };
  }

  reset(): void {
    this.state = 'closed';
    this.consecutiveFailures = 0;
    this.totalFailures = 0;
    this.totalSuccesses = 0;
    this.totalShortCircuits = 0;
    this.lastFailureAt = null;
    this.lastSuccessAt = null;
    this.openedAt = null;
    this.halfOpenProbeInFlight = false;
  }
}

const globalBreakerStore = globalThis as typeof globalThis & {
  __monolithProviderCircuitBreakers?: Map<string, CircuitBreaker>;
};

function getBreakerRegistry(): Map<string, CircuitBreaker> {
  if (!globalBreakerStore.__monolithProviderCircuitBreakers) {
    globalBreakerStore.__monolithProviderCircuitBreakers = new Map();
  }
  return globalBreakerStore.__monolithProviderCircuitBreakers;
}

export function getProviderCircuitBreaker(
  providerId: string,
  config?: CircuitBreakerConfig
): CircuitBreaker {
  const registry = getBreakerRegistry();
  const key = providerId.trim().toLowerCase();
  const existing = registry.get(key);
  if (existing) return existing;
  const created = new CircuitBreaker(key, config);
  registry.set(key, created);
  return created;
}

export function listCircuitBreakerSnapshots(): Record<string, CircuitBreakerSnapshot> {
  const out: Record<string, CircuitBreakerSnapshot> = {};
  for (const [id, breaker] of getBreakerRegistry().entries()) {
    out[id] = breaker.getSnapshot();
  }
  return out;
}

export function resetAllCircuitBreakers(): void {
  const registry = getBreakerRegistry();
  for (const breaker of registry.values()) {
    breaker.reset();
  }
  registry.clear();
}
