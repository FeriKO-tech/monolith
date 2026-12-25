'use client';

import { useCallback, useEffect, useState } from 'react';
import { useMonolithStore, type TrackItem } from '@/lib/store';
import type { LyricPhraseMatch } from '@/lib/lyricsProvider';
import {
  buildSpotifySearchQueries,
  pickBestTrackMatch,
  pickBestYouTubeMatch,
} from '@/lib/spotifyMatch';
import {
  hasReachableStreamNodeCandidate,
  searchMusicWithCache,
} from '@/lib/streamNode';
import { searchAudiusDirect } from '@/lib/directProviders';
import { useTranslation } from '@/lib/i18n';

const EMPTY_LYRIC_RESULTS: LyricPhraseMatch[] = [];

export interface UseLyricSearchParams {
  debouncedQuery: string;
  searchSubmitNonce: number;
}

export function useLyricSearch({
  debouncedQuery,
  searchSubmitNonce,
}: UseLyricSearchParams) {
  const { t } = useTranslation();
  const playTrack = useMonolithStore((s) => s.playTrack);

  const [lyricSearchMode, setLyricSearchMode] = useState(false);
  const [lyricFetchState, setLyricFetchState] = useState<{
    reqKey: string;
    results: LyricPhraseMatch[];
  }>({ reqKey: '', results: EMPTY_LYRIC_RESULTS });
  const [resolvingLyricId, setResolvingLyricId] = useState<string | null>(null);
  const [lyricStatusNoticeEntry, setLyricStatusNoticeEntry] = useState<{
    reqKey: string;
    message: string | null;
  }>({ reqKey: '', message: null });

  const activeLyricReqKey =
    lyricSearchMode && debouncedQuery.trim().length >= 3
      ? `${debouncedQuery.trim()}::${searchSubmitNonce}`
      : '';

  const lyricResults =
    activeLyricReqKey && lyricFetchState.reqKey === activeLyricReqKey
      ? lyricFetchState.results
      : EMPTY_LYRIC_RESULTS;

  const isLyricLoading = Boolean(
    activeLyricReqKey && lyricFetchState.reqKey !== activeLyricReqKey
  );

  const lyricStatusNotice =
    lyricStatusNoticeEntry.reqKey === activeLyricReqKey
      ? lyricStatusNoticeEntry.message
      : null;

  const setLyricStatusNotice = useCallback(
    (message: string | null) => {
      setLyricStatusNoticeEntry({ reqKey: activeLyricReqKey, message });
    },
    [activeLyricReqKey]
  );

  useEffect(() => {
    if (!activeLyricReqKey) return;
    const clean = debouncedQuery.trim();

    const controller = new AbortController();
    let cancelled = false;

    void import('@/lib/lyricsProvider')
      .then(({ searchTracksByLyricPhrase }) =>
        searchTracksByLyricPhrase(clean, controller.signal)
      )
      .then((matches) => {
        if (cancelled || controller.signal.aborted) return;
        setLyricFetchState({ reqKey: activeLyricReqKey, results: matches });
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) {
          setLyricFetchState({ reqKey: activeLyricReqKey, results: EMPTY_LYRIC_RESULTS });
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeLyricReqKey, debouncedQuery]);

  const handlePlayLyricMatch = useCallback(
    async (match: LyricPhraseMatch) => {
      if (resolvingLyricId) return;
      setResolvingLyricId(match.id);
      setLyricStatusNotice(null);
      try {
        const preview = {
          title: match.title,
          artist: match.artist,
          durationSec: match.duration || 0,
        };
        const queries = buildSpotifySearchQueries(preview);

        let best: TrackItem | null = null;
        if (hasReachableStreamNodeCandidate()) {
          try {
            const primaryRes = await searchMusicWithCache({
              query: queries.primary,
              provider: 'youtube',
              filter: 'tracks',
              timeoutMs: 7000,
            });
            best = pickBestYouTubeMatch(preview, primaryRes.tracks);
            if (!best && queries.fallback) {
              const fbRes = await searchMusicWithCache({
                query: queries.fallback,
                provider: 'youtube',
                filter: 'tracks',
                timeoutMs: 7000,
              });
              best =
                pickBestYouTubeMatch(preview, fbRes.tracks, { relaxed: true }) ||
                fbRes.tracks[0] ||
                null;
            }
            if (!best && primaryRes.tracks.length > 0) {
              best =
                pickBestYouTubeMatch(preview, primaryRes.tracks, { relaxed: true }) ||
                primaryRes.tracks[0];
            }
            if (!best) {
              const scRes = await searchMusicWithCache({
                query: queries.primary,
                provider: 'soundcloud',
                filter: 'tracks',
                timeoutMs: 6500,
              });
              best =
                pickBestTrackMatch(preview, scRes.tracks, {
                  provider: 'soundcloud',
                  relaxed: true,
                }) || null;
            }
          } catch {
            // Fall through to Audius direct if stream node failed
          }
        }

        if (!best) {
          const direct = await searchAudiusDirect(queries.primary, 8);
          best = pickBestYouTubeMatch(preview, direct, { relaxed: true }) || direct[0] || null;
        }

        if (best) {
          await playTrack(best, 0, [best]);
        } else {
          setLyricStatusNotice(t('discover.lyricAudioNotFound'));
        }
      } catch {
        setLyricStatusNotice(t('discover.lyricAudioNotFound'));
      } finally {
        setResolvingLyricId(null);
      }
    },
    [playTrack, resolvingLyricId, setLyricStatusNotice, t]
  );

  return {
    lyricSearchMode,
    setLyricSearchMode,
    lyricResults,
    isLyricLoading,
    resolvingLyricId,
    lyricStatusNotice,
    setLyricStatusNotice,
    handlePlayLyricMatch,
  };
}
