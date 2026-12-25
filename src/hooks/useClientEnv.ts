'use client';

import { useCallback, useSyncExternalStore } from 'react';

const noopSubscribe = () => () => {};

/**
 * Hydration-safe boolean indicating client mount without setState-in-effect.
 * Returns false on SSR and initial hydration pass, then true on client.
 */
export function useIsClient(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false
  );
}

/**
 * Hydration-safe client-only primitive value backed by useSyncExternalStore.
 * getClientSnapshot MUST return a primitive or referentially stable cached value.
 */
export function useClientValue<T>(getClientSnapshot: () => T, serverValue: T): T {
  return useSyncExternalStore(noopSubscribe, getClientSnapshot, () => serverValue);
}

/**
 * Hydration-safe CSS media query hook backed by useSyncExternalStore.
 */
export function useMediaQuery(query: string, serverFallback: boolean): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return () => {};
      }
      const mq = window.matchMedia(query);
      mq.addEventListener('change', onStoreChange);
      return () => mq.removeEventListener('change', onStoreChange);
    },
    [query]
  );

  const getSnapshot = useCallback(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return serverFallback;
    }
    return window.matchMedia(query).matches;
  }, [query, serverFallback]);

  return useSyncExternalStore(subscribe, getSnapshot, () => serverFallback);
}

/**
 * Hydration-safe desktop breakpoint hook (matches Tailwind md: >= 768px).
 * Lets heavy desktop-only or mobile-only subtrees avoid mounting hidden duplicate DOM.
 */
export function useIsDesktopViewport(): boolean {
  return useMediaQuery('(min-width: 768px)', true);
}

interface ClockChannel {
  now: number;
  listeners: Set<() => void>;
  timer: number | null;
}

const clockChannels = new Map<number, ClockChannel>();

function getClockChannel(intervalMs: number): ClockChannel {
  let channel = clockChannels.get(intervalMs);
  if (!channel) {
    channel = { now: 0, listeners: new Set(), timer: null };
    clockChannels.set(intervalMs, channel);
  }
  return channel;
}

/**
 * Hydration-safe periodic timestamp hook backed by an external store.
 * Returns 0 on SSR or when inactive; avoids Date.now() purity errors and setState-in-effect.
 */
export function useClockTick(active: boolean, intervalMs: number): number {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!active || typeof window === 'undefined') {
        return () => {};
      }
      const channel = getClockChannel(intervalMs);
      channel.listeners.add(onStoreChange);
      if (channel.timer === null) {
        channel.now = Date.now();
        channel.timer = window.setInterval(() => {
          channel.now = Date.now();
          channel.listeners.forEach((fn) => fn());
        }, intervalMs);
      }
      return () => {
        channel.listeners.delete(onStoreChange);
        if (channel.listeners.size === 0 && channel.timer !== null) {
          window.clearInterval(channel.timer);
          channel.timer = null;
          channel.now = 0;
        }
      };
    },
    [active, intervalMs]
  );

  const getSnapshot = useCallback(() => {
    if (!active || typeof window === 'undefined') return 0;
    const channel = getClockChannel(intervalMs);
    if (channel.now === 0) {
      channel.now = Date.now();
    }
    return channel.now;
  }, [active, intervalMs]);

  return useSyncExternalStore(subscribe, getSnapshot, () => 0);
}
