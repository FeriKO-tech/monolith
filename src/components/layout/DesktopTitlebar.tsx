'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMonolithStore, Page } from '@/lib/store';
import { isDesktopApp, isElectron } from '@/lib/platform';
import {
  closeDesktopWindow,
  isDesktopWindowFullscreen,
  isDesktopWindowMaximized,
  isFramelessDesktopWindow,
  isFramelessDesktopWindowSync,
  listenDesktopWindowMaximized,
  minimizeDesktopWindow,
  startMainWindowDrag,
  toggleMaximizeDesktopWindow,
} from '@/lib/tauriBridge';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { formatDisplayTrackTitle } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';
import { useClientValue } from '@/hooks/useClientEnv';

const readSyncFramelessSupport = (): boolean | null => {
  if (!isDesktopApp()) return false;
  return isFramelessDesktopWindowSync();
};

interface NavHistoryEntry {
  page: Page;
  artistTarget?: { id?: string; name?: string } | null;
  albumTargetId?: string | null;
}

export const DESKTOP_NAV_BACK_EVENT = 'echolith-desktop-nav-back';
export const DESKTOP_NAV_FORWARD_EVENT = 'echolith-desktop-nav-forward';

const DRAG_REGION_STYLE = { WebkitAppRegion: 'drag' } as React.CSSProperties;
const NO_DRAG_REGION_STYLE = { WebkitAppRegion: 'no-drag' } as React.CSSProperties;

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

  const isDesktop = useClientValue(isDesktopApp, false);
  const syncFramelessSupport = useClientValue<boolean | null>(readSyncFramelessSupport, false);
  // null = async check pending (never flash a second titlebar on older decorated .exe builds)
  const [asyncFramelessSupport, setAsyncFramelessSupport] = useState<boolean | null>(null);
  const framelessSupport =
    syncFramelessSupport !== null ? syncFramelessSupport : asyncFramelessSupport;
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
  }, [activePage, artistTarget, albumTargetId, syncHistoryFlags]);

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

  // Detect desktop shell, strictly verify frameless host window (Electron isFrameless === true
  // or Tauri isDecorated === false), and keep maximize/fullscreen icons synced (including Aero Snap)
  useEffect(() => {
    if (!isDesktop) return;

    let alive = true;

    if (syncFramelessSupport === false) {
      return;
    }

    if (syncFramelessSupport === null) {
      void isFramelessDesktopWindow().then((supported) => {
        if (alive) {
          setAsyncFramelessSupport(supported);
        }
      });
    }

    const syncWindowState = async () => {
      const [maxed, full] = await Promise.all([
        isDesktopWindowMaximized(),
        isDesktopWindowFullscreen(),
      ]);
      if (!alive) return;
      setIsMaximized(maxed);
      setIsFullscreen(full);
    };

    void syncWindowState();

    const unlistenMaximized = listenDesktopWindowMaximized((maxed) => {
      if (alive) {
        setIsMaximized(maxed);
      }
    });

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
      unlistenMaximized();
      if (resizeTimer) clearTimeout(resizeTimer);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, [isDesktop, syncFramelessSupport]);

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
    // Electron handles drag, Aero Snap, and double-click maximize natively via -webkit-app-region: drag
    if (isElectron()) return;
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, [data-no-drag="true"]')) return;
    if (e.detail === 2) return;
    void startMainWindowDrag();
  };

  const handleDragDoubleClick = () => {
    // Avoid double-toggling in Electron where -webkit-app-region: drag already maximizes on double-click
    if (isElectron()) return;
    void handleToggleMaximize();
  };

  const handleToggleMaximize = async () => {
    const nextMax = await toggleMaximizeDesktopWindow();
    setIsMaximized(nextMax);
  };

  return (
    <>
      {!isMaximized && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[9999] border border-white/[0.08]"
        />
      )}
      <div
        data-desktop-titlebar="true"
        data-tauri-drag-region=""
        onMouseDown={handleDragMouseDown}
        onDoubleClick={handleDragDoubleClick}
        style={DRAG_REGION_STYLE}
        className="relative z-[60] flex items-center justify-between h-8 w-full shrink-0 bg-[#07070b] border-b border-white/[0.06] select-none"
      >
        {/* Left: Internal Back / Forward Navigation (mini brand mark shown ONLY when Sidebar is collapsed) */}
        <div
          className="flex items-center gap-1.5 pl-2.5 pr-2 shrink-0"
          data-no-drag="true"
          style={NO_DRAG_REGION_STYLE}
        >
          {sidebarCollapsed ? (
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                setActivePage('discover');
              }}
              style={NO_DRAG_REGION_STYLE}
              className="flex items-center gap-1.5 text-white/85 hover:text-white transition-colors pr-1.5 rounded outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-white/25"
              title="ECHOLITH"
              aria-label="ECHOLITH"
            >
              <span className="w-4 h-4 rounded-[4px] bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shrink-0">
                <BrandLogo className="w-2.5 h-2.5" />
              </span>
              <span className="font-display font-black text-xs tracking-[0.18em] text-white/90">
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
            style={NO_DRAG_REGION_STYLE}
            className={`flex items-center gap-0.5 ${
              sidebarCollapsed ? 'pl-1 border-l border-white/[0.07]' : ''
            }`}
          >
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                void handleNavBack();
              }}
              disabled={!canGoBack && activePage === 'discover'}
              style={NO_DRAG_REGION_STYLE}
              className="w-6 h-6 rounded flex items-center justify-center text-white/65 hover:text-white hover:bg-white/[0.08] disabled:opacity-25 disabled:hover:bg-transparent transition-colors outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-white/25"
              title={t('header.navBack')}
              aria-label={t('header.navBack')}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                void handleNavForward();
              }}
              disabled={!canGoForward}
              style={NO_DRAG_REGION_STYLE}
              className="w-6 h-6 rounded flex items-center justify-center text-white/65 hover:text-white hover:bg-white/[0.08] disabled:opacity-25 disabled:hover:bg-transparent transition-colors outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-white/25"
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
          style={DRAG_REGION_STYLE}
          className="flex-1 h-full min-w-0 flex items-center justify-center px-3 cursor-default"
        >
          {nowPlayingSummary && (
            <div className="pointer-events-none flex items-center gap-1.5 max-w-[460px] min-w-0 text-xs font-mono text-white/65 truncate">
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
          style={NO_DRAG_REGION_STYLE}
        >
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              void minimizeDesktopWindow();
            }}
            style={NO_DRAG_REGION_STYLE}
            className="w-11 h-8 flex items-center justify-center text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-white/25"
            title={t('header.winMinimize')}
            aria-label={t('header.winMinimize')}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <path d="M1 5H9" stroke="currentColor" strokeWidth="1" />
            </svg>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              void handleToggleMaximize();
            }}
            style={NO_DRAG_REGION_STYLE}
            className="w-11 h-8 flex items-center justify-center text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-white/25"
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
            onClick={(e) => {
              e.currentTarget.blur();
              void closeDesktopWindow();
            }}
            style={NO_DRAG_REGION_STYLE}
            className="w-11 h-8 flex items-center justify-center text-white/70 hover:bg-[#c42b1c] hover:text-white transition-colors outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-white/25"
            title={t('header.winClose')}
            aria-label={t('header.winClose')}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <path d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5" stroke="currentColor" strokeWidth="1.1" />
            </svg>
          </button>
        </div>
      </div>
    </>
  );
};

export default DesktopTitlebar;
