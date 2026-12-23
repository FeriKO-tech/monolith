'use client';

import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { AlertTriangle, Cloud, Play, Plus, Sparkles, Users, X } from 'lucide-react';
import { useMonolithStore, type TrackItem } from '@/lib/store';
import { hydrateSnapshotTracks } from '@/lib/shareUtils';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';
import type { ResolvedPlaylistViewItem } from './playlistViewHelpers';

interface IncomingPlaylistBannersProps {
  allPlaylists: ResolvedPlaylistViewItem[];
  onSelectPlaylist: (id: string) => void;
  onPlayPlaylist: (tracks: TrackItem[]) => void;
}

export const IncomingCollabBanner: React.FC<
  Pick<IncomingPlaylistBannersProps, 'allPlaylists' | 'onSelectPlaylist'>
> = ({ allPlaylists, onSelectPlaylist }) => {
  const { t, formatTracksCount } = useTranslation();
  const {
    authUser,
    collabError,
    incomingCollabPlaylist,
    promptAuthForAction,
    joinIncomingCollabPlaylist,
    dismissIncomingCollabPlaylist,
    clearCollabError,
  } = useMonolithStore(
    useShallow((s) => ({
      authUser: s.authUser,
      collabError: s.collabError,
      incomingCollabPlaylist: s.incomingCollabPlaylist,
      promptAuthForAction: s.promptAuthForAction,
      joinIncomingCollabPlaylist: s.joinIncomingCollabPlaylist,
      dismissIncomingCollabPlaylist: s.dismissIncomingCollabPlaylist,
      clearCollabError: s.clearCollabError,
    }))
  );

  return (
    <>
      {collabError && (
        <div className="flex items-start justify-between gap-3 p-3.5 rounded-[var(--radius-md)] bg-amber-500/10 border border-amber-400/35 text-xs font-mono text-amber-200">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
            <span>{collabError}</span>
          </div>
          <button
            type="button"
            onClick={clearCollabError}
            className="text-amber-200/70 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <AnimatePresence>
        {incomingCollabPlaylist && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="p-5 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-widest text-[var(--accent)]">
                  <Users className="w-3.5 h-3.5" />
                  <span>
                    {t('playlists.collabInviteHeader', {
                      owner: incomingCollabPlaylist.ownerName,
                    })}
                  </span>
                </div>
                <h3 className="font-display font-black text-lg text-white">
                  {incomingCollabPlaylist.name}
                </h3>
                <p className="text-xs font-mono text-white/65">
                  {formatTracksCount(incomingCollabPlaylist.tracks.length)} •{' '}
                  {t('playlists.collaboratorsCount', {
                    count: incomingCollabPlaylist.memberUids.length,
                  })}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!authUser ? (
                  <button
                    type="button"
                    onClick={() => promptAuthForAction('auth.guestPromptCollab')}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)]"
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    <span>{t('playlists.signInToJoinCollab')}</span>
                  </button>
                ) : incomingCollabPlaylist.memberUids.includes(authUser.uid) ? (
                  <button
                    type="button"
                    onClick={() => {
                      const matched = allPlaylists.find(
                        (p) => p.collabDoc?.id === incomingCollabPlaylist.id
                      );
                      onSelectPlaylist(matched?.id || incomingCollabPlaylist.id);
                      dismissIncomingCollabPlaylist();
                    }}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)]"
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>{t('playlists.openCollab')}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={async () => {
                      const targetCollabId = incomingCollabPlaylist.id;
                      await joinIncomingCollabPlaylist();
                      onSelectPlaylist(targetCollabId);
                    }}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)]"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('playlists.joinCollab')}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={dismissIncomingCollabPlaylist}
                  className="p-2 rounded-[var(--radius-sm)] text-white/65 hover:text-white hover:bg-white/[0.06]"
                  aria-label={t('common.close')}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {incomingCollabPlaylist.tracks.length > 0 && (
              <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                {incomingCollabPlaylist.tracks.slice(0, 12).map((ct, idx) => (
                  <div
                    key={`inc-collab-${ct.id}-${idx}`}
                    className="flex items-center justify-between px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-black/30 border border-[var(--border-subtle)] text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-xs text-[var(--accent)] w-5 shrink-0">
                        {idx + 1}
                      </span>
                      <span className="font-semibold text-white truncate">{ct.title}</span>
                      <span className="text-white/65 truncate">- {ct.artist}</span>
                    </div>
                    <span className="text-xs font-mono text-[var(--accent)] shrink-0 ml-2">
                      {t('playlists.addedBy', { name: ct.addedByName })}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};

export const IncomingSharedSnapshotBanner: React.FC<
  Pick<IncomingPlaylistBannersProps, 'onSelectPlaylist' | 'onPlayPlaylist'>
> = ({ onSelectPlaylist, onPlayPlaylist }) => {
  const { t, formatTracksCount } = useTranslation();
  const { incomingSharedPlaylist, setIncomingSharedPlaylist, addImportedPlaylist } =
    useMonolithStore(
      useShallow((s) => ({
        incomingSharedPlaylist: s.incomingSharedPlaylist,
        setIncomingSharedPlaylist: s.setIncomingSharedPlaylist,
        addImportedPlaylist: s.addImportedPlaylist,
      }))
    );

  return (
    <AnimatePresence>
      {incomingSharedPlaylist && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          className="p-5 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] space-y-4"
        >
          {(() => {
            const hydrated = hydrateSnapshotTracks(incomingSharedPlaylist);
            return (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-widest text-[var(--accent)]">
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>{t('playlists.sharedSnapshotBadge')}</span>
                    </div>
                    <h3 className="font-display font-black text-lg text-white">
                      {incomingSharedPlaylist.name}
                    </h3>
                    <p className="text-xs font-mono text-white/65">
                      {t('playlists.playableTracksIncluded', {
                        tracksLabel: formatTracksCount(hydrated.length),
                      })}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onPlayPlaylist(hydrated)}
                      disabled={hydrated.length === 0}
                      className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)]"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>{t('playlists.playAll', { count: hydrated.length })}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const newId = addImportedPlaylist(incomingSharedPlaylist.name, hydrated);
                        setIncomingSharedPlaylist(null);
                        onSelectPlaylist(newId);
                      }}
                      className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.12] border border-[var(--border-active)] text-white font-semibold text-xs"
                    >
                      <Plus className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>{t('playlists.saveToMyPlaylists')}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setIncomingSharedPlaylist(null)}
                      className="p-2 rounded-[var(--radius-sm)] text-white/65 hover:text-white hover:bg-white/[0.06]"
                      aria-label={t('common.close')}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="max-h-56 overflow-y-auto space-y-1 pr-1">
                  {hydrated.map((tr, idx) => (
                    <div
                      key={`shared-${tr.id}-${idx}`}
                      className="flex items-center justify-between px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-black/30 border border-[var(--border-subtle)] text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="font-mono text-xs text-[var(--accent)] w-5 shrink-0">
                          {idx + 1}
                        </span>
                        <span className="font-semibold text-white truncate">{tr.title}</span>
                        <span className="text-white/65 truncate">- {tr.artist}</span>
                      </div>
                      {tr.duration > 0 && (
                        <span className="font-mono text-xs text-white/65 shrink-0 ml-2">
                          {formatTime(tr.duration)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </>
            );
          })()}
        </motion.div>
      )}
    </AnimatePresence>
  );
};
