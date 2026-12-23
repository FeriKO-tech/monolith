'use client';

import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Heart, ListMusic, X } from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';

interface CreatePlaylistModalProps {
  isOpen: boolean;
  likedCount: number;
  onClose: () => void;
  onCreated: (createdId: string) => void;
}

export const CreatePlaylistModal: React.FC<CreatePlaylistModalProps> = ({
  isOpen,
  likedCount,
  onClose,
  onCreated,
}) => {
  const { t, formatTracksCount } = useTranslation();
  const createPlaylist = useMonolithStore((s) => s.createPlaylist);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [createFromLiked, setCreateFromLiked] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const name =
      newPlaylistName.trim() ||
      (createFromLiked
        ? t('playlists.defaultLikedVaultName')
        : t('playlists.defaultNewPlaylistName'));
    const createdId = createPlaylist(name, createFromLiked);
    setNewPlaylistName('');
    setCreateFromLiked(false);
    onClose();
    onCreated(createdId);
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80">
          <motion.div
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.95, opacity: 0 }}
            className="w-full max-w-md p-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] space-y-5"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
              <div className="flex items-center gap-2">
                <ListMusic className="w-4 h-4 text-[var(--accent)]" />
                <h3 className="font-display font-bold text-base text-white">
                  {t('playlists.createModalTitle')}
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

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-mono uppercase tracking-wider text-white/60 mb-1.5">
                  {t('playlists.playlistTitleLabel')}
                </label>
                <input
                  type="text"
                  value={newPlaylistName}
                  onChange={(e) => setNewPlaylistName(e.target.value)}
                  placeholder={t('playlists.playlistTitlePlaceholder')}
                  autoFocus
                  className="w-full px-3.5 py-2.5 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm text-white placeholder-white/65 focus:outline-none transition-colors"
                />
              </div>

              <div className="p-3 rounded-[var(--radius-md)] bg-white/[0.02] border border-[var(--border-subtle)]">
                <label className="flex items-center gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={createFromLiked}
                    onChange={(e) => setCreateFromLiked(e.target.checked)}
                    className="accent-[var(--accent)] w-4 h-4 rounded cursor-pointer"
                  />
                  <div className="text-xs">
                    <div className="font-semibold text-white flex items-center gap-1.5">
                      <Heart className="w-3.5 h-3.5 fill-current text-[var(--accent)]" />
                      <span>{t('playlists.populateLikedTitle')}</span>
                    </div>
                    <div className="text-xs text-white/70 font-mono mt-0.5">
                      {t('playlists.populateLikedDesc', {
                        tracksLabel: formatTracksCount(likedCount),
                      })}
                    </div>
                  </div>
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
                >
                  {t('playlists.createBtn')}
                </button>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
