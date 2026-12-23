// ECHOLITH - YouTube Music Paginated Playlists & Recommendation Graph Helpers
import { getAnonymousInnertube } from '../../yt-recommend';
import { upgradeSafeBaseCoverUrl } from '../../coverArt';
import {
  asYtNode,
  LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
  withTimeout,
  type NormalizedTrackItem,
  type YoutubePlaylistPaginatedResult,
  type YtMusicNodeLike,
} from './types';
import {
  buildCatalogFallbackTrackFromYtAlbumItem,
  buildTrackFromYtItem,
  extractText,
  extractThumbnails,
} from './nodeParsers';

const YT_UNAVAILABLE_TITLE_RE = /^\[(?:deleted|private|unavailable)\s+video\]$/i;

export function isUnavailableYtPlaylistItem(rawItem: unknown): boolean {
  const item = asYtNode(rawItem);
  const rawTitle = (
    extractText(item?.title) ||
    extractText(item?.name) ||
    extractText(item?.flex_columns?.[0]?.title) ||
    ''
  ).trim();
  if (!rawTitle) return false;
  return YT_UNAVAILABLE_TITLE_RE.test(rawTitle);
}

/**
 * Fetch up to 600 tracks from a public YouTube / YouTube Music playlist using lightweight
 * anonymous Innertube continuation pagination (zero yt-dlp CPU). Keeps catalog-resolvable
 * tracks when a row has valid title/artist without a playable videoId, and counts truly
 * deleted/private rows in `skippedUnavailableCount`.
 */
export async function fetchYoutubePlaylistPaginated(
  listId: string,
  options?: { maxTracks?: number; maxPages?: number; signal?: AbortSignal }
): Promise<YoutubePlaylistPaginatedResult | null> {
  const cleanId = listId.trim();
  if (!cleanId) return null;

  const maxTracks = Math.max(1, Math.min(600, options?.maxTracks ?? 600));
  const maxPages = Math.max(1, Math.min(10, options?.maxPages ?? 6));

  try {
    const yt = await withTimeout(
      getAnonymousInnertube(),
      LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
      'Innertube init'
    );
    if (options?.signal?.aborted) return null;

    let page: YtMusicNodeLike | null = null;
    try {
      page = asYtNode(
        await withTimeout(yt.music.getPlaylist(cleanId), 4500, 'YTMusic getPlaylist')
      );
    } catch {
      page = null;
    }

    const extractPageItems = (p: YtMusicNodeLike | null): YtMusicNodeLike[] => {
      if (!p || typeof p !== 'object') return [];
      const out: YtMusicNodeLike[] = [];
      if (Array.isArray(p.contents)) out.push(...p.contents);
      if (Array.isArray(p.items)) out.push(...p.items);
      if (Array.isArray(p.videos)) out.push(...p.videos);
      return out;
    };

    if (!page || extractPageItems(page).length === 0) {
      if (options?.signal?.aborted) return null;
      try {
        page = asYtNode(await withTimeout(yt.getPlaylist(cleanId), 4500, 'YouTube getPlaylist'));
      } catch {
        page = null;
      }
    }

    if (!page) return null;

    const header = page.header || page.info || {};
    const playlistName =
      extractText(header?.title) ||
      extractText(page?.info?.title) ||
      'Imported YouTube Playlist';
    const headerThumbs = extractThumbnails(header);
    const infoThumbs = extractThumbnails(page?.info);
    const rawCover = headerThumbs[0] || infoThumbs[0];
    const coverUrl = rawCover ? upgradeSafeBaseCoverUrl(rawCover, 'lg') : undefined;

    const tracks: NormalizedTrackItem[] = [];
    const seenIds = new Set<string>();
    let skippedUnavailableCount = 0;

    const ingestItems = (items: YtMusicNodeLike[]) => {
      for (const item of items) {
        if (tracks.length >= maxTracks) break;
        if (!item || typeof item !== 'object') continue;

        if (isUnavailableYtPlaylistItem(item)) {
          skippedUnavailableCount += 1;
          continue;
        }

        const built =
          buildTrackFromYtItem(item, undefined, playlistName, coverUrl) ||
          buildCatalogFallbackTrackFromYtAlbumItem(item, undefined, playlistName, coverUrl);

        if (!built) {
          const maybeTitle = (
            extractText(item?.title) ||
            extractText(item?.name) ||
            extractText(item?.flex_columns?.[0]?.title) ||
            ''
          ).trim();
          if (maybeTitle) {
            skippedUnavailableCount += 1;
          }
          continue;
        }

        if (seenIds.has(built.id)) continue;
        seenIds.add(built.id);
        tracks.push({
          ...built,
          album: built.album || playlistName,
          tags: Array.from(new Set([...(built.tags || []), 'youtube', 'playlist', 'online'])),
          recommendReason: `From playlist: ${playlistName}`,
        });
      }
    };

    ingestItems(extractPageItems(page));

    let pageCount = 1;
    let currentPage = page;
    while (
      pageCount < maxPages &&
      tracks.length < maxTracks &&
      currentPage?.has_continuation &&
      typeof currentPage.getContinuation === 'function' &&
      !options?.signal?.aborted
    ) {
      pageCount += 1;
      try {
        const nextPage = await withTimeout(
          currentPage.getContinuation(),
          4500,
          `YT playlist continuation p${pageCount}`
        );
        if (!nextPage) break;
        const nextItems = extractPageItems(nextPage);
        if (nextItems.length === 0) break;
        const beforeCount = tracks.length;
        const beforeSkipped = skippedUnavailableCount;
        ingestItems(nextItems);
        currentPage = nextPage;
        if (tracks.length === beforeCount && skippedUnavailableCount === beforeSkipped) {
          break;
        }
      } catch {
        break;
      }
    }

    if (tracks.length === 0) return null;

    return {
      playlistName,
      playlistId: cleanId,
      coverUrl: coverUrl || tracks[0]?.coverUrl,
      tracks,
      skippedUnavailableCount,
    };
  } catch (err) {
    console.warn('[YT PLAYLIST PAGINATED ERROR]', err instanceof Error ? err.message : err);
    return null;
  }
}
