'use client';

import React, { useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { Image as ImageIcon, Link2Off, Pencil, RefreshCw, Upload, X } from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { updateCollabPlaylistMeta } from '@/lib/collabPlaylists';
import { CoverArt } from '@/components/ui/CoverArt';
import { useTranslation } from '@/lib/i18n';
import {
  compressCoverImageFile,
  extractCandidateCovers,
  formatProviderLabel,
  type ResolvedPlaylistViewItem,
} from './playlistViewHelpers';

interface EditPlaylistModalProps {
  playlist: ResolvedPlaylistViewItem | undefined;
  initialDescription: string;
  onClose: () => void;
}

export const EditPlaylistModal: React.FC<EditPlaylistModalProps> = ({
  playlist,
  initialDescription,
  onClose,
}) => {
  const { t } = useTranslation();
  const { playlists, authUser, updatePlaylistMeta, unlinkPlaylistImportSource } =
    useMonolithStore(
      useShallow((s) => ({
        playlists: s.playlists,
        authUser: s.authUser,
        updatePlaylistMeta: s.updatePlaylistMeta,
        unlinkPlaylistImportSource: s.unlinkPlaylistImportSource,
      }))
    );

  const [editName, setEditName] = useState(playlist?.name ?? '');
  const [editDesc, setEditDesc] = useState(initialDescription);
  const [editCoverUrl, setEditCoverUrl] = useState(playlist?.coverUrl ?? '');

  const editCandidateCovers = useMemo(
    () => (playlist ? extractCandidateCovers(playlist.tracks, 12) : []),
    [playlist]
  );

  const handleCoverFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    compressCoverImageFile(file, (compressedUrl) => setEditCoverUrl(compressedUrl));
    e.target.value = '';
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!playlist) return;
    const trimmedName = editName.trim() || t('playlists.defaultUntitledPlaylist');

    if (playlists.some((p) => p.id === playlist.id)) {
      updatePlaylistMeta(playlist.id, {
        name: trimmedName,
        description: editDesc,
        coverUrl: editCoverUrl,
      });
    }
    if (playlist.collabDoc && playlist.collabDoc.ownerUid === authUser?.uid) {
      updateCollabPlaylistMeta(playlist.collabDoc.id, {
        name: trimmedName,
        description: editDesc,
        coverUrl: editCoverUrl,
      }).catch(() => {});
    }
    onClose();
  };

  return (
    <AnimatePresence>
      {playlist && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80">
          <motion.div
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.95, opacity: 0 }}
            className="w-full max-w-lg p-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] space-y-5 max-h-[88dvh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
              <div className="flex items-center gap-2">
                <Pencil className="w-4 h-4 text-[var(--accent)]" />
                <h3 className="font-display font-bold text-base text-white">
                  {t('playlists.editModalTitle')}
                </h3>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded-lg text-white/70 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-4">
              <div>
                <label className="block text-xs font-mono uppercase tracking-wider text-white/60 mb-1">
                  {t('playlists.playlistTitleLabel')}
                </label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  required
                  className="w-full px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm text-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-mono uppercase tracking-wider text-white/60 mb-1">
                  {t('playlists.descriptionLabel')}
                </label>
                <textarea
                  rows={2}
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  placeholder={t('playlists.descriptionPlaceholder')}
                  className="w-full px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/65 focus:outline-none resize-none"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-mono uppercase tracking-wider text-white/60 flex items-center gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>{t('playlists.customCoverLabel')}</span>
                  </label>
                  {editCoverUrl && (
                    <button
                      type="button"
                      onClick={() => setEditCoverUrl('')}
                      className="text-xs font-mono text-white/65 hover:text-white underline"
                    >
                      {t('playlists.resetCover')}
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={editCoverUrl}
                    onChange={(e) => setEditCoverUrl(e.target.value)}
                    placeholder={t('playlists.customCoverPlaceholder')}
                    className="flex-1 px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/65 focus:outline-none font-mono"
                  />
                  <label className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs font-mono text-white cursor-pointer shrink-0 transition-colors">
                    <Upload className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>{t('playlists.uploadCoverBtn')}</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleCoverFileUpload}
                      className="hidden"
                    />
                  </label>
                </div>
                {editCoverUrl && (
                  <div className="flex items-center gap-3 pt-1">
                    <CoverArt
                      seed={playlist.seed}
                      coverUrl={editCoverUrl}
                      size={48}
                      alt="Preview"
                      className="w-12 h-12 rounded-[var(--radius-sm)] overflow-hidden border border-[var(--border-active)] shrink-0 bg-black/40"
                    />
                    <span className="text-xs font-mono text-white/65 truncate">
                      {editCoverUrl.startsWith('data:')
                        ? t('playlists.coverUploadedReady')
                        : editCoverUrl}
                    </span>
                  </div>
                )}

                {editCandidateCovers.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <div className="text-xs font-mono text-white/65">
                      {t('playlists.pickCoverHint')}
                    </div>
                    <div className="grid grid-cols-6 gap-2">
                      {editCandidateCovers.map((c) => {
                        const selected = editCoverUrl === c.url;
                        return (
                          <button
                            key={c.url}
                            type="button"
                            onClick={() => setEditCoverUrl(c.url)}
                            title={c.title}
                            className={`relative aspect-square rounded-[var(--radius-sm)] overflow-hidden border transition-all ${
                              selected
                                ? 'border-[var(--accent)] ring-2 ring-[var(--accent)] scale-95'
                                : 'border-[var(--border-subtle)] opacity-75 hover:opacity-100'
                            }`}
                          >
                            <CoverArt
                              seed={playlist.seed}
                              coverUrl={c.url}
                              size={80}
                              alt={c.title}
                              className="w-full h-full"
                            />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {playlist.importSource && (
                <div className="p-3 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-mono uppercase tracking-wider text-white/70 flex items-center gap-1.5">
                        <RefreshCw className="w-3 h-3 text-[var(--accent)] shrink-0" />
                        <span>
                          {t('playlists.syncLinkedSourceLabel')} •{' '}
                          {formatProviderLabel(playlist.importSource.provider)}
                        </span>
                      </div>
                      <div className="text-xs font-mono text-white/65 truncate mt-0.5">
                        {playlist.importSource.url}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => unlinkPlaylistImportSource(playlist.id)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-xs font-mono text-rose-200 shrink-0 transition-colors"
                    >
                      <Link2Off className="w-3 h-3" />
                      <span>{t('playlists.syncUnlinkBtn')}</span>
                    </button>
                  </div>
                  <p className="text-xs font-mono text-white/65">
                    {t('playlists.syncUnlinkHint')}
                  </p>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 shadow-[var(--glow-shadow)]"
                >
                  {t('playlists.saveChanges')}
                </button>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
