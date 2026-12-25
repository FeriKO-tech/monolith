'use client';

import React from 'react';
import { Loader2, Play, Quote } from 'lucide-react';
import type { LyricPhraseMatch } from '@/lib/lyricsProvider';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';
import { tokenizeHighlightPhrase } from './discoverHelpers';

interface LyricResultsProps {
  debouncedQuery: string;
  isLyricLoading: boolean;
  lyricResults: LyricPhraseMatch[];
  resolvingLyricId: string | null;
  lyricStatusNotice: string | null;
  onPlayMatch: (match: LyricPhraseMatch) => void;
}

export const LyricResults: React.FC<LyricResultsProps> = ({
  debouncedQuery,
  isLyricLoading,
  lyricResults,
  resolvingLyricId,
  lyricStatusNotice,
  onPlayMatch,
}) => {
  const { t } = useTranslation();

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2">
          <Quote className="w-4 h-4 text-[var(--accent)]" />
          <h2 className="font-display text-xs font-bold uppercase tracking-widest text-white/85">
            {t('discover.byLyricsHeading')}
          </h2>
        </div>
        {lyricStatusNotice && (
          <span className="text-xs font-mono text-amber-300">{lyricStatusNotice}</span>
        )}
      </div>

      {debouncedQuery.trim().length < 3 ? (
        <div className="p-6 rounded-[var(--radius-lg)] glass-panel border border-[var(--border-subtle)] text-center space-y-1.5">
          <Quote className="w-6 h-6 text-[var(--accent)] mx-auto opacity-80" />
          <p className="text-sm font-medium text-white/90">{t('discover.byLyricsHintTitle')}</p>
          <p className="text-xs font-mono text-white/70">{t('discover.byLyricsHintDesc')}</p>
        </div>
      ) : isLyricLoading ? (
        <div className="p-8 rounded-[var(--radius-lg)] glass-panel border border-[var(--border-subtle)] flex items-center justify-center gap-2 text-xs font-mono text-white/75">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
          <span>{t('discover.byLyricsSearching')}</span>
        </div>
      ) : lyricResults.length === 0 ? (
        <div className="p-6 rounded-[var(--radius-lg)] glass-panel border border-[var(--border-subtle)] text-center text-xs font-mono text-white/70">
          {t('discover.byLyricsEmpty', { query: debouncedQuery })}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {lyricResults.map((match) => {
            const isResolving = resolvingLyricId === match.id;
            const segments = match.matchedSnippet
              ? tokenizeHighlightPhrase(match.matchedSnippet, debouncedQuery)
              : [];

            return (
              <button
                key={match.id}
                type="button"
                onClick={() => onPlayMatch(match)}
                disabled={Boolean(resolvingLyricId)}
                className="group p-3.5 rounded-[var(--radius-lg)] glass-panel border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-left transition-all flex items-start gap-3 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <div className="w-10 h-10 rounded-[var(--radius-md)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] flex items-center justify-center shrink-0 group-hover:bg-[var(--accent)] group-hover:text-[var(--accent-foreground)] transition-colors">
                  {isResolving ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Play className="w-4 h-4 fill-current ml-0.5" />
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display font-bold text-sm text-white truncate">
                      {match.title}
                    </span>
                    {match.duration > 0 && (
                      <span className="text-xs font-mono text-white/70 shrink-0 tabular-nums">
                        {formatTime(match.duration)}
                      </span>
                    )}
                  </div>
                  <div className="text-xs font-mono text-white/70 truncate">
                    {match.artist}
                    {match.album ? ` • ${match.album}` : ''}
                  </div>
                  {segments.length > 0 && (
                    <p className="text-xs text-white/80 leading-relaxed line-clamp-2 pt-0.5 italic">
                      «
                      {segments.map((seg, idx) =>
                        seg.highlighted ? (
                          <mark
                            key={idx}
                            className="bg-[var(--accent)]/25 text-[var(--accent)] font-semibold px-0.5 rounded"
                          >
                            {seg.text}
                          </mark>
                        ) : (
                          <React.Fragment key={idx}>{seg.text}</React.Fragment>
                        )
                      )}
                      »
                    </p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
};
