'use client';

import React from 'react';
import { History, Play, Plus, Repeat, Sparkles, Zap } from 'lucide-react';
import type {
  AutoMixShelfCard,
  ShelfArtistItem,
  ShelfTrackItem,
} from '@/lib/tasteEngine';
import { CoverArt } from '@/components/ui/CoverArt';
import { MiniEqualizer } from '@/components/ui/MiniEqualizer';
import {
  AutoMixCard,
  HomeShelfCarousel,
  ShelfArtistCircleCard,
  ShelfTrackCard,
} from './HomeShelfCarousel';
import { useTranslation } from '@/lib/i18n';
import type { FirstForYouShelfKind } from './discoverHelpers';

interface ListenAgainShelfData {
  mix: AutoMixShelfCard;
  tracks: ShelfTrackItem[];
  artists: ShelfArtistItem[];
}

interface ForgottenShelfData {
  mix: AutoMixShelfCard;
  tracks: ShelfTrackItem[];
}

interface BecauseShelfData {
  anchorName: string;
  tracks: ShelfTrackItem[];
}

interface HomeShelvesProps {
  currentTrackId: string | null;
  isPlaying: boolean;
  firstForYouShelfKind: FirstForYouShelfKind;
  listenAgainShelf: ListenAgainShelfData | null;
  forgottenShelf: ForgottenShelfData | null;
  quickPicksTracks: ShelfTrackItem[];
  becauseShelves: BecauseShelfData[];
  onPlayAutoMix: (kind: 'replay' | 'archive') => void;
  onPlayShelfTrack: (track: ShelfTrackItem) => void;
  onOpenShelfTrackArtist: (track: ShelfTrackItem) => void;
  onOpenShelfArtist: (artist: ShelfArtistItem) => void;
  onAddShelfTrackToQueue: (track: ShelfTrackItem) => void;
}

export const HomeShelves: React.FC<HomeShelvesProps> = ({
  currentTrackId,
  isPlaying,
  firstForYouShelfKind,
  listenAgainShelf,
  forgottenShelf,
  quickPicksTracks,
  becauseShelves,
  onPlayAutoMix,
  onPlayShelfTrack,
  onOpenShelfTrackArtist,
  onOpenShelfArtist,
  onAddShelfTrackToQueue,
}) => {
  const { t, formatTracksCount } = useTranslation();

  return (
    <div className="space-y-5">
      {listenAgainShelf && (
        <HomeShelfCarousel
          title={t('discover.shelfListenAgainTitle')}
          subtitle={t('discover.shelfListenAgainSub')}
          icon={<Repeat className="w-3.5 h-3.5" />}
          isFirstShelf={firstForYouShelfKind === 'listenAgain'}
        >
          <AutoMixCard
            mix={listenAgainShelf.mix}
            title={t('discover.replayMixCardTitle')}
            description={t('discover.replayMixCardDesc')}
            tracksCountLabel={formatTracksCount(listenAgainShelf.mix.tracks.length)}
            onPlay={() => onPlayAutoMix('replay')}
          />
          {listenAgainShelf.tracks.map((tr) => (
            <ShelfTrackCard
              key={`replay-${tr.id}`}
              track={tr}
              isCurrent={currentTrackId === tr.id}
              isPlaying={currentTrackId === tr.id && isPlaying}
              onPlay={onPlayShelfTrack}
              onOpenArtist={onOpenShelfTrackArtist}
            />
          ))}
          {listenAgainShelf.artists.map((art) => (
            <ShelfArtistCircleCard
              key={`replay-art-${art.name}`}
              artist={art}
              subtitle={t('discover.shelfArtistTag')}
              onOpen={onOpenShelfArtist}
            />
          ))}
        </HomeShelfCarousel>
      )}

      {quickPicksTracks.length >= 4 && (
        <section
          data-first-music-shelf={firstForYouShelfKind === 'quickPicks' ? 'true' : undefined}
          className="space-y-2.5"
        >
          <div className="flex items-end justify-between gap-3 px-0.5">
            <div className="min-w-0">
              <div className="text-xs font-mono uppercase tracking-[0.14em] text-[var(--accent)] flex items-center gap-1.5 mb-0.5">
                <Zap className="w-3.5 h-3.5" />
                <span className="truncate">{t('discover.shelfQuickPicksSub')}</span>
              </div>
              <h3 className="font-display text-base sm:text-lg font-extrabold tracking-tight text-white truncate">
                {t('discover.shelfQuickPicksTitle')}
              </h3>
            </div>
          </div>

          <div className="grid grid-flow-col auto-cols-[84%] grid-rows-4 gap-2 overflow-x-auto pb-1.5 scrollbar-none snap-x snap-mandatory sm:grid-flow-row sm:grid-rows-none sm:grid-cols-2 lg:grid-cols-3 sm:overflow-visible">
            {quickPicksTracks.map((tr) => {
              const isActive = currentTrackId === tr.id;
              const isSc = tr.source === 'soundcloud' || tr.id.startsWith('sc-');
              return (
                <div
                  key={`qp-${tr.id}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => onPlayShelfTrack(tr)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onPlayShelfTrack(tr);
                    }
                  }}
                  className={`group snap-start flex items-center gap-2.5 p-2 rounded-[var(--radius-md)] border cursor-pointer transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                    isActive
                      ? 'bg-[var(--accent)]/15 border-[var(--accent)] shadow-[var(--glow-shadow)]'
                      : 'bg-[var(--bg-surface)]/85 border-[var(--border-subtle)] hover:bg-white/[0.06] hover:border-[var(--border-active)]'
                  }`}
                >
                  <div className="relative shrink-0">
                    <CoverArt
                      seed={tr.coverSeed || tr.title.length * 17}
                      coverUrl={tr.coverUrl}
                      coverFallbacks={tr.coverFallbacks}
                      size={44}
                      className="rounded-[var(--radius-sm)]"
                      alt={tr.title}
                    />
                    {isActive ? (
                      <div className="absolute inset-0 bg-black/50 rounded-[var(--radius-sm)] flex items-center justify-center">
                        <MiniEqualizer isPlaying={isPlaying} />
                      </div>
                    ) : (
                      <div className="absolute inset-0 bg-black/0 group-hover:bg-black/45 rounded-[var(--radius-sm)] flex items-center justify-center transition-colors">
                        <Play className="w-4 h-4 text-white fill-current opacity-0 group-hover:opacity-100 transition-opacity ml-0.5" />
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-sm font-display font-semibold text-white truncate group-hover:text-[var(--accent)] transition-colors">
                        {tr.title}
                      </span>
                      {isSc && (
                        <span className="font-mono text-xs px-1.5 rounded bg-white/[0.07] border border-white/15 text-white/80 shrink-0">
                          SC
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenShelfTrackArtist(tr);
                      }}
                      className="block max-w-full text-left text-xs font-mono text-white/70 hover:text-white truncate mt-0.5 transition-colors rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      {tr.artist}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onAddShelfTrackToQueue(tr);
                    }}
                    className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:p-1.5 rounded-[var(--radius-sm)] bg-white/[0.04] hover:bg-[var(--accent)] text-white/70 hover:text-[var(--accent-foreground)] border border-[var(--border-subtle)] opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] transition-all shrink-0"
                    title={t('table.addToQueueTooltip')}
                    aria-label={t('table.addToQueueTooltip')}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {forgottenShelf && (
        <HomeShelfCarousel
          title={t('discover.shelfForgottenTitle')}
          subtitle={t('discover.shelfForgottenSub')}
          icon={<History className="w-3.5 h-3.5" />}
          isFirstShelf={firstForYouShelfKind === 'forgotten'}
        >
          <AutoMixCard
            mix={forgottenShelf.mix}
            title={t('discover.archiveMixCardTitle')}
            description={t('discover.archiveMixCardDesc')}
            tracksCountLabel={formatTracksCount(forgottenShelf.mix.tracks.length)}
            onPlay={() => onPlayAutoMix('archive')}
          />
          {forgottenShelf.tracks.map((tr) => (
            <ShelfTrackCard
              key={`archive-${tr.id}`}
              track={tr}
              isCurrent={currentTrackId === tr.id}
              isPlaying={currentTrackId === tr.id && isPlaying}
              onPlay={onPlayShelfTrack}
              onOpenArtist={onOpenShelfTrackArtist}
            />
          ))}
        </HomeShelfCarousel>
      )}

      {becauseShelves.map((shelf, shelfIdx) => (
        <HomeShelfCarousel
          key={`because-${shelf.anchorName}`}
          title={t('discover.shelfBecauseListened', { name: shelf.anchorName })}
          subtitle={t('discover.tabForYou')}
          icon={<Sparkles className="w-3.5 h-3.5" />}
          isFirstShelf={firstForYouShelfKind === 'because' && shelfIdx === 0}
        >
          {shelf.tracks.map((tr) => (
            <ShelfTrackCard
              key={`because-${shelf.anchorName}-${tr.id}`}
              track={tr}
              isCurrent={currentTrackId === tr.id}
              isPlaying={currentTrackId === tr.id && isPlaying}
              onPlay={onPlayShelfTrack}
              onOpenArtist={onOpenShelfTrackArtist}
            />
          ))}
        </HomeShelfCarousel>
      ))}
    </div>
  );
};
