'use client';

import React, { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useShallow } from 'zustand/react/shallow';
import { useMonolithStore, TrackItem } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import { flushPendingStorageNow, getAllLocalTracks, isLegacyDemoTrack } from '@/lib/storage';
import { buildUrlWithoutDspParams, parseDspDeepLink } from '@/lib/dspDeepLink';
import {
  PENDING_FRIEND_CODE_STORAGE_KEY,
  buildUrlWithoutFriendParam,
  parseFriendCodeParam,
} from '@/lib/friendDeepLink';
import { t as translateKey } from '@/lib/i18n/core';
import { notifyWebUpdateFromServiceWorker } from '@/lib/appUpdater';
import { useClientValue } from '@/hooks/useClientEnv';
import { useMediaSession } from '@/hooks/useMediaSession';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useUsageTracker } from '@/lib/usageClient';
import { initStreamNodeRouter } from '@/lib/streamNode';
import {
  DISMISS_MOBILE_MODAL_EVENT,
  DISMISS_MOBILE_OVERLAY_EVENT,
  hideNativeSplashScreen,
  isCapacitor,
  isDesktopApp,
  isIosDevice,
  isNativeApp,
  isStandalonePwa,
  minimizeNativeApp,
  registerAndroidBackHandler,
} from '@/lib/platform';

// Core first-paint shell components (static)
import { ErrorBoundary } from '@/components/common/ErrorBoundary';
import { FilmGrain } from '@/components/ui/FilmGrain';
import { Sidebar } from '@/components/layout/Sidebar';
import { Header } from '@/components/layout/Header';
import { OfflineBanner } from '@/components/layout/OfflineBanner';
import { RightPanel } from '@/components/layout/RightPanel';
import { DockPlayer } from '@/components/player/DockPlayer';
import { HeroSection } from '@/components/discover/HeroSection';
import { DiscoverSearch } from '@/components/discover/DiscoverSearch';
import { MobileNav } from '@/components/layout/MobileNav';
import { StaticShell } from '@/components/shell/StaticShell';
import { CloudSocialBridges } from '@/components/shell/CloudSocialBridges';

// Lazy-loaded desktop-only & secondary views (code-split out of initial web bundle)
const DesktopTitlebar = dynamic(
  () => import('@/components/layout/DesktopTitlebar').then((m) => m.DesktopTitlebar),
  { ssr: false }
);
const DesktopPresenceBridges = dynamic(
  () => import('@/components/shell/DesktopPresenceBridges').then((m) => m.DesktopPresenceBridges),
  { ssr: false }
);
const UpdateBanner = dynamic(
  () => import('@/components/layout/UpdateBanner').then((m) => m.UpdateBanner),
  { ssr: false }
);
const HandoffBanner = dynamic(
  () => import('@/components/player/HandoffBanner').then((m) => m.HandoffBanner),
  { ssr: false }
);
const CommandPalette = dynamic(
  () => import('@/components/commandPalette/CommandPalette').then((m) => m.CommandPalette),
  { ssr: false }
);
const RemoteControlBar = dynamic(
  () => import('@/components/player/ConnectDevicesPopover').then((m) => m.RemoteControlBar),
  { ssr: false }
);
const LibraryView = dynamic(
  () => import('@/components/library/LibraryView').then((m) => m.LibraryView),
  { ssr: false }
);
const MoodMatrix = dynamic(
  () => import('@/components/sonicRadar/MoodMatrix').then((m) => m.MoodMatrix),
  { ssr: false }
);
const LocalDrop = dynamic(
  () => import('@/components/localDrop/LocalDrop').then((m) => m.LocalDrop),
  { ssr: false }
);
const PlaylistsView = dynamic(
  () => import('@/components/playlists/PlaylistsView').then((m) => m.PlaylistsView),
  { ssr: false }
);
const ArtistView = dynamic(
  () => import('@/components/discover/ArtistView').then((m) => m.ArtistView),
  { ssr: false }
);
const AlbumView = dynamic(
  () => import('@/components/discover/AlbumView').then((m) => m.AlbumView),
  { ssr: false }
);

// Lazy-loaded overlays & modals (never fetched until opened)
const TheaterMode = dynamic(
  () => import('@/components/player/TheaterMode').then((m) => m.TheaterMode),
  { ssr: false }
);
const MiniPlayerWindow = dynamic(
  () => import('@/components/player/MiniPlayerWindow').then((m) => m.MiniPlayerWindow),
  { ssr: false }
);
const AuthModal = dynamic(
  () => import('@/components/auth/AuthModal').then((m) => m.AuthModal),
  { ssr: false }
);
const StreamNodeModal = dynamic(
  () => import('@/components/node/StreamNodeModal').then((m) => m.StreamNodeModal),
  { ssr: false }
);
const NodeAdminModal = dynamic(
  () => import('@/components/node/NodeAdminModal').then((m) => m.NodeAdminModal),
  { ssr: false }
);
const ThemeStudioModal = dynamic(
  () => import('@/components/theme/ThemeStudioModal').then((m) => m.ThemeStudioModal),
  { ssr: false }
);
const PulseModal = dynamic(
  () => import('@/components/pulse/PulseModal').then((m) => m.PulseModal),
  { ssr: false }
);
const KeyboardShortcutsModal = dynamic(
  () =>
    import('@/components/shortcuts/KeyboardShortcutsModal').then(
      (m) => m.KeyboardShortcutsModal
    ),
  { ssr: false }
);
const ShareCardModal = dynamic(
  () => import('@/components/share/ShareCardModal').then((m) => m.ShareCardModal),
  { ssr: false }
);
const JamModal = dynamic(
  () => import('@/components/jam/JamModal').then((m) => m.JamModal),
  { ssr: false }
);
const TasteOnboardingModal = dynamic(
  () =>
    import('@/components/onboarding/TasteOnboardingModal').then(
      (m) => m.TasteOnboardingModal
    ),
  { ssr: false }
);
const TasteMigrationModal = dynamic(
  () =>
    import('@/components/onboarding/TasteMigrationModal').then(
      (m) => m.TasteMigrationModal
    ),
  { ssr: false }
);
const MonolitikGuideModal = dynamic(
  () =>
    import('@/components/onboarding/MonolitikGuideModal').then(
      (m) => m.MonolitikGuideModal
    ),
  { ssr: false }
);
const FriendsModal = dynamic(
  () => import('@/components/social/FriendsModal').then((m) => m.FriendsModal),
  { ssr: false }
);
const SupportModal = dynamic(
  () => import('@/components/support/SupportModal').then((m) => m.SupportModal),
  { ssr: false }
);
const FeedbackModal = dynamic(
  () => import('@/components/support/FeedbackModal').then((m) => m.FeedbackModal),
  { ssr: false }
);
const ScrobbleModal = dynamic(
  () => import('@/components/settings/ScrobbleModal').then((m) => m.ScrobbleModal),
  { ssr: false }
);
const CarModeOverlay = dynamic(
  () => import('@/components/player/CarModeOverlay').then((m) => m.CarModeOverlay),
  { ssr: false }
);
const EdgeModeOverlay = dynamic(
  () => import('@/components/player/EdgeModeOverlay').then((m) => m.EdgeModeOverlay),
  { ssr: false }
);
const IosInstallPrompt = dynamic(
  () => import('@/components/layout/IosInstallPrompt').then((m) => m.IosInstallPrompt),
  { ssr: false }
);

const BOOT_STEP_TIMEOUT_MS = 2000;

function withBootTimeout<T>(promise: Promise<T>, fallback: T, ms = BOOT_STEP_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race([
    promise.catch(() => fallback),
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export default function Home() {
  const windowMode = useClientValue<'pending' | 'main' | 'mini'>(
    () => (new URLSearchParams(window.location.search).get('mini') === '1' ? 'mini' : 'main'),
    'pending'
  );
  const splashHiddenRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !isCapacitor()) return;

    const hideOnce = () => {
      if (splashHiddenRef.current) return;
      splashHiddenRef.current = true;
      void hideNativeSplashScreen(220);
    };

    const safetyTimer = window.setTimeout(hideOnce, 2500);
    let rafId: number | null = null;
    if (windowMode !== 'pending') {
      rafId = window.requestAnimationFrame(() => {
        hideOnce();
      });
    }

    return () => {
      window.clearTimeout(safetyTimer);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [windowMode]);

  if (windowMode === 'pending') {
    return <StaticShell />;
  }

  if (windowMode === 'mini') {
    return (
      <ErrorBoundary fullScreen moduleName="Mini Player">
        <MiniPlayerWindow />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary fullScreen moduleName="ECHOLITH">
      <MonolithMainApp />
    </ErrorBoundary>
  );
}

const SystemIntegrations: React.FC = React.memo(() => {
  useMediaSession();
  useKeyboardShortcuts();
  useUsageTracker();
  return null;
});
SystemIntegrations.displayName = 'SystemIntegrations';

function MonolithMainApp() {
  const {
    activePage,
    tracksLoaded,
    setTracksLoaded,
    setLibrary,
    addToLibrary,
    addToQueue,
    hasCurrentTrack,
    showTasteOnboarding,
    isGuideModalOpen,
    isTheaterMode,
    isAuthModalOpen,
    isNodeModalOpen,
    isAdminModalOpen,
    isThemeStudioOpen,
    isPulseModalOpen,
    isShortcutsModalOpen,
    isShareCardModalOpen,
    isJamModalOpen,
    isFriendsModalOpen,
    isSupportModalOpen,
    isFeedbackModalOpen,
    isScrobbleModalOpen,
    isCarModeOpen,
    edgeModeOpen,
    isTasteMigrationOpen,
    commandPaletteOpen,
    hasHandoffCandidate,
    hasRemoteTarget,
  } = useMonolithStore(
    useShallow((s) => ({
      activePage: s.activePage,
      tracksLoaded: s.tracksLoaded,
      setTracksLoaded: s.setTracksLoaded,
      setLibrary: s.setLibrary,
      addToLibrary: s.addToLibrary,
      addToQueue: s.addToQueue,
      hasCurrentTrack: Boolean(s.currentTrack),
      showTasteOnboarding: Boolean(s.authUser && !s.tasteOnboardingDone),
      isGuideModalOpen: s.isGuideModalOpen,
      isTheaterMode: s.isTheaterMode,
      isAuthModalOpen: s.isAuthModalOpen,
      isNodeModalOpen: s.isNodeModalOpen,
      isAdminModalOpen: s.isAdminModalOpen,
      isThemeStudioOpen: s.isThemeStudioOpen,
      isPulseModalOpen: s.isPulseModalOpen,
      isShortcutsModalOpen: s.isShortcutsModalOpen,
      isShareCardModalOpen: s.isShareCardModalOpen,
      isJamModalOpen: s.isJamModalOpen,
      isFriendsModalOpen: s.isFriendsModalOpen,
      isSupportModalOpen: s.isSupportModalOpen,
      isFeedbackModalOpen: s.isFeedbackModalOpen,
      isScrobbleModalOpen: s.isScrobbleModalOpen,
      isCarModeOpen: s.isCarModeOpen,
      edgeModeOpen: s.edgeModeOpen,
      isTasteMigrationOpen: s.isTasteMigrationOpen,
      commandPaletteOpen: s.commandPaletteOpen,
      hasHandoffCandidate: Boolean(s.handoffCandidate?.track?.id),
      hasRemoteTarget: Boolean(s.remoteTargetDeviceId),
    }))
  );

  const [hasLatchedTheater, setHasLatchedTheater] = useState(false);
  const isDesktop = useClientValue(isDesktopApp, false);
  const mountIosInstallPrompt = useClientValue(
    () => !isNativeApp() && isIosDevice() && !isStandalonePwa(),
    false
  );
  const [dspDeepLinkToast, setDspDeepLinkToast] = useState<string | null>(null);
  const dspToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (dspToastTimerRef.current) clearTimeout(dspToastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    return useMonolithStore.subscribe((state, prev) => {
      if (state.isTheaterMode || prev.isTheaterMode) {
        setHasLatchedTheater(true);
      }
    });
  }, []);
  const hasMountedTheater = isTheaterMode || hasLatchedTheater;

  // Production Service Worker registration (disabled in desktop Electron/Tauri shells)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    if (isDesktopApp()) {
      const TAURI_SW_CLEANED_KEY = 'monolith_tauri_sw_cleaned_v1';
      let alreadyCleaned = false;
      try {
        alreadyCleaned = localStorage.getItem(TAURI_SW_CLEANED_KEY) === '1';
      } catch {}
      if (alreadyCleaned) return;

      const tasks: Promise<unknown>[] = [];
      if ('serviceWorker' in navigator) {
        tasks.push(
          navigator.serviceWorker
            .getRegistrations()
            .then((registrations) =>
              Promise.allSettled(registrations.map((registration) => registration.unregister()))
            )
            .catch((err) => console.warn('[TAURI SW UNREGISTER ERROR]', err))
        );
      }

      if (typeof window.caches !== 'undefined') {
        tasks.push(
          window.caches
            .keys()
            .then((keys) => Promise.allSettled(keys.map((key) => window.caches.delete(key))))
            .catch((err) => console.warn('[TAURI CACHE CLEAR ERROR]', err))
        );
      }

      void Promise.allSettled(tasks).finally(() => {
        try {
          localStorage.setItem(TAURI_SW_CLEANED_KEY, '1');
        } catch {}
      });
      return;
    }

    if (process.env.NODE_ENV === 'production' && 'serviceWorker' in navigator) {
      const SW_UPDATE_THROTTLE_MS = 5 * 60 * 1000;
      const hadControllerAtBoot = Boolean(navigator.serviceWorker.controller);
      let activeRegistration: ServiceWorkerRegistration | null = null;
      let lastSwUpdateCheckAt = Date.now();
      let controllerChangeHandled = false;

      const checkSwUpdateThrottled = () => {
        if (!activeRegistration) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        const now = Date.now();
        if (now - lastSwUpdateCheckAt < SW_UPDATE_THROTTLE_MS) return;
        lastSwUpdateCheckAt = now;
        void activeRegistration.update().catch(() => {});
      };

      const handleControllerChange = () => {
        if (!hadControllerAtBoot || controllerChangeHandled) return;
        controllerChangeHandled = true;
        notifyWebUpdateFromServiceWorker();
      };

      navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);
      window.addEventListener('pageshow', checkSwUpdateThrottled, { passive: true });
      document.addEventListener('visibilitychange', checkSwUpdateThrottled);

      navigator.serviceWorker
        .register('/sw.js', { updateViaCache: 'none' })
        .then((reg) => {
          activeRegistration = reg;
          lastSwUpdateCheckAt = Date.now();
          if (reg.waiting && hadControllerAtBoot) {
            notifyWebUpdateFromServiceWorker();
          }
          void reg.update().catch(() => {});
        })
        .catch((err) => console.warn('[SW REGISTRATION ERROR]', err));

      return () => {
        navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
        window.removeEventListener('pageshow', checkSwUpdateThrottled);
        document.removeEventListener('visibilitychange', checkSwUpdateThrottled);
      };
    }
  }, []);

  // Hydrate Vault, Local IndexedDB tracks, Playlists & Cloud Sync on Startup
  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('mini') === '1'
    ) {
      return;
    }
    let isCancelled = false;

    initStreamNodeRouter();

    async function initVault() {
      try {
        await withBootTimeout(useMonolithStore.getState().hydrateStorage(), undefined);
        if (isCancelled) return;

        const storedLocal = await withBootTimeout(getAllLocalTracks(), []);
        if (isCancelled) return;

        const hydratedLocal: TrackItem[] = storedLocal
          .filter((st) => !isLegacyDemoTrack(st as unknown as { id?: string }))
          .map((st) => ({
            id: st.id,
            title: st.title,
            artist: st.artist,
            album: st.album,
            genre: st.genre,
            bpm: st.bpm,
            duration: st.duration,
            mood: st.mood,
            tags: st.tags,
            coverSeed: st.coverSeed,
            coverUrl: st.coverUrl,
            waveform: st.waveform,
            hasStoredAudio: true,
            isLocal: true,
            source: 'local',
            bitrate: st.bitrate,
            sampleRate: st.sampleRate,
          }));

        const savedOnline = useMonolithStore
          .getState()
          .library.filter((t) => !isLegacyDemoTrack(t));
        const localIds = new Set(hydratedLocal.map((t) => t.id));
        const allTracks = [
          ...hydratedLocal,
          ...savedOnline.filter((t) => !localIds.has(t.id)),
        ];

        setLibrary(allTracks);
        useMonolithStore.getState().rebuildPlaylistsFromLibrary();
        setTracksLoaded(true);

        if (!isCancelled) {
          if (typeof window !== 'undefined' && window.location.search) {
            const store = useMonolithStore.getState();
            const dspLink = parseDspDeepLink(window.location.search, store.eqGains);
            if (dspLink) {
              if (typeof dspLink.playbackRate === 'number') {
                store.setPlaybackRate(dspLink.playbackRate);
                try { audioEngine.setPlaybackRate(dspLink.playbackRate); } catch {}
              }
              if (typeof dspLink.preservesPitch === 'boolean') {
                try { store.setPreservesPitch(dspLink.preservesPitch); } catch {}
              }
              if (typeof dspLink.reverbWet === 'number') {
                store.setReverbWet(dspLink.reverbWet);
                try { audioEngine.setReverbWet(dspLink.reverbWet); } catch {}
              }
              if (typeof dspLink.is8D === 'boolean') {
                store.setIs8D(dspLink.is8D);
                try { audioEngine.toggle8D(dspLink.is8D); } catch {}
              }
              if (dspLink.eqGains) {
                store.setEQGains(dspLink.eqGains);
                dspLink.eqGains.forEach((gain, idx) => {
                  try { audioEngine.setEQBand(idx, gain); } catch {}
                });
              }
              store.setDSPPreset('custom');
              flushPendingStorageNow();

              const cleanUrl = buildUrlWithoutDspParams(
                window.location.pathname,
                window.location.search,
                window.location.hash
              );
              try {
                window.history.replaceState(window.history.state, '', cleanUrl);
              } catch {}

              const notice = translateKey(store.locale, 'dsp.deepLinkApplied', {
                name: dspLink.label,
              });
              setDspDeepLinkToast(notice);
              if (dspToastTimerRef.current) clearTimeout(dspToastTimerRef.current);
              dspToastTimerRef.current = setTimeout(() => {
                dspToastTimerRef.current = null;
                setDspDeepLinkToast(null);
              }, 3800);
            }

            const friendCode = parseFriendCodeParam(
              new URLSearchParams(window.location.search).get('friend')
            );
            if (friendCode) {
              const cleanFriendUrl = buildUrlWithoutFriendParam(
                window.location.pathname,
                window.location.search,
                window.location.hash
              );
              try {
                window.history.replaceState(window.history.state, '', cleanFriendUrl);
              } catch {}
              const latestStore = useMonolithStore.getState();
              if (latestStore.authUser?.uid) {
                latestStore.setPendingFriendCode(friendCode);
                latestStore.setFriendsModalOpen(true);
              } else {
                try {
                  window.sessionStorage.setItem(PENDING_FRIEND_CODE_STORAGE_KEY, friendCode);
                } catch {}
                const guestHint = translateKey(latestStore.locale, 'friends.deepLinkGuestHint', {
                  code: friendCode,
                });
                setDspDeepLinkToast(guestHint);
                if (dspToastTimerRef.current) clearTimeout(dspToastTimerRef.current);
                dspToastTimerRef.current = setTimeout(() => {
                  dspToastTimerRef.current = null;
                  setDspDeepLinkToast(null);
                }, 4200);
              }
            }
          }

          let hasPendingSessionDeepLink = false;
          if (typeof window !== 'undefined') {
            try {
              hasPendingSessionDeepLink = Boolean(
                window.sessionStorage.getItem('monolith_pending_jam_room_id') ||
                  window.sessionStorage.getItem('monolith_pending_collab_id')
              );
            } catch {}
          }
          const hasShareParams =
            typeof window !== 'undefined' &&
            (Boolean(window.location.search) ||
              Boolean(window.location.hash) ||
              hasPendingSessionDeepLink);
          if (hasShareParams) {
            await withBootTimeout(useMonolithStore.getState().handleUrlShareParams(), undefined);
          }
          if (!isCancelled && !useMonolithStore.getState().currentTrack) {
            useMonolithStore.getState().restoreLastSession();
          }
        }
      } catch (err) {
        console.error('Vault hydration failed:', err);
        setTracksLoaded(true);
      }
    }

    if (!tracksLoaded) {
      initVault();
    }

    return () => {
      isCancelled = true;
    };
  }, [tracksLoaded, setLibrary, setTracksLoaded]);

  // Unified Android hardware / gesture Back button priority handler (Capacitor only)
  useEffect(() => {
    if (typeof window === 'undefined' || !isCapacitor()) return;

    let cancelled = false;
    let cleanup: (() => void) | null = null;

    const handleAndroidBack = () => {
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

      if (s.activePage === 'artist' || s.activePage === 'album') {
        s.goBackFromEntityPage();
        return;
      }
      if (s.activePage !== 'discover') {
        s.setActivePage('discover');
        return;
      }

      void minimizeNativeApp();
    };

    void registerAndroidBackHandler(handleAndroidBack).then((unsub) => {
      if (cancelled) {
        unsub();
      } else {
        cleanup = unsub;
      }
    });

    return () => {
      cancelled = true;
      if (cleanup) cleanup();
    };
  }, []);

  // Global window drag-and-drop listener for audio files
  useEffect(() => {
    const handleWindowDragOver = (e: DragEvent) => {
      e.preventDefault();
    };

    const handleWindowDrop = async (e: DragEvent) => {
      e.preventDefault();
      if (!e.dataTransfer?.files?.length) return;

      const files = Array.from(e.dataTransfer.files);
      const audioFiles = files.filter(
        (f) => f.type.includes('audio') || f.name.match(/\.(mp3|wav|ogg|flac)$/i)
      );

      if (audioFiles.length === 0) return;

      if (!audioEngine.isInitialized) await audioEngine.init();
      const { importAudioFile } = await import('@/lib/audioImporter');

      for (let i = 0; i < audioFiles.length; i++) {
        const file = audioFiles[i];
        try {
          const newTrack = await importAudioFile(file);
          addToLibrary(newTrack);
          addToQueue(newTrack);
          useMonolithStore.getState().playTrack(newTrack);
        } catch (err) {
          console.error('Error importing dropped audio:', err);
        }
      }
    };

    window.addEventListener('dragover', handleWindowDragOver);
    window.addEventListener('drop', handleWindowDrop);

    return () => {
      window.removeEventListener('dragover', handleWindowDragOver);
      window.removeEventListener('drop', handleWindowDrop);
    };
  }, [addToLibrary, addToQueue]);

  return (
    <div className="relative flex flex-col h-[100dvh] w-screen bg-[var(--bg-base)] text-white overflow-hidden font-sans transition-colors duration-500">
      <SystemIntegrations />
      <CloudSocialBridges />
      {isDesktop && <DesktopPresenceBridges />}

      {isDesktop && <DesktopTitlebar />}

      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 transition-opacity duration-500"
        style={{ backgroundImage: 'var(--ambient-gradient)' }}
      />

      <FilmGrain />

      <div className="relative flex flex-1 min-h-0 w-full overflow-hidden">
        <Sidebar />

        <div className="relative flex-1 flex flex-col h-full min-h-0 overflow-hidden min-w-0">
          <Header />
          <UpdateBanner />
          <OfflineBanner />

          <main
            className={`flex-1 overflow-y-auto overscroll-y-contain px-3.5 sm:px-8 md:px-10 py-3.5 sm:py-4 transition-[padding] duration-300 ${
              hasCurrentTrack
                ? 'pb-[calc(11.5rem+env(safe-area-inset-bottom))] md:pb-28'
                : 'pb-[calc(6rem+env(safe-area-inset-bottom))] md:pb-10'
            }`}
          >
            <ErrorBoundary moduleName="Workspace" resetKey={activePage}>
              <div className="max-w-7xl mx-auto space-y-4 sm:space-y-5 animate-in fade-in duration-300">
                {activePage === 'discover' && (
                  <>
                    <ErrorBoundary moduleName="Hero">
                      <HeroSection />
                    </ErrorBoundary>
                    <ErrorBoundary moduleName="Discover">
                      <DiscoverSearch />
                    </ErrorBoundary>
                    <footer className="pt-4 pb-1 border-t border-white/[0.06] flex items-center justify-between gap-3 text-xs font-mono text-white/75">
                      <span>ECHOLITH</span>
                      <div className="flex items-center gap-3">
                        <a
                          href="/about/"
                          className="inline-flex items-center min-h-[44px] md:min-h-[24px] px-1 hover:text-white transition-[color] rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          About &amp; FAQ
                        </a>
                        <a
                          href="/privacy/"
                          className="inline-flex items-center min-h-[44px] md:min-h-[24px] px-1 hover:text-white transition-[color] rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          Privacy
                        </a>
                      </div>
                    </footer>
                  </>
                )}

                {activePage === 'sonic-radar' && (
                  <ErrorBoundary moduleName="Sonic Radar">
                    <MoodMatrix />
                  </ErrorBoundary>
                )}

                {activePage === 'library' && (
                  <ErrorBoundary moduleName="Library">
                    <LibraryView />
                  </ErrorBoundary>
                )}

                {activePage === 'playlists' && (
                  <ErrorBoundary moduleName="Playlists">
                    <PlaylistsView />
                  </ErrorBoundary>
                )}

                {activePage === 'local-drop' && (
                  <ErrorBoundary moduleName="Local Drop">
                    <LocalDrop />
                  </ErrorBoundary>
                )}

                {activePage === 'artist' && (
                  <ErrorBoundary moduleName="Artist">
                    <ArtistView />
                  </ErrorBoundary>
                )}

                {activePage === 'album' && (
                  <ErrorBoundary moduleName="Album">
                    <AlbumView />
                  </ErrorBoundary>
                )}
              </div>
            </ErrorBoundary>
          </main>

          {hasHandoffCandidate && <HandoffBanner />}

          <ErrorBoundary moduleName="Player">
            <DockPlayer />
          </ErrorBoundary>

          <MobileNav />
        </div>
      </div>

      <ErrorBoundary moduleName="Side Panel">
        <RightPanel />
      </ErrorBoundary>

      {(hasMountedTheater || isTheaterMode) && (
        <ErrorBoundary
          moduleName="Zen Theater"
          variant="fullscreen"
          onReset={() => useMonolithStore.getState().setTheaterMode(false)}
        >
          <TheaterMode />
        </ErrorBoundary>
      )}

      {commandPaletteOpen && <CommandPalette />}
      {isAuthModalOpen && <AuthModal />}
      {isNodeModalOpen && <StreamNodeModal />}
      {isAdminModalOpen && <NodeAdminModal />}
      {isThemeStudioOpen && <ThemeStudioModal />}
      {isPulseModalOpen && <PulseModal />}
      {isShortcutsModalOpen && <KeyboardShortcutsModal />}
      {isShareCardModalOpen && <ShareCardModal />}
      {isJamModalOpen && <JamModal />}
      {showTasteOnboarding && <TasteOnboardingModal />}
      {isTasteMigrationOpen && <TasteMigrationModal />}
      {isGuideModalOpen && <MonolitikGuideModal />}
      {isFriendsModalOpen && <FriendsModal />}
      {isSupportModalOpen && <SupportModal />}
      {isFeedbackModalOpen && <FeedbackModal />}
      {isScrobbleModalOpen && <ScrobbleModal />}
      {hasRemoteTarget && <RemoteControlBar />}
      {dspDeepLinkToast && (
        <div
          role="status"
          aria-live="polite"
          data-dsp-deeplink-toast="true"
          className="fixed top-[max(4.25rem,calc(env(safe-area-inset-top)+3.75rem))] left-1/2 -translate-x-1/2 z-[110] max-w-[calc(100vw-2rem)] px-4 py-2 rounded-full bg-[#0c0d14]/95 border border-[var(--border-active)] shadow-[var(--glow-shadow)] text-xs font-mono text-white/95 flex items-center gap-2 pointer-events-none"
        >
          <span
            aria-hidden="true"
            className="w-2 h-2 rounded-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent)] shrink-0"
          />
          <span className="truncate">{dspDeepLinkToast}</span>
        </div>
      )}
      {isCarModeOpen && <CarModeOverlay />}
      {edgeModeOpen && <EdgeModeOverlay />}
      {mountIosInstallPrompt && <IosInstallPrompt />}
    </div>
  );
}
