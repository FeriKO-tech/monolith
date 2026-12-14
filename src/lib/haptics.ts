'use client';

export type HapticStyle = 'light' | 'medium';

/**
 * Triggers a subtle native-feeling vibration tap on supported mobile touch devices.
 * Strict no-op on iOS Safari, desktop devices, and SSR (never throws).
 */
export function triggerHaptic(style: HapticStyle = 'light'): void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (typeof navigator.vibrate !== 'function') return;

  try {
    const isTouchCapable =
      (navigator.maxTouchPoints || 0) > 0 ||
      Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
    if (!isTouchCapable) return;

    navigator.vibrate(style === 'medium' ? 14 : 8);
  } catch {
    // Ignore restricted vibration permissions or unsupported WebView environments
  }
}
