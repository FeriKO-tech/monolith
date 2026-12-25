'use client';

import React from 'react';
import dynamic from 'next/dynamic';
import { Loader2 } from 'lucide-react';
import { TrackTable } from './TrackTable';
import { useTranslation } from '@/lib/i18n';
import {
  resolveDiscoverTableTitle,
  type ProviderTab,
  type SearchResultFilter,
} from './discoverHelpers';
import { useDiscoverSearch } from './hooks/useDiscoverSearch';
import { AutoMixesStrip, MyWaveDesktopBar } from './MyWavePanel';
import { SearchBar } from './SearchBar';
import { LyricResults } from './LyricResults';
import { SearchShelves } from './SearchShelves';
import { HomeShelves } from './HomeShelves';

const VoiceSearchModal = dynamic(
  () => import('./VoiceSearchModal').then((m) => m.VoiceSearchModal),
  { ssr: false }
);

export type { ProviderTab, SearchResultFilter };

export const DiscoverSearch: React.FC = () => {
  const { t, formatTracksCount } = useTranslation();
  const d = useDiscoverSearch();

  const activeTabLabel =
    d.activeTab === 'foryou'
      ? t('discover.tabForYou')
      : d.activeTab === 'trending'
      ? t('discover.tabTrending')
      : d.activeTab === 'all'
      ? t('discover.tabSearchAll')
      : t('discover.tabVault');

  const tableTitle = resolveDiscoverTableTitle({
    activeTab: d.activeTab,
    activeTabLabel,
    debouncedQuery: d.debouncedQuery,
    activeMixMode: d.activeMixMode,
    t,
  });

  const statusLineContent = d.lyric.lyricSearchMode ? (
    d.lyric.isLyricLoading ? (
      <span className="flex items-center gap-1.5 text-white/85">
        <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0" />
        <span className="truncate">{t('discover.byLyricsSearching')}</span>
      </span>
    ) : (
      <span className="truncate">
        <strong className="text-white/90">{t('discover.byLyricsHeading')}</strong>
        {d.lyric.lyricResults.length > 0
          ? ` // ${formatTracksCount(d.lyric.lyricResults.length)}`
          : ''}
      </span>
    )
  ) : d.isLoading ? (
    <span className="flex items-center gap-1.5 text-white/85">
      <Loader2 className="w-3.5 h-3.5 animate-spin text-white shrink-0" />
      <span>{t('discover.computingStreams')}</span>
    </span>
  ) : d.activeTab === 'vault' ? (
    <span>
      {t('discover.vaultStoragePrefix')}:{' '}
      <strong className="text-white/90">{t('discover.localArchive')}</strong> {'// '}
      {formatTracksCount(d.displayedTracks.length)}
    </span>
  ) : d.activeTab === 'foryou' && !d.debouncedQuery ? (
    <span className="flex items-center gap-1.5 truncate">
      <strong className="text-white/90">{t('discover.tabForYou')}</strong> {'// '}
      {formatTracksCount(d.displayedTracks.length)}
      {d.isForYouRefreshing && (
        <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0 ml-1" />
      )}
    </span>
  ) : d.displayedTracks.length > 0 ||
    d.searchArtists.length > 0 ||
    d.searchPlaylists.length > 0 ? (
    <span>
      {t('discover.streamNodePrefix')}:{' '}
      <strong className="text-white/90">{activeTabLabel}</strong> {'// '}
      {formatTracksCount(d.displayedTracks.length)}
      {d.searchArtists.length > 0
        ? ` • ${d.searchArtists.length} ${t('common.artists').toLowerCase()}`
        : ''}
      {d.searchPlaylists.length > 0
        ? ` • ${d.searchPlaylists.length} ${t('common.playlists').toLowerCase()}`
        : ''}
    </span>
  ) : (
    <span className="text-white/70">
      {t('discover.streamNodePrefix')}:{' '}
      <strong className="text-white/90">{activeTabLabel}</strong> {'// '}
      {d.hasSearched && d.debouncedQuery
        ? t('discover.noResultsFor', { query: d.debouncedQuery })
        : d.activeTab === 'all' && d.streamNodeStatus === 'offline'
        ? t('discover.nodeOfflineHint')
        : t('discover.calibratingWave')}
    </span>
  );

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Unified Compact Top Block (Desktop Greeting + Single My Wave CTA + Search + Tabs) */}
      <div
        data-discover-top-block="true"
        className="p-3 sm:p-3.5 md:p-4 rounded-[var(--radius-lg)] bg-[var(--bg-surface)]/92 border border-[var(--border-subtle)] hover:border-[var(--border-active)] shadow-xl space-y-2.5 relative z-20"
      >
        <MyWaveDesktopBar
          greetingKey={d.greetingKey}
          isOnline={d.isOnline}
          activeTab={d.activeTab}
          searchQuery={d.searchQuery}
          lyricSearchMode={d.lyric.lyricSearchMode}
          forYouStatusLabel={d.forYouStatusLabel}
          activeMixMode={d.activeMixMode}
          isLaunchingWave={d.isLaunchingWave}
          isLoading={d.isLoading}
          isForYouRefreshing={d.isForYouRefreshing}
          isMixLoading={d.isMixLoading}
          forYouStale={d.forYouStale}
          onSelectMixMode={(mode) => void d.handleSelectMixMode(mode)}
          onPlayMyWaveOrMix={d.handlePlayMyWaveOrMix}
          onOpenTasteMigration={() => d.setTasteMigrationOpen(true)}
          onRefresh={() => {
            if (d.activeMixMode !== 'wave') {
              void d.handleSelectMixMode(d.activeMixMode);
            } else {
              d.handleRefreshWave();
            }
          }}
        />

        <SearchBar
          searchBoxRef={d.searchBoxRef}
          inputRef={d.inputRef}
          searchQuery={d.searchQuery}
          activeTab={d.activeTab}
          resultFilter={d.resultFilter}
          lyricSearchMode={d.lyric.lyricSearchMode}
          isTyping={d.isTyping}
          showDropdown={d.showDropdown}
          dropdownItems={d.dropdownItems}
          recentSearches={d.recentSearches}
          activeDropdownIdx={d.activeDropdownIdx}
          showEntityFilters={d.showEntityFilters}
          statusLineContent={statusLineContent}
          onSelectTab={d.setActiveTab}
          onSelectFilter={d.setResultFilter}
          onInputFocus={() => d.setIsDropdownOpen(true)}
          onInputChange={d.handleInputChange}
          onCompositionStart={d.handleCompositionStart}
          onCompositionEnd={d.handleCompositionEnd}
          onInputKeyDown={d.handleInputKeyDown}
          onSubmitSearch={(q) => d.executeImmediateSearch(q)}
          onClearSearch={d.handleClearSearch}
          onOpenVoiceModal={() => {
            d.setIsDropdownOpen(false);
            d.setIsVoiceModalOpen(true);
          }}
          onToggleLyricSearchMode={d.handleToggleLyricSearchMode}
          onHoverDropdownIdx={d.setActiveDropdownIdx}
          onClearRecentSearches={d.handleClearRecentSearches}
          onRemoveRecentSearch={d.handleRemoveRecentSearch}
        />

        <AutoMixesStrip
          visible={!d.lyric.lyricSearchMode && d.activeTab === 'foryou' && !d.searchQuery}
          activeMixMode={d.activeMixMode}
          onSelectMixMode={(mode) => void d.handleSelectMixMode(mode)}
        />

        {/* Compact Status Line (< lg only, since lg+ shows status inline beside tabs) */}
        <div className="flex lg:hidden items-center justify-between text-xs font-mono text-white/70 px-1 pt-1 border-t border-white/[0.04]">
          <div className="flex items-center gap-2 min-w-0 truncate">{statusLineContent}</div>
          <span className="hidden sm:inline-block shrink-0">{t('discover.recommendActive')}</span>
        </div>
      </div>

      {d.lyric.lyricSearchMode ? (
        <LyricResults
          debouncedQuery={d.debouncedQuery}
          isLyricLoading={d.lyric.isLyricLoading}
          lyricResults={d.lyric.lyricResults}
          resolvingLyricId={d.lyric.resolvingLyricId}
          lyricStatusNotice={d.lyric.lyricStatusNotice}
          onPlayMatch={(match) => void d.lyric.handlePlayLyricMatch(match)}
        />
      ) : (
        <SearchShelves
          activeTab={d.activeTab}
          debouncedQuery={d.debouncedQuery}
          resultFilter={d.resultFilter}
          showEntityFilters={d.showEntityFilters}
          showArtistsSection={d.showArtistsSection}
          showPlaylistsSection={d.showPlaylistsSection}
          isOnlineLoading={d.isOnlineLoading}
          audiusFallbackActive={d.audiusFallbackActive}
          loadError={d.loadError}
          displayedTrackCount={d.displayedTracks.length}
          isRetryingNode={d.isRetryingNode}
          searchArtists={d.searchArtists}
          searchPlaylists={d.searchPlaylists}
          loadingPlaylistId={d.loadingPlaylistId}
          savedPlaylistIds={d.savedPlaylistIds}
          onOpenArtist={(artist) =>
            d.openArtistPage({
              id: artist.id.startsWith('artist-ref-') ? undefined : artist.id,
              name: artist.name,
              source: artist.source === 'soundcloud' ? 'soundcloud' : 'auto',
              artistUrl: artist.artistUrl,
            })
          }
          onOpenAlbumPage={d.openAlbumPage}
          onPlaylistAction={(pl, saveOnly) => void d.handlePlaylistAction(pl, saveOnly)}
          onRetryNodeSearch={() => void d.handleRetryNodeSearch()}
          onOpenNodeSettings={() => d.setNodeModalOpen(true)}
        />
      )}

      {d.showForYouShelves && (
        <HomeShelves
          currentTrackId={d.currentTrackId}
          isPlaying={d.isPlaying}
          firstForYouShelfKind={d.firstForYouShelfKind}
          listenAgainShelf={d.listenAgainShelf}
          forgottenShelf={d.forgottenShelf}
          quickPicksTracks={d.quickPicksTracks}
          becauseShelves={d.becauseShelves}
          onPlayAutoMix={(kind) => void d.playAutoMix(kind)}
          onPlayShelfTrack={d.handlePlayShelfTrack}
          onOpenShelfTrackArtist={d.handleOpenShelfTrackArtist}
          onOpenShelfArtist={d.handleOpenShelfArtist}
          onAddShelfTrackToQueue={d.handleAddShelfTrackToQueue}
        />
      )}

      {d.showTracksSection &&
        !(d.loadError && d.displayedTracks.length === 0 && d.activeTab !== 'vault') && (
          <div data-first-music-shelf={d.firstForYouShelfKind === 'table' ? 'true' : undefined}>
            <TrackTable
              tracks={d.displayedTracks}
              title={tableTitle}
              priorityRowCount={d.firstForYouShelfKind === 'table' ? 6 : 0}
            />
          </div>
        )}

      {d.isVoiceModalOpen && (
        <VoiceSearchModal
          isOpen={d.isVoiceModalOpen}
          onClose={() => d.setIsVoiceModalOpen(false)}
          onSubmitQuery={d.handleVoiceSubmit}
        />
      )}
    </div>
  );
};

export default DiscoverSearch;
