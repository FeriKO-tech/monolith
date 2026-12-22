import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  AlbumSummary,
  ArtistProfileResponse,
  ArtistSummary,
  fetchArtistProfile,
  NormalizedTrackItem,
} from '@/lib/yt-music-helpers';
import { normalizeArtistForMatch } from '@/lib/artistUtils';
import { getCachedOrCoalesce } from '@/lib/serverCache';
import { enrichTracksFromMetaCache } from '@/lib/trackMetaCache';
import {
  extractSoundCloudUrl,
  fetchSoundCloudArtistProfile,
  isStrictSoundCloudArtistNameMatch,
  SoundCloudArtistProfile,
} from '@/lib/soundcloud';
import { buildVersionAwareDedupeKey, normalizeTextForMatch } from '@/lib/trackMatchScore';
import { isSyntheticArtistRefId } from '@/lib/searchEntityRanking';

type ArtistTrackItem = NormalizedTrackItem | SoundCloudArtistProfile['topTracks'][number];

interface ArtistApiResponse {
  id: string;
  scUserId?: string;
  name: string;
  description: string;
  avatarUrl?: string;
  bannerUrl?: string;
  subscribers?: string;
  followersCount?: number;
  trackCount?: number;
  verified?: boolean;
  permalinkUrl?: string;
  source: 'youtube' | 'soundcloud' | 'merged';
  topTracks: ArtistTrackItem[];
  allTracks?: ArtistTrackItem[];
  albums: AlbumSummary[];
  playlists?: AlbumSummary[];
  relatedArtists: ArtistSummary[];
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

function mapScProfileToArtistResponse(sc: SoundCloudArtistProfile): ArtistApiResponse {
  const albums: AlbumSummary[] = sc.albums.map((a) => ({
    id: a.id,
    title: a.title,
    artist: sc.name,
    year: a.year,
    type: 'Album',
    coverUrl: a.coverUrl,
    subtitle: a.subtitle,
    source: 'soundcloud',
    permalinkUrl: a.permalinkUrl,
    trackCount: a.trackCount,
  }));

  const playlists: AlbumSummary[] = sc.playlists.map((p) => ({
    id: p.id,
    title: p.title,
    artist: sc.name,
    year: p.year,
    type: 'Playlist',
    coverUrl: p.coverUrl,
    subtitle: p.subtitle,
    source: 'soundcloud',
    permalinkUrl: p.permalinkUrl,
    trackCount: p.trackCount,
  }));

  const relatedArtists: ArtistSummary[] = sc.relatedArtists.map((r) => ({
    id: r.id,
    name: r.name,
    subscribers: r.subscribers,
    avatarUrl: r.avatarUrl,
    source: 'soundcloud',
    artistUrl: r.permalinkUrl,
    scUserId: r.scUserId,
  }));

  return {
    id: sc.id,
    scUserId: sc.scUserId,
    name: sc.name,
    description: sc.description || '',
    avatarUrl: sc.avatarUrl,
    bannerUrl: sc.bannerUrl,
    subscribers: sc.subscribers,
    followersCount: sc.followersCount,
    trackCount: sc.trackCount,
    verified: sc.verified,
    permalinkUrl: sc.permalinkUrl,
    source: 'soundcloud',
    topTracks: sc.topTracks,
    allTracks: sc.allTracks,
    albums,
    playlists,
    relatedArtists,
  };
}

function mergeYoutubeAndSoundCloudArtistProfiles(
  yt: ArtistProfileResponse,
  sc: SoundCloudArtistProfile
): ArtistApiResponse {
  const seenTrackIds = new Set<string>();
  const seenVersionKeys = new Set<string>();

  const registerTracks = (list: ArtistTrackItem[]): ArtistTrackItem[] => {
    const out: ArtistTrackItem[] = [];
    for (const tr of list) {
      if (!tr?.id || seenTrackIds.has(tr.id)) continue;
      const key = buildVersionAwareDedupeKey(tr.artist || yt.name, tr.title || '');
      if (key && seenVersionKeys.has(key)) continue;
      seenTrackIds.add(tr.id);
      if (key) seenVersionKeys.add(key);
      out.push(tr);
    }
    return out;
  };

  const ytTop = registerTracks(yt.topTracks || []);
  const scUniqueTop = registerTracks(sc.topTracks || []);
  const scUniqueAll = registerTracks(sc.allTracks || []);

  // Keep YT official top tracks first, weave unique SC top cuts into topTracks (up to 20),
  // and expose full merged discography in allTracks (up to 45)
  const mergedTopTracks = [...ytTop, ...scUniqueTop].slice(0, 20);
  const mergedAllTracks = [...ytTop, ...scUniqueTop, ...scUniqueAll].slice(0, 45);

  const albumTitleSet = new Set<string>();
  const mergedAlbums: AlbumSummary[] = [];
  for (const a of yt.albums || []) {
    const key = normalizeTextForMatch(a.title);
    if (key) albumTitleSet.add(key);
    mergedAlbums.push({ ...a, source: a.source || 'youtube' });
  }
  for (const scAlb of sc.albums || []) {
    const key = normalizeTextForMatch(scAlb.title);
    if (key && albumTitleSet.has(key)) continue;
    if (key) albumTitleSet.add(key);
    mergedAlbums.push({
      id: scAlb.id,
      title: scAlb.title,
      artist: yt.name || sc.name,
      year: scAlb.year,
      type: 'Album',
      coverUrl: scAlb.coverUrl,
      subtitle: scAlb.subtitle,
      source: 'soundcloud',
      permalinkUrl: scAlb.permalinkUrl,
      trackCount: scAlb.trackCount,
    });
  }

  const playlists: AlbumSummary[] = (sc.playlists || []).map((p) => ({
    id: p.id,
    title: p.title,
    artist: sc.name,
    year: p.year,
    type: 'Playlist',
    coverUrl: p.coverUrl,
    subtitle: p.subtitle,
    source: 'soundcloud',
    permalinkUrl: p.permalinkUrl,
    trackCount: p.trackCount,
  }));

  const relatedMap = new Set<string>();
  const mergedRelated: ArtistSummary[] = [];
  for (const r of yt.relatedArtists || []) {
    const key = normalizeTextForMatch(r.name);
    if (key) relatedMap.add(key);
    mergedRelated.push({ ...r, source: r.source || 'youtube' });
  }
  for (const r of sc.relatedArtists || []) {
    const key = normalizeTextForMatch(r.name);
    if (key && relatedMap.has(key)) continue;
    if (key) relatedMap.add(key);
    mergedRelated.push({
      id: r.id,
      name: r.name,
      subscribers: r.subscribers,
      avatarUrl: r.avatarUrl,
      source: 'soundcloud',
      artistUrl: r.permalinkUrl,
      scUserId: r.scUserId,
    });
  }

  return {
    ...yt,
    id: yt.id,
    scUserId: sc.scUserId,
    permalinkUrl: sc.permalinkUrl,
    avatarUrl: yt.avatarUrl || sc.avatarUrl,
    bannerUrl: yt.bannerUrl || sc.bannerUrl,
    description: yt.description || sc.description || '',
    subscribers: yt.subscribers || sc.subscribers,
    followersCount: sc.followersCount,
    trackCount: sc.trackCount,
    verified: sc.verified,
    source: 'merged',
    topTracks: mergedTopTracks,
    allTracks: mergedAllTracks,
    albums: mergedAlbums.slice(0, 24),
    playlists: playlists.slice(0, 20),
    relatedArtists: mergedRelated.slice(0, 14),
  };
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'artist', RATE_LIMITS.artist);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const rawId = (searchParams.get('id') || searchParams.get('artistId') || '').trim();
  const id = isSyntheticArtistRefId(rawId) ? '' : rawId;
  const name = searchParams.get('name')?.trim() || '';
  const rawSource = (searchParams.get('source') || 'auto').trim().toLowerCase();
  const source: 'auto' | 'youtube' | 'soundcloud' =
    rawSource === 'soundcloud' || rawSource === 'youtube' ? rawSource : 'auto';
  const rawArtistUrl = searchParams.get('artistUrl')?.trim() || '';
  const validScArtistUrl = rawArtistUrl ? extractSoundCloudUrl(rawArtistUrl) : null;

  if (!id && !name && !validScArtistUrl) {
    return corsJson({ error: 'Missing artist id or name parameter' }, { status: 400 }, req);
  }

  if (id && !/^[A-Za-z0-9_-]{4,80}$/.test(id)) {
    return corsJson({ error: 'Invalid artist browse id format' }, { status: 400 }, req);
  }

  const normalizedName = name.slice(0, 120);
  const isExplicitSoundCloud =
    source === 'soundcloud' || id.startsWith('sc-user-') || Boolean(validScArtistUrl);
  const cacheNameKey = normalizeArtistForMatch(normalizedName) || normalizedName.toLowerCase();
  const cacheKey = id
    ? `artist:v4:${source}:id:${id}`
    : validScArtistUrl
    ? `artist:v4:sc:url:${validScArtistUrl.toLowerCase()}`
    : `artist:v4:${source}:name:${cacheNameKey}`;

  const { data: profile, cacheStatus } = await getCachedOrCoalesce<ArtistApiResponse | null>(
    'entity',
    cacheKey,
    async () => {
      // 1. SoundCloud-primary path (explicit SC user id / SC permalink URL / source=soundcloud)
      if (isExplicitSoundCloud) {
        const scProfile = await fetchSoundCloudArtistProfile({
          scUserId: id.startsWith('sc-user-') ? id : undefined,
          permalinkUrl: validScArtistUrl || undefined,
          name: normalizedName || undefined,
          signal: req.signal,
        });

        if (scProfile) {
          // If an explicit SoundCloud profile has sparse tracks (< 5), enrich with exact YT Music artist match
          if (
            scProfile.topTracks.length < 5 &&
            scProfile.allTracks.length < 5 &&
            !req.signal.aborted
          ) {
            const lookupName = scProfile.name || normalizedName;
            if (lookupName) {
              const ytEnrich = await fetchArtistProfile({ name: lookupName }).catch(() => null);
              if (
                ytEnrich &&
                isStrictSoundCloudArtistNameMatch(
                  ytEnrich.name,
                  scProfile.name,
                  scProfile.permalinkUrl
                )
              ) {
                return mergeYoutubeAndSoundCloudArtistProfiles(ytEnrich, scProfile);
              }
            }
          }
          return mapScProfileToArtistResponse(scProfile);
        }

        // If explicit SC lookup failed and we have a name, safely fall back to YouTube Music
        if (normalizedName) {
          const ytFallback = await fetchArtistProfile({ name: normalizedName });
          if (ytFallback) {
            return { ...ytFallback, source: 'youtube' as const, playlists: [] };
          }
        }
        return null;
      }

      // 2. YouTube-only path
      if (source === 'youtube') {
        const ytOnly = await fetchArtistProfile({
          id: id || undefined,
          name: normalizedName || undefined,
        });
        return ytOnly ? { ...ytOnly, source: 'youtube' as const, playlists: [] } : null;
      }

      // 3. Auto mode: fetch YouTube Music + SoundCloud (strict name match) in parallel and merge cleanly
      const ytPromise = fetchArtistProfile({
        id: id || undefined,
        name: normalizedName || undefined,
      });
      const scPromise = normalizedName
        ? fetchSoundCloudArtistProfile({
            name: normalizedName,
            signal: req.signal,
          })
        : Promise.resolve(null);

      const [ytSettled, scSettled] = await Promise.allSettled([ytPromise, scPromise]);
      const ytProfile = ytSettled.status === 'fulfilled' ? ytSettled.value : null;
      let scProfile = scSettled.status === 'fulfilled' ? scSettled.value : null;

      // If opened by YT channel ID without `name`, optionally enrich from SC once YT name is known
      if (ytProfile && !scProfile && !normalizedName && ytProfile.name && !req.signal.aborted) {
        scProfile = await fetchSoundCloudArtistProfile({
          name: ytProfile.name,
          signal: req.signal,
        }).catch(() => null);
      }

      if (ytProfile && scProfile) {
        const sameArtist = isStrictSoundCloudArtistNameMatch(
          ytProfile.name,
          scProfile.name,
          scProfile.permalinkUrl
        );
        if (sameArtist) {
          return mergeYoutubeAndSoundCloudArtistProfiles(ytProfile, scProfile);
        }
      }

      if (ytProfile) {
        return {
          ...ytProfile,
          source: 'youtube' as const,
          allTracks: ytProfile.topTracks,
          playlists: [],
        };
      }

      if (scProfile) {
        return mapScProfileToArtistResponse(scProfile);
      }

      return null;
    },
    {
      shouldCache: (val) => val !== null,
    }
  );

  if (!profile) {
    return corsJson({ error: 'Artist profile not found' }, { status: 404 }, req);
  }

  const topTracks = Array.isArray(profile.topTracks)
    ? enrichTracksFromMetaCache(profile.topTracks)
    : [];
  const allTracks = Array.isArray(profile.allTracks)
    ? enrichTracksFromMetaCache(profile.allTracks)
    : undefined;

  const enrichedProfile = {
    ...profile,
    topTracks,
    ...(allTracks ? { allTracks } : {}),
  };

  return corsJson(
    enrichedProfile,
    {
      headers: {
        'X-Cache': cacheStatus,
      },
    },
    req
  );
}
