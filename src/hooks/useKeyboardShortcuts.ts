'use client';

import { useEffect } from 'react';
import { useMonolithStore } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export function useKeyboardShortcuts(): void {
  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const state = useMonolithStore.getState();

      // 1. Cmd / Ctrl + K toggles Command Palette; Ctrl/Cmd + Shift + A toggles Node Admin
      if ((e.metaKey || e.ctrlKey) && (e.code === 'KeyK' || e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        state.setCommandPaletteOpen(!state.commandPaletteOpen);
        return;
      }

      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        (e.code === 'KeyA' || e.key.toLowerCase() === 'a')
      ) {
        e.preventDefault();
        state.setAdminModalOpen(!state.isAdminModalOpen);
        return;
      }

      // 2. Escape closes active overlays smoothly in priority order
      if (e.key === 'Escape') {
        if (state.isGuideModalOpen) {
          state.setGuideModalOpen(false);
          return;
        }
        if (state.isAuthModalOpen) {
          state.setAuthModalOpen(false);
          return;
        }
        if (state.isFeedbackModalOpen) {
          state.setFeedbackModalOpen(false);
          return;
        }
        if (state.isScrobbleModalOpen) {
          state.setScrobbleModalOpen(false);
          return;
        }
        if (state.isSupportModalOpen) {
          state.setSupportModalOpen(false);
          return;
        }
        if (state.isFriendsModalOpen) {
          state.setFriendsModalOpen(false);
          return;
        }
        if (state.isNodeModalOpen) {
          state.setNodeModalOpen(false);
          return;
        }
        if (state.isJamModalOpen) {
          state.setJamModalOpen(false);
          return;
        }
        if (state.isShareCardModalOpen) {
          state.setShareCardModalOpen(false);
          return;
        }
        if (state.isAdminModalOpen) {
          state.setAdminModalOpen(false);
          return;
        }
        if (state.isShortcutsModalOpen) {
          state.setShortcutsModalOpen(false);
          return;
        }
        if (state.commandPaletteOpen) {
          state.setCommandPaletteOpen(false);
          return;
        }
        if (state.isPulseModalOpen) {
          state.setPulseModalOpen(false);
          return;
        }
        if (state.isThemeStudioOpen) {
          state.setThemeStudioOpen(false);
          return;
        }
        if (state.isCarModeOpen) {
          state.setCarModeOpen(false);
          return;
        }
        if (state.isTheaterMode) {
          state.setTheaterMode(false);
          return;
        }
        if (state.rightPanel) {
          state.setRightPanel(null);
        }
        return;
      }

      // 3. Never intercept shortcuts while typing in inputs or when any modal is open
      const isBlockingModalOpen =
        state.isGuideModalOpen ||
        state.commandPaletteOpen ||
        state.isAuthModalOpen ||
        state.isFeedbackModalOpen ||
        state.isScrobbleModalOpen ||
        state.isSupportModalOpen ||
        state.isFriendsModalOpen ||
        state.isNodeModalOpen ||
        state.isJamModalOpen ||
        state.isShareCardModalOpen ||
        state.isAdminModalOpen ||
        state.isPulseModalOpen ||
        state.isThemeStudioOpen ||
        state.isCarModeOpen;

      if (isEditableElement(e.target) || isBlockingModalOpen) {
        return;
      }

      // 4. Ignore Ctrl / Alt / Meta combinations below to preserve browser shortcuts
      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      // ? (Shift + /) opens Keyboard Shortcuts Help Overlay
      if (e.key === '?' || (e.shiftKey && e.code === 'Slash')) {
        e.preventDefault();
        state.setShortcutsModalOpen(!state.isShortcutsModalOpen);
        return;
      }

      // Skip remaining shortcuts if Shortcuts help overlay is open
      if (state.isShortcutsModalOpen) return;

      // Shift + ArrowLeft / ArrowRight -> Previous / Next Track
      if (e.shiftKey && e.code === 'ArrowLeft') {
        e.preventDefault();
        state.playPrevious();
        return;
      }
      if (e.shiftKey && e.code === 'ArrowRight') {
        e.preventDefault();
        state.playNext(false);
        return;
      }

      // ArrowLeft / ArrowRight -> Seek -5s / +5s
      if (e.code === 'ArrowLeft') {
        if (!state.currentTrack) return;
        e.preventDefault();
        const cur = audioEngine.getCurrentTime() || state.currentTime;
        const target = Math.max(0, cur - 5);
        audioEngine.seek(target, state.currentTrack.buffer);
        state.setCurrentTime(target);
        return;
      }
      if (e.code === 'ArrowRight') {
        if (!state.currentTrack) return;
        e.preventDefault();
        const cur = audioEngine.getCurrentTime() || state.currentTime;
        const rawDur = state.currentTrack.duration || audioEngine.duration || cur + 5;
        const maxDur = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : cur + 5;
        const target = Math.min(maxDur, cur + 5);
        audioEngine.seek(target, state.currentTrack.buffer);
        state.setCurrentTime(target);
        return;
      }

      // ArrowUp / ArrowDown -> Volume +/- 5%
      if (e.code === 'ArrowUp') {
        e.preventDefault();
        const base = state.isMuted ? 0 : state.volume;
        const nextVol = Math.min(1, Number((base + 0.05).toFixed(2)));
        if (state.isMuted && nextVol > 0) {
          state.toggleMute();
          audioEngine.toggleMute();
        }
        state.setVolume(nextVol);
        audioEngine.setVolume(nextVol);
        return;
      }
      if (e.code === 'ArrowDown') {
        e.preventDefault();
        const base = state.isMuted ? 0 : state.volume;
        const nextVol = Math.max(0, Number((base - 0.05).toFixed(2)));
        state.setVolume(nextVol);
        audioEngine.setVolume(nextVol);
        return;
      }

      // Space -> Play / Pause (never hijack Space when activating a focused button, link, or role="button")
      if (e.code === 'Space') {
        if (
          e.target instanceof HTMLElement &&
          Boolean(e.target.closest('button, a, [role="button"]'))
        ) {
          return;
        }
        if (!state.currentTrack) return;
        e.preventDefault();
        void state.togglePlay();
        return;
      }

      const lowerKey = e.key.toLowerCase();

      // M -> Mute toggle (supports layout-independent KeyM)
      if (e.code === 'KeyM' || lowerKey === 'm') {
        e.preventDefault();
        state.toggleMute();
        audioEngine.toggleMute();
        return;
      }

      // L -> Like current track
      if (e.code === 'KeyL' || lowerKey === 'l') {
        if (!state.currentTrack) return;
        e.preventDefault();
        state.toggleLike(state.currentTrack.id, state.currentTrack);
        return;
      }

      // T -> Theater Mode toggle
      if (e.code === 'KeyT' || lowerKey === 't') {
        e.preventDefault();
        state.setTheaterMode(!state.isTheaterMode);
        return;
      }

      // Q -> Queue drawer toggle
      if (e.code === 'KeyQ' || lowerKey === 'q') {
        e.preventDefault();
        state.toggleRightPanel('queue');
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}
