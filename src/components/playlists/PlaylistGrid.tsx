'use client';

import React from 'react';
import { motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  CheckCircle2,
  Download,
  ListMusic,
  Loader2,
  Play,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useMonolithStore, type TrackItem } from '@/lib/store';
import { CoverArt } from '@/components/ui/CoverArt';
import { useTranslation } from '@/lib/i18n';
import {
  formatProviderLabel,
  type ResolvedPlaylistViewItem,
} from './playlistViewHelpers';

interface PlaylistGridProps {
  playlists: ResolvedPlaylistViewItem[];
  selectedPlaylistId: string | null;
  onSelectPlaylist: (id: string) => void;
  onPlayPlaylist: (tracks: TrackItem[]) => void;
  onRemoveOrLeave: (pl: ResolvedPlaylistViewItem, isSelected: boolean) => Promise<void>;
}

export const PlaylistGrid: React.FC<PlaylistGridProps> = ({
  playlists,
  selectedPlaylistId,
  onSelectPlaylist,
  onPlayPlaylist,
  onRemoveOrLeave,
}) => {
  const { t, formatTracksCount } = useTranslation();
  const {
    authUser,
    offlineTrackIds,
    playlistDownloadProgress,
    playlistDownloadNotice,
    downloadPlaylistOffline,
    cancelPlaylistDownload,
    removePlaylistOffline,
    syncingPlaylistIds,
  } = useMonolithStore(
    useShallow((s) => ({
      authUser: s.authUser,
      offlineTrackIds: s.offlineTrackIds,
      playlistDownloadProgress: s.playlistDownloadProgress,
      playlistDownloadNotice: s.playlistDownloadNotice,
      downloadPlaylistOffline: s.downloadPlaylistOffline,
      cancelPlaylistDownload: s.cancelPlaylistDownload,
      removePlaylistOffline: s.removePlaylistOffline,
      syncingPlaylistIds: s.syncingPlaylistIds,
    }))
  );

  if (playlists.length === 0) {
    return (
      <div className="py-16 px-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center space-y-2">
        <ListMusic className="w-8 h-8 text-white/25 mx-auto" />
        <p className="font-display font-bold text-sm text-white/80">
          {t('playlists.noPlaylistsTitle')}
        </p>
        <p className="font-mono text-xs text-white/65 max-w-md mx-auto">
          {t('playlists.noPlaylistsDesc')}
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
      {playlists.map((pl) => {
        const streamTracks = pl.tracks.filter((tr) => Boolean(tr.streamUrl));
        const cachedCount = streamTracks.filter((tr) => offlineTrackIds.includes(tr.id)).length;
        const allCached = streamTracks.length > 0 && cachedCount === streamTracks.length;
        const prog = playlistDownloadProgress[pl.id];
        const notice = playlistDownloadNotice[pl.id];
        const removeLabel = pl.isSystem
          ? t('playlists.hideSystemTooltip')
          : pl.collabDoc && pl.collabDoc.ownerUid !== authUser?.uid
          ? t('playlists.leaveCollabTooltip')
          : t('playlists.deleteTooltip');

        return (
          <motion.div
            key={pl.id}
            whileHover={{ y: -4 }}
            onClick={() => onSelectPlaylist(pl.id)}
            className="group flex flex-col justify-between p-5 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors duration-150 shadow-xl relative"
          >
            <div className="space-y-4">
              <div className="relative aspect-square w-full rounded-[var(--radius-md)] overflow-hidden">
                <CoverArt
                  seed={pl.seed}
                  coverUrl={pl.coverUrl}
                  size={300}
                  className="w-full h-full"
                />
                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPlayPlaylist(pl.tracks);
                    }}
                    className="w-12 h-12 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] hover:scale-110 transition-transform"
                  >
                    <Play className="w-5 h-5 fill-current ml-0.5" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void onRemoveOrLeave(pl, selectedPlaylistId === pl.id);
                  }}
                  className="absolute top-2.5 right-2.5 p-2 rounded-[var(--radius-sm)] bg-black/70 hover:bg-rose-500/25 border border-transparent hover:border-rose-400/40 text-white/60 hover:text-rose-200 transition-colors z-20"
                  title={removeLabel}
                  aria-label={removeLabel}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>

                {pl.collabDoc ? (
                  <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-xs font-bold shadow-[var(--glow-shadow)] z-20">
                    {t('playlists.collabCardBadge')} · {pl.collabDoc.memberUids.length}
                  </span>
                ) : pl.importSource ? (
                  <span className="absolute top-2.5 left-2.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/75 border border-[var(--border-active)] text-white font-mono text-xs font-semibold z-20">
                    <RefreshCw
                      className={`w-2.5 h-2.5 text-[var(--accent)] ${
                        syncingPlaylistIds.includes(pl.id) ? 'animate-spin' : ''
                      }`}
                    />
                    <span>{formatProviderLabel(pl.importSource.provider)}</span>
                  </span>
                ) : null}
              </div>

              <div>
                <h3 className="font-display font-bold text-sm text-white group-hover:underline truncate">
                  {pl.name}
                </h3>
                <p className="text-xs text-white/70 line-clamp-2 mt-1">{pl.description}</p>
              </div>
            </div>

            <div className="pt-3 mt-3 border-t border-white/[0.06] space-y-2">
              <div className="flex items-center justify-between text-xs font-mono text-white/65">
                <span>{formatTracksCount(pl.tracks.length)}</span>
                <span
                  className={`uppercase text-xs px-1.5 py-0.5 rounded ${
                    pl.collabDoc
                      ? 'bg-[var(--accent)]/20 text-[var(--accent)] font-bold'
                      : 'bg-white/[0.04]'
                  }`}
                >
                  {pl.collabDoc
                    ? t('playlists.collabCardBadge')
                    : pl.isSystem
                    ? t('playlists.systemBadge')
                    : t('playlists.vaultBadge')}
                </span>
              </div>

              {streamTracks.length > 0 && (
                <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                  {prog ? (
                    <>
                      <div className="flex-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-xs font-mono text-[var(--accent)] flex items-center gap-1.5 truncate">
                        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                        <span className="truncate">
                          {prog.completed}/{prog.total}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => cancelPlaylistDownload(pl.id)}
                        className="px-2 py-1.5 rounded-[var(--radius-sm)] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-xs font-mono text-rose-200 shrink-0"
                      >
                        {t('common.cancel')}
                      </button>
                    </>
                  ) : allCached ? (
                    <button
                      type="button"
                      onClick={() => removePlaylistOffline(pl.id, pl.tracks)}
                      className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 hover:bg-rose-500/15 border border-[var(--border-active)] hover:border-rose-400/40 text-xs font-mono text-[var(--accent)] hover:text-rose-200 transition-colors"
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      <span>{t('playlists.offlineSavedRemove')}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => downloadPlaylistOffline(pl.id, pl.tracks)}
                      className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.1] border border-[var(--border-subtle)] text-xs font-mono text-white/80 hover:text-white transition-colors"
                    >
                      <Download className="w-3 h-3 text-[var(--accent)]" />
                      <span>
                        {t('playlists.downloadOfflineCard', {
                          cached: cachedCount,
                          total: streamTracks.length,
                        })}
                      </span>
                    </button>
                  )}
                </div>
              )}

              {notice && (
                <div className="text-xs font-mono text-[var(--accent)] truncate">
                  {notice.message}
                </div>
              )}
            </div>
          </motion.div>
        );
      })}
    </div>
  );
};
