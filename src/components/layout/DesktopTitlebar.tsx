'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMonolithStore, Page } from '@/lib/store';
import { isDesktopApp, isElectron } from '@/lib/platform';
import {
  closeDesktopWindow,
  getDesktopAppVersion,
  isDesktopWindowDecorated,
  isDesktopWindowFullscreen,
  isDesktopWindowMaximized,
  minimizeDesktopWindow,
  startMainWindowDrag,
  toggleMaximizeDesktopWindow,
} from '@/lib/tauriBridge';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { formatDisplayTrackTitle } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';

interface NavHistoryEntry {
  page: Page;
  artistTarget?: { id?: string; name?: string } | null;
  albumTargetId?: string | null;
}

export const DESKTOP_NAV_BACK_EVENT = 'echolith-desktop-nav-back';
export const DESKTOP_NAV_FORWARD_EVENT = 'echolith-desktop-nav-forward';
const MIN_FRAMELESS_DESKTOP_VERSION = '3.4.0';

function parseSemverTuple(raw?: string | null): [number, number, number] | null {
  if (!raw) return null;
  const match = raw.trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [
    Number.parseInt(match[1], 10),
    Number.parseInt(match[2], 10),
    Number.parseInt(match[3], 10),
  ];
}

function isVersionAtLeast(raw: string | null, minVersion: string): boolean {
  const cur = parseSemverTuple(raw);
  const min = parseSemverTuple(minVersion);
  if (!cur || !min) return false;
  for (let i = 0; i < 3; i += 1) {
    if (cur[i] > min[i]) return true;
    if (cur[i] < min[i]) return false;
  }
  return true;
}

function entryKey(entry: NavHistoryEntry): string {
  return `${entry.page}::${entry.artistTarget?.id || ''}::${entry.artistTarget?.name || ''}::${entry.albumTargetId || ''}`;
}

export const DesktopTitlebar: React.FC = () => {
  const { t } = useTranslation();
  const {
    activePage,
    artistTarget,
    albumTargetId,
    sidebarCollapsed,
    setActivePage,
    openArtistPage,
    openAlbumPage,
    currentTrack,
    isPlaying,
    isTheaterMode,
    isCarModeOpen,
    edgeModeOpen,
  } = useMonolithStore(
    useShallow((s) => ({
      activePage: s.activePage,
      artistTarget: s.artistTarget,
      albumTargetId: s.albumTargetId,
      sidebarCollapsed: s.sidebarCollapsed,
      setActivePage: s.setActivePage,
      openArtistPage: s.openArtistPage,
      openAlbumPage: s.openAlbumPage,
      currentTrack: s.currentTrack,
      isPlaying: s.isPlaying,
      isTheaterMode: s.isTheaterMode,
      isCarModeOpen: s.isCarModeOpen,
      edgeModeOpen: s.edgeModeOpen,
    }))
  );

  const [isDesktop, setIsDesktop] = useState(false);
  // null = check pending (never flash a second titlebar on older decorated .exe builds)
  const [framelessSupport, setFramelessSupport] = useState<boolean | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Internal navigation history stack (Back / Forward across pages, artists & albums)
  const historyRef = useRef<NavHistoryEntry[]>([{ page: 'discover' }]);
  const historyIndexRef = useRef<number>(0);
  const isTraversingRef = useRef<boolean>(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);

  const syncHistoryFlags = useCallback(() => {
    setCanGoBack(historyIndexRef.current > 0);
    setCanGoForward(historyIndexRef.current < historyRef.current.length - 1);
  }, []);

  const applyHistoryEntry = useCallback(
    (entry: NavHistoryEntry) => {
      isTraversingRef.current = true;
      if (entry.page === 'artist' && entry.artistTarget) {
        openArtistPage(entry.artistTarget);
      } else if (entry.page === 'album' && entry.albumTargetId) {
        openAlbumPage(entry.albumTargetId);
      } else {
        setActivePage(entry.page);
      }
      queueMicrotask(() => {
        isTraversingRef.current = false;
      });
    },
    [openArtistPage, openAlbumPage, setActivePage]
  );

  const handleNavBack = useCallback((): boolean => {
    if (historyIndexRef.current > 0) {
      historyIndexRef.current -= 1;
      const target = historyRef.current[historyIndexRef.current];
      if (target) {
        applyHistoryEntry(target);
      }
      syncHistoryFlags();
      return true;
    }
    const st = useMonolithStore.getState();
    if (st.activePage === 'artist' || st.activePage === 'album') {
      st.goBackFromEntityPage();
      return true;
    }
    if (st.activePage !== 'discover') {
      st.setActivePage('discover');
      return true;
    }
    return false;
  }, [applyHistoryEntry, syncHistoryFlags]);

  const handleNavForward = useCallback((): boolean => {
    if (historyIndexRef.current < historyRef.current.length - 1) {
      historyIndexRef.current += 1;
      const target = historyRef.current[historyIndexRef.current];
      if (target) {
        applyHistoryEntry(target);
      }
      syncHistoryFlags();
      return true;
    }
    return false;
  }, [applyHistoryEntry, syncHistoryFlags]);

  // Track route changes in history stack
  useEffect(() => {
    if (isTraversingRef.current) return;
    const nextEntry: NavHistoryEntry = {
      page: activePage,
      artistTarget: activePage === 'artist' ? artistTarget : null,
      albumTargetId: activePage === 'album' ? albumTargetId : null,
    };
    const current = historyRef.current[historyIndexRef.current];
    if (current && entryKey(current) === entryKey(nextEntry)) return;

    const trimmed = historyRef.current.slice(0, historyIndexRef.current + 1);
    trimmed.push(nextEntry);
    if (trimmed.length > 40) {
      trimmed.shift();
    }
    historyRef.current = trimmed;
    historyIndexRef.current = trimmed.length - 1;
    syncHistoryFlags();
  }, [activePage, artistTarget?.id, artistTarget?.name, albumTargetId, syncHistoryFlags]);

  // Listen to desktop global Back / Forward hotkey & mouse-button events
  useEffect(() => {
    if (!isDesktop) return;
    const onBack = (e: Event) => {
      if (e.defaultPrevented) return;
      if (handleNavBack()) {
        e.preventDefault();
      }
    };
    const onForward = (e: Event) => {
      if (e.defaultPrevented) return;
      if (handleNavForward()) {
        e.preventDefault();
      }
    };
    window.addEventListener(DESKTOP_NAV_BACK_EVENT, onBack);
    window.addEventListener(DESKTOP_NAV_FORWARD_EVENT, onForward);
    return () => {
      window.removeEventListener(DESKTOP_NAV_BACK_EVENT, onBack);
      window.removeEventListener(DESKTOP_NAV_FORWARD_EVENT, onForward);
    };
  }, [isDesktop, handleNavBack, handleNavForward]);

  // Detect desktop shell, guard against double window frames on older/decorated .exe builds,
  // and sync maximized/fullscreen states on resize
  useEffect(() => {
    const desktop = isDesktopApp();
    setIsDesktop(desktop);
    if (!desktop) {
      setFramelessSupport(false);
      return;
    }

    let alive = true;

    const verifyFramelessWindow = async () => {
      const [decorated, appVersion] = await Promise.all([
        isDesktopWindowDecorated(),
        getDesktopAppVersion(),
      ]);
      if (!alive) return;

      // Never render custom titlebar when the OS window still has native decorations
      if (decorated === true) {
        setFramelessSupport(false);
        return;
      }

      // Never render custom titlebar on .exe builds older than 3.4.0 (native Windows frame enabled)
      const versionMeetsMin = isVersionAtLeast(appVersion, MIN_FRAMELESS_DESKTOP_VERSION);
      if (appVersion !== null && !versionMeetsMin) {
        setFramelessSupport(false);
        return;
      }

      // Electron builds must explicitly confirm decorated === false so native-frame Electron windows never double-bar
      if (isElectron()) {
        setFramelessSupport(decorated === false && versionMeetsMin);
        return;
      }

      // Tauri: enable once frameless decorations === false OR version >= 3.4.0 is confirmed
      setFramelessSupport(decorated === false || versionMeetsMin);
    };

    const syncWindowState = async () => {
      const [maxed, full] = await Promise.all([
        isDesktopWindowMaximized(),
        isDesktopWindowFullscreen(),
      ]);
      if (!alive) return;
      setIsMaximized(maxed);
      setIsFullscreen(full);
    };

    void verifyFramelessWindow();
    void syncWindowState();

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const handleResize = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        void syncWindowState();
      }, 90);
    };
    const handleFullscreenChange = () => {
      void syncWindowState();
    };

    window.addEventListener('resize', handleResize, { passive: true });
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      alive = false;
      if (resizeTimer) clearTimeout(resizeTimer);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, []);

  const isVisible =
    isDesktop &&
    framelessSupport === true &&
    !isTheaterMode &&
    !isCarModeOpen &&
    !edgeModeOpen &&
    !isFullscreen;

  // Expose titlebar height via CSS variable so fixed overlays (RightPanel) align cleanly underneath
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.style.setProperty('--titlebar-h', isVisible ? '32px' : '0px');
    return () => {
      document.documentElement.style.setProperty('--titlebar-h', '0px');
    };
  }, [isVisible]);

  if (!isVisible) return null;

  const displayTitle = currentTrack
    ? formatDisplayTrackTitle(currentTrack.title, currentTrack.artist) || currentTrack.title
    : '';
  const nowPlayingSummary = currentTrack
    ? `${currentTrack.artist} - ${displayTitle}`
    : '';

  const handleDragMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, [data-no-drag="true"]')) return;
    if (e.detail === 2) return;
    void startMainWindowDrag();
  };

  const handleToggleMaximize = async () => {
    const nextMax = await toggleMaximizeDesktopWindow();
    setIsMaximized(nextMax);
  };

  return (
    <div
      data-desktop-titlebar="true"
      className="relative z-[60] flex items-center justify-between h-8 w-full shrink-0 bg-[#07070b] border-b border-white/[0.06] select-none"
    >
      {/* Left: Internal Back / Forward Navigation (mini brand mark shown ONLY when Sidebar is collapsed) */}
      <div className="flex items-center gap-1.5 pl-2.5 pr-2 shrink-0" data-no-drag="true">
        {sidebarCollapsed ? (
          <button
            type="button"
            onClick={() => setActivePage('discover')}
            className="flex items-center gap-1.5 text-white/85 hover:text-white transition-colors pr-1.5"
            title="ECHOLITH"
            aria-label="ECHOLITH"
          >
            <span className="w-4 h-4 rounded-[4px] bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shrink-0">
              <BrandLogo className="w-2.5 h-2.5" />
            </span>
            <span className="font-display font-black text-[11px] tracking-[0.18em] text-white/90">
              ECHOLITH
            </span>
          </button>
        ) : (
          <span
            aria-hidden="true"
            className="w-1.5 h-1.5 rounded-full bg-white/30 ml-1 mr-1 shrink-0"
          />
        )}

        <div
          className={`flex items-center gap-0.5 ${
            sidebarCollapsed ? 'pl-1 border-l border-white/[0.07]' : ''
          }`}
        >
          <button
            type="button"
            onClick={() => void handleNavBack()}
            disabled={!canGoBack && activePage === 'discover'}
            className="w-6 h-6 rounded flex items-center justify-center text-white/65 hover:text-white hover:bg-white/[0.08] disabled:opacity-25 disabled:hover:bg-transparent transition-colors"
            title={t('header.navBack')}
            aria-label={t('header.navBack')}
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void handleNavForward()}
            disabled={!canGoForward}
            className="w-6 h-6 rounded flex items-center justify-center text-white/65 hover:text-white hover:bg-white/[0.08] disabled:opacity-25 disabled:hover:bg-transparent transition-colors"
            title={t('header.navForward')}
            aria-label={t('header.navForward')}
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Center: Full Draggable Window Strip + Subtle Now Playing Indicator */}
      <div
        data-tauri-drag-region=""
        onMouseDown={handleDragMouseDown}
        onDoubleClick={() => void handleToggleMaximize()}
        className="flex-1 h-full min-w-0 flex items-center justify-center px-3 cursor-default"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        {nowPlayingSummary && (
          <div className="pointer-events-none flex items-center gap-1.5 max-w-[460px] min-w-0 text-[11px] font-mono text-white/45 truncate">
            <span
              aria-hidden="true"
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isPlaying
                  ? 'bg-[var(--accent)] shadow-[0_0_6px_var(--accent)]'
                  : 'bg-white/25'
              }`}
            />
            <span className="truncate">{nowPlayingSummary}</span>
          </div>
        )}
      </div>

      {/* Right: Authentic Windows 11 Caption Controls (Minimize / Maximize-Restore / Close to Tray) */}
      <div
        className="flex items-center h-full shrink-0"
        data-no-drag="true"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        <button
          type="button"
          onClick={() => void minimizeDesktopWindow()}
          className="w-11 h-8 flex items-center justify-center text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors"
          title={t('header.winMinimize')}
          aria-label={t('header.winMinimize')}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="M1 5H9" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>

        <button
          type="button"
          onClick={() => void handleToggleMaximize()}
          className="w-11 h-8 flex items-center justify-center text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors"
          title={isMaximized ? t('header.winRestore') : t('header.winMaximize')}
          aria-label={isMaximized ? t('header.winRestore') : t('header.winMaximize')}
        >
          {isMaximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <path
                d="M3 3V1.5H8.5V7H7M1.5 3H7V8.5H1.5V3Z"
                stroke="currentColor"
                strokeWidth="1"
              />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <rect x="1.5" y="1.5" width="7" height="7" stroke="currentColor" strokeWidth="1" />
            </svg>
          )}
        </button>

        <button
          type="button"
          onClick={() => void closeDesktopWindow()}
          className="w-11 h-8 flex items-center justify-center text-white/70 hover:bg-[#c42b1c] hover:text-white transition-colors"
          title={t('header.winClose')}
          aria-label={t('header.winClose')}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5" stroke="currentColor" strokeWidth="1.1" />
          </svg>
        </button>
      </div>
    </div>
  );
};

export default DesktopTitlebar;
