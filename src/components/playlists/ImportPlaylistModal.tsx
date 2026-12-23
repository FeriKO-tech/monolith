'use client';

import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Disc3,
  Download,
  FileText,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { CoverArt } from '@/components/ui/CoverArt';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';
import { ImportExternalTab } from './ImportExternalTab';
import type { PlaylistImportController } from './hooks/usePlaylistImport';

interface ImportPlaylistModalProps {
  importer: PlaylistImportController;
}

export const ImportPlaylistModal: React.FC<ImportPlaylistModalProps> = ({ importer }) => {
  const { t, formatTracksCount } = useTranslation();

  const modalTitle = importer.externalImportSummary
    ? t('playlists.importSummaryTitle')
    : importer.importTab === 'text'
    ? t('playlists.universalModalTitle')
    : importer.importTab === 'spotify'
    ? importer.spotifyPreview
      ? t('playlists.importModalTitleSpotifyPreview')
      : t('playlists.importModalTitleSpotify')
    : importer.importTab === 'soundcloud'
    ? importer.soundcloudPreview
      ? t('playlists.importModalTitleSoundcloudPreview')
      : t('playlists.importModalTitleSoundcloud')
    : importer.importPreview
    ? t('playlists.importModalTitleYtPreview')
    : t('playlists.importModalTitleYt');

  return (
    <AnimatePresence>
      {importer.showImportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
          <motion.div
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.95, opacity: 0 }}
            className="w-full max-w-lg p-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] space-y-5 max-h-[86dvh] flex flex-col"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3 shrink-0">
              <div className="flex items-center gap-2">
                {importer.importTab === 'spotify' ? (
                  <Disc3 className="w-4 h-4 text-[var(--accent)]" />
                ) : importer.importTab === 'soundcloud' ? (
                  <Cloud className="w-4 h-4 text-[var(--accent)]" />
                ) : importer.importTab === 'text' ? (
                  <FileText className="w-4 h-4 text-[var(--accent)]" />
                ) : (
                  <Download className="w-4 h-4 text-[var(--accent)]" />
                )}
                <h3 className="font-display font-bold text-base text-white">{modalTitle}</h3>
              </div>
              <button
                type="button"
                onClick={importer.closeImportModal}
                disabled={importer.importBusy}
                className="p-1 rounded-lg text-white/70 hover:text-white disabled:opacity-30"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!importer.externalImportSummary && (
              <div className="grid grid-cols-2 sm:grid-cols-4 p-1 gap-1 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] shrink-0">
                {(
                  [
                    { id: 'youtube', label: t('playlists.tabYtPlaylist') },
                    { id: 'spotify', label: t('playlists.tabSpotifyPlaylist') },
                    { id: 'soundcloud', label: t('playlists.tabSoundcloudPlaylist') },
                    { id: 'text', label: t('playlists.tabUniversalTextCsv') },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    disabled={importer.importBusy}
                    onClick={() => importer.switchImportTab(tab.id)}
                    className={`py-1.5 px-2 rounded-[var(--radius-sm)] text-xs font-mono transition-colors disabled:opacity-50 truncate ${
                      importer.importTab === tab.id
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                        : 'text-white/70 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            )}

            {importer.externalImportSummary ? (
              <div className="flex flex-col flex-1 min-h-0 space-y-4">
                <div className="p-4 rounded-[var(--radius-md)] bg-emerald-500/10 border border-emerald-500/30 space-y-2">
                  <div className="flex items-center gap-2 text-emerald-300 font-bold text-sm">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span className="truncate">{importer.externalImportSummary.playlistName}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <div className="p-2 rounded-[var(--radius-sm)] bg-black/40 border border-white/[0.06]">
                      <div className="text-xs font-mono text-white/65 uppercase">
                        {t('playlists.summaryLoaded')}
                      </div>
                      <div className="text-sm font-mono font-bold text-white">
                        {importer.externalImportSummary.totalTracks &&
                        importer.externalImportSummary.totalTracks >
                          importer.externalImportSummary.loaded
                          ? `${importer.externalImportSummary.loaded}/${importer.externalImportSummary.totalTracks}`
                          : importer.externalImportSummary.loaded}
                      </div>
                    </div>
                    <div className="p-2 rounded-[var(--radius-sm)] bg-black/40 border border-white/[0.06]">
                      <div className="text-xs font-mono text-white/65 uppercase">
                        {t('playlists.summaryMatched')}
                      </div>
                      <div className="text-sm font-mono font-bold text-emerald-300">
                        {importer.externalImportSummary.matched}
                      </div>
                    </div>
                    <div className="p-2 rounded-[var(--radius-sm)] bg-black/40 border border-white/[0.06]">
                      <div className="text-xs font-mono text-white/65 uppercase">
                        {t('playlists.summaryUnmatched')}
                      </div>
                      <div
                        className={`text-sm font-mono font-bold ${
                          importer.externalImportSummary.unmatched.length > 0
                            ? 'text-amber-300'
                            : 'text-white/70'
                        }`}
                      >
                        {importer.externalImportSummary.unmatched.length}
                      </div>
                    </div>
                  </div>
                  {(importer.externalImportSummary.matchedSoundcloud > 0 ||
                    importer.externalImportSummary.matchedCatalog > 0) && (
                    <div className="pt-1 text-xs font-mono text-white/65">
                      {importer.externalImportSummary.matchedCatalog > 0
                        ? t('playlists.externalMatchedBreakdownCatalog', {
                            yt: importer.externalImportSummary.matchedYoutube,
                            sc: importer.externalImportSummary.matchedSoundcloud,
                            cat: importer.externalImportSummary.matchedCatalog,
                          })
                        : t('playlists.externalMatchedBreakdown', {
                            yt: importer.externalImportSummary.matchedYoutube,
                            sc: importer.externalImportSummary.matchedSoundcloud,
                          })}
                    </div>
                  )}
                </div>

                {importer.externalImportSummary.truncatedBySpotifyLimit && (
                  <div className="p-3 rounded-[var(--radius-md)] bg-amber-500/10 border border-amber-400/35 space-y-2 text-xs text-amber-200">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                      <span>
                        {importer.externalImportSummary.totalTracks &&
                        importer.externalImportSummary.totalTracks >
                          importer.externalImportSummary.loaded
                          ? t('playlists.spotifyTruncatedNotice', {
                              fetched: importer.externalImportSummary.loaded,
                              total: importer.externalImportSummary.totalTracks,
                            })
                          : t('playlists.spotifyTruncatedNoticeCap', {
                              fetched: importer.externalImportSummary.loaded,
                            })}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={importer.switchSummaryToCsv}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-xs font-mono font-bold text-amber-100 transition-colors"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>{t('playlists.switchToCsvImportBtn')}</span>
                    </button>
                  </div>
                )}

                {importer.externalImportSummary.unmatched.length > 0 && (
                  <div className="flex flex-col min-h-0 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => importer.setShowUnmatchedTracks((v) => !v)}
                        className="flex items-center gap-1.5 text-xs font-mono text-amber-200 hover:text-white transition-colors"
                      >
                        {importer.showUnmatchedTracks ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {t('playlists.unmatchedListToggle', {
                            count: importer.externalImportSummary.unmatched.length,
                          })}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void importer.handleRetryUnmatchedExternal()}
                        disabled={importer.isRetryingUnmatched}
                        className="flex items-center gap-1.5 px-3 py-1 rounded-[var(--radius-sm)] bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/35 text-xs font-mono font-bold text-amber-200 transition-colors disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${importer.isRetryingUnmatched ? 'animate-spin' : ''}`}
                        />
                        <span>
                          {importer.isRetryingUnmatched
                            ? t('playlists.retryingUnmatched')
                            : t('playlists.retryUnmatchedBtn')}
                        </span>
                      </button>
                    </div>

                    {importer.showUnmatchedTracks && (
                      <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                        {importer.externalImportSummary.unmatched.map((ut, idx) => (
                          <div
                            key={`unmatched-${idx}-${ut.title}`}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] border border-[var(--border-subtle)] text-xs"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="font-medium text-white truncate">{ut.title}</div>
                              <div className="text-xs text-white/65 truncate">{ut.artist}</div>
                            </div>
                            {ut.durationSec > 0 && (
                              <span className="font-mono text-xs text-white/65 shrink-0">
                                {formatTime(ut.durationSec)}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)] shrink-0">
                  <button
                    type="button"
                    disabled={importer.isRetryingUnmatched}
                    onClick={importer.openImportedPlaylistAndClose}
                    className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{t('playlists.openPlaylistBtn')}</span>
                  </button>
                </div>
              </div>
            ) : importer.importTab === 'youtube' ? (
              !importer.importPreview ? (
                <form onSubmit={importer.handleImportPreview} className="space-y-4">
                  <div>
                    <label className="block text-xs font-mono uppercase tracking-wider text-white/60 mb-1.5">
                      {t('playlists.ytUrlLabel')}
                    </label>
                    <input
                      type="text"
                      value={importer.importUrl}
                      onChange={(e) => importer.setImportUrl(e.target.value)}
                      placeholder="https://music.youtube.com/playlist?list=..."
                      autoFocus
                      disabled={importer.isImporting}
                      className="w-full px-3.5 py-2.5 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm text-white placeholder-white/65 focus:outline-none transition-colors disabled:opacity-50"
                    />
                    <p className="text-xs text-white/65 font-mono mt-1.5">
                      {t('playlists.ytUrlHint')}
                    </p>
                  </div>

                  <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
                    <input
                      type="checkbox"
                      checked={importer.importAutoSync}
                      onChange={(e) => importer.setImportAutoSync(e.target.checked)}
                      disabled={importer.isImporting}
                      className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                        <RefreshCw className="w-3 h-3 text-[var(--accent)] shrink-0" />
                        <span>{t('playlists.autoSyncCheckboxLabel')}</span>
                      </div>
                      <div className="text-xs font-mono text-white/65 mt-0.5">
                        {t('playlists.autoSyncCheckboxDesc')}
                      </div>
                    </div>
                  </label>

                  {importer.importError && (
                    <div className="p-3 rounded-[var(--radius-md)] bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-300">
                      <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                      <span>{importer.importError}</span>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={importer.closeImportModal}
                      disabled={importer.isImporting}
                      className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors disabled:opacity-40"
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      type="submit"
                      disabled={importer.isImporting || !importer.importUrl.trim()}
                      className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] disabled:opacity-50 disabled:pointer-events-none"
                    >
                      {importer.isImporting ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>{t('playlists.fetchingTracklist')}</span>
                        </>
                      ) : (
                        <>
                          <Download className="w-3.5 h-3.5" />
                          <span>{t('playlists.fetchPreview')}</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="flex flex-col flex-1 min-h-0 space-y-4">
                  <div>
                    <label className="block text-xs font-mono uppercase tracking-wider text-white/70 mb-1">
                      {t('playlists.savePlaylistTitleLabel', {
                        tracksLabel: formatTracksCount(importer.importPreview.tracks.length),
                      })}
                    </label>
                    <input
                      type="text"
                      value={importer.previewEditableName}
                      onChange={(e) => importer.setPreviewEditableName(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm text-white focus:outline-none"
                    />
                  </div>

                  {(importer.importPreview.skippedUnavailableCount || 0) > 0 && (
                    <div className="p-2.5 rounded-[var(--radius-md)] bg-amber-500/10 border border-amber-400/30 flex items-start gap-2 text-xs text-amber-200 shrink-0">
                      <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                      <span>
                        {t('playlists.ytSkippedUnavailableNotice', {
                          count: importer.importPreview.skippedUnavailableCount || 0,
                        })}
                      </span>
                    </div>
                  )}

                  <div className="flex-1 min-h-0 max-h-64 overflow-y-auto space-y-1.5 pr-1">
                    {importer.importPreview.tracks.map((tr, idx) => (
                      <div
                        key={`prev-${tr.id}-${idx}`}
                        className="flex items-center gap-2.5 p-2 rounded-[var(--radius-sm)] bg-[var(--surface-2)] border border-[var(--border-subtle)]"
                      >
                        <span className="font-mono text-xs text-[var(--accent)] w-5 shrink-0">
                          {idx + 1}
                        </span>
                        <CoverArt
                          seed={tr.coverSeed}
                          coverUrl={tr.coverUrl}
                          size={30}
                          className="rounded-[var(--radius-sm)] shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-white truncate">
                            {tr.title}
                          </div>
                          <div className="text-xs text-white/65 truncate">{tr.artist}</div>
                        </div>
                        {tr.duration > 0 && (
                          <span className="font-mono text-xs text-white/65 shrink-0">
                            {formatTime(tr.duration)}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>

                  <div className="space-y-2 shrink-0">
                    <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
                      <input
                        type="checkbox"
                        checked={importer.importAutoSync}
                        onChange={(e) => importer.setImportAutoSync(e.target.checked)}
                        className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                          <RefreshCw className="w-3 h-3 text-[var(--accent)] shrink-0" />
                          <span>{t('playlists.autoSyncCheckboxLabel')}</span>
                        </div>
                        <div className="text-xs font-mono text-white/65 mt-0.5">
                          {t('playlists.autoSyncCheckboxDesc')}
                        </div>
                      </div>
                    </label>
                    <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
                      <input
                        type="checkbox"
                        checked={importer.trainTasteOnImport}
                        onChange={(e) => importer.setTrainTasteOnImport(e.target.checked)}
                        className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                          <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" />
                          <span>{t('playlists.trainWaveCheckboxLabel')}</span>
                        </div>
                        <div className="text-xs font-mono text-white/65 mt-0.5">
                          {t('playlists.trainWaveCheckboxDesc')}
                        </div>
                      </div>
                    </label>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)] shrink-0">
                    <button
                      type="button"
                      onClick={() => importer.setImportPreview(null)}
                      className="px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors"
                    >
                      ← {t('common.back')}
                    </button>
                    <button
                      type="button"
                      onClick={importer.handleConfirmSavePreview}
                      className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>
                        {t('playlists.savePlaylistBtn', {
                          tracksLabel: formatTracksCount(importer.importPreview.tracks.length),
                        })}
                      </span>
                    </button>
                  </div>
                </div>
              )
            ) : (
              <ImportExternalTab importer={importer} />
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
