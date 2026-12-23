import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CircuitBreaker,
  CircuitBreakerOpenError,
  defaultShouldTripError,
  getProviderCircuitBreaker,
  listCircuitBreakerSnapshots,
  resetAllCircuitBreakers,
} from '@/lib/music/circuitBreaker';

describe('CircuitBreaker - 3-state machine, trip filtering, and provider isolation', () => {
  afterEach(() => {
    resetAllCircuitBreakers();
  });

  it('transitions closed -> open -> half-open -> closed with accurate snapshot metrics', async () => {
    let now = 1_000_000;
    const breaker = new CircuitBreaker('youtube', {
      failureThreshold: 3,
      cooldownMs: 10_000,
      now: () => now,
    });

    expect(breaker.getState()).toBe('closed');
    expect(breaker.canAttempt()).toBe(true);

    // 2 failures keep it closed
    await expect(breaker.execute(() => Promise.reject(new Error('503 upstream')))).rejects.toThrow();
    await expect(breaker.execute(() => Promise.reject(new Error('503 upstream')))).rejects.toThrow();
    expect(breaker.getState()).toBe('closed');

    // 3rd consecutive failure trips open
    await expect(breaker.execute(() => Promise.reject(new Error('503 upstream')))).rejects.toThrow();
    expect(breaker.getState()).toBe('open');
    expect(breaker.canAttempt()).toBe(false);

    const openSnap = breaker.getSnapshot();
    expect(openSnap.state).toBe('open');
    expect(openSnap.consecutiveFailures).toBe(3);
    expect(openSnap.totalFailures).toBe(3);
    expect(openSnap.openedAt).toBe(1_000_000);
    expect(openSnap.nextAttemptAt).toBe(1_010_000);

    // Calls while open fail fast without invoking fn
    const skippedFn = vi.fn(async () => 'never');
    await expect(breaker.execute(skippedFn)).rejects.toBeInstanceOf(CircuitBreakerOpenError);
    expect(skippedFn).not.toHaveBeenCalled();
    expect(breaker.getSnapshot().totalShortCircuits).toBe(1);

    // Advance clock past cooldown -> transitions to half-open and allows 1 probe
    now += 10_000;
    expect(breaker.getState()).toBe('half-open');
    expect(breaker.canAttempt()).toBe(true);

    const ok = await breaker.execute(async () => 'recovered');
    expect(ok).toBe('recovered');

    const closedSnap = breaker.getSnapshot();
    expect(closedSnap.state).toBe('closed');
    expect(closedSnap.consecutiveFailures).toBe(0);
    expect(closedSnap.totalSuccesses).toBe(1);
    expect(closedSnap.openedAt).toBeNull();
    expect(closedSnap.nextAttemptAt).toBeNull();
  });

  it('re-opens immediately when the half-open probe fails and blocks concurrent probes', async () => {
    let now = 5_000;
    const breaker = new CircuitBreaker('soundcloud', {
      failureThreshold: 2,
      cooldownMs: 5_000,
      now: () => now,
    });

    breaker.recordFailure(new Error('network reset'));
    breaker.recordFailure(new Error('network reset'));
    expect(breaker.getState()).toBe('open');

    // Cooldown elapses -> half-open
    now += 5_000;
    expect(breaker.getState()).toBe('half-open');

    let rejectProbe!: (err: Error) => void;
    const probePromise = breaker.execute(
      () =>
        new Promise<string>((_resolve, reject) => {
          rejectProbe = reject;
        })
    );

    // While first half-open probe is in flight, a second call must short-circuit immediately
    expect(breaker.canAttempt()).toBe(false);
    const secondFn = vi.fn(async () => 'blocked');
    await expect(breaker.execute(secondFn)).rejects.toBeInstanceOf(CircuitBreakerOpenError);
    expect(secondFn).not.toHaveBeenCalled();

    // Probe fails -> breaker returns to open with fresh cooldown
    now += 200;
    rejectProbe(new Error('still failing'));
    await expect(probePromise).rejects.toThrow('still failing');

    const snap = breaker.getSnapshot();
    expect(snap.state).toBe('open');
    expect(snap.openedAt).toBe(10_200);
    expect(snap.nextAttemptAt).toBe(15_200);
  });

  it('ignores AbortError and 4xx validation errors while tripping on 429, 408, and 5xx errors', async () => {
    const breaker = new CircuitBreaker('spotify', { failureThreshold: 2, cooldownMs: 5_000 });

    const abortErr = new DOMException('Aborted', 'AbortError');
    const badReqErr = Object.assign(new Error('Bad Request'), { status: 400 });
    const notFoundErr = Object.assign(new Error('Not Found'), { statusCode: 404 });
    const rateLimitErr = Object.assign(new Error('Too Many Requests'), { status: 429 });
    const timeoutErr = new DOMException('Timed out', 'TimeoutError');

    expect(defaultShouldTripError(abortErr)).toBe(false);
    expect(defaultShouldTripError(badReqErr)).toBe(false);
    expect(defaultShouldTripError(notFoundErr)).toBe(false);
    expect(defaultShouldTripError(rateLimitErr)).toBe(true);
    expect(defaultShouldTripError(timeoutErr)).toBe(true);

    await expect(breaker.execute(() => Promise.reject(abortErr))).rejects.toBe(abortErr);
    await expect(breaker.execute(() => Promise.reject(badReqErr))).rejects.toBe(badReqErr);
    await expect(breaker.execute(() => Promise.reject(notFoundErr))).rejects.toBe(notFoundErr);
    expect(breaker.getState()).toBe('closed');
    expect(breaker.getSnapshot().totalFailures).toBe(0);

    // Tripping failures open the breaker
    await expect(breaker.execute(() => Promise.reject(rateLimitErr))).rejects.toBe(rateLimitErr);
    await expect(breaker.execute(() => Promise.reject(timeoutErr))).rejects.toBe(timeoutErr);
    expect(breaker.getState()).toBe('open');
    expect(breaker.getSnapshot().totalFailures).toBe(2);
  });

  it('isolates state per providerId in global registry and supports custom shouldTrip', async () => {
    const yt = getProviderCircuitBreaker('youtube', { failureThreshold: 1, cooldownMs: 5_000 });
    const sc = getProviderCircuitBreaker('soundcloud', { failureThreshold: 2, cooldownMs: 5_000 });

    // Custom shouldTrip skips tripping for marked errors
    await expect(
      yt.execute(() => Promise.reject(new Error('benign')), { shouldTrip: () => false })
    ).rejects.toThrow('benign');
    expect(yt.getState()).toBe('closed');

    // Tripping youtube does not affect soundcloud
    yt.recordFailure(new Error('502 bad gateway'));
    expect(yt.getState()).toBe('open');
    expect(sc.getState()).toBe('closed');

    const snapshots = listCircuitBreakerSnapshots();
    expect(snapshots.youtube.state).toBe('open');
    expect(snapshots.soundcloud.state).toBe('closed');
  });
});
