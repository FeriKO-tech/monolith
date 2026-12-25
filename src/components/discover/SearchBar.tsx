'use client';

import React from 'react';
import {
  ArrowRight,
  Clock,
  Flame,
  HardDrive,
  ListMusic,
  Mic,
  Music,
  Quote,
  Radio,
  Search,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import type { ProviderTab, SearchResultFilter } from './discoverHelpers';

interface SearchBarProps {
  searchBoxRef: React.RefObject<HTMLDivElement | null>;
  inputRef: React.RefObject<HTMLInputElement | null>;
  searchQuery: string;
  activeTab: ProviderTab;
  resultFilter: SearchResultFilter;
  lyricSearchMode: boolean;
  isTyping: boolean;
  showDropdown: boolean;
  dropdownItems: string[];
  recentSearches: string[];
  activeDropdownIdx: number;
  showEntityFilters: boolean;
  statusLineContent: React.ReactNode;
  onSelectTab: (tab: ProviderTab) => void;
  onSelectFilter: (filter: SearchResultFilter) => void;
  onInputFocus: () => void;
  onInputChange: (value: string) => void;
  onCompositionStart: () => void;
  onCompositionEnd: (value: string) => void;
  onInputKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onSubmitSearch: (query: string) => void;
  onClearSearch: () => void;
  onOpenVoiceModal: () => void;
  onToggleLyricSearchMode: () => void;
  onHoverDropdownIdx: (idx: number) => void;
  onClearRecentSearches: () => void;
  onRemoveRecentSearch: (item: string) => void;
}

export const SearchBar: React.FC<SearchBarProps> = ({
  searchBoxRef,
  inputRef,
  searchQuery,
  activeTab,
  resultFilter,
  lyricSearchMode,
  isTyping,
  showDropdown,
  dropdownItems,
  recentSearches,
  activeDropdownIdx,
  showEntityFilters,
  statusLineContent,
  onSelectTab,
  onSelectFilter,
  onInputFocus,
  onInputChange,
  onCompositionStart,
  onCompositionEnd,
  onInputKeyDown,
  onSubmitSearch,
  onClearSearch,
  onOpenVoiceModal,
  onToggleLyricSearchMode,
  onHoverDropdownIdx,
  onClearRecentSearches,
  onRemoveRecentSearch,
}) => {
  const { t } = useTranslation();

  const tabs: {
    id: ProviderTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'foryou', label: t('discover.tabForYou'), icon: Sparkles },
    { id: 'trending', label: t('discover.tabTrending'), icon: Flame },
    { id: 'all', label: t('discover.tabSearchAll'), icon: Radio },
    { id: 'vault', label: t('discover.tabVault'), icon: HardDrive },
  ];

  const filterChips: {
    id: SearchResultFilter;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'all', label: t('discover.filterAll'), icon: Sparkles },
    { id: 'tracks', label: t('discover.filterTracks'), icon: Music },
    { id: 'artists', label: t('discover.filterArtists'), icon: Users },
    { id: 'playlists', label: t('discover.filterPlaylists'), icon: ListMusic },
  ];

  return (
    <>
      {/* Search Input + Compact By Lyrics Toggle on same horizontal row */}
      <div className="flex flex-row items-center gap-2 sm:gap-2.5 w-full">
        <div ref={searchBoxRef} className="relative flex-1 min-w-0 sm:min-w-[260px]">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const liveValue = inputRef.current?.value ?? searchQuery;
              if (showDropdown && activeDropdownIdx >= 0 && dropdownItems[activeDropdownIdx]) {
                onSubmitSearch(dropdownItems[activeDropdownIdx]);
              } else if (liveValue.trim()) {
                onSubmitSearch(liveValue);
              }
            }}
            className="relative"
          >
            <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-white/65 z-10" />
            <input
              ref={inputRef}
              type="search"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={searchQuery}
              onFocus={onInputFocus}
              onCompositionStart={onCompositionStart}
              onCompositionEnd={(e) => onCompositionEnd(e.currentTarget.value)}
              onChange={(e) => onInputChange(e.target.value)}
              onKeyDown={onInputKeyDown}
              placeholder={
                lyricSearchMode
                  ? t('discover.lyricSearchPlaceholder')
                  : t('discover.searchPlaceholder')
              }
              className={`w-full min-h-[44px] sm:min-h-0 pl-10 ${
                searchQuery ? 'pr-[138px] sm:pr-[104px]' : 'pr-12'
              } py-2.5 sm:py-2 rounded-[var(--radius-md)] bg-black/60 border border-[var(--border-subtle)] text-sm text-white placeholder-white/70 focus:outline-none focus:border-[var(--border-active)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] font-mono [&::-webkit-search-cancel-button]:hidden`}
            />
            <div className="absolute right-0.5 sm:right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
              {searchQuery && (
                <>
                  <button
                    type="button"
                    onClick={onClearSearch}
                    className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 rounded text-white/65 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    aria-label={t('discover.clearSearch')}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="submit"
                    className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 rounded bg-[var(--accent)]/90 hover:bg-[var(--accent)] text-[var(--accent-foreground)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    aria-label={t('common.find')}
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={onOpenVoiceModal}
                title={t('discover.voiceSearchTooltip')}
                aria-label={t('discover.voiceSearchBtn')}
                className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] rounded-lg text-white/75 hover:text-[var(--accent)] hover:bg-white/[0.08] active:scale-95 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <Mic className="w-4 h-4" />
              </button>
            </div>
          </form>

          {showDropdown && (
            <div className="absolute left-0 right-0 top-full mt-1.5 rounded-[var(--radius-md)] bg-[#0d0e15]/[0.98] border border-[var(--border-active)] shadow-2xl overflow-hidden z-40">
              <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border-subtle)] bg-black/30">
                <span className="text-xs font-mono uppercase tracking-wider text-white/70 flex items-center gap-1.5">
                  {isTyping ? (
                    <>
                      <Search className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>{t('discover.liveSuggestions')}</span>
                    </>
                  ) : (
                    <>
                      <Clock className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>{t('discover.recentSearches')}</span>
                    </>
                  )}
                </span>

                {!isTyping && recentSearches.length > 0 && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={onClearRecentSearches}
                    className="text-xs font-mono text-white/70 hover:text-white transition-colors rounded px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    {t('common.clear')}
                  </button>
                )}
              </div>

              <div className="max-h-72 overflow-y-auto divide-y divide-white/[0.04]">
                {dropdownItems.map((item, idx) => {
                  const isHighlighted = idx === activeDropdownIdx;
                  return (
                    <div
                      key={`${item}-${idx}`}
                      onMouseEnter={() => onHoverDropdownIdx(idx)}
                      className={`flex items-center justify-between gap-2 px-2 text-xs font-mono transition-colors ${
                        isHighlighted
                          ? 'bg-[var(--accent)]/20 text-white'
                          : 'text-white/85 hover:bg-white/[0.06] hover:text-white'
                      }`}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => onSubmitSearch(item)}
                        className="flex-1 flex items-center gap-2.5 min-w-0 px-1 py-2.5 text-left rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        {isTyping ? (
                          <Search className="w-3.5 h-3.5 text-white/65 shrink-0" />
                        ) : (
                          <Clock className="w-3.5 h-3.5 text-white/65 shrink-0" />
                        )}
                        <span className="truncate">{item}</span>
                      </button>

                      {!isTyping && (
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveRecentSearch(item);
                          }}
                          className="p-1.5 rounded text-white/65 hover:text-white transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          aria-label={t('common.delete')}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onToggleLyricSearchMode}
          title={t('discover.byLyricsTooltip')}
          aria-label={t('discover.byLyricsBtn')}
          className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 sm:h-auto sm:w-auto sm:px-3 sm:py-2 rounded-[var(--radius-md)] border text-xs font-mono font-semibold whitespace-nowrap shrink-0 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            lyricSearchMode
              ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] shadow-[var(--glow-shadow)]'
              : 'bg-white/[0.04] text-white/80 border-[var(--border-subtle)] hover:text-white hover:border-[var(--border-active)]'
          }`}
        >
          <Quote className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden sm:inline">{t('discover.byLyricsBtn')}</span>
        </button>
      </div>

      {/* Source Provider Tabs + Inline Desktop Status Summary */}
      <div className="flex items-center justify-between gap-3 w-full">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:pb-0 md:flex-wrap scrollbar-none min-w-0">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                className={`flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-0 px-3 py-2 md:py-1.5 rounded-[var(--radius-md)] text-xs font-mono tracking-wider uppercase transition-[background-color,color] duration-150 whitespace-nowrap shrink-0 border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  isActive
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold border-[var(--accent)] shadow-[var(--glow-shadow)]'
                    : 'bg-white/[0.03] text-white/75 border-[var(--border-subtle)] hover:bg-white/[0.08] hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="hidden lg:flex items-center gap-2 text-xs font-mono text-white/70 shrink-0 max-w-[340px] truncate">
          {statusLineContent}
        </div>
      </div>

      {/* Result Type Filter Chips when Searching Online */}
      {showEntityFilters && (
        <div className="flex items-center gap-1.5 flex-wrap pt-1">
          <span className="text-xs font-mono uppercase tracking-wider text-white/70 mr-1">
            {t('discover.filterLabel')}
          </span>
          {filterChips.map((chip) => {
            const Icon = chip.icon;
            const isActive = resultFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => onSelectFilter(chip.id)}
                className={`flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-0 px-2.5 py-2 md:py-1 rounded-[var(--radius-pill)] text-xs font-mono uppercase tracking-wider transition-[background-color,color] duration-150 border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  isActive
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold border-[var(--accent)] shadow-[var(--glow-shadow)]'
                    : 'bg-white/[0.03] text-white/75 border-[var(--border-subtle)] hover:bg-white/[0.08] hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{chip.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
};
