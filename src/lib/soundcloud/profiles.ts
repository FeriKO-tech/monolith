// ECHOLITH - SoundCloud Artist Profiles & Playlist/Album Detail Loaders
import {
  ARTIST_PROFILE_CACHE_MAX,
  ARTIST_PROFILE_CACHE_TTL_MS,
  MAX_SOUNDCLOUD_PLAYLIST_TRACKS,
  PLAYLIST_DETAIL_CACHE_MAX,
  PLAYLIST_DETAIL_CACHE_TTL_MS,
  SC_API_BASE,
  type RawSoundCloudPlaylist,
  type RawSoundCloudTrack,
  type RawSoundCloudUser,
  type SoundCloudArtistProfile,
  type SoundCloudNormalizedTrack,
  type SoundCloudPlaylistDetail,
  type SoundCloudReleaseCard,
  type SoundCloudUserSummary,
} from './types';
import {
  cleanText,
  getScState,
  lruGet,
  lruSet,
  parseSoundCloudNumericId,
} from './state';
import {
  expandSoundCloudShortUrl,
  extractSoundCloudUrl,
  fetchSoundCloudTracksByIds,
  scApiFetchJson,
} from './apiClient';
import {
  classifySoundCloudSetKind,
  extractScYear,
  hydrateSoundCloudPlaylistTracks,
  isStrictSoundCloudArtistNameMatch,
  normalizeScArtistCompare,
  normalizeSoundCloudTrack,
  normalizeSoundCloudUserSummary,
  toSoundCloudReleaseCard,
  upgradeSoundCloudArtworkUrl,
} from './normalizers';

/**
 * Fetch a full SoundCloud artist profile (header, top tracks, all tracks, albums/EPs,
 * playlists/sets, and related artists) via parallel SoundCloud v2 HTTP calls (zero yt-dlp).
 */
export async function fetchSoundCloudArtistProfile(params: {
  scUserId?: string;
  permalinkUrl?: string;
  name?: string;
  signal?: AbortSignal;
}): Promise<SoundCloudArtistProfile | null> {
  const state = getScState();
  const numericId = parseSoundCloudNumericId(params.scUserId, 'sc-user-');
  const validUrl = params.permalinkUrl ? extractSoundCloudUrl(params.permalinkUrl) : null;
  const cleanName = cleanText(params.name);

  const cacheKeys: string[] = [];
  if (numericId) cacheKeys.push(`id:${numericId}`);
  if (validUrl) cacheKeys.push(`url:${validUrl.toLowerCase()}`);
  if (cleanName) cacheKeys.push(`name:${normalizeScArtistCompare(cleanName)}`);

  for (const key of cacheKeys) {
    const hit = lruGet(state.artistProfileCache, key);
    if (hit) return hit;
  }

  let rawUser: RawSoundCloudUser | null = null;

  if (numericId) {
    rawUser = await scApiFetchJson<RawSoundCloudUser>(
      (clientId) =>
        `${SC_API_BASE}/users/${encodeURIComponent(numericId)}?client_id=${encodeURIComponent(
          clientId
        )}`,
      { timeoutMs: 2800, signal: params.signal }
    );
  } else if (validUrl) {
    const expanded = await expandSoundCloudShortUrl(validUrl, {
      timeoutMs: 2500,
      signal: params.signal,
    });
    if (expanded) {
      const resolved = await scApiFetchJson<RawSoundCloudUser>(
        (clientId) =>
          `${SC_API_BASE}/resolve?url=${encodeURIComponent(expanded)}&client_id=${encodeURIComponent(
            clientId
          )}`,
        { timeoutMs: 2800, signal: params.signal }
      );
      if (resolved && resolved.kind === 'user') {
        rawUser = resolved;
      }
    }
  }

  if (!rawUser && cleanName) {
    const searchRes = await scApiFetchJson<{ collection?: RawSoundCloudUser[] }>(
      (clientId) =>
        `${SC_API_BASE}/search/users?q=${encodeURIComponent(cleanName)}&client_id=${encodeURIComponent(
          clientId
        )}&limit=8&linked_partitioning=1`,
      { timeoutMs: 2500, signal: params.signal }
    );
    const candidates = Array.isArray(searchRes?.collection) ? searchRes.collection : [];
    const strictMatches = candidates.filter((u) =>
      isStrictSoundCloudArtistNameMatch(cleanName, u?.username, u?.permalink || u?.permalink_url)
    );
    if (strictMatches.length > 0) {
      strictMatches.sort((a, b) => {
        const aScore =
          (a.verified || a.badges?.verified ? 1_000_000 : 0) +
          (Number(a.followers_count) || 0) +
          (Number(a.track_count) || 0) * 10;
        const bScore =
          (b.verified || b.badges?.verified ? 1_000_000 : 0) +
          (Number(b.followers_count) || 0) +
          (Number(b.track_count) || 0) * 10;
        return bScore - aScore;
      });
      rawUser = strictMatches[0];
    }
  }

  const userSummary = rawUser ? normalizeSoundCloudUserSummary(rawUser) : null;
  if (!userSummary) return null;

  const uid = userSummary.scUserId;
  const cachedByUid = lruGet(state.artistProfileCache, `id:${uid}`);
  if (cachedByUid) {
    for (const key of cacheKeys) {
      lruSet(
        state.artistProfileCache,
        key,
        cachedByUid,
        ARTIST_PROFILE_CACHE_TTL_MS,
        ARTIST_PROFILE_CACHE_MAX
      );
    }
    return cachedByUid;
  }

  const [tracksRes, topTracksRes, playlistsRes, relatedRes] = await Promise.allSettled([
    scApiFetchJson<{ collection?: RawSoundCloudTrack[] }>(
      (clientId) =>
        `${SC_API_BASE}/users/${uid}/tracks?client_id=${encodeURIComponent(
          clientId
        )}&limit=40&linked_partitioning=1`,
      { timeoutMs: 2800, signal: params.signal }
    ),
    scApiFetchJson<{ collection?: RawSoundCloudTrack[] }>(
      (clientId) =>
        `${SC_API_BASE}/users/${uid}/toptracks?client_id=${encodeURIComponent(
          clientId
        )}&limit=20&linked_partitioning=1`,
      { timeoutMs: 2800, signal: params.signal }
    ),
    scApiFetchJson<{ collection?: RawSoundCloudPlaylist[] }>(
      (clientId) =>
        `${SC_API_BASE}/users/${uid}/playlists?client_id=${encodeURIComponent(
          clientId
        )}&limit=25&linked_partitioning=1`,
      { timeoutMs: 2800, signal: params.signal }
    ),
    scApiFetchJson<{ collection?: RawSoundCloudUser[] }>(
      (clientId) =>
        `${SC_API_BASE}/users/${uid}/relatedartists?client_id=${encodeURIComponent(
          clientId
        )}&limit=10&linked_partitioning=1`,
      { timeoutMs: 2500, signal: params.signal }
    ),
  ]);

  const rawAllTracks =
    tracksRes.status === 'fulfilled' && Array.isArray(tracksRes.value?.collection)
      ? tracksRes.value.collection
      : [];
  const rawTopTracks =
    topTracksRes.status === 'fulfilled' && Array.isArray(topTracksRes.value?.collection)
      ? topTracksRes.value.collection
      : [];
  let rawSets =
    playlistsRes.status === 'fulfilled' && Array.isArray(playlistsRes.value?.collection)
      ? playlistsRes.value.collection
      : [];
  const rawRelated =
    relatedRes.status === 'fulfilled' && Array.isArray(relatedRes.value?.collection)
      ? relatedRes.value.collection
      : [];

  // Fallback when /users/:id/playlists returns empty: check split /albums and /playlists_without_albums
  if (rawSets.length === 0 && !params.signal?.aborted) {
    const [albumsFallback, plFallback] = await Promise.allSettled([
      scApiFetchJson<{ collection?: RawSoundCloudPlaylist[] }>(
        (clientId) =>
          `${SC_API_BASE}/users/${uid}/albums?client_id=${encodeURIComponent(
            clientId
          )}&limit=15&linked_partitioning=1`,
        { timeoutMs: 2000, signal: params.signal }
      ),
      scApiFetchJson<{ collection?: RawSoundCloudPlaylist[] }>(
        (clientId) =>
          `${SC_API_BASE}/users/${uid}/playlists_without_albums?client_id=${encodeURIComponent(
            clientId
          )}&limit=15&linked_partitioning=1`,
        { timeoutMs: 2000, signal: params.signal }
      ),
    ]);
    const extraAlbums =
      albumsFallback.status === 'fulfilled' && Array.isArray(albumsFallback.value?.collection)
        ? albumsFallback.value.collection.map((a) => ({ ...a, is_album: true }))
        : [];
    const extraPlaylists =
      plFallback.status === 'fulfilled' && Array.isArray(plFallback.value?.collection)
        ? plFallback.value.collection
        : [];
    rawSets = [...extraAlbums, ...extraPlaylists];
  }

  const normalizeList = (
    items: RawSoundCloudTrack[],
    maxCount: number
  ): SoundCloudNormalizedTrack[] => {
    const out: SoundCloudNormalizedTrack[] = [];
    const seen = new Set<string>();
    for (const raw of items) {
      const norm = normalizeSoundCloudTrack(raw, { allowCatalogFallback: true });
      if (!norm || seen.has(norm.id)) continue;
      const enriched: SoundCloudNormalizedTrack = {
        ...norm,
        artistId: norm.artistId || userSummary.id,
        artistUrl: norm.artistUrl || userSummary.permalinkUrl,
      };
      seen.add(enriched.id);
      out.push(enriched);
      if (out.length >= maxCount) break;
    }
    return out;
  };

  const recentTracks = normalizeList(rawAllTracks, 40);
  const explicitTop = normalizeList(rawTopTracks, 20);

  let topTracks =
    explicitTop.length > 0
      ? explicitTop
      : [...recentTracks]
          .sort((a, b) => (b.playbackCount || 0) - (a.playbackCount || 0))
          .slice(0, 15);

  // Merge allTracks keeping top tracks first then remaining recent tracks (up to 40)
  const allTracksMap = new Map<string, SoundCloudNormalizedTrack>();
  for (const t of topTracks) allTracksMap.set(t.id, t);
  for (const t of recentTracks) {
    if (!allTracksMap.has(t.id)) allTracksMap.set(t.id, t);
  }
  let allTracks = Array.from(allTracksMap.values()).slice(0, 40);

  const albums: SoundCloudReleaseCard[] = [];
  const playlists: SoundCloudReleaseCard[] = [];
  const seenSets = new Set<string>();
  for (const rawSet of rawSets) {
    const card = toSoundCloudReleaseCard(rawSet);
    if (!card || seenSets.has(card.id)) continue;
    seenSets.add(card.id);
    if (classifySoundCloudSetKind(rawSet) === 'album') {
      albums.push(card);
    } else {
      playlists.push(card);
    }
  }

  // Fallback for label/classical SoundCloud pages where /tracks & /toptracks are empty
  // yet the artist has non-empty albums/playlists: pull tracks from the first release (1 fast call).
  if (topTracks.length === 0 && allTracks.length === 0 && !params.signal?.aborted) {
    const firstRelease = albums[0] || playlists[0];
    if (firstRelease) {
      const releaseDetail = await fetchSoundCloudPlaylistByIdOrUrl(firstRelease.id, {
        timeoutMs: 2200,
        signal: params.signal,
        fallbackUrl: firstRelease.permalinkUrl,
      }).catch(() => null);
      if (releaseDetail && releaseDetail.tracks.length > 0) {
        const releaseTracks = releaseDetail.tracks.map((tr) => ({
          ...tr,
          artistId: tr.artistId || userSummary.id,
          artistUrl: tr.artistUrl || userSummary.permalinkUrl,
        }));
        topTracks = releaseTracks.slice(0, 15);
        allTracks = releaseTracks.slice(0, 40);
      }
    }
  }

  const relatedArtists: SoundCloudUserSummary[] = [];
  const seenRel = new Set<string>([userSummary.id]);
  for (const rel of rawRelated) {
    const normRel = normalizeSoundCloudUserSummary(rel);
    if (!normRel || seenRel.has(normRel.id)) continue;
    seenRel.add(normRel.id);
    relatedArtists.push(normRel);
    if (relatedArtists.length >= 10) break;
  }

  const description = cleanText(rawUser?.description || '').slice(0, 500) || undefined;
  const profile: SoundCloudArtistProfile = {
    id: userSummary.id,
    scUserId: userSummary.scUserId,
    name: userSummary.name,
    ...(description ? { description } : {}),
    ...(userSummary.avatarUrl ? { avatarUrl: userSummary.avatarUrl } : {}),
    ...(userSummary.bannerUrl ? { bannerUrl: userSummary.bannerUrl } : {}),
    ...(userSummary.subscribers ? { subscribers: userSummary.subscribers } : {}),
    followersCount: userSummary.followersCount,
    trackCount: userSummary.trackCount,
    verified: userSummary.verified,
    ...(userSummary.permalinkUrl ? { permalinkUrl: userSummary.permalinkUrl } : {}),
    source: 'soundcloud',
    topTracks,
    allTracks,
    albums: albums.slice(0, 20),
    playlists: playlists.slice(0, 20),
    relatedArtists,
  };

  lruSet(
    state.artistProfileCache,
    `id:${uid}`,
    profile,
    ARTIST_PROFILE_CACHE_TTL_MS,
    ARTIST_PROFILE_CACHE_MAX
  );
  for (const key of cacheKeys) {
    lruSet(
      state.artistProfileCache,
      key,
      profile,
      ARTIST_PROFILE_CACHE_TTL_MS,
      ARTIST_PROFILE_CACHE_MAX
    );
  }
  return profile;
}

/**
 * Fetch a full SoundCloud playlist / album / set by `sc-pl-<id>`, numeric ID, or SoundCloud URL.
 * Hydrates stub tracks beyond #5 via `/tracks?ids=...` in batches of 50 (zero yt-dlp).
 */
export async function fetchSoundCloudPlaylistByIdOrUrl(
  idOrUrl: string,
  options?: { timeoutMs?: number; signal?: AbortSignal; fallbackUrl?: string }
): Promise<SoundCloudPlaylistDetail | null> {
  const input = (idOrUrl || '').trim();
  if (!input) return null;

  const state = getScState();
  const numericId = parseSoundCloudNumericId(input, 'sc-pl-');
  const scUrl = !numericId ? extractSoundCloudUrl(input) : null;
  const fallbackScUrl = options?.fallbackUrl ? extractSoundCloudUrl(options.fallbackUrl) : null;
  if (!numericId && !scUrl) return null;

  const cacheKey = numericId ? `id:${numericId}` : `url:${scUrl!.toLowerCase()}`;
  const cached = lruGet(state.playlistDetailCache, cacheKey);
  if (cached) return cached;

  const timeoutMs = Math.min(3500, Math.max(800, options?.timeoutMs ?? 3000));
  let rawPlaylist: RawSoundCloudPlaylist | null = null;

  const resolvePlaylistByUrl = async (
    urlToResolve: string
  ): Promise<RawSoundCloudPlaylist | null> => {
    const expanded = await expandSoundCloudShortUrl(urlToResolve, {
      timeoutMs: 2500,
      signal: options?.signal,
    });
    if (!expanded) return null;
    const resolved = await scApiFetchJson<RawSoundCloudPlaylist>(
      (clientId) =>
        `${SC_API_BASE}/resolve?url=${encodeURIComponent(expanded)}&client_id=${encodeURIComponent(
          clientId
        )}`,
      { timeoutMs, signal: options?.signal }
    );
    return resolved && resolved.kind === 'playlist' ? resolved : null;
  };

  if (numericId) {
    rawPlaylist = await scApiFetchJson<RawSoundCloudPlaylist>(
      (clientId) =>
        `${SC_API_BASE}/playlists/${encodeURIComponent(numericId)}?representation=full&client_id=${encodeURIComponent(
          clientId
        )}`,
      { timeoutMs, signal: options?.signal }
    );
    const hasTracks = Array.isArray(rawPlaylist?.tracks) && rawPlaylist.tracks.length > 0;
    const resolveTargetUrl =
      fallbackScUrl ||
      (typeof rawPlaylist?.permalink_url === 'string' &&
      rawPlaylist.permalink_url.startsWith('https://')
        ? rawPlaylist.permalink_url
        : null);
    if (!hasTracks && resolveTargetUrl && !options?.signal?.aborted) {
      const resolvedFallback = await resolvePlaylistByUrl(resolveTargetUrl);
      if (
        resolvedFallback &&
        Array.isArray(resolvedFallback.tracks) &&
        resolvedFallback.tracks.length > 0
      ) {
        rawPlaylist = resolvedFallback;
      } else if (!rawPlaylist && resolvedFallback) {
        rawPlaylist = resolvedFallback;
      }
    }
  } else if (scUrl) {
    rawPlaylist = await resolvePlaylistByUrl(scUrl);
  }

  if (!rawPlaylist) return null;

  const pid =
    rawPlaylist.id !== undefined && rawPlaylist.id !== null
      ? String(rawPlaylist.id).trim()
      : numericId || '';
  if (!/^\d{3,16}$/.test(pid)) return null;

  const rawItems = Array.isArray(rawPlaylist.tracks)
    ? rawPlaylist.tracks.slice(0, MAX_SOUNDCLOUD_PLAYLIST_TRACKS)
    : [];
  const stubIds: string[] = [];
  for (const item of rawItems) {
    const hasMedia =
      Boolean(item?.title) &&
      Array.isArray(item?.media?.transcodings) &&
      item.media.transcodings.length > 0;
    if (!hasMedia && item?.id !== undefined) {
      stubIds.push(String(item.id));
    }
  }

  const hydratedById = new Map<string, RawSoundCloudTrack>();
  if (stubIds.length > 0) {
    const fetched = await fetchSoundCloudTracksByIds(stubIds, {
      timeoutMs: 4000,
      signal: options?.signal,
    });
    for (const item of fetched) {
      if (item?.id !== undefined) {
        hydratedById.set(String(item.id), item);
      }
    }
  }

  const { tracks, snipTracks } = hydrateSoundCloudPlaylistTracks(rawItems, hydratedById, {
    allowCatalogFallback: true,
  });
  const playlistTitle = cleanText(rawPlaylist.title);
  if (tracks.length === 0 && snipTracks.length === 0 && !playlistTitle) return null;

  const artist =
    cleanText(rawPlaylist.user?.username) ||
    cleanText(rawPlaylist.user?.full_name) ||
    tracks[0]?.artist ||
    'SoundCloud';
  const rawAuthorId =
    rawPlaylist.user?.id !== undefined && rawPlaylist.user?.id !== null
      ? String(rawPlaylist.user.id).trim()
      : '';
  const artistId = /^\d{3,16}$/.test(rawAuthorId) ? `sc-user-${rawAuthorId}` : undefined;
  const artistUrl =
    typeof rawPlaylist.user?.permalink_url === 'string' &&
    rawPlaylist.user.permalink_url.startsWith('https://')
      ? rawPlaylist.user.permalink_url
      : undefined;
  const coverUrl =
    upgradeSoundCloudArtworkUrl(rawPlaylist.artwork_url) ||
    tracks.find((t) => t.coverUrl)?.coverUrl ||
    snipTracks.find((t) => t.coverUrl)?.coverUrl ||
    upgradeSoundCloudArtworkUrl(rawPlaylist.user?.avatar_url);
  const permalinkUrl =
    typeof rawPlaylist.permalink_url === 'string' &&
    rawPlaylist.permalink_url.startsWith('https://')
      ? rawPlaylist.permalink_url
      : scUrl || fallbackScUrl || undefined;
  const year = extractScYear(rawPlaylist);
  const isAlbum = classifySoundCloudSetKind(rawPlaylist) === 'album';
  const subtitleParts = [
    isAlbum ? 'Album' : 'Playlist',
    year,
    `${tracks.length} tracks`,
  ].filter(Boolean);

  const detail: SoundCloudPlaylistDetail = {
    id: `sc-pl-${pid}`,
    scPlaylistId: pid,
    title: playlistTitle || 'SoundCloud Playlist',
    artist,
    ...(artistId ? { artistId } : {}),
    ...(artistUrl ? { artistUrl } : {}),
    ...(year ? { year } : {}),
    subtitle: subtitleParts.join(' · '),
    ...(coverUrl ? { coverUrl } : {}),
    ...(permalinkUrl ? { permalinkUrl } : {}),
    isAlbum,
    source: 'soundcloud',
    tracks,
    snipTracks,
    ...(tracks.length === 0 ? { tracksUnavailable: true } : {}),
  };

  if (tracks.length > 0) {
    lruSet(
      state.playlistDetailCache,
      `id:${pid}`,
      detail,
      PLAYLIST_DETAIL_CACHE_TTL_MS,
      PLAYLIST_DETAIL_CACHE_MAX
    );
    lruSet(
      state.playlistDetailCache,
      cacheKey,
      detail,
      PLAYLIST_DETAIL_CACHE_TTL_MS,
      PLAYLIST_DETAIL_CACHE_MAX
    );
  }
  return detail;
}
