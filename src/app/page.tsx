'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useShallow } from 'zustand/react/shallow';
import { useMonolithStore, TrackItem, buildForYouPayloadFromStore } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import { flushPendingStorageNow } from '@/lib/storage';
import { buildUrlWithoutDspParams, parseDspDeepLink } from '@/lib/dspDeepLink';
import {
  PENDING_FRIEND_CODE_STORAGE_KEY,
  buildUrlWithoutFriendParam,
  parseFriendCodeParam,
} from '@/lib/friendDeepLink';
import { t as translateKey } from '@/lib/i18n/core';
import { notifyWebUpdateFromServiceWorker } from '@/lib/appUpdater';
import { useClientValue } from '@/hooks/useClientEnv';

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

// Lazy-loaded chrome & secondary views (code-split out of initial bundle)
const DesktopTitlebar = dynamic(
  () => import('@/components/layout/DesktopTitlebar').then((m) => m.DesktopTitlebar),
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

import type { RemoteDeviceCommand } from '@/lib/remoteConnect';
import { getAllLocalTracks, isLegacyDemoTrack } from '@/lib/storage';
import { useMediaSession } from '@/hooks/useMediaSession';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { extractDominantCoverColors } from '@/lib/themeEngine';
import {
  DESKTOP_NAV_BACK_EVENT,
  DESKTOP_NAV_FORWARD_EVENT,
  DISMISS_MOBILE_MODAL_EVENT,
  DISMISS_MOBILE_OVERLAY_EVENT,
  hideNativeSplashScreen,
  isCapacitor,
  isDesktopApp,
  isIosDevice,
  isNativeApp,
  isStandalonePwa,
  isTauri,
  minimizeNativeApp,
  registerAndroidBackHandler,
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
import { extractYtVideoId } from '@/lib/tasteEngine';
import { getTrackMetaFromMap, resolveVerifiedTrackBpm } from '@/lib/bpmDetector';
import { formatDisplayTrackTitle } from '@/lib/utils';
import { useUsageTracker } from '@/lib/usageClient';
import { initStreamNodeRouter } from '@/lib/streamNode';

const BOOT_STEP_TIMEOUT_MS = 2000;
const DISCORD_RPC_DEBOUNCE_MS = 1300;
const DISCORD_GENERIC_ALBUMS = new Set([
  'stream audio',
  'youtube',
  'youtube music',
  'youtube stream',
  'audius',
  'soundcloud',
  'unknown',
  'unknown album',
  'single',
]);

function resolveDiscordCoverUrl(ct: TrackItem): string | undefined {
  const raw = ct.coverUrl?.trim();
  if (raw && raw.startsWith('https://lh3.googleusercontent.com/')) {
    const normalized = /=w\d+-h\d+[^/?#]*$/i.test(raw)
      ? raw.replace(/=w\d+-h\d+[^/?#]*$/i, '=w544-h544-l90-rj')
      : /=s\d+[^/?#]*$/i.test(raw)
      ? raw.replace(/=s\d+[^/?#]*$/i, '=w544-h544-l90-rj')
      : raw;
    if (normalized.length < 250) {
      return normalized;
    }
  }

  const isDirectHttps =
    Boolean(raw) &&
    raw!.startsWith('https://') &&
    !raw!.startsWith('blob:') &&
    !raw!.startsWith('data:') &&
    !raw!.includes('/api/') &&
    !raw!.includes('localhost') &&
    !raw!.includes('127.0.0.1') &&
    raw!.length < 250;
  if (isDirectHttps) return raw;

  const ytId =
    extractYtVideoId(ct.id, ct.source) ||
    extractYtVideoId((ct as { sourceId?: string }).sourceId, ct.source);
  if (ytId) return `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
  return undefined;
}

function resolveActiveDspModeLabel(state: {
  dspPreset: string;
  playbackRate: number;
  reverbWet: number;
  is8D: boolean;
  vocalCutEnabled: boolean;
  eqGains: number[];
}): string | null {
  if (state.dspPreset === 'slowed-reverb') return 'Slowed + Reverb';
  if (state.dspPreset === 'sped-up') return 'Nightcore';
  if (state.dspPreset === '8d-spatial' || state.is8D) return '8D Spatial';
  if (state.dspPreset === 'bass-boosted') return 'Bass Boost';
  if (state.vocalCutEnabled) return 'Vocal Cut';
  if (state.playbackRate <= 0.94 && state.reverbWet >= 0.15) return 'Slowed + Reverb';
  if (state.playbackRate <= 0.94) return 'Slowed';
  if (state.playbackRate >= 1.08) return 'Nightcore';
  if (state.reverbWet >= 0.25) return 'Reverb';
  if ((state.eqGains[0] ?? 0) >= 4 || (state.eqGains[1] ?? 0) >= 4) return 'Bass Boost';
  if (state.dspPreset === 'custom' && state.eqGains.some((g) => Math.abs(g) >= 3)) {
    return 'Custom EQ';
  }
  return null;
}

function buildDiscordSubtitle(
  ct: TrackItem,
  displayTitle: string,
  verifiedBpm: number,
  activeDspLabel: string | null,
  hasActiveJam: boolean
): string {
  const segments: string[] = [];
  const rawAlbum = ct.album?.trim() || '';
  const albumLower = rawAlbum.toLowerCase();
  const titleLower = (ct.title || '').trim().toLowerCase();
  const displayTitleLower = displayTitle.trim().toLowerCase();

  if (
    rawAlbum.length >= 2 &&
    !DISCORD_GENERIC_ALBUMS.has(albumLower) &&
    albumLower !== titleLower &&
    albumLower !== displayTitleLower
  ) {
    const cleanAlbum =
      rawAlbum.length > 48 ? `${rawAlbum.slice(0, 47).trimEnd()}…` : rawAlbum;
    segments.push(cleanAlbum);
  }

  if (Number.isFinite(verifiedBpm) && verifiedBpm > 0) {
    segments.push(`${Math.round(verifiedBpm)} BPM`);
  }

  if (activeDspLabel) {
    segments.push(activeDspLabel);
  }

  if (hasActiveJam) {
    segments.push('Live Jam');
  }

  const finalSegments = segments.length > 3 ? segments.slice(segments.length - 3) : segments;
  return finalSegments.length > 0 ? finalSegments.join(' • ') : 'ECHOLITH // Audio Lab';
}

function resolveDiscordButtonLabels(
  locale: 'ru' | 'uk' | 'en',
  hasActiveJam: boolean
): { jamLabel?: string; trackLabel: string } {
  if (locale === 'ru') {
    return {
      ...(hasActiveJam ? { jamLabel: 'Слушать вместе' } : {}),
      trackLabel: 'Открыть в ECHOLITH',
    };
  }
  if (locale === 'uk') {
    return {
      ...(hasActiveJam ? { jamLabel: 'Слухати разом (Jam)' } : {}),
      trackLabel: 'Відкрити в ECHOLITH',
    };
  }
  return {
    ...(hasActiveJam ? { jamLabel: 'Join Live Jam' } : {}),
    trackLabel: hasActiveJam ? 'Open Track' : 'Listen in ECHOLITH',
  };
}

/**
 * Unblocks initial UI rendering after `ms` (default 2000ms) without cancelling
 * background work (such as Stream Node /api/health checks or cloud sync).
 */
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

  // Hide Capacitor native SplashScreen seamlessly after first UI paint (with ironclad 2500ms safety fallback)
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
    return (
      <div
        data-static-shell="true"
        className="relative flex flex-col h-[100dvh] w-screen bg-[var(--bg-base)] text-white overflow-hidden font-sans"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-0"
          style={{ backgroundImage: 'var(--ambient-gradient)' }}
        />
        <div className="relative flex flex-1 min-h-0 w-full overflow-hidden">
          <aside
            aria-hidden="true"
            className="hidden md:flex flex-col w-[240px] h-full glass-panel border-0 border-r border-[var(--border-subtle)] shrink-0"
          >
            <div className="flex items-center gap-2 h-18 px-3.5 border-b border-[var(--border-subtle)]">
              <div className="w-6 h-6 rounded-[var(--radius-sm)] bg-[var(--accent)] shrink-0" />
              <span className="font-display font-black text-base tracking-wide text-white">
                ECHOLITH
              </span>
            </div>
            <div className="flex-1 py-4 px-3 space-y-2 text-sm font-medium text-white/45">
              <div className="flex items-center px-3 h-9 rounded-[var(--radius-md)] bg-white/[0.08] text-white/85">
                Discover
              </div>
              <div className="flex items-center px-3 h-9 rounded-[var(--radius-md)] bg-white/[0.04]">
                Sonic Radar
              </div>
              <div className="flex items-center px-3 h-9 rounded-[var(--radius-md)] bg-white/[0.04]">
                Library
              </div>
              <div className="flex items-center px-3 h-9 rounded-[var(--radius-md)] bg-white/[0.04]">
                Playlists
              </div>
            </div>
          </aside>

          <div className="relative flex-1 flex flex-col h-full min-h-0 overflow-hidden min-w-0">
            <header
              aria-hidden="true"
              className="sticky top-0 z-20 flex items-center justify-between h-14 md:h-18 px-3.5 sm:px-6 md:px-10 border-b border-[var(--border-subtle)] bg-[var(--surface-header)] shrink-0"
            >
              <div className="flex items-center gap-2">
                <div className="md:hidden w-6 h-6 rounded-[var(--radius-sm)] bg-[var(--accent)] shrink-0" />
                <span className="font-display font-bold text-base md:text-lg tracking-tight text-white">
                  ECHOLITH
                </span>
              </div>
              <div className="flex items-center gap-2">
                <div className="h-8 w-24 rounded-full bg-white/[0.06]" />
                <div className="hidden md:block h-8 w-20 rounded-full bg-white/[0.06]" />
              </div>
            </header>

            <main className="flex-1 overflow-hidden px-3.5 sm:px-8 md:px-10 py-3.5 sm:py-4">
              <div className="max-w-7xl mx-auto space-y-4 sm:space-y-5">
                {/* Mobile SSR Hero Card (matches hydrated HeroSection geometry & typography for early LCP and ~0 CLS) */}
                <div
                  className="md:hidden relative w-full rounded-2xl border border-[var(--border-active)]/75 p-4 select-none overflow-hidden shadow-[0_14px_38px_rgba(0,0,0,0.65)] space-y-3"
                  style={{
                    background:
                      'radial-gradient(circle at 18% 12%, rgba(var(--accent-rgb), 0.28) 0%, rgba(var(--accent-rgb), 0.08) 38%, rgba(10, 10, 16, 0.96) 78%)',
                  }}
                >
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -top-12 -right-12 w-40 h-40 rounded-full blur-3xl opacity-20"
                    style={{ background: 'var(--accent)' }}
                  />
                  <div className="relative z-10 flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="inline-flex items-center gap-1.5 text-xs font-mono uppercase tracking-[0.16em] text-[var(--accent)] font-bold">
                        <span
                          aria-hidden="true"
                          className="inline-block w-3.5 h-3.5 rounded-full bg-[var(--accent)]/25 shrink-0"
                        />
                        <span>ECHOLITH WAVE</span>
                      </div>
                      <h1 className="font-display font-black text-xl text-white tracking-tight leading-tight">
                        My Wave
                      </h1>
                      <p className="text-sm font-mono text-white/75 leading-snug line-clamp-2">
                        Music adapts automatically to your taste
                      </p>
                    </div>
                    <div
                      aria-hidden="true"
                      className="shrink-0 w-10 h-10 rounded-full bg-[var(--accent)]/15 border border-[var(--accent)]/40"
                    />
                  </div>
                  <div
                    aria-hidden="true"
                    className="relative z-10 w-full min-h-[44px] rounded-2xl bg-[var(--accent)] text-[var(--accent-foreground)] font-display font-extrabold text-sm tracking-tight shadow-[var(--glow-shadow)] flex items-center justify-center"
                  >
                    <span>My Wave</span>
                  </div>
                  <div aria-hidden="true" className="relative z-10 grid grid-cols-2 gap-2">
                    <div className="col-span-2 flex items-center justify-center min-h-[44px] px-3 py-2 rounded-xl bg-white/[0.05] border border-white/[0.1] text-xs font-mono font-semibold text-white/90 whitespace-nowrap">
                      <span>Import taste</span>
                    </div>
                    <div className="flex items-center justify-center min-h-[44px] px-2.5 py-2 rounded-xl bg-white/[0.05] border border-white/[0.1] text-xs font-mono font-semibold text-white/90 whitespace-nowrap">
                      <span>Sonic Radar</span>
                    </div>
                    <div className="flex items-center justify-center min-h-[44px] px-2.5 py-2 rounded-xl bg-white/[0.05] border border-white/[0.1] text-xs font-mono font-semibold text-white/90 whitespace-nowrap">
                      <span>Offline</span>
                    </div>
                  </div>
                </div>

                {/* Mobile SSR Search Container Placeholder */}
                <div
                  aria-hidden="true"
                  className="md:hidden p-3 rounded-[var(--radius-lg)] bg-[var(--bg-surface)]/92 border border-[var(--border-subtle)] space-y-2.5"
                >
                  <div className="h-11 w-full rounded-[var(--radius-md)] bg-white/[0.05]" />
                  <div className="flex items-center gap-2">
                    <div className="h-8 w-20 rounded-full bg-white/[0.08]" />
                    <div className="h-8 w-22 rounded-full bg-white/[0.05]" />
                    <div className="h-8 w-24 rounded-full bg-white/[0.05]" />
                  </div>
                </div>

                {/* Desktop SSR Top Block (matches DiscoverSearch top container geometry) */}
                <div className="hidden md:block rounded-[var(--radius-lg)] bg-[var(--bg-surface)]/92 border border-[var(--border-subtle)] p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-3 pb-2 border-b border-white/[0.07]">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        aria-hidden="true"
                        className="w-9 h-9 rounded-xl bg-[var(--accent)]/15 border border-[var(--accent)]/35 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="font-display font-extrabold text-lg text-white tracking-tight leading-tight">
                          ECHOLITH
                        </div>
                        <p className="text-xs font-mono text-white/70 truncate">
                          MY WAVE // LISTEN TO OR LIKE 1 TRACK TO TUNE YOUR FEED
                        </p>
                      </div>
                    </div>
                    <div aria-hidden="true" className="flex items-center gap-2 shrink-0">
                      <div className="h-8 w-32 rounded-[var(--radius-md)] bg-[var(--accent)]/25" />
                      <div className="h-8 w-28 rounded-[var(--radius-md)] bg-white/[0.06]" />
                    </div>
                  </div>
                  <div aria-hidden="true" className="h-11 w-full rounded-[var(--radius-md)] bg-white/[0.05]" />
                  <div aria-hidden="true" className="flex items-center gap-2">
                    <div className="h-7 w-24 rounded-full bg-white/[0.08]" />
                    <div className="h-7 w-24 rounded-full bg-white/[0.05]" />
                    <div className="h-7 w-28 rounded-full bg-white/[0.05]" />
                    <div className="h-7 w-20 rounded-full bg-white/[0.05]" />
                  </div>
                </div>

                <div className="space-y-2.5" aria-hidden="true">
                  <div className="h-5 w-36 rounded bg-white/[0.08]" />
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {[0, 1, 2, 3, 4, 5].map((idx) => (
                      <div
                        key={idx}
                        className="flex items-center gap-2.5 p-2 rounded-[var(--radius-md)] bg-[var(--bg-surface)]/85 border border-[var(--border-subtle)]"
                      >
                        <div className="w-11 h-11 rounded-[var(--radius-sm)] bg-white/[0.08] shrink-0" />
                        <div className="flex-1 space-y-1.5 min-w-0">
                          <div className="h-3.5 w-3/4 rounded bg-white/[0.09]" />
                          <div className="h-3 w-1/2 rounded bg-white/[0.05]" />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </main>

            <div
              aria-hidden="true"
              className="md:hidden fixed bottom-0 inset-x-0 h-[58px] bg-[var(--bg-surface)] border-t border-[var(--border-subtle)]"
            />
          </div>
        </div>
      </div>
    );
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
  // Isolated leaf so useMediaSession's currentTime subscription never re-renders MonolithMainApp
  useMediaSession();
  useKeyboardShortcuts();
  useUsageTracker();
  return null;
});
SystemIntegrations.displayName = 'SystemIntegrations';

const CloudSocialBridges: React.FC = React.memo(() => {
  const {
    authUser,
    isOnline,
    shareActivityPublicly,
    currentTrackId,
    isPlaying,
    playlistsCount,
    supporterTier,
    adaptiveCover,
    currentCoverUrl,
    setDynamicCoverColors,
  } = useMonolithStore(
    useShallow((s) => ({
      authUser: s.authUser,
      isOnline: s.isOnline,
      shareActivityPublicly: s.shareActivityPublicly,
      currentTrackId: s.currentTrack?.id ?? null,
      isPlaying: s.isPlaying,
      playlistsCount: s.playlists.length,
      supporterTier: s.supporterTier,
      adaptiveCover: s.themeConfig.adaptiveCover,
      currentCoverUrl: s.currentTrack?.coverUrl,
      setDynamicCoverColors: s.setDynamicCoverColors,
    }))
  );

  const syncedOutgoingFriendReqsRef = useRef<Set<string>>(new Set());

  // Mutual friend requests: consume queued /?friend= deep-link & subscribe while authenticated
  useEffect(() => {
    const uid = authUser?.uid;
    if (!uid) {
      syncedOutgoingFriendReqsRef.current.clear();
      useMonolithStore.getState().setIncomingFriendRequests([]);
      return;
    }

    if (typeof window !== 'undefined') {
      try {
        const queued = parseFriendCodeParam(
          window.sessionStorage.getItem(PENDING_FRIEND_CODE_STORAGE_KEY)
        );
        if (queued) {
          window.sessionStorage.removeItem(PENDING_FRIEND_CODE_STORAGE_KEY);
          const st = useMonolithStore.getState();
          st.setPendingFriendCode(queued);
          st.setFriendsModalOpen(true);
        }
      } catch {}
    }

    if (!isOnline) return;

    let cancelled = false;
    let unsubIncoming: (() => void) | null = null;
    let unsubOutgoing: (() => void) | null = null;

    void import('@/lib/socialProfiles').then((sp) => {
      if (cancelled) return;
      unsubIncoming = sp.subscribeIncomingFriendRequests(uid, (requests) => {
        useMonolithStore.getState().setIncomingFriendRequests(requests);
      });
      unsubOutgoing = sp.subscribeAcceptedOutgoingFriendRequests(uid, (requests) => {
        const st = useMonolithStore.getState();
        for (const req of requests) {
          if (syncedOutgoingFriendReqsRef.current.has(req.id)) continue;
          syncedOutgoingFriendReqsRef.current.add(req.id);
          const alreadyAdded = st.friendUids.includes(req.toUid);
          st.addFriendUid(req.toUid);
          if (!alreadyAdded) {
            st.showPlaylistToast(
              translateKey(st.locale, 'friends.outgoingAcceptedToast', {
                code: req.toCode || req.toUid.slice(0, 8),
              })
            );
          }
          void sp.markFriendRequestSynced(req.id);
        }
      });
    });

    return () => {
      cancelled = true;
      unsubIncoming?.();
      unsubOutgoing?.();
    };
  }, [authUser?.uid, isOnline]);

  // MONOLITH Connect: Cross-device presence heartbeat & incoming remote command listener
  useEffect(() => {
    const uid = authUser?.uid;
    if (!uid || !isOnline) {
      if (!uid) {
        useMonolithStore.getState().setConnectDevices([]);
        useMonolithStore.getState().setRemoteTargetDeviceId(null);
      }
      return;
    }

    let cancelled = false;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let commandPresenceTimer: ReturnType<typeof setTimeout> | null = null;
    let unsubDevices: (() => void) | null = null;
    let unsubCommands: (() => void) | null = null;

    void import('@/lib/remoteConnect').then((rc) => {
      if (cancelled) return;
      const pushPresence = () => {
        const s = useMonolithStore.getState();
        const ct = s.currentTrack;
        void rc.publishDevicePresence(uid, {
          track: ct
            ? {
                id: ct.id,
                title: ct.title,
                artist: ct.artist,
                album: ct.album,
                duration: ct.duration,
                coverUrl: ct.coverUrl,
                coverSeed: String(ct.coverSeed ?? ''),
                source: ct.source,
                streamUrl: ct.streamUrl,
              }
            : null,
          isPlaying: s.isPlaying,
          currentTime: audioEngine.isPlaying ? audioEngine.getCurrentTime() : s.currentTime,
          volume: s.isMuted ? 0 : s.volume,
        });
      };

      pushPresence();
      heartbeat = setInterval(pushPresence, 20_000);

      unsubDevices = rc.subscribeUserDevices(uid, (devices) => {
        useMonolithStore.getState().setConnectDevices(devices);
      });

      unsubCommands = rc.subscribeIncomingCommands(uid, (cmd: RemoteDeviceCommand) => {
        const s = useMonolithStore.getState();
        switch (cmd.type) {
          case 'play':
            if (!s.isPlaying) {
              if (s.currentTrack) {
                audioEngine.resume();
                s.setIsPlaying(true);
              }
            }
            break;
          case 'pause':
            if (s.isPlaying) {
              audioEngine.pause();
              s.setIsPlaying(false);
            }
            break;
          case 'toggle':
            void s.togglePlay();
            break;
          case 'next':
            s.playNext(false);
            break;
          case 'prev':
            s.playPrevious();
            break;
          case 'seek':
            if (typeof cmd.value === 'number' && Number.isFinite(cmd.value)) {
              audioEngine.seek(Math.max(0, cmd.value), s.currentTrack?.buffer);
              s.setCurrentTime(Math.max(0, cmd.value));
            }
            break;
          case 'volume':
            if (typeof cmd.value === 'number' && Number.isFinite(cmd.value)) {
              const clamped = Math.max(0, Math.min(1, cmd.value));
              s.setVolume(clamped);
              audioEngine.setVolume(clamped);
            }
            break;
          case 'playTrack':
            if (cmd.track?.id) {
              void s.playTrack({
                id: cmd.track.id,
                title: cmd.track.title,
                artist: cmd.track.artist,
                album: cmd.track.album || '',
                genre: 'Electronic',
                bpm: (cmd.track as { bpm?: number }).bpm || 0,
                duration: cmd.track.duration || 0,
                mood: { x: 0.5, y: 0.5 },
                tags: [],
                coverSeed: Number(cmd.track.coverSeed) || 42,
                coverUrl: cmd.track.coverUrl,
                waveform: [],
                source: (cmd.track.source as TrackItem['source']) || 'youtube',
                streamUrl: cmd.track.streamUrl,
              });
            }
            break;
        }
        if (commandPresenceTimer) clearTimeout(commandPresenceTimer);
        commandPresenceTimer = setTimeout(() => {
          commandPresenceTimer = null;
          pushPresence();
        }, 300);
      });
    });

    return () => {
      cancelled = true;
      if (heartbeat) clearInterval(heartbeat);
      if (commandPresenceTimer) {
        clearTimeout(commandPresenceTimer);
        commandPresenceTimer = null;
      }
      unsubDevices?.();
      unsubCommands?.();
    };
  }, [authUser?.uid, isOnline]);

  // Publish presence immediately on track or play/pause changes
  useEffect(() => {
    const uid = authUser?.uid;
    if (!uid || !isOnline) return;
    let cancelled = false;
    void import('@/lib/remoteConnect').then((rc) => {
      if (cancelled) return;
      const s = useMonolithStore.getState();
      const ct = s.currentTrack;
      void rc.publishDevicePresence(uid, {
        track: ct
          ? {
              id: ct.id,
              title: ct.title,
              artist: ct.artist,
              album: ct.album,
              duration: ct.duration,
              coverUrl: ct.coverUrl,
              coverSeed: String(ct.coverSeed ?? ''),
              source: ct.source,
              streamUrl: ct.streamUrl,
            }
          : null,
        isPlaying: s.isPlaying,
        currentTime: audioEngine.isPlaying ? audioEngine.getCurrentTime() : s.currentTime,
        volume: s.isMuted ? 0 : s.volume,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [authUser?.uid, currentTrackId, isPlaying, isOnline]);

  // Debounced public social profile publisher (~4s) + pause > 60s nowPlaying cleanup
  const lastPublishedUidRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOnline) return;
    if (!authUser) {
      const prevUid = lastPublishedUidRef.current;
      if (prevUid) {
        lastPublishedUidRef.current = null;
        void import('@/lib/socialProfiles').then((sp) =>
          sp.clearNowPlayingPublicProfile(prevUid)
        );
      }
      return;
    }
    const uid = authUser.uid;
    lastPublishedUidRef.current = uid;

    const publishTimer = setTimeout(() => {
      const liveState = useMonolithStore.getState();
      const liveUser = liveState.authUser;
      if (!liveUser || liveUser.uid !== uid) return;
      const payload = buildForYouPayloadFromStore();
      void import('@/lib/socialProfiles').then((sp) =>
        sp.publishPublicProfile({
          uid: liveUser.uid,
          displayName:
            liveUser.displayName || liveUser.email?.split('@')[0] || 'ECHOLITH Listener',
          photoURL: liveUser.photoURL,
          supporterTier: liveState.supporterTier,
          shareActivity: liveState.shareActivityPublicly,
          currentTrack: liveState.currentTrack,
          isPlaying: liveState.isPlaying,
          topArtists: payload.favoriteArtists,
          topSeedIds: payload.seeds.map((s) => s.id),
          playlists: liveState.playlists,
        })
      );
    }, 4000);

    let pauseClearTimer: ReturnType<typeof setTimeout> | null = null;
    if (!isPlaying) {
      pauseClearTimer = setTimeout(() => {
        if (!useMonolithStore.getState().isPlaying) {
          void import('@/lib/socialProfiles').then((sp) =>
            sp.clearNowPlayingPublicProfile(uid)
          );
        }
      }, 60_000);
    }

    return () => {
      clearTimeout(publishTimer);
      if (pauseClearTimer) clearTimeout(pauseClearTimer);
    };
  }, [authUser, isOnline, shareActivityPublicly, currentTrackId, isPlaying, playlistsCount, supporterTier]);

  // Adaptive Cover Sync: dynamically extract cover colors when enabled
  useEffect(() => {
    let isCancelled = false;

    if (!adaptiveCover || !currentCoverUrl) {
      setDynamicCoverColors(null);
      return;
    }

    extractDominantCoverColors(currentCoverUrl)
      .then((colors) => {
        if (!isCancelled) {
          setDynamicCoverColors(colors);
        }
      })
      .catch(() => {
        if (!isCancelled) {
          setDynamicCoverColors(null);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [adaptiveCover, currentCoverUrl, setDynamicCoverColors]);

  return null;
});
CloudSocialBridges.displayName = 'CloudSocialBridges';

const DesktopPresenceBridges: React.FC = React.memo(() => {
  const {
    currentTrack,
    isPlaying,
    isCurrentLiked,
    openFriendProfile,
    locale,
    activeJamRoomId,
    activeDspLabel,
    currentTrackVerifiedBpm,
  } = useMonolithStore(
    useShallow((s) => ({
      currentTrack: s.currentTrack,
      isPlaying: s.isPlaying,
      isCurrentLiked: Boolean(s.currentTrack && s.likedIds[s.currentTrack.id]),
      openFriendProfile: s.openFriendProfile,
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

  // Windows Tauri Floating Mini-Player State + Live Karaoke Line Broadcaster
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

  // Deep-link ?profile=<uid> + Windows Tauri Tray action listener
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const profileUid = params.get('profile')?.trim();
    if (profileUid && profileUid.length > 4) {
      openFriendProfile(profileUid);
      params.delete('profile');
      const nextUrl = `${window.location.pathname}${
        params.toString() ? `?${params.toString()}` : ''
      }${window.location.hash}`;
      window.history.replaceState(window.history.state, '', nextUrl);
    }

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
  }, [openFriendProfile, pushMiniState]);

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

  // Keep native last_mini_state snapshot fresh on track/playback/like changes even when mini is hidden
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

  // Fetch synced lyrics once per track when mini-player is visible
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

  // Live 1s heartbeat + immediate push on seek jumps or lyric-line changes while mini-player is visible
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

  // Windows Desktop Discord Rich Presence (debounced 1.3s on track, duration, BPM, DSP, Jam, play/pause, or seek)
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

    // Re-sync on manual seek jumps (> 3.5s drift) or when real audio duration finishes loading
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

  // Live native window title & system tray tooltip synced to current playback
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

  // Desktop native shell ergonomics: block browser shortcuts/zoom/contextmenu, route external links & Back/Forward
  useEffect(() => {
    if (typeof window === 'undefined' || !isDesktopApp()) return;

    const handleDesktopBack = () => {
      const s = useMonolithStore.getState();

      const overlayEvent = new CustomEvent(DISMISS_MOBILE_OVERLAY_EVENT, { cancelable: true });
      window.dispatchEvent(overlayEvent);
      if (overlayEvent.defaultPrevented) return;

      if (s.isShareCardModalOpen) {
        s.setShareCardModalOpen(false);
        return;
      }
      if (s.commandPaletteOpen) {
        s.setCommandPaletteOpen(false);
        return;
      }
      if (s.isSupportModalOpen) {
        s.setSupportModalOpen(false);
        return;
      }
      if (s.isFeedbackModalOpen) {
        s.setFeedbackModalOpen(false);
        return;
      }
      if (s.isThemeStudioOpen) {
        s.setThemeStudioOpen(false);
        return;
      }
      if (s.isFriendsModalOpen) {
        s.setFriendsModalOpen(false);
        return;
      }
      if (s.isJamModalOpen) {
        s.setJamModalOpen(false);
        return;
      }
      if (s.isPulseModalOpen) {
        s.setPulseModalOpen(false);
        return;
      }
      if (s.isNodeModalOpen) {
        s.setNodeModalOpen(false);
        return;
      }
      if (s.isScrobbleModalOpen) {
        s.setScrobbleModalOpen(false);
        return;
      }
      if (s.isAuthModalOpen) {
        s.setAuthModalOpen(false);
        return;
      }
      if (s.isGuideModalOpen) {
        s.setGuideModalOpen(false);
        return;
      }
      if (s.isShortcutsModalOpen) {
        s.setShortcutsModalOpen(false);
        return;
      }
      if (s.isAdminModalOpen) {
        s.setAdminModalOpen(false);
        return;
      }

      const localModalEvent = new CustomEvent(DISMISS_MOBILE_MODAL_EVENT, { cancelable: true });
      window.dispatchEvent(localModalEvent);
      if (localModalEvent.defaultPrevented) return;

      if (s.edgeModeOpen) {
        s.setEdgeModeOpen(false);
        return;
      }
      if (s.isCarModeOpen) {
        s.setCarModeOpen(false);
        return;
      }
      if (s.isTheaterMode) {
        s.setTheaterMode(false);
        return;
      }
      if (s.rightPanel !== null) {
        s.setRightPanel(null);
        return;
      }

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
      // Block browser reload / caret browsing keys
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

  // Keep lazy TheaterMode chunk mounted after first open so AnimatePresence exit transition completes cleanly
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

  // Production Service Worker registration for PWA & Capacitor Android/iOS remote shell (disabled in desktop Electron/Tauri shells)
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

  // Hydrate Vault, Local IndexedDB tracks, Playlists & Cloud Sync on Startup (UI unblock bounded by 2000ms)
  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('mini') === '1'
    ) {
      return;
    }
    let isCancelled = false;

    // Launch Stream Node router asynchronously outside BOOT_STEP_TIMEOUT_MS:
    // instant offline fast-path when navigator.onLine === false; when online, background
    // checkStreamNodeHealth continues uninterrupted even if UI unblocks at 2000ms.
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

      // Priority 1: Open mobile menu (Header), TrackActionSheet, ShareCardModal, CommandPalette
      const overlayEvent = new CustomEvent(DISMISS_MOBILE_OVERLAY_EVENT, { cancelable: true });
      window.dispatchEvent(overlayEvent);
      if (overlayEvent.defaultPrevented) return;

      if (s.isShareCardModalOpen) {
        s.setShareCardModalOpen(false);
        return;
      }
      if (s.commandPaletteOpen) {
        s.setCommandPaletteOpen(false);
        return;
      }

      // Priority 2: Any open modal (Support, Feedback, ThemeStudio, Friends, Jam, Pulse, StreamNode, Scrobble, Auth, Guide, Shortcuts, Admin, InstallApp)
      if (s.isSupportModalOpen) {
        s.setSupportModalOpen(false);
        return;
      }
      if (s.isFeedbackModalOpen) {
        s.setFeedbackModalOpen(false);
        return;
      }
      if (s.isThemeStudioOpen) {
        s.setThemeStudioOpen(false);
        return;
      }
      if (s.isFriendsModalOpen) {
        s.setFriendsModalOpen(false);
        return;
      }
      if (s.isJamModalOpen) {
        s.setJamModalOpen(false);
        return;
      }
      if (s.isPulseModalOpen) {
        s.setPulseModalOpen(false);
        return;
      }
      if (s.isNodeModalOpen) {
        s.setNodeModalOpen(false);
        return;
      }
      if (s.isScrobbleModalOpen) {
        s.setScrobbleModalOpen(false);
        return;
      }
      if (s.isAuthModalOpen) {
        s.setAuthModalOpen(false);
        return;
      }
      if (s.isGuideModalOpen) {
        s.setGuideModalOpen(false);
        return;
      }
      if (s.isShortcutsModalOpen) {
        s.setShortcutsModalOpen(false);
        return;
      }
      if (s.isAdminModalOpen) {
        s.setAdminModalOpen(false);
        return;
      }

      const localModalEvent = new CustomEvent(DISMISS_MOBILE_MODAL_EVENT, { cancelable: true });
      window.dispatchEvent(localModalEvent);
      if (localModalEvent.defaultPrevented) return;

      // Priority 3: Fullscreen modes (EdgeMode, CarMode, TheaterMode) or open side panel (DSP / Lyrics / Queue)
      if (s.edgeModeOpen) {
        s.setEdgeModeOpen(false);
        return;
      }
      if (s.isCarModeOpen) {
        s.setCarModeOpen(false);
        return;
      }
      if (s.isTheaterMode) {
        s.setTheaterMode(false);
        return;
      }
      if (s.rightPanel !== null) {
        s.setRightPanel(null);
        return;
      }

      // Priority 4: Leave artist/album page or return from secondary tab to Discover
      if (s.activePage === 'artist' || s.activePage === 'album') {
        s.goBackFromEntityPage();
        return;
      }
      if (s.activePage !== 'discover') {
        s.setActivePage('discover');
        return;
      }

      // Priority 5: Already on Discover with nothing open -> minimize app while keeping audio alive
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
      {/* Isolated headless background hooks (0 root re-renders on currentTime / RPC / cloud updates) */}
      <SystemIntegrations />
      <CloudSocialBridges />
      <DesktopPresenceBridges />

      {/* Custom Frameless Windows 11 Titlebar (Desktop .exe only; auto-hides in Theater/Fullscreen) */}
      {isDesktop && <DesktopTitlebar />}

      {/* 0. Theme Ambient Gradient Backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 transition-opacity duration-500"
        style={{ backgroundImage: 'var(--ambient-gradient)' }}
      />

      {/* 1. Subtle Animated Grain Layer */}
      <FilmGrain />

      {/* App Shell Row (flex-1 min-h-0 guarantees DockPlayer & Sidebar never clip beneath 32px Titlebar) */}
      <div className="relative flex flex-1 min-h-0 w-full overflow-hidden">
        {/* 2. Collapsible Left Sidebar */}
        <Sidebar />

        {/* 3. Main Stage Container (Centers DockPlayer and flexes around RightPanel) */}
        <div className="relative flex-1 flex flex-col h-full min-h-0 overflow-hidden min-w-0">
        {/* Sticky Glass Header */}
        <Header />

        {/* Native App Release Update Notification (Tauri / Capacitor only) */}
        <UpdateBanner />

        {/* Global Offline Mode Banner (mobile & desktop) with quick jump to Offline Vault */}
        <OfflineBanner />

        {/* Scrollable Center Body Area (adapts padding to DockPlayer & raised mobile Wave button) */}
        <main
          className={`flex-1 overflow-y-auto overscroll-y-contain px-3.5 sm:px-8 md:px-10 py-3.5 sm:py-4 transition-[padding] duration-300 ${
            hasCurrentTrack
              ? 'pb-[calc(11.5rem+env(safe-area-inset-bottom))] md:pb-28'
              : 'pb-[calc(6rem+env(safe-area-inset-bottom))] md:pb-10'
          }`}
        >
          <ErrorBoundary moduleName="Workspace" resetKey={activePage}>
          {/* Active Dynamic Route */}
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
                      href="/about"
                      className="inline-flex items-center min-h-[44px] md:min-h-[24px] px-1 hover:text-white transition-[color] rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      About &amp; FAQ
                    </a>
                    <a
                      href="/privacy"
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

        {/* Cross-Device Handoff Resume Suggestion */}
        {hasHandoffCandidate && <HandoffBanner />}

        {/* 5. Floating Bottom Dock Player (Desktop) / Mini-Player (Mobile) */}
        <ErrorBoundary moduleName="Player">
          <DockPlayer />
        </ErrorBoundary>

        {/* Mobile Bottom Tab Navigation (< md) */}
        <MobileNav />
      </div>
      </div>

      {/* 4. Sliding Context Right Drawer (Queue / Lyrics / DSP Studio) */}
      <ErrorBoundary moduleName="Side Panel">
        <RightPanel />
      </ErrorBoundary>

      {/* 6. Fullscreen Theater / Zen Mode (loaded on first open; kept mounted for smooth exit animation) */}
      {(hasMountedTheater || isTheaterMode) && (
        <ErrorBoundary
          moduleName="Zen Theater"
          variant="fullscreen"
          onReset={() => useMonolithStore.getState().setTheaterMode(false)}
        >
          <TheaterMode />
        </ErrorBoundary>
      )}

      {/* 7. Raycast-style Command Palette (Cmd+K / Ctrl+K) */}
      {commandPaletteOpen && <CommandPalette />}

      {/* 8-15. Conditional Lazy Modals & Overlays (chunks downloaded only when opened) */}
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
