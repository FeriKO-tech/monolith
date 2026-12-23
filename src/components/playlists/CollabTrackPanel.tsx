'use client';

import React from 'react';
import { Check, Loader2, Plus, Trash2, Users } from 'lucide-react';
import type { TrackItem } from '@/lib/store';
import type { CollabPlaylistDoc, CollabPlaylistTrack } from '@/lib/collabPlaylists';
import { useTranslation } from '@/lib/i18n';
import { canRemoveCollabTrack } from './playlistViewHelpers';
import type { UseCollabActionsResult } from './hooks/useCollabActions';

interface CollabTrackPanelProps {
  collabDoc: CollabPlaylistDoc;
  tracks: TrackItem[];
  authUid?: string | null;
  currentTrack: TrackItem | null;
  collab: UseCollabActionsResult;
  onPlayTrack: (track: TrackItem, index: number, list: TrackItem[]) => void;
}

export const CollabTrackPanel: React.FC<CollabTrackPanelProps> = ({
  collabDoc,
  tracks,
  authUid,
  currentTrack,
  collab,
  onPlayTrack,
}) => {
  const { t, formatTracksCount } = useTranslation();

  return (
    <div className="p-4 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-active)] space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-mono text-white/75 flex items-center gap-1.5">
          <Users className="w-3.5 h-3.5 text-[var(--accent)]" />
          <span>{t('playlists.addCollabSectionTitle')}</span>
        </span>
        {currentTrack && currentTrack.streamUrl && (
          <button
            type="button"
            onClick={() => void collab.handleAddTrackToCollab(collabDoc, currentTrack)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)]"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>
              {collab.collabAddedId === currentTrack.id
                ? t('playlists.addedCurrentTrack')
                : t('playlists.addPlayingTrack')}
            </span>
          </button>
        )}
      </div>

      <form onSubmit={collab.handleCollabTrackSearch} className="flex gap-2">
        <input
          type="text"
          value={collab.collabSearchQuery}
          onChange={(e) => collab.setCollabSearchQuery(e.target.value)}
          placeholder={t('playlists.collabSearchPlaceholder')}
          className="flex-1 px-3 py-2 rounded-[var(--radius-sm)] bg-black/55 border border-[var(--border-subtle)] focus:border-[var(--border-active)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
        />
        <button
          type="submit"
          disabled={collab.isCollabSearching || !collab.collabSearchQuery.trim()}
          className="px-3.5 py-2 rounded-[var(--radius-sm)] bg-white/[0.08] hover:bg-white/[0.14] border border-[var(--border-subtle)] text-xs font-mono text-white disabled:opacity-50"
        >
          {collab.isCollabSearching ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            t('common.find')
          )}
        </button>
      </form>

      {collab.collabSearchResults.length > 0 && (
        <div className="max-h-44 overflow-y-auto rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] divide-y divide-white/[0.05]">
          {collab.collabSearchResults.map((rt) => (
            <div
              key={`collab-res-${rt.id}`}
              className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="text-white font-semibold truncate">{rt.title}</div>
                <div className="text-xs font-mono text-white/65 truncate">{rt.artist}</div>
              </div>
              <button
                type="button"
                onClick={() => void collab.handleAddTrackToCollab(collabDoc, rt)}
                className="flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shrink-0"
              >
                {collab.collabAddedId === rt.id ? (
                  <>
                    <Check className="w-3 h-3" />
                    <span>{t('common.added')}</span>
                  </>
                ) : (
                  <>
                    <Plus className="w-3 h-3" />
                    <span>{t('common.add')}</span>
                  </>
                )}
              </button>
            </div>
          ))}
        </div>
      )}

      {collabDoc.tracks.length > 0 && (
        <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5">
          <div className="text-xs font-mono uppercase tracking-widest text-white/65">
            {t('playlists.collaboratorLog', {
              tracksLabel: formatTracksCount(collabDoc.tracks.length),
            })}
          </div>
          <div className="max-h-60 overflow-y-auto space-y-1 pr-1">
            {collabDoc.tracks.map((ct: CollabPlaylistTrack, idx: number) => {
              const canDel = canRemoveCollabTrack(collabDoc, idx, authUid);
              return (
                <div
                  key={`collab-row-${ct.id}-${idx}`}
                  onClick={() => onPlayTrack(tracks[idx], idx, tracks)}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-[var(--radius-sm)] bg-black/35 hover:bg-white/[0.06] border border-[var(--border-subtle)] text-xs cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span className="font-mono text-xs text-white/65 w-5 shrink-0">{idx + 1}</span>
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-white truncate">{ct.title}</div>
                      <div className="flex items-center gap-2 text-xs font-mono text-white/65 truncate">
                        <span className="truncate">{ct.artist}</span>
                        <span>•</span>
                        <span className="text-[var(--accent)] shrink-0">
                          {t('playlists.addedBy', { name: ct.addedByName })}
                        </span>
                      </div>
                    </div>
                  </div>

                  {canDel && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void collab.handleRemoveTrackFromCollab(collabDoc.id, idx);
                      }}
                      className="p-1.5 rounded text-white/65 hover:text-rose-300 hover:bg-rose-500/15 shrink-0"
                      title={t('table.removeFromPlaylist')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
