'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  Search,
  Play,
  Pause,
  SkipForward,
  SkipBack,
  Shuffle,
  Repeat,
  Volume2,
  Maximize2,
  Sliders,
  ListMusic,
  Compass,
  HardDriveDownload,
  Activity,
  Disc3,
  Radio,
  Loader2,
  Palette,
  Keyboard,
  Heart,
  Shield,
  MessageSquarePlus,
  Car,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import { THEME_PRESETS } from '@/lib/themeEngine';
import audioEngine, { DSPPreset } from '@/lib/audioEngine';
import { formatDuration } from '@/lib/utils';
import { searchAudiusDirect } from '@/lib/directProviders';
import {
  awaitStreamNodeResolution,
  isLocalOrigin,
  resolveApiUrl,
} from '@/lib/streamNode';
import { useTranslation } from '@/lib/i18n';

interface CommandItem {
  id: string;
  category: string;
  title: string;
  subtitle?: string;
  shortcut?: string;
  icon: React.ComponentType<{ className?: string }>;
  action: () => void;
}

export const CommandPalette: React.FC = () => {
  const { t } = useTranslation();
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    library,
    currentTrack,
    playTrack,
    isPlaying,
    togglePlay,
    playNext,
    playPrevious,
    toggleShuffle,
    cycleRepeat,
    toggleMute,
    setTheaterMode,
    isTheaterMode,
    toggleRightPanel,
    setActivePage,
    setDSPPreset,
    setPlaybackRate,
    setPreservesPitch,
    setReverbWet,
    setIs8D,
    setEQGains,
    toggleLike,
    setThemeStudioOpen,
    setPulseModalOpen,
    setShortcutsModalOpen,
    setAdminModalOpen,
    setJamModalOpen,
    setSupportModalOpen,
    setFeedbackModalOpen,
    setScrobbleModalOpen,
    setCarModeOpen,
    supporterTier,
    applyThemePreset,
  } = useMonolithStore(
    useShallow((s) => ({
      commandPaletteOpen: s.commandPaletteOpen,
      setCommandPaletteOpen: s.setCommandPaletteOpen,
      library: s.library,
      currentTrack: s.currentTrack,
      playTrack: s.playTrack,
      isPlaying: s.isPlaying,
      togglePlay: s.togglePlay,
      playNext: s.playNext,
      playPrevious: s.playPrevious,
      toggleShuffle: s.toggleShuffle,
      cycleRepeat: s.cycleRepeat,
      toggleMute: s.toggleMute,
      setTheaterMode: s.setTheaterMode,
      isTheaterMode: s.isTheaterMode,
      toggleRightPanel: s.toggleRightPanel,
      setActivePage: s.setActivePage,
      setDSPPreset: s.setDSPPreset,
      setPlaybackRate: s.setPlaybackRate,
      setPreservesPitch: s.setPreservesPitch,
      setReverbWet: s.setReverbWet,
      setIs8D: s.setIs8D,
      setEQGains: s.setEQGains,
      toggleLike: s.toggleLike,
      setThemeStudioOpen: s.setThemeStudioOpen,
      setPulseModalOpen: s.setPulseModalOpen,
      setShortcutsModalOpen: s.setShortcutsModalOpen,
      setAdminModalOpen: s.setAdminModalOpen,
      setJamModalOpen: s.setJamModalOpen,
      setSupportModalOpen: s.setSupportModalOpen,
      setFeedbackModalOpen: s.setFeedbackModalOpen,
      setScrobbleModalOpen: s.setScrobbleModalOpen,
      setCarModeOpen: s.setCarModeOpen,
      supporterTier: s.supporterTier,
      applyThemePreset: s.applyThemePreset,
    }))
  );

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [onlineSearchState, setOnlineSearchState] = useState<{
    query: string;
    tracks: TrackItem[];
  }>({ query: '', tracks: [] });
  const inputRef = useRef<HTMLInputElement | null>(null);
  const selectedItemRef = useRef<HTMLDivElement | null>(null);
  const shouldScrollSelectionRef = useRef(false);

  const trimmedQuery = commandPaletteOpen ? query.trim() : '';
  const onlineTracks = useMemo(
    () =>
      trimmedQuery.length >= 2 && onlineSearchState.query === trimmedQuery
        ? onlineSearchState.tracks
        : [],
    [trimmedQuery, onlineSearchState]
  );
  const isSearchingOnline =
    trimmedQuery.length >= 2 && onlineSearchState.query !== trimmedQuery;

  const closePalette = () => {
    setQuery('');
    setSelectedIndex(0);
    setCommandPaletteOpen(false);
  };

  // Debounce online search in Command Palette (with Stream Node resolution + AbortController)
  useEffect(() => {
    if (!commandPaletteOpen || trimmedQuery.length < 2) {
      return;
    }

    const cleanQuery = trimmedQuery;
    const controller = new AbortController();
    let isCancelled = false;

    const timer = setTimeout(async () => {
      try {
        if (!isLocalOrigin()) {
          const node = await awaitStreamNodeResolution(4500);
          if (isCancelled || controller.signal.aborted) return;
          if (node.status === 'offline' || !node.activeUrl) {
            const direct = await searchAudiusDirect(cleanQuery, 8);
            if (!isCancelled && !controller.signal.aborted) {
              setOnlineSearchState({ query: cleanQuery, tracks: direct });
            }
            return;
          }
        }

        const res = await fetch(
          resolveApiUrl(`/api/music/search?q=${encodeURIComponent(cleanQuery)}&provider=all`),
          { signal: controller.signal }
        );
        if (res.ok) {
          const data = await res.json();
          if (!isCancelled && !controller.signal.aborted) {
            setOnlineSearchState({
              query: cleanQuery,
              tracks: Array.isArray(data?.tracks) ? data.tracks.slice(0, 8) : [],
            });
          }
        } else if (!isCancelled && !controller.signal.aborted) {
          setOnlineSearchState({ query: cleanQuery, tracks: [] });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        console.warn('CommandPalette online search error:', err);
        try {
          const direct = await searchAudiusDirect(cleanQuery, 8);
          if (!isCancelled && !controller.signal.aborted) {
            setOnlineSearchState({ query: cleanQuery, tracks: direct });
            return;
          }
        } catch {}
        if (!isCancelled && !controller.signal.aborted) {
          setOnlineSearchState({ query: cleanQuery, tracks: [] });
        }
      }
    }, 320);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmedQuery, commandPaletteOpen]);

  // Global hotkeys are unified inside src/hooks/useKeyboardShortcuts.ts

  // Focus input when opened and clear stale query cleanly on close callback
  useEffect(() => {
    if (!commandPaletteOpen) return;
    const focusTimer = window.setTimeout(() => {
      setQuery('');
      setSelectedIndex(0);
      inputRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(focusTimer);
  }, [commandPaletteOpen]);

  // Build Command List
  const commands = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [];
    const catActions = t('commandPalette.catActions');
    const catNavigation = t('commandPalette.catNavigation');
    const catDspPresets = t('commandPalette.catDspPresets');
    const catTracks = t('commandPalette.catTracks');
    const catOnlineStreams = t('commandPalette.catOnlineStreams');

    // 1. Core Actions
    if (currentTrack) {
      list.push({
        id: 'act-play-pause',
        category: catActions,
        title: isPlaying ? t('commandPalette.pausePlayback') : t('commandPalette.resumePlayback'),
        subtitle: t('commandPalette.currentSubtitle', { title: currentTrack.title }),
        shortcut: 'Space',
        icon: isPlaying ? Pause : Play,
        action: () => {
          void togglePlay();
        },
      });
    }

    list.push({
      id: 'act-next',
      category: catActions,
      title: t('commandPalette.skipNext'),
      shortcut: '⇧→',
      icon: SkipForward,
      action: () => playNext(false),
    });

    list.push({
      id: 'act-prev',
      category: catActions,
      title: t('commandPalette.prevTrack'),
      shortcut: '⇧←',
      icon: SkipBack,
      action: () => playPrevious(),
    });

    if (currentTrack) {
      list.push({
        id: 'act-seek-forward',
        category: catActions,
        title: t('commandPalette.seekForward'),
        shortcut: '→',
        icon: SkipForward,
        action: () => {
          const state = useMonolithStore.getState();
          if (!state.currentTrack) return;
          const duration = state.currentTrack.duration || Infinity;
          const targetTime = Math.min(duration, state.currentTime + 5);
          audioEngine.seek(targetTime, state.currentTrack.buffer);
          state.setCurrentTime(targetTime);
        },
      });

      list.push({
        id: 'act-seek-back',
        category: catActions,
        title: t('commandPalette.seekBackward'),
        shortcut: '←',
        icon: SkipBack,
        action: () => {
          const state = useMonolithStore.getState();
          if (!state.currentTrack) return;
          const targetTime = Math.max(0, state.currentTime - 5);
          audioEngine.seek(targetTime, state.currentTrack.buffer);
          state.setCurrentTime(targetTime);
        },
      });
    }

    list.push({
      id: 'act-theater',
      category: catActions,
      title: isTheaterMode ? t('commandPalette.exitTheater') : t('commandPalette.enterTheater'),
      shortcut: 'T',
      icon: Maximize2,
      action: () => setTheaterMode(!isTheaterMode),
    });

    list.push({
      id: 'act-queue-panel',
      category: catActions,
      title: t('commandPalette.toggleQueue'),
      shortcut: 'Q',
      icon: ListMusic,
      action: () => toggleRightPanel('queue'),
    });

    if (currentTrack) {
      list.push({
        id: 'act-like-track',
        category: catActions,
        title: t('commandPalette.likeUnlikeTrack', { title: currentTrack.title }),
        shortcut: 'L',
        icon: Heart,
        action: () => toggleLike(currentTrack.id, currentTrack),
      });
    }

    list.push({
      id: 'act-pulse-stats',
      category: catActions,
      title: t('commandPalette.openPulse'),
      subtitle: t('commandPalette.openPulseSub'),
      icon: Activity,
      action: () => setPulseModalOpen(true),
    });

    list.push({
      id: 'act-shortcuts-help',
      category: catActions,
      title: t('commandPalette.shortcutsRef'),
      shortcut: '?',
      icon: Keyboard,
      action: () => setShortcutsModalOpen(true),
    });

    list.push({
      id: 'act-mute',
      category: catActions,
      title: t('commandPalette.toggleMute'),
      shortcut: 'M',
      icon: Volume2,
      action: () => {
        toggleMute();
        audioEngine.toggleMute();
      },
    });

    list.push({
      id: 'act-shuffle',
      category: catActions,
      title: t('commandPalette.toggleShuffle'),
      icon: Shuffle,
      action: () => toggleShuffle(),
    });

    list.push({
      id: 'act-repeat',
      category: catActions,
      title: t('commandPalette.cycleRepeat'),
      icon: Repeat,
      action: () => cycleRepeat(),
    });

    list.push({
      id: 'act-theme-studio',
      category: catActions,
      title: t('commandPalette.openTheme'),
      subtitle: t('commandPalette.openThemeSub'),
      icon: Palette,
      action: () => setThemeStudioOpen(true),
    });

    list.push({
      id: 'act-jam',
      category: catActions,
      title: t('commandPalette.openJam'),
      subtitle: t('commandPalette.openJamSub'),
      icon: Radio,
      action: () => setJamModalOpen(true),
    });

    list.push({
      id: 'act-node-admin',
      category: catActions,
      title: t('commandPalette.openAdmin'),
      subtitle: t('commandPalette.openAdminSub'),
      shortcut: 'Ctrl+Shift+A',
      icon: Shield,
      action: () => setAdminModalOpen(true),
    });

    THEME_PRESETS.forEach((preset) => {
      list.push({
        id: `theme-${preset.id}`,
        category: catActions,
        title: t('commandPalette.themePrefix', { name: preset.name }),
        subtitle: preset.tagline,
        icon: Palette,
        action: () => {
          if (preset.supporterOnly && supporterTier === 'none') {
            setSupportModalOpen(true);
          } else {
            applyThemePreset(preset.id);
          }
        },
      });
    });

    list.push({
      id: 'open-support-modal',
      category: catActions,
      title: t('support.navLabel'),
      subtitle: t('support.commandSubtitle'),
      icon: Heart,
      action: () => setSupportModalOpen(true),
    });

    list.push({
      id: 'open-feedback-modal',
      category: catActions,
      title: t('feedback.navLabel'),
      subtitle: t('feedback.commandSubtitle'),
      icon: MessageSquarePlus,
      action: () => setFeedbackModalOpen(true),
    });

    list.push({
      id: 'open-scrobble-modal',
      category: catActions,
      title: t('scrobble.navLabel'),
      subtitle: t('scrobble.commandSubtitle'),
      icon: Radio,
      action: () => setScrobbleModalOpen(true),
    });

    list.push({
      id: 'open-car-mode',
      category: catActions,
      title: t('carMode.navLabel'),
      subtitle: t('carMode.commandSubtitle'),
      icon: Car,
      action: () => setCarModeOpen(true),
    });

    // 2. Navigation
    list.push({
      id: 'nav-discover',
      category: catNavigation,
      title: t('commandPalette.goDiscover'),
      icon: Compass,
      action: () => setActivePage('discover'),
    });

    list.push({
      id: 'nav-radar',
      category: catNavigation,
      title: t('commandPalette.goRadar'),
      icon: Activity,
      action: () => setActivePage('sonic-radar'),
    });

    list.push({
      id: 'nav-library',
      category: catNavigation,
      title: t('commandPalette.goLibrary'),
      icon: ListMusic,
      action: () => setActivePage('library'),
    });

    list.push({
      id: 'nav-local',
      category: catNavigation,
      title: t('commandPalette.goLocal'),
      icon: HardDriveDownload,
      action: () => setActivePage('local-drop'),
    });

    // 3. DSP Presets
    const dspList: {
      id: DSPPreset;
      label: string;
      rate: number;
      pitch: boolean;
      reverb: number;
      is8d: boolean;
      eq: number[];
    }[] = [
      {
        id: 'original',
        label: t('commandPalette.dspOriginal'),
        rate: 1.0,
        pitch: true,
        reverb: 0,
        is8d: false,
        eq: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      },
      {
        id: 'slowed-reverb',
        label: t('commandPalette.dspSlowed'),
        rate: 0.84,
        pitch: false,
        reverb: 0.38,
        is8d: false,
        eq: [2, 2, 1, 0, -1, -1, -2, -3, -4, -4],
      },
      {
        id: 'sped-up',
        label: t('commandPalette.dspNightcore'),
        rate: 1.22,
        pitch: false,
        reverb: 0,
        is8d: false,
        eq: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      },
      {
        id: 'bass-boosted',
        label: t('commandPalette.dspBassBoost'),
        rate: 1.0,
        pitch: true,
        reverb: 0.05,
        is8d: false,
        eq: [8, 6.5, 4, 1.5, 0, 0, 0.5, 1.5, 2.5, 2],
      },
      {
        id: '8d-spatial',
        label: t('commandPalette.dsp8d'),
        rate: 1.0,
        pitch: true,
        reverb: 0.2,
        is8d: true,
        eq: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      },
    ];

    dspList.forEach((d) => {
      list.push({
        id: `dsp-${d.id}`,
        category: catDspPresets,
        title: d.label,
        icon: Sliders,
        action: () => {
          setDSPPreset(d.id);
          setPlaybackRate(d.rate);
          setPreservesPitch(d.pitch);
          setReverbWet(d.reverb);
          setIs8D(d.is8d);
          setEQGains(d.eq);
          audioEngine.applyDSPPreset(d.id);
        },
      });
    });

    // 4. Tracks in Library
    library.forEach((track) => {
      list.push({
        id: `track-${track.id}`,
        category: catTracks,
        title: track.title,
        subtitle: `${track.artist} • ${track.genre}${typeof track.bpm === 'number' && track.bpm > 0 ? ` • ${Math.round(track.bpm)} BPM` : ''}`,
        icon: Disc3,
        action: () => {
          playTrack(track);
        },
      });
    });

    // 5. Online Streams (Audius / YouTube)
    onlineTracks.forEach((track) => {
      list.push({
        id: `stream-${track.id}`,
        category: catOnlineStreams,
        title: track.title,
        subtitle: `${track.artist} • ${track.source?.toUpperCase() || 'STREAM'} • ${formatDuration(track.duration)}`,
        icon: Radio,
        action: () => {
          playTrack(track);
        },
      });
    });

    return list;
  }, [
    t,
    isPlaying,
    togglePlay,
    currentTrack,
    playNext,
    playPrevious,
    isTheaterMode,
    setTheaterMode,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    setActivePage,
    setDSPPreset,
    setPlaybackRate,
    setPreservesPitch,
    setReverbWet,
    setIs8D,
    setEQGains,
    toggleLike,
    toggleRightPanel,
    setThemeStudioOpen,
    setPulseModalOpen,
    setShortcutsModalOpen,
    setAdminModalOpen,
    setJamModalOpen,
    setSupportModalOpen,
    setFeedbackModalOpen,
    setScrobbleModalOpen,
    setCarModeOpen,
    supporterTier,
    applyThemePreset,
    library,
    playTrack,
    onlineTracks,
  ]);

  // Filter commands by query
  const filteredCommands = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return commands;
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    return commands.filter((c) => {
      if (c.id.startsWith('stream-')) return true;
      const haystack = `${c.title} ${c.subtitle || ''} ${c.category}`.toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [commands, query]);

  const effectiveSelectedIndex =
    filteredCommands.length === 0
      ? 0
      : Math.min(selectedIndex, filteredCommands.length - 1);

  // Keep keyboard-selected item visible inside the scrollable list
  useEffect(() => {
    if (!commandPaletteOpen || !shouldScrollSelectionRef.current) return;
    shouldScrollSelectionRef.current = false;
    selectedItemRef.current?.scrollIntoView({ block: 'nearest' });
  }, [effectiveSelectedIndex, commandPaletteOpen]);

  // Keyboard navigation inside list
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      shouldScrollSelectionRef.current = true;
      setSelectedIndex((prev) => {
        const clamped = filteredCommands.length === 0 ? 0 : Math.min(prev, filteredCommands.length - 1);
        return (clamped + 1) % Math.max(1, filteredCommands.length);
      });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      shouldScrollSelectionRef.current = true;
      setSelectedIndex((prev) => {
        const clamped = filteredCommands.length === 0 ? 0 : Math.min(prev, filteredCommands.length - 1);
        return clamped === 0 ? Math.max(0, filteredCommands.length - 1) : clamped - 1;
      });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filteredCommands[effectiveSelectedIndex]) {
        filteredCommands[effectiveSelectedIndex].action();
        closePalette();
      }
    }
  };

  return (
    <AnimatePresence>
      {commandPaletteOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={closePalette}
          style={{
            backdropFilter: 'blur(min(var(--glass-blur, 8px), 8px))',
            WebkitBackdropFilter: 'blur(min(var(--glass-blur, 8px), 8px))',
          }}
          className="fixed inset-0 z-50 bg-black/75 flex items-start justify-center pt-24 px-4 select-none"
        >
          <motion.div
            initial={{ scale: 0.96, opacity: 0, y: -10 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.96, opacity: 0, y: -10 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl rounded-2xl glass-panel border-white/[0.16] shadow-2xl overflow-hidden flex flex-col"
          >
            {/* Search Header */}
            <div className="flex items-center gap-3 px-4 py-3.5 border-b border-white/[0.08]">
              {isSearchingOnline ? (
                <Loader2 className="w-5 h-5 text-white animate-spin" />
              ) : (
                <Search className="w-5 h-5 text-white/70" />
              )}
              <input
                ref={inputRef}
                type="text"
                enterKeyHint="search"
                placeholder={t('commandPalette.searchPlaceholder')}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelectedIndex(0);
                }}
                onKeyDown={handleKeyDown}
                className="flex-1 bg-transparent text-sm text-white placeholder-white/65 focus:outline-none font-mono"
              />
              <kbd className="px-2 py-0.5 rounded text-xs font-mono bg-white/[0.08] text-white/70 border border-white/[0.1]">
                ESC
              </kbd>
            </div>

            {/* Results List */}
            <div className="max-h-[380px] overflow-y-auto p-2 space-y-1">
              {filteredCommands.length === 0 ? (
                <div className="py-12 text-center text-xs text-white/65 font-mono">
                  {t('commandPalette.noResults')}
                </div>
              ) : (
                filteredCommands.map((item, index) => {
                  const Icon = item.icon;
                  const isSelected = effectiveSelectedIndex === index;

                  return (
                    <div
                      key={item.id}
                      ref={isSelected ? selectedItemRef : null}
                      onClick={() => {
                        item.action();
                        closePalette();
                      }}
                      onMouseEnter={() => {
                        shouldScrollSelectionRef.current = false;
                        setSelectedIndex(index);
                      }}
                      className={`flex items-center justify-between px-3 py-2.5 rounded-[var(--radius-md)] cursor-pointer transition-all ${
                        isSelected
                          ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                          : 'text-white/80 hover:bg-white/[0.05]'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-7 h-7 rounded-[var(--radius-sm)] flex items-center justify-center shrink-0 ${
                            isSelected ? 'bg-black/20 text-[var(--accent-foreground)]' : 'bg-white/[0.06] text-white'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                        </div>

                        <div className="min-w-0">
                          <div className="text-xs font-semibold truncate">
                            {item.title}
                          </div>
                          {item.subtitle && (
                            <div
                              className={`text-xs font-mono truncate ${
                                isSelected ? 'opacity-75' : 'text-white/65'
                              }`}
                            >
                              {item.subtitle}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`text-xs font-mono uppercase px-1.5 py-0.5 rounded-[var(--radius-sm)] ${
                            isSelected
                              ? 'bg-black/15 text-[var(--accent-foreground)]'
                              : 'bg-white/[0.05] text-white/65'
                          }`}
                        >
                          {item.category}
                        </span>
                        {item.shortcut && (
                          <kbd
                            className={`px-1.5 py-0.5 rounded-[var(--radius-sm)] text-xs font-mono ${
                              isSelected
                                ? 'bg-black/20 text-[var(--accent-foreground)]'
                                : 'bg-white/[0.08] text-white/60'
                            }`}
                          >
                            {item.shortcut}
                          </kbd>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer Guide */}
            <div className="px-4 py-2 border-t border-white/[0.06] bg-black/40 flex items-center justify-between text-xs font-mono text-white/65">
              <span>{t('commandPalette.navGuide')}</span>
              <span>{t('commandPalette.selectGuide')}</span>
              <span>{t('commandPalette.closeGuide')}</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default CommandPalette;
