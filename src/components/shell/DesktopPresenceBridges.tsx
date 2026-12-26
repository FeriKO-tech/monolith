'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useMonolithStore, TrackItem } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import {
  DESKTOP_NAV_BACK_EVENT,
  DESKTOP_NAV_FORWARD_EVENT,
  DISMISS_MOBILE_MODAL_EVENT,
  DISMISS_MOBILE_OVERLAY_EVENT,
  isDesktopApp,
  isTauri,
} from '@/lib/platform';
import {
  syncDiscordPresence,
  clearDiscordPresence,
  broadcastMiniPlayerState,
  listenMiniPlayerVisibility,
  listenTrayAction,
  openExternalUrl,
  setDesktopTrayLocale,
  setDesktopWindowTitle,
} from '@/lib/tauriBridge';
import type { SyncedLyricLine } from '@/lib/lyricsProvider';
import { getTrackMetaFromMap, resolveVerifiedTrackBpm } from '@/lib/bpmDetector';
import { formatDisplayTrackTitle } from '@/lib/utils';
import {
  buildDiscordSubtitle,
  DISCORD_RPC_DEBOUNCE_MS,
  resolveActiveDspModeLabel,
  resolveDiscordButtonLabels,
  resolveDiscordCoverUrl,
} from './discordPresenceHelpers';

export const DesktopPresenceBridges: React.FC = React.memo(() => {
  const {
    currentTrack,
    isPlaying,
    isCurrentLiked,
    locale,
    activeJamRoomId,
    activeDspLabel,
    currentTrackVerifiedBpm,
  } = useMonolithStore(
    useShallow((s) => ({
      currentTrack: s.currentTrack,
      isPlaying: s.isPlaying,
      isCurrentLiked: Boolean(s.currentTrack && s.likedIds[s.currentTrack.id]),
      locale: s.locale,
      activeJamRoomId:
        s.jamRoom?.active && s.jamRoom.roomId?.trim() ? s.jamRoom.roomId.trim() : null,
      activeDspLabel: resolveActiveDspModeLabel({
        dspPreset: s.dspPreset,
        playbackRate: s.playbackRate,
        reverbWet: s.reverbWet,
        is8D: s.is8D,
        vocalCutEnabled: s.vocalCutEnabled,
        eqGains: s.eqGains,
      }),
      currentTrackVerifiedBpm: s.currentTrack
        ? getTrackMetaFromMap(s.trackMetaById, s.currentTrack.id)?.bpm ||
          resolveVerifiedTrackBpm(s.currentTrack)
        : 0,
    }))
  );

  // Windows Desktop Floating Mini-Player State + Live Karaoke Line Broadcaster
  const [isMiniPlayerVisible, setIsMiniPlayerVisible] = useState(false);
  const miniLyricsCacheRef = useRef<Map<string, SyncedLyricLine[] | null>>(new Map());
  const miniLyricsOffsetCacheRef = useRef<Map<string, number>>(new Map());
  const lastMiniBroadcastRef = useRef<{ atWall: number; lyricLine: string | null; atSec: number }>({
    atWall: 0,
    lyricLine: null,
    atSec: 0,
  });

  const computeCurrentMiniLyricLine = useCallback(
    (ct: TrackItem | null, elapsed: number): string | null => {
      if (!ct) return null;
      const lines =
        ct.syncedLyrics && ct.syncedLyrics.length > 0
          ? ct.syncedLyrics
          : miniLyricsCacheRef.current.get(ct.id) ?? null;
      if (!lines || lines.length === 0) return null;

      let offsetSec = miniLyricsOffsetCacheRef.current.get(ct.id);
      if (offsetSec === undefined) {
        offsetSec = 0;
        try {
          const raw = localStorage.getItem(`monolith_lyrics_offset_${ct.id}`);
          if (raw) {
            const parsed = Number.parseFloat(raw);
            if (Number.isFinite(parsed)) offsetSec = parsed;
          }
        } catch {}
        if (miniLyricsOffsetCacheRef.current.size >= 80) {
          const oldest = miniLyricsOffsetCacheRef.current.keys().next().value;
          if (oldest) miniLyricsOffsetCacheRef.current.delete(oldest);
        }
        miniLyricsOffsetCacheRef.current.set(ct.id, offsetSec);
      }
      const adjusted = elapsed + offsetSec + 0.15;
      let lyricLine: string | null = null;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].time <= adjusted) {
          const trimmed = lines[i].text.trim();
          if (trimmed) lyricLine = trimmed;
        } else {
          break;
        }
      }
      return lyricLine;
    },
    []
  );

  const pushMiniState = useCallback(() => {
    if (!isDesktopApp()) return;
    const s = useMonolithStore.getState();
    const ct = s.currentTrack;
    const elapsed = audioEngine.isPlaying ? audioEngine.getCurrentTime() : s.currentTime;
    const dur = ct ? ct.duration || audioEngine.duration || 0 : 0;
    const isLiked = Boolean(ct && s.likedIds[ct.id]);
    const lyricLine = computeCurrentMiniLyricLine(ct, elapsed);

    lastMiniBroadcastRef.current = {
      atWall: Date.now(),
      lyricLine,
      atSec: elapsed,
    };

    void broadcastMiniPlayerState({
      title: ct?.title || '',
      artist: ct?.artist || '',
      coverUrl: ct?.coverUrl || null,
      isPlaying: s.isPlaying,
      isLiked,
      currentTime: elapsed,
      duration: dur,
      lyricLine,
    });
  }, [computeCurrentMiniLyricLine]);

  // Windows Desktop Tray action listener
  useEffect(() => {
    if (typeof window === 'undefined' || !isDesktopApp()) return;
    const unsubTray = listenTrayAction((detail) => {
      const state = useMonolithStore.getState();
      if (detail === 'toggle-play' || detail === 'toggle_play') {
        void state.togglePlay();
      } else if (detail === 'next') {
        state.playNext(false);
      } else if (detail === 'prev') {
        state.playPrevious();
      } else if (detail === 'toggle_like') {
        if (state.currentTrack) {
          state.toggleLike(state.currentTrack.id);
        }
      } else if (detail === 'request_state' || detail === 'request_mini_state') {
        pushMiniState();
      }
    });
    return () => {
      unsubTray();
    };
  }, [pushMiniState]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOffsetChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ trackId?: string; offset?: number }>).detail;
      if (detail?.trackId) {
        miniLyricsOffsetCacheRef.current.set(
          detail.trackId,
          typeof detail.offset === 'number' && Number.isFinite(detail.offset) ? detail.offset : 0
        );
      }
    };
    window.addEventListener('monolith-lyrics-offset-changed', onOffsetChanged);
    return () => {
      window.removeEventListener('monolith-lyrics-offset-changed', onOffsetChanged);
    };
  }, []);

  useEffect(() => {
    if (!isDesktopApp()) return;
    return listenMiniPlayerVisibility((visible) => {
      setIsMiniPlayerVisible(visible);
      if (visible) {
        pushMiniState();
      }
    });
  }, [pushMiniState]);

  useEffect(() => {
    if (!isDesktopApp()) return;
    pushMiniState();
  }, [
    currentTrack?.id,
    currentTrack?.duration,
    currentTrack?.coverUrl,
    isPlaying,
    isCurrentLiked,
    pushMiniState,
  ]);

  useEffect(() => {
    if (!isDesktopApp() || !isMiniPlayerVisible || !currentTrack) return;
    let cancelled = false;
    const trackId = currentTrack.id;

    if (currentTrack.syncedLyrics && currentTrack.syncedLyrics.length > 0) {
      miniLyricsCacheRef.current.set(trackId, currentTrack.syncedLyrics);
      pushMiniState();
      return;
    }

    if (miniLyricsCacheRef.current.has(trackId)) {
      pushMiniState();
      return;
    }

    void import('@/lib/lyricsProvider')
      .then(({ fetchTrackLyrics }) => fetchTrackLyrics(currentTrack))
      .then((res) => {
        if (cancelled) return;
        const lines =
          res.success && res.syncedLyrics && res.syncedLyrics.length > 0
            ? res.syncedLyrics
            : null;
        if (miniLyricsCacheRef.current.size >= 60) {
          const oldest = miniLyricsCacheRef.current.keys().next().value;
          if (oldest) miniLyricsCacheRef.current.delete(oldest);
        }
        miniLyricsCacheRef.current.set(trackId, lines);
        if (lines) {
          pushMiniState();
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [currentTrack, isMiniPlayerVisible, pushMiniState]);

  useEffect(() => {
    if (!isDesktopApp() || !isMiniPlayerVisible) return;
    pushMiniState();

    const unsubSeek = useMonolithStore.subscribe((state, prev) => {
      if (state.currentTime !== prev.currentTime) {
        const jump = Math.abs(state.currentTime - lastMiniBroadcastRef.current.atSec);
        if (!state.isPlaying || jump >= 1.5) {
          pushMiniState();
        }
      }
    });

    if (!isPlaying) {
      return () => unsubSeek();
    }

    const timer = setInterval(() => {
      const s = useMonolithStore.getState();
      const ct = s.currentTrack;
      const elapsed = audioEngine.isPlaying ? audioEngine.getCurrentTime() : s.currentTime;
      const nextLyric = computeCurrentMiniLyricLine(ct, elapsed);
      const last = lastMiniBroadcastRef.current;
      const lyricChanged = nextLyric !== last.lyricLine;
      const elapsedWall = Date.now() - last.atWall;
      if (lyricChanged || elapsedWall >= 950) {
        pushMiniState();
      }
    }, 500);

    return () => {
      clearInterval(timer);
      unsubSeek();
    };
  }, [
    currentTrack?.id,
    currentTrack?.duration,
    isPlaying,
    isCurrentLiked,
    isMiniPlayerVisible,
    computeCurrentMiniLyricLine,
    pushMiniState,
  ]);

  const lastRpcSyncTimeRef = useRef<{
    trackId: string | null;
    atSec: number;
    atWall: number;
    durationSec: number;
    playbackRate: number;
  }>({
    trackId: null,
    atSec: 0,
    atWall: 0,
    durationSec: 0,
    playbackRate: 1,
  });
  const currentTrackId = currentTrack?.id ?? null;
  const currentTrackDuration = currentTrack?.duration ?? 0;
  const currentTrackCoverUrl = currentTrack?.coverUrl ?? '';
  const currentTrackAlbum = currentTrack?.album ?? '';
  const currentTrackTitle = currentTrack?.title ?? '';
  const currentTrackArtist = currentTrack?.artist ?? '';

  useEffect(() => {
    if (!isDesktopApp()) return;
    if (!currentTrackId || !isPlaying) {
      const timer = setTimeout(() => {
        void clearDiscordPresence();
      }, DISCORD_RPC_DEBOUNCE_MS);
      return () => clearTimeout(timer);
    }

    const pushRpc = () => {
      const s = useMonolithStore.getState();
      const ct = s.currentTrack;
      if (!ct || !s.isPlaying) {
        void clearDiscordPresence();
        return;
      }
      const elapsed = audioEngine.isPlaying ? audioEngine.getCurrentTime() : s.currentTime;
      const durationSec = ct.duration || audioEngine.duration || 0;
      const rate =
        typeof s.playbackRate === 'number' && Number.isFinite(s.playbackRate)
          ? Math.max(0.5, Math.min(2, s.playbackRate))
          : 1;
      lastRpcSyncTimeRef.current = {
        trackId: ct.id,
        atSec: elapsed,
        atWall: Date.now(),
        durationSec,
        playbackRate: rate,
      };

      const displayTitle = formatDisplayTrackTitle(ct.title, ct.artist) || ct.title;
      const liveBpm =
        getTrackMetaFromMap(s.trackMetaById, ct.id)?.bpm || resolveVerifiedTrackBpm(ct);
      const liveDspLabel = resolveActiveDspModeLabel({
        dspPreset: s.dspPreset,
        playbackRate: s.playbackRate,
        reverbWet: s.reverbWet,
        is8D: s.is8D,
        vocalCutEnabled: s.vocalCutEnabled,
        eqGains: s.eqGains,
      });
      const liveJamRoomId =
        s.jamRoom?.active && s.jamRoom.roomId?.trim() ? s.jamRoom.roomId.trim() : null;
      const jamUrl = liveJamRoomId
        ? `https://echolith.web.app/?jam=${encodeURIComponent(liveJamRoomId)}`
        : undefined;
      const trackUrl =
        !ct.isLocal && ct.source !== 'local'
          ? `https://echolith.web.app/?track=${encodeURIComponent(ct.id)}`
          : 'https://echolith.web.app';
      const subtitle = buildDiscordSubtitle(
        ct,
        displayTitle,
        liveBpm,
        liveDspLabel,
        Boolean(jamUrl)
      );
      const { jamLabel, trackLabel } = resolveDiscordButtonLabels(s.locale, Boolean(jamUrl));

      void syncDiscordPresence({
        title: displayTitle,
        artist: ct.artist,
        album: ct.album,
        subtitle,
        coverUrl: resolveDiscordCoverUrl(ct),
        trackUrl,
        jamUrl,
        jamLabel,
        trackLabel,
        durationSec: durationSec > 1 ? durationSec : undefined,
        elapsedSec: elapsed,
        isPlaying: true,
      });
    };

    const debounceTimer = setTimeout(pushRpc, DISCORD_RPC_DEBOUNCE_MS);

    const seekCheckTimer = setInterval(() => {
      const s = useMonolithStore.getState();
      const ct = s.currentTrack;
      if (!ct || !s.isPlaying) return;
      const elapsed = audioEngine.isPlaying ? audioEngine.getCurrentTime() : s.currentTime;
      const liveDur = ct.duration || audioEngine.duration || 0;
      const last = lastRpcSyncTimeRef.current;
      if (last.trackId === ct.id && last.atWall > 0) {
        const expected = last.atSec + ((Date.now() - last.atWall) / 1000) * last.playbackRate;
        const durationJustLoaded = last.durationSec <= 1 && liveDur > 1;
        if (durationJustLoaded || Math.abs(elapsed - expected) > 3.5) {
          pushRpc();
        }
      }
    }, 2000);

    return () => {
      clearTimeout(debounceTimer);
      clearInterval(seekCheckTimer);
    };
  }, [
    currentTrackId,
    currentTrackDuration,
    currentTrackCoverUrl,
    currentTrackAlbum,
    currentTrackVerifiedBpm,
    isPlaying,
    activeDspLabel,
    activeJamRoomId,
    locale,
  ]);

  useEffect(() => {
    if (!isDesktopApp()) return;
    void setDesktopTrayLocale(locale);
  }, [locale]);

  useEffect(() => {
    if (!isDesktopApp()) return;
    if (!currentTrackId) {
      void setDesktopWindowTitle('ECHOLITH', 'ECHOLITH');
      return;
    }
    const displayTitle =
      formatDisplayTrackTitle(currentTrackTitle, currentTrackArtist) || currentTrackTitle;
    const label = isPlaying
      ? `▶ ${currentTrackArtist} - ${displayTitle} · ECHOLITH`
      : `${currentTrackArtist} - ${displayTitle} · ECHOLITH`;
    void setDesktopWindowTitle(label, label);
  }, [currentTrackId, currentTrackTitle, currentTrackArtist, isPlaying]);

  useEffect(() => {
    if (typeof window === 'undefined' || !isDesktopApp()) return;

    const handleDesktopBack = () => {
      const s = useMonolithStore.getState();

      const overlayEvent = new CustomEvent(DISMISS_MOBILE_OVERLAY_EVENT, { cancelable: true });
      window.dispatchEvent(overlayEvent);
      if (overlayEvent.defaultPrevented) return;

      if (s.isShareCardModalOpen) { s.setShareCardModalOpen(false); return; }
      if (s.commandPaletteOpen) { s.setCommandPaletteOpen(false); return; }
      if (s.isSupportModalOpen) { s.setSupportModalOpen(false); return; }
      if (s.isFeedbackModalOpen) { s.setFeedbackModalOpen(false); return; }
      if (s.isThemeStudioOpen) { s.setThemeStudioOpen(false); return; }
      if (s.isFriendsModalOpen) { s.setFriendsModalOpen(false); return; }
      if (s.isJamModalOpen) { s.setJamModalOpen(false); return; }
      if (s.isPulseModalOpen) { s.setPulseModalOpen(false); return; }
      if (s.isNodeModalOpen) { s.setNodeModalOpen(false); return; }
      if (s.isScrobbleModalOpen) { s.setScrobbleModalOpen(false); return; }
      if (s.isAuthModalOpen) { s.setAuthModalOpen(false); return; }
      if (s.isGuideModalOpen) { s.setGuideModalOpen(false); return; }
      if (s.isShortcutsModalOpen) { s.setShortcutsModalOpen(false); return; }
      if (s.isAdminModalOpen) { s.setAdminModalOpen(false); return; }

      const localModalEvent = new CustomEvent(DISMISS_MOBILE_MODAL_EVENT, { cancelable: true });
      window.dispatchEvent(localModalEvent);
      if (localModalEvent.defaultPrevented) return;

      if (s.edgeModeOpen) { s.setEdgeModeOpen(false); return; }
      if (s.isCarModeOpen) { s.setCarModeOpen(false); return; }
      if (s.isTheaterMode) { s.setTheaterMode(false); return; }
      if (s.rightPanel !== null) { s.setRightPanel(null); return; }

      const navEvent = new CustomEvent(DESKTOP_NAV_BACK_EVENT, { cancelable: true });
      window.dispatchEvent(navEvent);
      if (navEvent.defaultPrevented) return;

      if (s.activePage === 'artist' || s.activePage === 'album') {
        s.goBackFromEntityPage();
        return;
      }
      if (s.activePage !== 'discover') {
        s.setActivePage('discover');
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F5' || e.key === 'F7') {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          e.stopPropagation();
          handleDesktopBack();
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          e.stopPropagation();
          window.dispatchEvent(new CustomEvent(DESKTOP_NAV_FORWARD_EVENT, { cancelable: true }));
          return;
        }
      }

      if (e.ctrlKey || e.metaKey) {
        const code = e.code;
        if (
          code === 'KeyR' ||
          code === 'KeyP' ||
          code === 'KeyS' ||
          code === 'KeyU' ||
          code === 'Equal' ||
          code === 'Minus' ||
          code === 'Digit0' ||
          code === 'NumpadAdd' ||
          code === 'NumpadSubtract' ||
          code === 'Numpad0'
        ) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }

        if (code === 'KeyF' && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          e.stopPropagation();
          useMonolithStore.getState().setCommandPaletteOpen(true);
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        handleDesktopBack();
      } else if (e.button === 4) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(DESKTOP_NAV_FORWARD_EVENT, { cancelable: true }));
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"], [data-allow-context-menu="true"]')) {
        return;
      }
      e.preventDefault();
    };

    const onExternalAnchorClick = (e: MouseEvent) => {
      if (!isTauri()) return;
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const rawHref = anchor.getAttribute('href') || '';
      if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('/')) return;
      try {
        const parsed = new URL(anchor.href);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
        if (parsed.origin === window.location.origin) return;
        const host = parsed.hostname.toLowerCase();
        if (host === 'accounts.google.com' || host.endsWith('.firebaseapp.com')) return;
        e.preventDefault();
        e.stopPropagation();
        void openExternalUrl(parsed.toString());
      } catch {}
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('mouseup', onMouseUp, true);
    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('click', onExternalAnchorClick, true);

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('mouseup', onMouseUp, true);
      document.removeEventListener('contextmenu', onContextMenu, true);
      document.removeEventListener('click', onExternalAnchorClick, true);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (isDesktopApp()) {
        void clearDiscordPresence();
      }
    };
  }, []);

  return null;
});
DesktopPresenceBridges.displayName = 'DesktopPresenceBridges';

export default DesktopPresenceBridges;
