'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { ChevronLeft, ChevronRight, Play, Disc3, Sparkles, Clock } from 'lucide-react';
import { CoverArt } from '@/components/ui/CoverArt';
import { MiniEqualizer } from '@/components/ui/MiniEqualizer';
import { useTranslation } from '@/lib/i18n';
import type { AutoMixShelfCard, ShelfArtistItem, ShelfTrackItem } from '@/lib/tasteEngine';
import { optimizeCoverUrl } from '@/lib/coverUrl';
import {
  armPointerDownPrefetch,
  cancelPendingHoverPrefetch,
  cancelPendingTouchPrefetch,
  movePointerDownPrefetch,
  prefetchTrackDebounced,
  releasePointerDownPrefetch,
} from '@/lib/streamNode';

export interface HomeShelfCarouselProps {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  isFirstShelf?: boolean;
  children: React.ReactNode;
}

export const HomeShelfCarousel: React.FC<HomeShelfCarouselProps> = ({
  title,
  subtitle,
  icon,
  action,
  isFirstShelf = false,
  children,
}) => {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const scheduleSyncScrollButtons = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      const el = scrollRef.current;
      if (!el) return;
      const nextLeft = el.scrollLeft > 8;
      const nextRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 8;
      setCanLeft((prev) => (prev === nextLeft ? prev : nextLeft));
      setCanRight((prev) => (prev === nextRight ? prev : nextRight));
    });
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    scheduleSyncScrollButtons();
    const onScroll = () => scheduleSyncScrollButtons();
    el.addEventListener('scroll', onScroll, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => scheduleSyncScrollButtons());
      ro.observe(el);
    } else {
      window.addEventListener('resize', scheduleSyncScrollButtons, { passive: true });
    }

    return () => {
      el.removeEventListener('scroll', onScroll);
      if (ro) {
        ro.disconnect();
      } else {
        window.removeEventListener('resize', scheduleSyncScrollButtons);
      }
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [scheduleSyncScrollButtons]);

  const scrollByAmount = (dir: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    const delta = Math.max(260, Math.round(el.clientWidth * 0.72)) * dir;
    el.scrollBy({ left: delta, behavior: 'smooth' });
  };

  return (
    <section
      data-first-music-shelf={isFirstShelf ? 'true' : undefined}
      className={`space-y-2.5 ${isFirstShelf ? '' : 'below-fold-shelf'}`.trim()}
    >
      <div className="flex items-end justify-between gap-3 px-0.5">
        <div className="min-w-0">
          {subtitle && (
            <div className="text-xs font-mono uppercase tracking-[0.14em] text-[var(--accent)] flex items-center gap-1.5 mb-0.5">
              {icon}
              <span className="truncate">{subtitle}</span>
            </div>
          )}
          <h2 className="font-display text-base sm:text-lg font-extrabold tracking-tight text-white truncate">
            {title}
          </h2>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {action}
          <div className="hidden sm:flex items-center gap-1">
            <button
              type="button"
              onClick={() => scrollByAmount(-1)}
              disabled={!canLeft}
              aria-label={t('discover.shelfScrollLeft')}
              className="w-8 h-8 rounded-full bg-white/[0.05] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white/85 hover:text-white flex items-center justify-center transition-[background-color,color,opacity] disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => scrollByAmount(1)}
              disabled={!canRight}
              aria-label={t('discover.shelfScrollRight')}
              className="w-8 h-8 rounded-full bg-white/[0.05] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white/85 hover:text-white flex items-center justify-center transition-[background-color,color,opacity] disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="flex items-stretch gap-3 overflow-x-auto pb-1.5 scrollbar-none scroll-smooth snap-x snap-mandatory"
      >
        {children}
      </div>
    </section>
  );
};

export interface AutoMixCardProps {
  mix: AutoMixShelfCard;
  title: string;
  description: string;
  tracksCountLabel: string;
  priority?: boolean;
  onPlay: () => void;
}

export const AutoMixCard: React.FC<AutoMixCardProps> = React.memo(
  ({ mix, title, description, tracksCountLabel, priority = false, onPlay }) => {
    const covers = mix.collageCovers.slice(0, 4);
    const isArchive = mix.kind === 'archive';

    return (
      <button
        type="button"
        onClick={onPlay}
        className="group snap-start shrink-0 w-[162px] sm:w-[178px] p-2.5 rounded-[var(--radius-lg)] bg-gradient-to-b from-[var(--accent)]/[0.14] via-[var(--bg-surface)] to-[var(--bg-surface)] border border-[var(--border-active)]/60 hover:border-[var(--accent)] shadow-lg hover:shadow-[var(--glow-shadow)] transition-shadow duration-200 text-left flex flex-col gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        <div className="relative w-full aspect-square rounded-[var(--radius-md)] overflow-hidden bg-black/60 border border-white/10">
          {covers.length >= 4 ? (
            <div className="grid grid-cols-2 grid-rows-2 w-full h-full gap-[1px] bg-black/70">
              {covers.map((url, idx) => (
                <Image
                  key={`${url}-${idx}`}
                  src={optimizeCoverUrl(url, 90) || url}
                  alt=""
                  width={90}
                  height={90}
                  unoptimized
                  loading={priority ? 'eager' : 'lazy'}
                  fetchPriority={priority && idx === 0 ? 'high' : undefined}
                  decoding="async"
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                />
              ))}
            </div>
          ) : covers.length > 0 ? (
            <Image
              src={optimizeCoverUrl(covers[0], 178) || covers[0]}
              alt={title}
              width={178}
              height={178}
              unoptimized
              loading={priority ? 'eager' : 'lazy'}
              fetchPriority={priority ? 'high' : undefined}
              decoding="async"
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-[var(--accent)]/25 to-black">
              <Disc3 className="w-10 h-10 text-[var(--accent)]/80" />
            </div>
          )}

          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/15 to-transparent" />

          <span className="absolute top-2 left-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-black/80 border border-white/15 text-xs font-mono uppercase tracking-wider text-white/95">
            {isArchive ? (
              <Clock className="w-3 h-3 text-[var(--accent)]" />
            ) : (
              <Sparkles className="w-3 h-3 text-[var(--accent)]" />
            )}
            <span>MIX</span>
          </span>

          <div className="absolute bottom-2 right-2 w-9 h-9 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] group-hover:scale-110 transition-transform">
            <Play className="w-4 h-4 fill-current ml-0.5" />
          </div>
        </div>

        <div className="min-w-0 space-y-0.5 px-0.5">
          <div className="text-sm font-display font-bold text-white truncate group-hover:text-[var(--accent)] transition-colors">
            {title}
          </div>
          <div className="text-xs font-mono text-white/70 line-clamp-2 leading-snug">
            {description}
          </div>
          <div className="text-xs font-mono uppercase tracking-wider text-[var(--accent)] pt-0.5">
            {tracksCountLabel}
          </div>
        </div>
      </button>
    );
  }
);

AutoMixCard.displayName = 'AutoMixCard';

export interface ShelfTrackCardProps {
  track: ShelfTrackItem;
  isCurrent: boolean;
  isPlaying: boolean;
  priority?: boolean;
  onPlay: (track: ShelfTrackItem) => void;
  onOpenArtist?: (track: ShelfTrackItem) => void;
}

export const ShelfTrackCard: React.FC<ShelfTrackCardProps> = React.memo(
  ({ track, isCurrent, isPlaying, priority = false, onPlay, onOpenArtist }) => {
    const isSc = track.source === 'soundcloud' || track.id.startsWith('sc-');

    return (
      <div
        onMouseEnter={() => {
          if (!isCurrent && track.source !== 'local') {
            prefetchTrackDebounced(track, 90);
          }
        }}
        onMouseLeave={() => {
          cancelPendingHoverPrefetch();
        }}
        onPointerDown={(e) => {
          if (!isCurrent && track.source !== 'local') {
            armPointerDownPrefetch(track, e);
          }
        }}
        onPointerMove={(e) => {
          movePointerDownPrefetch(e);
        }}
        onPointerUp={(e) => {
          releasePointerDownPrefetch(e);
        }}
        onPointerCancel={() => {
          cancelPendingTouchPrefetch();
        }}
        className={`group relative isolate snap-start shrink-0 w-[148px] sm:w-[164px] p-2.5 rounded-[var(--radius-lg)] border transition-[background-color,box-shadow] duration-200 cursor-pointer flex flex-col gap-2 ${
          isCurrent
            ? 'bg-[var(--accent)]/15 border-[var(--accent)] shadow-[var(--glow-shadow)]'
            : 'bg-[var(--bg-surface)]/90 border-[var(--border-subtle)] hover:border-[var(--border-active)] hover:bg-white/[0.05]'
        }`}
      >
        <div className="relative z-[1] pointer-events-none w-full aspect-square rounded-[var(--radius-md)] overflow-hidden bg-black/50">
          <CoverArt
            seed={track.coverSeed || track.title.length * 19}
            coverUrl={track.coverUrl}
            coverFallbacks={track.coverFallbacks}
            size={164}
            priority={priority}
            className="w-full h-full group-hover:scale-105 transition-transform duration-300"
            alt={track.title}
          />

          {isSc && (
            <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-[var(--radius-sm)] text-xs font-mono uppercase bg-black/80 border border-white/15 text-white/90">
              SC
            </span>
          )}

          {isCurrent ? (
            <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
              <MiniEqualizer isPlaying={isPlaying} />
            </div>
          ) : (
            <div className="absolute inset-0 bg-black/0 group-hover:bg-black/35 transition-[background-color] flex items-end justify-end p-2">
              <span className="w-8 h-8 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 transition-[opacity,transform] shadow-[var(--glow-shadow)]">
                <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
              </span>
            </div>
          )}
        </div>

        <div className="min-w-0 px-0.5">
          <button
            type="button"
            onClick={() => onPlay(track)}
            aria-label={`${track.title} - ${track.artist}`}
            className="inline-flex items-center min-w-[24px] min-h-[24px] -my-1 py-1 w-full text-left focus-visible:outline-none before:content-[''] before:absolute before:inset-0 before:z-0 before:rounded-[var(--radius-lg)] focus-visible:before:ring-2 focus-visible:before:ring-[var(--accent)]"
          >
            <span className="relative z-[1] text-sm font-display font-semibold text-white truncate group-hover:text-[var(--accent)] transition-colors">
              {track.title}
            </span>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenArtist?.(track);
            }}
            className="relative z-10 inline-flex items-center min-w-[24px] min-h-[24px] -my-1 py-1 max-w-full text-left text-xs font-mono text-white/75 hover:text-white mt-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded-sm"
          >
            <span className="truncate">{track.artist}</span>
          </button>
        </div>
      </div>
    );
  }
);

ShelfTrackCard.displayName = 'ShelfTrackCard';

export interface ShelfArtistCircleCardProps {
  artist: ShelfArtistItem;
  subtitle: string;
  onOpen: (artist: ShelfArtistItem) => void;
}

export const ShelfArtistCircleCard: React.FC<ShelfArtistCircleCardProps> = React.memo(
  ({ artist, subtitle, onOpen }) => {
    return (
      <button
        type="button"
        onClick={() => onOpen(artist)}
        className="group snap-start shrink-0 w-[132px] sm:w-[144px] p-3 rounded-[var(--radius-lg)] bg-[var(--bg-surface)]/90 border border-[var(--border-subtle)] hover:border-[var(--border-active)] hover:bg-white/[0.05] transition-[background-color] duration-200 flex flex-col items-center justify-center text-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        <div className="relative">
          <CoverArt
            seed={artist.name.length * 29}
            coverUrl={artist.avatarUrl}
            size={92}
            className="rounded-full border border-white/15 group-hover:border-[var(--accent)] group-hover:scale-105 transition-transform duration-300 shadow-lg"
            alt={artist.name}
          />
          {artist.source === 'soundcloud' && (
            <span className="absolute -bottom-1 right-0 px-1.5 py-0.5 rounded-full text-xs font-mono uppercase bg-black/85 border border-white/20 text-white/90">
              SC
            </span>
          )}
        </div>
        <div className="w-full min-w-0">
          <div className="text-sm font-display font-bold text-white truncate group-hover:text-[var(--accent)] transition-colors">
            {artist.name}
          </div>
          <div className="text-xs font-mono text-white/70 truncate mt-0.5">
            {subtitle}
          </div>
        </div>
      </button>
    );
  }
);

ShelfArtistCircleCard.displayName = 'ShelfArtistCircleCard';
