'use client';

import React from 'react';
import {
  AlertTriangle,
  Check,
  FolderPlus,
  ListMusic,
  Loader2,
  Play,
  RefreshCw,
  Server,
  Users,
} from 'lucide-react';
import type { SearchArtistItem, SearchPlaylistItem } from '@/lib/streamNode';
import { CoverArt } from '@/components/ui/CoverArt';
import { useTranslation } from '@/lib/i18n';
import type { ProviderTab, SearchResultFilter } from './discoverHelpers';

interface SearchShelvesProps {
  activeTab: ProviderTab;
  debouncedQuery: string;
  resultFilter: SearchResultFilter;
  showEntityFilters: boolean;
  showArtistsSection: boolean;
  showPlaylistsSection: boolean;
  isOnlineLoading: boolean;
  audiusFallbackActive: boolean;
  loadError: boolean;
  displayedTrackCount: number;
  isRetryingNode: boolean;
  searchArtists: SearchArtistItem[];
  searchPlaylists: SearchPlaylistItem[];
  loadingPlaylistId: string | null;
  savedPlaylistIds: Record<string, boolean>;
  onOpenArtist: (artist: SearchArtistItem) => void;
  onOpenAlbumPage: (playlistId: string) => void;
  onPlaylistAction: (pl: SearchPlaylistItem, saveOnly: boolean) => void;
  onRetryNodeSearch: () => void;
  onOpenNodeSettings: () => void;
}

export const SearchShelves: React.FC<SearchShelvesProps> = ({
  activeTab,
  debouncedQuery,
  resultFilter,
  showEntityFilters,
  showArtistsSection,
  showPlaylistsSection,
  isOnlineLoading,
  audiusFallbackActive,
  loadError,
  displayedTrackCount,
  isRetryingNode,
  searchArtists,
  searchPlaylists,
  loadingPlaylistId,
  savedPlaylistIds,
  onOpenArtist,
  onOpenAlbumPage,
  onPlaylistAction,
  onRetryNodeSearch,
  onOpenNodeSettings,
}) => {
  const { t } = useTranslation();

  return (
    <>
      {showArtistsSection && (
        <section className="space-y-2.5">
          <div className="flex items-center gap-2 px-1">
            <Users className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="font-display text-xs font-bold uppercase tracking-widest text-white/80">
              {t('discover.artistsMatching', { query: debouncedQuery })}
            </h3>
          </div>

          {searchArtists.length === 0 ? (
            <div className="p-4 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs font-mono text-white/70">
              {t('discover.noArtistsMatch', { query: debouncedQuery })}
            </div>
          ) : (
            <div
              className={
                resultFilter === 'artists'
                  ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3'
                  : 'flex items-stretch gap-3 overflow-x-auto pb-1 scrollbar-none'
              }
            >
              {searchArtists.map((artist) => (
                <button
                  key={artist.id}
                  type="button"
                  onClick={() => onOpenArtist(artist)}
                  className={`group p-3 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-active)] hover:bg-white/[0.05] transition-colors duration-150 flex items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                    resultFilter === 'artists' ? '' : 'shrink-0 w-60'
                  }`}
                >
                  <CoverArt
                    seed={artist.name.length * 31}
                    coverUrl={artist.avatarUrl}
                    size={48}
                    className="rounded-full shrink-0 group-hover:scale-105 transition-transform"
                    alt={artist.name}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-sm font-display font-bold text-white truncate group-hover:text-[var(--accent)] transition-colors">
                        {artist.name}
                      </span>
                      {artist.source === 'soundcloud' && (
                        <span className="font-mono text-xs px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-white/[0.05] text-white/75 shrink-0">
                          SC
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-mono text-white/70 truncate mt-0.5">
                      {artist.subscribers || t('discover.artistPage')}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {showPlaylistsSection && (
        <section className="space-y-2.5">
          <div className="flex items-center gap-2 px-1">
            <ListMusic className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="font-display text-xs font-bold uppercase tracking-widest text-white/80">
              {t('discover.playlistsMatching', { query: debouncedQuery })}
            </h3>
          </div>

          {searchPlaylists.length === 0 ? (
            <div className="p-4 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs font-mono text-white/70">
              {t('discover.noPlaylistsMatch', { query: debouncedQuery })}
            </div>
          ) : (
            <div
              className={
                resultFilter === 'playlists'
                  ? 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3'
                  : 'flex items-stretch gap-3 overflow-x-auto pb-1 scrollbar-none'
              }
            >
              {searchPlaylists.map((pl) => {
                const isPlLoading = loadingPlaylistId === pl.id;
                const isSaved = Boolean(savedPlaylistIds[pl.id]);
                const openOrPlay = () => {
                  if (pl.source === 'soundcloud' || pl.id.startsWith('sc-pl-')) {
                    onOpenAlbumPage(pl.id);
                  } else {
                    onPlaylistAction(pl, false);
                  }
                };

                return (
                  <div
                    key={pl.id}
                    role="button"
                    tabIndex={0}
                    onClick={openOrPlay}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openOrPlay();
                      }
                    }}
                    className={`group p-3 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-active)] hover:bg-white/[0.05] transition-colors duration-150 flex items-center gap-3 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                      resultFilter === 'playlists' ? '' : 'shrink-0 w-72'
                    }`}
                  >
                    <CoverArt
                      seed={pl.title.length * 17}
                      coverUrl={pl.coverUrl}
                      size={50}
                      className="rounded-[var(--radius-sm)] shrink-0"
                      alt={pl.title}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-sm font-display font-bold text-white truncate group-hover:text-[var(--accent)] transition-colors">
                          {pl.title}
                        </span>
                        {pl.source === 'soundcloud' && (
                          <span className="font-mono text-xs px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-white/[0.05] text-white/75 shrink-0">
                            SC
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-mono text-white/70 truncate mt-0.5">
                        {[pl.author, pl.itemCount].filter(Boolean).join(' • ') ||
                          t('common.playlist')}
                      </div>
                    </div>

                    <div
                      className="flex items-center gap-1 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => onPlaylistAction(pl, true)}
                        disabled={isPlLoading}
                        className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.12] text-white/75 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        title={t('discover.importPlaylistToVault')}
                      >
                        {isSaved ? (
                          <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                        ) : (
                          <FolderPlus className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => onPlaylistAction(pl, false)}
                        disabled={isPlLoading}
                        className="w-8 h-8 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        title={t('discover.playPlaylist')}
                      >
                        {isPlLoading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {isOnlineLoading && (
        <div
          className="space-y-4 animate-pulse"
          aria-busy="true"
          aria-label={t('discover.computingStreams')}
        >
          {showEntityFilters && resultFilter !== 'tracks' && (
            <div className="flex items-stretch gap-3 overflow-hidden">
              {[0, 1, 2].map((idx) => (
                <div
                  key={`entity-skel-${idx}`}
                  className="shrink-0 w-60 p-3 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center gap-3"
                >
                  <div className="w-12 h-12 rounded-full bg-white/[0.07] shrink-0" />
                  <div className="flex-1 space-y-2 min-w-0">
                    <div className="h-3 w-3/4 rounded bg-white/[0.08]" />
                    <div className="h-2.5 w-1/2 rounded bg-white/[0.05]" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {(!showEntityFilters || resultFilter === 'all' || resultFilter === 'tracks') && (
            <div className="rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-4 space-y-3">
              <div className="h-3.5 w-44 rounded bg-white/[0.08]" />
              <div className="space-y-2 pt-1">
                {[0, 1, 2, 3, 4, 5, 6].map((row) => (
                  <div
                    key={`track-skel-${row}`}
                    className="flex items-center gap-3 py-2 px-2 rounded-[var(--radius-sm)] bg-white/[0.02]"
                  >
                    <div className="w-10 h-10 rounded-[var(--radius-sm)] bg-white/[0.07] shrink-0" />
                    <div className="flex-1 space-y-2 min-w-0">
                      <div className="h-3 w-2/5 max-w-[220px] rounded bg-white/[0.08]" />
                      <div className="h-2.5 w-1/4 max-w-[140px] rounded bg-white/[0.05]" />
                    </div>
                    <div className="h-2.5 w-10 rounded bg-white/[0.05] shrink-0" />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {!isOnlineLoading && activeTab !== 'vault' && audiusFallbackActive && (
        <div
          role="status"
          data-audius-fallback-banner="true"
          className="p-3.5 sm:px-4 rounded-[var(--radius-lg)] bg-[#131018]/95 border border-amber-400/35 shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <p className="text-xs font-mono text-amber-100/90 leading-relaxed">
              {t('discover.audiusFallbackBanner')}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRetryNodeSearch}
              disabled={isRetryingNode}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-55 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRetryingNode ? 'animate-spin' : ''}`} />
              <span>{t('discover.retryBtn')}</span>
            </button>
            <button
              type="button"
              onClick={onOpenNodeSettings}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 text-xs font-mono text-white/90 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              <Server className="w-3.5 h-3.5 text-white/75" />
              <span>{t('discover.nodeSettingsBtn')}</span>
            </button>
          </div>
        </div>
      )}

      {!isOnlineLoading &&
        activeTab !== 'vault' &&
        loadError &&
        displayedTrackCount === 0 &&
        searchArtists.length === 0 &&
        searchPlaylists.length === 0 && (
          <div
            role="alert"
            className="p-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center space-y-3"
          >
            <div className="w-10 h-10 rounded-full bg-amber-500/12 border border-amber-400/30 flex items-center justify-center mx-auto text-amber-400">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="space-y-1 max-w-md mx-auto">
              <h3 className="font-display font-bold text-sm text-white">
                {t('discover.loadErrorTitle')}
              </h3>
              <p className="text-xs font-mono text-white/70 leading-relaxed">
                {t('discover.loadErrorDesc')}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={onRetryNodeSearch}
                disabled={isRetryingNode}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRetryingNode ? 'animate-spin' : ''}`} />
                <span>{t('discover.retryBtn')}</span>
              </button>
              <button
                type="button"
                onClick={onOpenNodeSettings}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 text-xs font-mono text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <Server className="w-3.5 h-3.5 text-white/75" />
                <span>{t('discover.nodeSettingsBtn')}</span>
              </button>
            </div>
          </div>
        )}
    </>
  );
};
