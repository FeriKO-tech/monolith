'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Play,
  Pause,
  Heart,
  ListPlus,
  FolderPlus,
  Check,
  Download,
  CheckCircle2,
  CornerDownRight,
  Share2,
  User,
  ChevronRight,
} from 'lucide-react';
import type { Playlist, TrackItem } from '@/lib/store';
import { DISMISS_MOBILE_OVERLAY_EVENT } from '@/lib/platform';
import { splitCollabArtists } from '@/lib/artistUtils';
import { formatDisplayTrackTitle } from '@/lib/utils';
import type { useTranslation } from '@/lib/i18n';

export interface TrackContextMenuProps {
  track: TrackItem;
  index: number;
  x: number;
  y: number;
  isPlaying: boolean;
  isLiked: boolean;
  isOffline: boolean;
  playlists: Playlist[];
  t: ReturnType<typeof useTranslation>['t'];
  onClose: () => void;
  onPlay: (track: TrackItem, index: number) => void | Promise<void>;
  onPlayNext: (track: TrackItem) => void;
  onAddToQueue: (track: TrackItem) => void;
  onToggleLike: (trackId: string, track: TrackItem) => void;
  onRequestAddToPlaylist: (playlistId: string, track: TrackItem) => void;
  onOpenArtist: (artistName: string, track?: TrackItem) => void;
  onShareTrack: (track: TrackItem) => void;
  onToggleOffline: (track: TrackItem, wasOffline: boolean) => void;
}

export const TrackContextMenu: React.FC<TrackContextMenuProps> = ({
  track,
  index,
  x,
  y,
  isPlaying,
  isLiked,
  isOffline,
  playlists,
  t,
  onClose,
  onPlay,
  onPlayNext,
  onAddToQueue,
  onToggleLike,
  onRequestAddToPlaylist,
  onOpenArtist,
  onShareTrack,
  onToggleOffline,
}) => {
  const [ctxPlaylistOpen, setCtxPlaylistOpen] = useState(false);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (ctxMenuRef.current && ctxMenuRef.current.contains(e.target as Node)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onDismissOverlay = (e: Event) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener(DISMISS_MOBILE_OVERLAY_EVENT, onDismissOverlay);
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('scroll', onClose, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(DISMISS_MOBILE_OVERLAY_EVENT, onDismissOverlay);
    };
  }, [onClose]);

  if (typeof document === 'undefined') return null;

  const canDownload = Boolean(track.streamUrl);
  const primaryArtist = splitCollabArtists(track.artist)[0] || track.artist;
  const displayTitle = formatDisplayTrackTitle(track.title, track.artist) || track.title;

  return createPortal(
    <div
      ref={ctxMenuRef}
      role="menu"
      data-track-context-menu="true"
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: `${x}px`, top: `${y}px` }}
      className="hidden md:block fixed z-[120] w-[240px] rounded-xl bg-[#0c0c12]/[0.98] border border-white/[0.12] shadow-[0_18px_50px_rgba(0,0,0,0.82)] py-1.5 text-xs text-white select-none animate-in fade-in zoom-in-95 duration-100"
    >
      <div className="px-3 py-1.5 mb-1 border-b border-white/[0.07]">
        <div className="font-semibold text-xs text-white truncate">{displayTitle}</div>
        <div className="text-xs font-mono text-white/65 truncate">{track.artist}</div>
      </div>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          void onPlay(track, index);
          onClose();
        }}
        className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-white/90 hover:bg-white/[0.08] hover:text-white transition-colors"
      >
        {isPlaying ? (
          <Pause className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
        ) : (
          <Play className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
        )}
        <span className="truncate font-medium">
          {isPlaying ? t('player.pause') : t('player.play')}
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onPlayNext(track);
          onClose();
        }}
        className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-white/85 hover:bg-white/[0.08] hover:text-white transition-colors"
      >
        <CornerDownRight className="w-3.5 h-3.5 text-white/60 shrink-0" />
        <span className="truncate">{t('entity.playNext')}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onAddToQueue(track);
          onClose();
        }}
        className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-white/85 hover:bg-white/[0.08] hover:text-white transition-colors"
      >
        <ListPlus className="w-3.5 h-3.5 text-white/60 shrink-0" />
        <span className="truncate">{t('entity.addToQueue')}</span>
      </button>

      <div className="my-1 border-t border-white/[0.07]" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onToggleLike(track.id, track);
          onClose();
        }}
        className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-white/85 hover:bg-white/[0.08] hover:text-white transition-colors"
      >
        <Heart
          className={`w-3.5 h-3.5 shrink-0 ${
            isLiked ? 'text-[var(--accent)] fill-current' : 'text-white/60'
          }`}
        />
        <span className="truncate">
          {isLiked ? t('table.unlikeTooltip') : t('table.likeTooltip')}
        </span>
      </button>

      <div>
        <button
          type="button"
          role="menuitem"
          onClick={() => setCtxPlaylistOpen((prev) => !prev)}
          className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-white/85 hover:bg-white/[0.08] hover:text-white transition-colors"
        >
          <span className="flex items-center gap-2.5 min-w-0">
            <FolderPlus className="w-3.5 h-3.5 text-white/60 shrink-0" />
            <span className="truncate">{t('entity.addToPlaylist')}</span>
          </span>
          <ChevronRight
            className={`w-3.5 h-3.5 text-white/65 shrink-0 transition-transform ${
              ctxPlaylistOpen ? 'rotate-90' : ''
            }`}
          />
        </button>
        {ctxPlaylistOpen && (
          <div className="mx-2 mb-1 rounded-lg bg-white/[0.04] border border-white/[0.07] max-h-36 overflow-y-auto py-1">
            {playlists.length === 0 ? (
              <div className="px-2.5 py-1.5 text-xs font-mono text-white/65">
                {t('table.noPlaylistsYet')}
              </div>
            ) : (
              playlists.map((pl) => {
                const alreadyIn = pl.tracks.some((tr) => tr.id === track.id);
                return (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={() => {
                      onRequestAddToPlaylist(pl.id, track);
                      onClose();
                    }}
                    className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left text-xs text-white/80 hover:bg-white/[0.08] hover:text-white transition-colors"
                  >
                    <span className="truncate">{pl.name}</span>
                    {alreadyIn && <Check className="w-3 h-3 text-[var(--accent)] shrink-0" />}
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>

      <div className="my-1 border-t border-white/[0.07]" />

      {primaryArtist && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onOpenArtist(primaryArtist, track);
            onClose();
          }}
          className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-white/85 hover:bg-white/[0.08] hover:text-white transition-colors"
        >
          <User className="w-3.5 h-3.5 text-white/60 shrink-0" />
          <span className="truncate">{t('table.ctxGoToArtist')}</span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onShareTrack(track);
          onClose();
        }}
        className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-white/85 hover:bg-white/[0.08] hover:text-white transition-colors"
      >
        <Share2 className="w-3.5 h-3.5 text-white/60 shrink-0" />
        <span className="truncate">{t('entity.shareTrackLink')}</span>
      </button>

      {canDownload && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onToggleOffline(track, isOffline);
            onClose();
          }}
          className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-white/85 hover:bg-white/[0.08] hover:text-white transition-colors"
        >
          {isOffline ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          ) : (
            <Download className="w-3.5 h-3.5 text-white/60 shrink-0" />
          )}
          <span className="truncate">
            {isOffline ? t('table.ctxRemoveOffline') : t('table.downloadOfflineTooltip')}
          </span>
        </button>
      )}
    </div>,
    document.body
  );
};

export default TrackContextMenu;
