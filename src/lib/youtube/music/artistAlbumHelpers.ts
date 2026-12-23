// ECHOLITH - YouTube Music Artist Profile, Album Detail & Discography Loaders
import {
  cleanArtistName,
  extractCleanVideoId,
  getAnonymousInnertube,
} from '../../yt-recommend';
import {
  isFanJunkTrackForArtist,
  isGenericArtistName,
  normalizeArtistForMatch,
  splitCollabArtists,
} from '../../artistUtils';
import { normalizeTrackDedupeKey } from '../../trackFilterUtils';
import { upgradeSafeBaseCoverUrl } from '../../coverArt';
import {
  ALBUM_TTL_MS,
  ARTIST_TTL_MS,
  asYtNode,
  getCached,
  getHelperStore,
  getRecordProp,
  LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
  setCached,
  withTimeout,
  type AlbumDetailResponse,
  type AlbumSummary,
  type ArtistProfileResponse,
  type ArtistSummary,
  type NormalizedTrackItem,
  type YtMusicNodeLike,
} from './types';
import {
  buildCatalogFallbackTrackFromYtAlbumItem,
  buildTrackFromYtItem,
  extractBrowseId,
  extractText,
  extractThumbnails,
} from './nodeParsers';
import { fetchArtistFallbackTracks, lookupVerifiedArtist } from './artistFallback';

/**
 * Fetch an Artist profile (header, topTracks, albums, relatedArtists) using anonymous Innertube.
 * Prioritizes verified YouTube Music artist profiles (browseId) and applies strict artist-match
 * and fan-junk filtering on any search fallback so unrelated tracks never pollute discographies.
 */
export async function fetchArtistProfile(params: {
  id?: string;
  name?: string;
}): Promise<ArtistProfileResponse | null> {
  const rawId = params.id?.trim() || '';
  const rawNameInput = params.name?.trim() || '';
  const rawName = rawNameInput ? cleanArtistName(rawNameInput) : '';
  if (!rawId && (!rawName || isGenericArtistName(rawName))) return null;

  const requestedTokens = rawName ? splitCollabArtists(rawName) : [];
  const primaryToken = requestedTokens[0] || rawName;
  const requestedCorpus = [rawName, ...requestedTokens].filter(Boolean).join(' ');

  const store = getHelperStore();
  const normalizedCacheName = normalizeArtistForMatch(rawName) || rawName.toLowerCase();
  const cacheKey = rawId ? `v2:id:${rawId}` : `v2:name:${normalizedCacheName}`;
  const cached = getCached(store.artist, cacheKey);
  if (cached) return cached;

  let resolvedId = rawId;
  let artistName = rawName || 'Artist';
  let description = '';
  let avatarUrl: string | undefined;
  let bannerUrl: string | undefined;
  let subscribers: string | undefined;
  let officialProfileLoaded = false;

  const topTracks: NormalizedTrackItem[] = [];
  const seenTrackIds = new Set<string>();
  const seenTrackKeys = new Set<string>();
  const albums: AlbumSummary[] = [];
  const seenAlbumIds = new Set<string>();
  const relatedArtists: ArtistSummary[] = [];
  const seenRelatedIds = new Set<string>();

  const enrichExistingTrackMeta = (t: NormalizedTrackItem): boolean => {
    if (!seenTrackIds.has(t.id)) return false;
    const existing = topTracks.find((x) => x.id === t.id);
    if (existing) {
      if ((!existing.duration || existing.duration <= 0) && t.duration > 0) {
        existing.duration = t.duration;
      }
      if (!existing.album && t.album) {
        existing.album = t.album;
      }
    }
    return true;
  };

  const pushTrack = (t: NormalizedTrackItem | null) => {
    if (!t) return;
    if (enrichExistingTrackMeta(t)) return;
    const dedupeKey = normalizeTrackDedupeKey(t.artist, t.title);
    if (dedupeKey && seenTrackKeys.has(dedupeKey)) {
      const existingByKey = topTracks.find(
        (x) => normalizeTrackDedupeKey(x.artist, x.title) === dedupeKey
      );
      if (
        existingByKey &&
        (!existingByKey.duration || existingByKey.duration <= 0) &&
        t.duration > 0
      ) {
        existingByKey.duration = t.duration;
      }
      return;
    }
    seenTrackIds.add(t.id);
    if (dedupeKey) seenTrackKeys.add(dedupeKey);
    topTracks.push(t);
  };

  try {
    const yt = await withTimeout(
      getAnonymousInnertube(),
      LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
      'Innertube init'
    );

    // Step 1: Resolve verified YouTube Music browseId (NEVER blindly accept unrelated candidates[0])
    if (!resolvedId && rawName) {
      let matchedArtist = await lookupVerifiedArtist(
        yt,
        rawName,
        requestedTokens.length > 1 ? [rawName, ...requestedTokens] : [rawName]
      );
      if (!matchedArtist && requestedTokens.length > 1 && primaryToken) {
        matchedArtist = await lookupVerifiedArtist(yt, primaryToken, [primaryToken]);
      }
      if (matchedArtist) {
        resolvedId = matchedArtist.id;
        artistName = matchedArtist.name;
        subscribers = matchedArtist.subscribers;
        if (matchedArtist.avatarUrl) avatarUrl = matchedArtist.avatarUrl;
      }
    }

    // Step 2: Load full YouTube Music Artist profile via getArtist(browseId)
    if (resolvedId) {
      try {
        const artistPage = await withTimeout(
          yt.music.getArtist(resolvedId),
          4500,
          'YTMusic getArtist'
        );
        const header = asYtNode(artistPage?.header);
        if (header) {
          const headerName = cleanArtistName(extractText(header.title));
          if (headerName && !isGenericArtistName(headerName)) artistName = headerName;

          const headerDesc = extractText(header.description);
          if (headerDesc) description = headerDesc;

          const headerThumbs = extractThumbnails(header);
          if (headerThumbs.length > 0) {
            bannerUrl = upgradeSafeBaseCoverUrl(headerThumbs[0], 'xl');
            avatarUrl =
              avatarUrl ||
              upgradeSafeBaseCoverUrl(
                headerThumbs[headerThumbs.length - 1] || headerThumbs[0],
                'lg'
              );
          }

          if (!subscribers) {
            subscribers =
              extractText(header.subscription_button?.subscriber_count) ||
              extractText(header.subscription_button?.subscribe_accessibility_label) ||
              undefined;
          }
        }

        const officialSongs: NormalizedTrackItem[] = [];
        const officialVideos: NormalizedTrackItem[] = [];

        const sections = artistPage?.sections || [];
        for (const section of sections) {
          const secNode = asYtNode(section);
          const shelfTitle = extractText(secNode?.title || secNode?.header?.title).toLowerCase();
          const items: YtMusicNodeLike[] = Array.isArray(secNode?.contents)
            ? secNode.contents
            : [];
          const isPlaylistShelf =
            shelfTitle.includes('playlist') ||
            shelfTitle.includes('featured on') ||
            shelfTitle.includes('плейлист');

          for (const item of items) {
            const itemType = String(item?.item_type || '').toLowerCase();
            const hasVideoId = Boolean(
              item?.id &&
                extractCleanVideoId(typeof item.id === 'string' ? item.id : null) &&
                itemType !== 'album' &&
                itemType !== 'artist' &&
                itemType !== 'playlist'
            );

            if (!isPlaylistShelf && (itemType === 'song' || itemType === 'video' || hasVideoId)) {
              const built = buildTrackFromYtItem(item, artistName);
              if (!built) continue;
              if (itemType === 'song') {
                officialSongs.push(built);
              } else if (!isFanJunkTrackForArtist(built.title, built.artist, artistName)) {
                officialVideos.push(built);
              }
              continue;
            }

            if (
              itemType === 'album' ||
              shelfTitle.includes('album') ||
              shelfTitle.includes('single') ||
              shelfTitle.includes('ep')
            ) {
              const albId = extractBrowseId(item);
              const albTitle = extractText(item?.title || item?.name);
              if (albId && albTitle && !seenAlbumIds.has(albId)) {
                seenAlbumIds.add(albId);
                const thumbs = extractThumbnails(item);
                albums.push({
                  id: albId,
                  title: albTitle,
                  artist: artistName,
                  year: item?.year || extractText(item?.subtitle) || undefined,
                  type: itemType === 'album' ? 'Release' : shelfTitle || 'Release',
                  coverUrl: thumbs[0] ? upgradeSafeBaseCoverUrl(thumbs[0], 'lg') : undefined,
                });
              }
              continue;
            }

            if (
              itemType === 'artist' ||
              shelfTitle.includes('fans') ||
              shelfTitle.includes('similar') ||
              shelfTitle.includes('related')
            ) {
              const relId = extractBrowseId(item);
              const relName = cleanArtistName(extractText(item?.title || item?.name));
              if (relId && relName && relId !== resolvedId && !seenRelatedIds.has(relId)) {
                seenRelatedIds.add(relId);
                const thumbs = extractThumbnails(item);
                relatedArtists.push({
                  id: relId,
                  name: relName,
                  subscribers: item?.subscribers || extractText(item?.subtitle) || undefined,
                  avatarUrl: thumbs[0] ? upgradeSafeBaseCoverUrl(thumbs[0], 'lg') : undefined,
                });
              }
            }
          }
        }

        // Prioritize official Songs over Videos
        for (const s of officialSongs) {
          if (topTracks.length < 20) pushTrack(s);
        }
        for (const v of officialVideos) {
          if (topTracks.length < 20) pushTrack(v);
        }

        // Expand top tracks & enrich missing durations via official artist Songs playlist
        if (
          (topTracks.length < 12 || topTracks.some((t) => !t.duration || t.duration <= 0)) &&
          typeof artistPage?.getAllSongs === 'function'
        ) {
          try {
            const allSongs = await withTimeout(artistPage.getAllSongs(), 3000, 'Artist all songs');
            const songItems = asYtNode(allSongs)?.contents || [];
            for (const item of songItems) {
              const built = buildTrackFromYtItem(item, artistName);
              if (!built) continue;
              if (topTracks.length < 20 || seenTrackIds.has(built.id)) {
                pushTrack(built);
              }
            }
          } catch {
            // Optional expansion failed cleanly
          }
        }

        if (topTracks.length > 0 || albums.length > 0) {
          officialProfileLoaded = true;
        }
      } catch (err) {
        console.warn('[ARTIST PROFILE ERROR]', err instanceof Error ? err.message : err);
      }
    }

    // Step 3: Official profile already has tracks -> only backfill missing duration/album metadata
    const needsDurationBackfillOnly =
      officialProfileLoaded &&
      topTracks.length >= 4 &&
      topTracks.some((t) => !t.duration || t.duration <= 0);

    if (needsDurationBackfillOnly && artistName && artistName !== 'Artist') {
      try {
        const songRes = await withTimeout(
          yt.music.search(artistName, { type: 'song' }),
          2800,
          'Artist duration backfill'
        );
        for (const item of songRes?.songs?.contents || []) {
          const built = buildTrackFromYtItem(item, artistName);
          if (built && seenTrackIds.has(built.id)) {
            enrichExistingTrackMeta(built);
          }
        }
      } catch {
        // Optional metadata enrichment failed cleanly
      }
    }

    // Step 4: Strictly-filtered fallback ONLY when official profile is absent or yielded < 4 tracks
    if (!officialProfileLoaded || topTracks.length < 4) {
      const fallbackTracks = await fetchArtistFallbackTracks({
        yt,
        officialProfileLoaded,
        artistName,
        rawName,
        primaryToken,
        requestedTokens,
        requestedCorpus,
        existingTrackCount: topTracks.length,
        seenTrackIds,
        onEnrichExisting: enrichExistingTrackMeta,
      });
      for (const track of fallbackTracks) {
        if (topTracks.length >= 16) break;
        pushTrack(track);
      }
    }
  } catch (err) {
    console.warn('[ARTIST INNERTUBE UNAVAILABLE]', err instanceof Error ? err.message : err);
  }

  if (topTracks.length === 0 && albums.length === 0 && !description) {
    return null;
  }

  if (!avatarUrl && topTracks[0]?.coverUrl) {
    avatarUrl = upgradeSafeBaseCoverUrl(topTracks[0].coverUrl, 'lg');
  }
  if (!bannerUrl) {
    bannerUrl = avatarUrl;
  }

  const profile: ArtistProfileResponse = {
    id: resolvedId || `name:${artistName.toLowerCase()}`,
    name: artistName,
    description,
    avatarUrl,
    bannerUrl,
    subscribers,
    topTracks: topTracks.slice(0, 20),
    albums: albums.slice(0, 16),
    relatedArtists: relatedArtists.slice(0, 12),
  };

  setCached(store.artist, cacheKey, profile, ARTIST_TTL_MS, 250);
  if (resolvedId) {
    setCached(store.artist, `v2:id:${resolvedId}`, profile, ARTIST_TTL_MS, 250);
  }
  return profile;
}

export function extractAlbumPlaylistFallbackId(
  rawAlbum: unknown,
  rawHeader: unknown
): string | null {
  const album = asYtNode(rawAlbum);
  const header = asYtNode(rawHeader);
  const candidates = [
    album?.audio_playlist_id,
    album?.playlist_id,
    header?.audio_playlist_id,
    header?.playlist_id,
    header?.play_button?.endpoint?.payload?.playlistId,
    album?.play_button?.endpoint?.payload?.playlistId,
    header?.buttons?.find?.((b) => b?.endpoint?.payload?.playlistId)?.endpoint?.payload
      ?.playlistId,
  ];
  for (const cand of candidates) {
    if (typeof cand === 'string' && /^[A-Za-z0-9_-]{10,64}$/.test(cand.trim())) {
      return cand.trim();
    }
  }
  const rawUrl = typeof album?.url === 'string' ? album.url : '';
  const urlMatch = rawUrl.match(/[?&]list=([A-Za-z0-9_-]{10,64})/);
  return urlMatch?.[1] || null;
}

export function normalizeAlbumTitleCompare(raw: string): string {
  return (raw || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(
      /[\(\[\{][^)\]}]*(?:deluxe|remaster(?:ed)?|edition|expanded|bonus|explicit|ep|single)[^)\]}]*[\)\]\}]/gi,
      ' '
    )
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Fetch an Album or EP tracklist & metadata via anonymous Innertube.
 * Keeps catalog-resolvable fallback rows for tracks missing `videoId` and falls back to
 * `audio_playlist_id` when album rows are empty.
 */
export async function fetchAlbumDetail(albumId: string): Promise<AlbumDetailResponse | null> {
  const cleanId = albumId.trim();
  if (!cleanId) return null;

  const store = getHelperStore();
  const cacheKey = `v2:${cleanId}`;
  const cached = getCached(store.album, cacheKey);
  if (cached) return cached;

  try {
    const yt = await withTimeout(
      getAnonymousInnertube(),
      LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
      'Innertube init'
    );
    const album = await withTimeout(yt.music.getAlbum(cleanId), 4500, 'YTMusic getAlbum');

    const header = asYtNode(album?.header);
    const title = extractText(header?.title) || 'Album';
    const artist =
      cleanArtistName(extractText(getRecordProp(header?.author, 'name'))) ||
      cleanArtistName(extractText(header?.strapline_text_one)) ||
      cleanArtistName(extractText(header?.subtitle)?.split('•')?.[0]) ||
      'Various Artists';
    const year =
      typeof header?.year === 'string' && header.year.trim()
        ? header.year.trim()
        : extractText(header?.subtitle)?.match(/\b(19|20)\d{2}\b/)?.[0];
    const subtitle =
      extractText(header?.second_subtitle) || extractText(header?.subtitle) || undefined;

    const headerThumbs = extractThumbnails(header);
    const bgThumbs = extractThumbnails(album?.background);
    const rawCover = headerThumbs[0] || bgThumbs[0];
    const coverUrl = rawCover ? upgradeSafeBaseCoverUrl(rawCover, 'lg') : undefined;

    const tracks: NormalizedTrackItem[] = [];
    const seen = new Set<string>();
    const pushItem = (item: unknown) => {
      const normalized =
        buildTrackFromYtItem(item, artist, title, coverUrl) ||
        buildCatalogFallbackTrackFromYtAlbumItem(item, artist, title, coverUrl);
      if (normalized && !seen.has(normalized.id)) {
        seen.add(normalized.id);
        tracks.push(normalized);
      }
    };

    const albumNode = asYtNode(album);
    const rawAlbumItems: unknown[] = [
      ...(Array.isArray(album?.contents) ? album.contents : []),
      ...(Array.isArray(albumNode?.sections)
        ? albumNode.sections.flatMap((s) => (Array.isArray(s?.contents) ? s.contents : []))
        : []),
    ];
    for (const item of rawAlbumItems) {
      pushItem(item);
    }

    if (tracks.length === 0) {
      const fallbackPlaylistId = extractAlbumPlaylistFallbackId(album, header);
      if (fallbackPlaylistId) {
        try {
          const pl = asYtNode(
            await withTimeout(
              yt.music.getPlaylist(fallbackPlaylistId),
              3500,
              'YTMusic getAlbumPlaylist'
            )
          );
          const plItems = [
            ...(Array.isArray(pl?.contents) ? pl.contents : []),
            ...(Array.isArray(pl?.items) ? pl.items : []),
          ];
          for (const item of plItems) {
            pushItem(item);
          }
        } catch {
          // Non-fatal playlist fallback miss
        }
      }
    }

    if (tracks.length === 0) return null;

    const result: AlbumDetailResponse = {
      id: cleanId,
      title,
      artist,
      year,
      subtitle,
      coverUrl: coverUrl || tracks[0]?.coverUrl,
      tracks,
    };

    setCached(store.album, cacheKey, result, ALBUM_TTL_MS, 250);
    return result;
  } catch (err) {
    console.warn('[ALBUM FETCH ERROR]', err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Exact-title YouTube Music album fallback for SoundCloud releases whose tracklists are empty.
 * Only returns tracks when the normalized album title matches strictly.
 */
export async function searchYoutubeMusicAlbumTracksFallback(
  artist: string,
  albumTitle: string
): Promise<NormalizedTrackItem[]> {
  const cleanTitle = (albumTitle || '').trim();
  const cleanArtist = (artist || '').trim();
  const targetTitleNorm = normalizeAlbumTitleCompare(cleanTitle);
  if (!targetTitleNorm) return [];

  try {
    const yt = await withTimeout(
      getAnonymousInnertube(),
      LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
      'Innertube init'
    );
    const query = cleanArtist ? `${cleanArtist} ${cleanTitle}` : cleanTitle;
    const searchRes = asYtNode(
      await withTimeout(
        yt.music.search(query, { type: 'album' }),
        2200,
        'YTMusic search album fallback'
      )
    );

    const candidates: YtMusicNodeLike[] = [];
    if (Array.isArray(searchRes?.albums?.contents)) {
      candidates.push(...searchRes.albums.contents);
    }
    const sections = [
      ...(Array.isArray(searchRes?.contents) ? searchRes.contents : []),
      ...(Array.isArray(searchRes?.results) ? searchRes.results : []),
    ];
    for (const sec of sections) {
      if (Array.isArray(sec?.contents)) {
        candidates.push(...sec.contents);
      }
    }

    const targetArtistNorm = normalizeArtistForMatch(cleanArtist);
    let matchedBrowseId: string | null = null;

    for (const cand of candidates.slice(0, 8)) {
      const browseId = extractBrowseId(cand);
      if (!browseId) continue;
      const candTitle = extractText(cand?.title || cand?.name);
      const candTitleNorm = normalizeAlbumTitleCompare(candTitle);
      if (!candTitleNorm || candTitleNorm !== targetTitleNorm) continue;

      if (targetArtistNorm) {
        const candArtist = cleanArtistName(
          extractText(getRecordProp(cand?.author, 'name')) ||
            (Array.isArray(cand?.artists)
              ? cand.artists.map((a) => extractText(a?.name ?? a)).filter(Boolean).join(', ')
              : '') ||
            extractText(cand?.subtitle)
        );
        const candArtistNorm = normalizeArtistForMatch(candArtist);
        if (
          candArtistNorm &&
          candArtistNorm !== targetArtistNorm &&
          !candArtistNorm.includes(targetArtistNorm) &&
          !targetArtistNorm.includes(candArtistNorm)
        ) {
          continue;
        }
      }

      matchedBrowseId = browseId;
      break;
    }

    if (!matchedBrowseId) return [];
    const detail = await fetchAlbumDetail(matchedBrowseId);
    return detail?.tracks || [];
  } catch {
    return [];
  }
}
