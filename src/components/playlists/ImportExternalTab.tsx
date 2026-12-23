'use client';

import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Cloud,
  Disc3,
  Download,
  FileText,
  Loader2,
  RefreshCw,
  Sparkles,
  StopCircle,
  Upload,
} from 'lucide-react';
import { CoverArt } from '@/components/ui/CoverArt';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';
import { hashString } from './playlistViewHelpers';
import type { PlaylistImportController } from './hooks/usePlaylistImport';

interface ImportExternalTabProps {
  importer: PlaylistImportController;
}

export const ImportExternalTab: React.FC<ImportExternalTabProps> = ({ importer }) => {
  const { t, formatTracksCount } = useTranslation();

  if (importer.importTab === 'text') {
    const pct =
      importer.externalMatchProgress.total > 0
        ? Math.round(
            (importer.externalMatchProgress.done / importer.externalMatchProgress.total) * 100
          )
        : 0;

    return (
      <div className="flex flex-col flex-1 min-h-0 space-y-3.5 overflow-y-auto">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-mono uppercase tracking-wider text-white/60">
            {t('playlists.universalNameLabel')}
          </label>
          <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs font-mono text-white cursor-pointer transition-colors">
            <Upload className="w-3 h-3 text-[var(--accent)]" />
            <span>{t('playlists.universalUploadFileBtn')}</span>
            <input
              type="file"
              accept=".csv,.txt,text/csv,text/plain"
              onChange={importer.handleUniversalFilePick}
              disabled={importer.isMatchingExternal}
              className="hidden"
            />
          </label>
        </div>

        <input
          type="text"
          value={importer.universalPlaylistName}
          onChange={(e) => importer.setUniversalPlaylistName(e.target.value)}
          placeholder={t('playlists.universalNamePlaceholder')}
          disabled={importer.isMatchingExternal}
          className="w-full px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/65 focus:outline-none disabled:opacity-50"
        />

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-mono">
            <span className="text-white/70 uppercase tracking-wider">
              {t('playlists.universalPasteLabel')}
            </span>
            <span className="text-[var(--accent)] font-bold">
              {t('playlists.universalDetectedCount', {
                count: importer.parsedUniversalTracks.length,
              })}
            </span>
          </div>
          <textarea
            rows={6}
            value={importer.universalRawText}
            onChange={(e) => {
              importer.setUniversalRawText(e.target.value);
              importer.setUniversalError(null);
            }}
            disabled={importer.isMatchingExternal}
            placeholder={t('playlists.universalPlaceholder')}
            className="w-full px-3 py-2.5 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none resize-none disabled:opacity-50"
          />
          <p className="text-xs font-mono text-white/65">{t('playlists.universalHint')}</p>
        </div>

        <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
          <input
            type="checkbox"
            checked={importer.keepRareAsCatalog}
            onChange={(e) => importer.setKeepRareAsCatalog(e.target.checked)}
            disabled={importer.isMatchingExternal}
            className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
          />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-white flex items-center gap-1.5">
              <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" />
              <span>{t('playlists.keepRareTracksLabel')}</span>
            </div>
            <div className="text-xs font-mono text-white/65 mt-0.5">
              {t('playlists.keepRareTracksDesc')}
            </div>
          </div>
        </label>

        <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
          <input
            type="checkbox"
            checked={importer.trainTasteOnImport}
            onChange={(e) => importer.setTrainTasteOnImport(e.target.checked)}
            disabled={importer.isMatchingExternal}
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

        {importer.isMatchingExternal && (
          <div className="p-3 rounded-[var(--radius-md)] bg-[var(--accent)]/10 border border-[var(--border-active)] space-y-2">
            <div className="flex items-center justify-between text-xs font-mono">
              <span className="text-white flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                <span>
                  {t('playlists.matchingProgress', {
                    done: importer.externalMatchProgress.done,
                    total: importer.externalMatchProgress.total,
                    matched: importer.externalMatchProgress.matched,
                  })}
                </span>
              </span>
              <button
                type="button"
                onClick={importer.handleCancelExternalMatch}
                className="flex items-center gap-1 text-xs text-rose-300 hover:text-rose-200"
              >
                <StopCircle className="w-3.5 h-3.5" />
                <span>{t('common.cancel')}</span>
              </button>
            </div>
            <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-[var(--accent)] transition-all duration-200"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )}

        {importer.universalError && (
          <div className="p-3 rounded-[var(--radius-md)] bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-300">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{importer.universalError}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)] shrink-0">
          <button
            type="button"
            onClick={importer.closeImportModal}
            disabled={importer.isMatchingExternal}
            className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white disabled:opacity-40"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={() => void importer.handleMatchAndImportUniversal()}
            disabled={importer.isMatchingExternal || importer.parsedUniversalTracks.length === 0}
            className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] hover:opacity-90 disabled:opacity-40"
          >
            {importer.isMatchingExternal ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>{t('playlists.universalImportBtn')}</span>
          </button>
        </div>
      </div>
    );
  }

  const isSoundcloudTab = importer.importTab === 'soundcloud';
  const activeExternalPreview = isSoundcloudTab
    ? importer.soundcloudPreview
    : importer.spotifyPreview;
  const activeExternalError = isSoundcloudTab
    ? importer.soundcloudError
    : importer.spotifyError;
  const activeExternalLoading = isSoundcloudTab
    ? importer.isLoadingSoundcloud
    : importer.isLoadingSpotify;
  const activeExternalUrl = isSoundcloudTab ? importer.soundcloudUrl : importer.spotifyUrl;
  const activeExternalEditableName = isSoundcloudTab
    ? importer.soundcloudEditableName
    : importer.spotifyEditableName;

  if (!activeExternalPreview) {
    return (
      <form
        onSubmit={
          isSoundcloudTab
            ? importer.handleLoadSoundcloudPreview
            : importer.handleLoadSpotifyPreview
        }
        className="space-y-4"
      >
        <div>
          <label className="block text-xs font-mono uppercase tracking-wider text-white/60 mb-1.5">
            {isSoundcloudTab ? t('playlists.soundcloudUrlLabel') : t('playlists.spotifyUrlLabel')}
          </label>
          <input
            type="text"
            value={activeExternalUrl}
            onChange={(e) =>
              isSoundcloudTab
                ? importer.setSoundcloudUrl(e.target.value)
                : importer.setSpotifyUrl(e.target.value)
            }
            placeholder={
              isSoundcloudTab
                ? 'https://soundcloud.com/user/sets/playlist'
                : 'https://open.spotify.com/playlist/...'
            }
            autoFocus
            disabled={activeExternalLoading}
            className="w-full px-3.5 py-2.5 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm text-white placeholder-white/65 focus:outline-none transition-colors disabled:opacity-50"
          />
          <p className="text-xs text-white/65 font-mono mt-1.5">
            {isSoundcloudTab ? t('playlists.soundcloudUrlHint') : t('playlists.spotifyUrlHint')}
          </p>
        </div>

        <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
          <input
            type="checkbox"
            checked={importer.importAutoSync}
            onChange={(e) => importer.setImportAutoSync(e.target.checked)}
            disabled={activeExternalLoading}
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

        {activeExternalError && (
          <div className="p-3 rounded-[var(--radius-md)] bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-300">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{activeExternalError}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={importer.closeImportModal}
            disabled={activeExternalLoading}
            className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors disabled:opacity-40"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            disabled={activeExternalLoading || !activeExternalUrl.trim()}
            className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] disabled:opacity-50 disabled:pointer-events-none"
          >
            {activeExternalLoading ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>
                  {isSoundcloudTab
                    ? t('playlists.loadingSoundcloud')
                    : t('playlists.loadingSpotify')}
                </span>
              </>
            ) : (
              <>
                {isSoundcloudTab ? (
                  <Cloud className="w-3.5 h-3.5" />
                ) : (
                  <Disc3 className="w-3.5 h-3.5" />
                )}
                <span>
                  {isSoundcloudTab
                    ? t('playlists.loadSoundcloudTracks')
                    : t('playlists.loadSpotifyTracks')}
                </span>
              </>
            )}
          </button>
        </div>
      </form>
    );
  }

  const matchPct =
    importer.externalMatchProgress.total > 0
      ? Math.round(
          (importer.externalMatchProgress.done / importer.externalMatchProgress.total) * 100
        )
      : 0;

  return (
    <div className="flex flex-col flex-1 min-h-0 space-y-4">
      <div className="flex items-center gap-3">
        <CoverArt
          seed={hashString(
            !isSoundcloudTab && importer.spotifyPreview?.spotifyId
              ? importer.spotifyPreview.spotifyId
              : activeExternalPreview.title
          )}
          coverUrl={activeExternalPreview.coverUrl}
          size={56}
          className="rounded-[var(--radius-md)] shrink-0"
        />
        <div className="min-w-0 flex-1 space-y-1">
          <input
            type="text"
            value={activeExternalEditableName}
            onChange={(e) =>
              isSoundcloudTab
                ? importer.setSoundcloudEditableName(e.target.value)
                : importer.setSpotifyEditableName(e.target.value)
            }
            disabled={importer.isMatchingExternal}
            className="w-full px-3 py-1.5 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm font-bold text-white focus:outline-none disabled:opacity-60"
          />
          <div className="text-xs font-mono text-white/65 truncate">
            {isSoundcloudTab
              ? `${t('playlists.soundcloudSourceLabel')} • ${formatTracksCount(
                  activeExternalPreview.tracks.length
                )}`
              : `Spotify ${importer.spotifyPreview?.kind || 'playlist'} • ${
                  importer.spotifyPreview?.ownerOrArtist || 'Spotify'
                } • ${formatTracksCount(activeExternalPreview.tracks.length)}`}
          </div>
        </div>
      </div>

      {importer.isMatchingExternal && (
        <div className="p-3 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-active)] space-y-2">
          <div className="flex items-center justify-between text-xs font-mono">
            <span className="text-white flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
              <span>
                {t('playlists.matchingProgress', {
                  matched: importer.externalMatchProgress.matched,
                  total: importer.externalMatchProgress.total,
                  done: importer.externalMatchProgress.done,
                })}
              </span>
            </span>
            <span className="text-[var(--accent)] font-bold">{matchPct}%</span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
            <div
              className="h-full bg-[var(--accent)] transition-all duration-300"
              style={{ width: `${matchPct}%` }}
            />
          </div>
        </div>
      )}

      {activeExternalError && (
        <div className="p-2.5 rounded-[var(--radius-md)] bg-rose-500/10 border border-rose-500/30 flex items-start gap-2 text-xs text-rose-300 shrink-0">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{activeExternalError}</span>
        </div>
      )}

      {!isSoundcloudTab &&
        importer.spotifyPreview?.truncatedBySpotifyLimit &&
        !importer.isMatchingExternal && (
          <div className="p-3 rounded-[var(--radius-md)] bg-amber-500/10 border border-amber-400/35 space-y-2 text-xs text-amber-200 shrink-0">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
              <span>
                {importer.spotifyPreview.totalTracks &&
                importer.spotifyPreview.totalTracks > importer.spotifyPreview.tracks.length
                  ? t('playlists.spotifyTruncatedNotice', {
                      fetched: importer.spotifyPreview.tracks.length,
                      total: importer.spotifyPreview.totalTracks,
                    })
                  : t('playlists.spotifyTruncatedNoticeCap', {
                      fetched: importer.spotifyPreview.tracks.length,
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

      <div className="flex-1 min-h-0 max-h-56 overflow-y-auto space-y-1.5 pr-1">
        {activeExternalPreview.tracks.map((st, idx) => (
          <div
            key={`${importer.importTab}-${idx}-${st.title}`}
            className="flex items-center justify-between gap-2.5 p-2 rounded-[var(--radius-sm)] bg-[var(--surface-2)] border border-[var(--border-subtle)]"
          >
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <span className="font-mono text-xs text-[var(--accent)] w-5 shrink-0">
                {idx + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-white truncate">{st.title}</div>
                <div className="text-xs text-white/65 truncate">{st.artist}</div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {'nativeTrack' in st && st.nativeTrack && (
                <span className="px-1.5 py-0.5 rounded bg-[var(--accent)]/15 border border-[var(--border-active)] font-mono text-xs font-bold text-[var(--accent)]">
                  SC
                </span>
              )}
              {'needsYoutubeMatch' in st && st.needsYoutubeMatch && (
                <span className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/15 font-mono text-xs text-white/70">
                  YT
                </span>
              )}
              {st.durationSec > 0 && (
                <span className="font-mono text-xs text-white/65">
                  {formatTime(st.durationSec)}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      {!importer.isMatchingExternal && (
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
              checked={importer.keepRareAsCatalog}
              onChange={(e) => importer.setKeepRareAsCatalog(e.target.checked)}
              className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" />
                <span>{t('playlists.keepRareTracksLabel')}</span>
              </div>
              <div className="text-xs font-mono text-white/65 mt-0.5">
                {t('playlists.keepRareTracksDesc')}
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
      )}

      <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)] shrink-0">
        {importer.isMatchingExternal ? (
          <button
            type="button"
            onClick={importer.handleCancelExternalMatch}
            className="w-full flex items-center justify-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-xs font-mono font-bold text-rose-200 transition-colors"
          >
            <StopCircle className="w-4 h-4" />
            <span>{t('playlists.cancelImport')}</span>
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => {
                if (isSoundcloudTab) {
                  importer.setSoundcloudPreview(null);
                  importer.setSoundcloudError(null);
                } else {
                  importer.setSpotifyPreview(null);
                  importer.setSpotifyError(null);
                }
              }}
              className="px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors"
            >
              ← {t('common.back')}
            </button>
            <button
              type="button"
              onClick={() =>
                void (isSoundcloudTab
                  ? importer.handleMatchAndImportSoundcloud()
                  : importer.handleMatchAndImportSpotify())
              }
              className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{t('playlists.spotifyMatchBtn')}</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
};
