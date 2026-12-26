// ECHOLITH - Song-Aware 3-Tier Artist & Playlist Ranking for Unified Search
// Tier 1: Main artists of the matched song(s) (and their official/dedicated playlists)
// Tier 2: Collaborator artists who recorded a track with Tier 1 main artists (and their playlists)
// Tier 3: Remaining query-matching artists & music playlists (ordered by real audience, junk filtered)

import { isGenericArtistName, splitCollabArtists } from './artistUtils';
import { normalizeTextForMatch, tokenizeForMatch } from './trackMatchScore';

export interface TrackArtistRef {
  name: string;
  id?: string;
}

export interface SearchRankTrackInput {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
  artistRefs?: TrackArtistRef[];
  coverUrl?: string;
  source?: string;
}

export interface SearchRankArtistInput {
  id: string;
  name: string;
  subscribers?: string;
  avatarUrl?: string;
  source?: 'youtube' | 'soundcloud' | 'merged';
  artistUrl?: string;
  scUserId?: string;
  followersCount?: number;
}

export interface SearchRankPlaylistInput {
  id: string;
  title: string;
  author?: string;
  authorId?: string;
  authorUrl?: string;
  itemCount?: string;
  coverUrl?: string;
  source?: 'youtube' | 'soundcloud';
  permalinkUrl?: string;
  trackCount?: number;
  year?: string;
  isAlbum?: boolean;
}

export interface ExtractedTrackArtist {
  name: string;
  normName: string;
  isPrimary: boolean;
  isFeatured: boolean;
  id?: string;
  artistUrl?: string;
  source?: 'youtube' | 'soundcloud';
  coverUrl?: string;
}

export interface TieredArtistCandidate {
  name: string;
  normName: string;
  id?: string;
  artistUrl?: string;
  source?: 'youtube' | 'soundcloud';
  coverUrl?: string;
  weight: number;
  collabWith?: string[];
}

export interface SongEntityTiers {
  primaryArtists: TieredArtistCandidate[];
  collaboratorArtists: TieredArtistCandidate[];
  needsEnrichment: Array<{
    name: string;
    source: 'youtube' | 'soundcloud' | 'auto';
  }>;
}

const SYNTHETIC_ARTIST_ID_PREFIX = 'artist-ref-';

const EXTRA_GENERIC_ARTIST_RE =
  /^(?:youtube(?:\s*(?:music|audio|artist|creator))?|soundcloud(?:\s*artist)?|audius(?:\s*creator)?|spotify|release|various(?:\s*artists?)?|unknown(?:\s*artist)?|music|audio|official|topic|lyrics?|remix(?:es)?|prod\.?|beats?)$/i;

const JUNK_PLAYLIST_TITLE_RE =
  /(?<![\p{L}\p{N}])(?:baby\s+monkeys?|monkeys?|funny\s+(?:cats?|dogs?|animals?|videos?|moments?)|pranks?|fail(?:s|ure)?\s+compilation|gameplay|walkthrough|let'?s\s+play|full\s+movie|episodes?\s+\d+|podcasts?|breaking\s+news|tutorials?|unboxing|mukbang|cooking|recipes?|daily\s+vlogs?|cartoons?|nursery\s+rhymes?|audiobooks?|lectures?|asmr\s+eating|приколы|мультики|прохождение|подкаст(?:ы)?|рецепты|влог(?:и)?|уроки)(?![\p{L}\p{N}])/iu;

const TITLE_FEAT_RE =
  /(?:[\(\[\{]\s*|\s+)(?:feat\.?|ft\.?|featuring|with|prod\.?\s*(?:by)?|при\s+уч\.?)\s+([^)\]\}\-–—|]+)/gi;

export function isSyntheticArtistRefId(id?: string | null): boolean {
  return Boolean(id && id.startsWith(SYNTHETIC_ARTIST_ID_PREFIX));
}

export function buildSyntheticArtistRefId(name: string): string {
  const norm = normalizeArtistKey(name);
  let h = 2166136261;
  for (let i = 0; i < norm.length; i++) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const slug = norm
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return `${SYNTHETIC_ARTIST_ID_PREFIX}${slug || 'a'}-${(h >>> 0).toString(36)}`;
}

export function normalizeArtistKey(raw: string): string {
  return normalizeTextForMatch(
    (raw || '')
      .replace(/\s*-\s*Topic$/i, '')
      .replace(/\s*VEVO$/i, '')
      .replace(/\s+Official$/i, '')
  );
}

function isUsableArtistName(name: string): boolean {
  const clean = (name || '').trim();
  if (!clean || clean.length < 2) return false;
  if (isGenericArtistName(clean) || EXTRA_GENERIC_ARTIST_RE.test(clean)) return false;
  const norm = normalizeArtistKey(clean);
  return norm.length >= 2 && !EXTRA_GENERIC_ARTIST_RE.test(norm);
}

export function parseAudienceCount(subscribersText?: string, followersCount?: number): number {
  if (typeof followersCount === 'number' && Number.isFinite(followersCount) && followersCount > 0) {
    return Math.round(followersCount);
  }
  if (!subscribersText || typeof subscribersText !== 'string') return 0;
  const normalized = subscribersText.replace(/,/g, '.').replace(/\s+/g, ' ').trim();
  const match = normalized.match(/(\d+(?:\.\d+)?)\s*([kmb]|тыс|млн|тис)?/i);
  if (!match) return 0;
  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const unit = (match[2] || '').toLowerCase();
  if (unit === 'b') return Math.round(num * 1_000_000_000);
  if (unit === 'm' || unit === 'млн') return Math.round(num * 1_000_000);
  if (unit === 'k' || unit === 'тыс' || unit === 'тис') return Math.round(num * 1_000);
  return Math.round(num);
}

export function parsePlaylistTrackCount(itemCount?: string, trackCount?: number): number {
  if (typeof trackCount === 'number' && Number.isFinite(trackCount) && trackCount > 0) {
    return Math.round(trackCount);
  }
  if (!itemCount || typeof itemCount !== 'string') return 0;
  const m = itemCount.match(/(\d+)/);
  return m ? Number.parseInt(m[1], 10) || 0 : 0;
}

export function isJunkNonMusicPlaylist(title?: string, author?: string): boolean {
  const cleanTitle = (title || '').trim();
  if (!cleanTitle) return true;
  if (JUNK_PLAYLIST_TITLE_RE.test(cleanTitle)) return true;
  if (author && /\b(?:news|gaming|kids\s*tv|cartoons?)\b/i.test(author)) return true;
  return false;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks whether `haystack` cleanly mentions `artistNorm` as a whole phrase/token
 * (avoiding false positives for very short names like "ai" inside "rain").
 */
export function textMentionsArtist(haystackRaw: string | undefined, artistNorm: string): boolean {
  if (!haystackRaw || !artistNorm) return false;
  const hay = normalizeTextForMatch(haystackRaw);
  if (!hay) return false;
  if (hay === artistNorm) return true;
  if (artistNorm.length <= 2) {
    return hay.split(' ').includes(artistNorm);
  }
  const re = new RegExp(`(?:^|\\s)${escapeRegExp(artistNorm)}(?:$|\\s)`, 'i');
  return re.test(hay);
}

/**
 * Extracts ordered primary & featured artists from a track (using structured YT artistRefs,
 * SoundCloud artistId/artistUrl, artist string splits, and "(feat. ...)" tags in title).
 */
export function extractTrackArtistEntries(track: SearchRankTrackInput): ExtractedTrackArtist[] {
  const out: ExtractedTrackArtist[] = [];
  const seen = new Set<string>();
  const trackSource: 'youtube' | 'soundcloud' | undefined =
    track.source === 'soundcloud'
      ? 'soundcloud'
      : track.source === 'youtube'
      ? 'youtube'
      : undefined;

  const pushEntry = (
    rawName: string,
    isPrimary: boolean,
    isFeatured: boolean,
    id?: string,
    artistUrl?: string
  ) => {
    const clean = (rawName || '')
      .replace(/\s*-\s*Topic$/i, '')
      .replace(/\s*VEVO$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!isUsableArtistName(clean)) return;
    const normName = normalizeArtistKey(clean);
    if (!normName || seen.has(normName)) return;
    seen.add(normName);
    out.push({
      name: clean,
      normName,
      isPrimary,
      isFeatured,
      ...(id ? { id } : {}),
      ...(artistUrl ? { artistUrl } : {}),
      ...(trackSource ? { source: trackSource } : {}),
      ...(track.coverUrl ? { coverUrl: track.coverUrl } : {}),
    });
  };

  // 1. Prefer structured YouTube Music artistRefs when available (carries exact UC... browseId per artist)
  if (Array.isArray(track.artistRefs) && track.artistRefs.length > 0) {
    track.artistRefs.forEach((ref, idx) => {
      const subParts = splitCollabArtists(ref?.name || '');
      if (subParts.length > 1) {
        subParts.forEach((part, subIdx) => {
          pushEntry(part, idx === 0 && subIdx === 0, false, subIdx === 0 ? ref.id : undefined);
        });
      } else if (ref?.name) {
        pushEntry(ref.name, idx === 0, false, ref.id);
      }
    });
  }

  // 2. Fallback / supplement from track.artist string
  const artistParts = splitCollabArtists(track.artist || '');
  artistParts.forEach((part, idx) => {
    const isSingleOrFirst = idx === 0;
    const canAttachTrackArtistId = isSingleOrFirst && (artistParts.length === 1 || trackSource === 'youtube');
    pushEntry(
      part,
      idx === 0,
      false,
      canAttachTrackArtistId ? track.artistId : undefined,
      canAttachTrackArtistId ? track.artistUrl : undefined
    );
  });

  // 3. Extract featured / prod. collaborators from track.title (e.g. "Pitiful (feat. Artist B)")
  if (track.title) {
    TITLE_FEAT_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = TITLE_FEAT_RE.exec(track.title)) !== null) {
      if (!m[1]) continue;
      const featParts = splitCollabArtists(m[1]);
      for (const fp of featParts) {
        pushEntry(fp, false, true);
      }
    }
  }

  return out;
}

function scoreTrackTitleMatchToQuery(queryNorm: string, queryTokens: string[], titleRaw: string): number {
  const titleNorm = normalizeTextForMatch(titleRaw);
  if (!queryNorm || !titleNorm) return 0;
  if (titleNorm === queryNorm) return 100;
  if (titleNorm.includes(queryNorm)) return 80;
  if (queryNorm.includes(titleNorm) && titleNorm.length >= 3) return 68;
  if (queryTokens.length > 0) {
    const matched = queryTokens.filter((t) => titleNorm.includes(t)).length;
    const ratio = matched / queryTokens.length;
    if (ratio >= 0.6) return Math.round(ratio * 72);
  }
  return 0;
}

/**
 * Extracts Tier 1 (Main Artists of the searched song) and Tier 2 (Collaborators who made
 * a track together with Tier 1 main artists) directly from ranked search tracks + optional
 * main-artist discography tracks.
 */
export function extractSongEntityTiers(params: {
  query: string;
  tracks: SearchRankTrackInput[];
  extraArtistTracks?: SearchRankTrackInput[];
  rawArtists?: SearchRankArtistInput[];
}): SongEntityTiers {
  const { query, tracks, extraArtistTracks = [], rawArtists = [] } = params;
  const queryNorm = normalizeTextForMatch(query);
  const queryTokens = tokenizeForMatch(query);
  if (!queryNorm) {
    return { primaryArtists: [], collaboratorArtists: [], needsEnrichment: [] };
  }

  const primaryMap = new Map<string, TieredArtistCandidate>();
  const collabMap = new Map<string, TieredArtistCandidate>();

  const upsertCandidate = (
    map: Map<string, TieredArtistCandidate>,
    entry: ExtractedTrackArtist,
    weightDelta: number,
    collabPartnerName?: string
  ) => {
    const existing = map.get(entry.normName);
    if (existing) {
      existing.weight += weightDelta;
      if (!existing.id && entry.id) existing.id = entry.id;
      if (!existing.artistUrl && entry.artistUrl) existing.artistUrl = entry.artistUrl;
      if (!existing.coverUrl && entry.coverUrl) existing.coverUrl = entry.coverUrl;
      if (collabPartnerName) {
        const list = existing.collabWith || [];
        if (!list.includes(collabPartnerName)) list.push(collabPartnerName);
        existing.collabWith = list;
      }
      return;
    }
    map.set(entry.normName, {
      name: entry.name,
      normName: entry.normName,
      ...(entry.id ? { id: entry.id } : {}),
      ...(entry.artistUrl ? { artistUrl: entry.artistUrl } : {}),
      ...(entry.source ? { source: entry.source } : {}),
      ...(entry.coverUrl ? { coverUrl: entry.coverUrl } : {}),
      weight: weightDelta,
      ...(collabPartnerName ? { collabWith: [collabPartnerName] } : {}),
    });
  };

  const trackArtistLists = tracks.map((tr) => ({
    track: tr,
    entries: extractTrackArtistEntries(tr),
    titleScore: scoreTrackTitleMatchToQuery(queryNorm, queryTokens, tr.title),
  }));

  // 1. Identify Tier 1 Main Artists from top tracks matching the song (or matching artist directly)
  const songMatchingTracks = trackArtistLists
    .slice(0, 12)
    .filter((item) => item.titleScore >= 45);

  const seedPool =
    songMatchingTracks.length > 0 ? songMatchingTracks.slice(0, 6) : trackArtistLists.slice(0, 5);

  seedPool.forEach((item, rankIdx) => {
    const rankWeight = Math.max(20, 100 - rankIdx * 16) + Math.round(item.titleScore * 0.4);
    const nonFeatured = item.entries.filter((e) => !e.isFeatured);
    const featured = item.entries.filter((e) => e.isFeatured);

    // Primary billed artist(s) on the top song match(es) -> Tier 1
    nonFeatured.forEach((entry, artistIdx) => {
      // On the #1-#2 strongest song matches, co-billed artists (e.g. "Artist A, Artist B")
      // are both main artists of the song; on lower-ranked matches, only the lead artist enters Tier 1
      if (artistIdx === 0 || (rankIdx <= 1 && artistIdx <= 1)) {
        upsertCandidate(primaryMap, entry, artistIdx === 0 ? rankWeight : Math.round(rankWeight * 0.85));
      } else {
        upsertCandidate(collabMap, entry, Math.round(rankWeight * 0.7), nonFeatured[0]?.name);
      }
    });

    // Featured artists directly on the searched song -> Tier 2 (high priority collaborators!)
    for (const feat of featured) {
      upsertCandidate(collabMap, feat, Math.round(rankWeight * 0.9), nonFeatured[0]?.name);
    }
  });

  // Also check if the query itself directly matches a lead artist who appears in tracks
  for (const item of trackArtistLists.slice(0, 10)) {
    for (const entry of item.entries) {
      if (entry.normName === queryNorm || (queryNorm.length >= 4 && entry.normName.includes(queryNorm))) {
        upsertCandidate(primaryMap, entry, 140);
      }
    }
  }

  // Cap Tier 1 to top 4 strongest main artists so random covers further down don't dilute Tier 1
  const primaryArtists = Array.from(primaryMap.values())
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 4);
  const primaryNormSet = new Set(primaryArtists.map((a) => a.normName));

  // Remove any Tier 1 artist from Tier 2 map
  for (const pNorm of primaryNormSet) {
    collabMap.delete(pNorm);
  }

  // 2. Scan ALL tracks (search tracks + optional Phase 2 main-artist tracks) for Tier 2 Collaborators
  // Any artist sharing a track with a Tier 1 Main Artist is a verified collaborator!
  const allTrackSources: Array<{ entries: ExtractedTrackArtist[]; bonus: number }> = [
    ...trackArtistLists.map((t) => ({ entries: t.entries, bonus: 32 })),
    ...extraArtistTracks.map((tr) => ({ entries: extractTrackArtistEntries(tr), bonus: 26 })),
  ];

  for (const { entries, bonus } of allTrackSources) {
    if (entries.length < 2) continue;
    const matchedPrimary = entries.find((e) => primaryNormSet.has(e.normName));
    if (!matchedPrimary) continue;

    for (const coArtist of entries) {
      if (primaryNormSet.has(coArtist.normName)) continue;
      upsertCandidate(collabMap, coArtist, bonus, matchedPrimary.name);
    }
  }

  const collaboratorArtists = Array.from(collabMap.values())
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 8);

  // 3. Determine which top Tier 1 main artists are missing from rawArtists (typical when searching by song title)
  const rawArtistNorms = new Set(
    rawArtists
      .filter((a) => Boolean(a?.name))
      .map((a) => normalizeArtistKey(a.name))
      .filter(Boolean)
  );

  const needsEnrichment: Array<{ name: string; source: 'youtube' | 'soundcloud' | 'auto' }> = [];
  for (const main of primaryArtists.slice(0, 2)) {
    if (!rawArtistNorms.has(main.normName) || collaboratorArtists.length === 0) {
      // Avoid redundant lookup if query itself IS this artist name AND artist card is already present
      const queryIsThisArtist =
        main.normName === queryNorm && rawArtistNorms.has(main.normName);
      if (!queryIsThisArtist) {
        needsEnrichment.push({
          name: main.name,
          source: main.source || 'auto',
        });
      }
    }
  }

  return {
    primaryArtists,
    collaboratorArtists,
    needsEnrichment: needsEnrichment.slice(0, 2),
  };
}

/**
 * Produces the final 3-tier ranked Artists list:
 *   Tier 1: Main artists of the matched song(s)
 *   Tier 2: Collaborator artists who made tracks with Tier 1 main artists
 *   Tier 3: Random / remaining query-matching artists (ordered by real audience, not 1-follower noise first)
 */
export function rankSearchArtistsBySongTiers(params: {
  query: string;
  tracks: SearchRankTrackInput[];
  extraArtistTracks?: SearchRankTrackInput[];
  rawArtists: SearchRankArtistInput[];
  maxTotal?: number;
}): SearchRankArtistInput[] {
  const { query, tracks, extraArtistTracks = [], rawArtists, maxTotal = 12 } = params;
  const queryNorm = normalizeTextForMatch(query);

  // Build deduplicated lookup map of rich raw artist cards (preferring YT + enriching with SC identity)
  const richByNorm = new Map<string, SearchRankArtistInput>();
  const dedupedRaw: SearchRankArtistInput[] = [];

  for (const a of rawArtists) {
    if (!a?.id || !a?.name) continue;
    const key = normalizeArtistKey(a.name);
    if (!key) continue;
    const existing = richByNorm.get(key);
    if (existing) {
      const existingAud = parseAudienceCount(existing.subscribers, existing.followersCount);
      const nextAud = parseAudienceCount(a.subscribers, a.followersCount);
      // Merge SC fields onto YT card, or upgrade if the second card has significantly richer info
      if (a.source === 'soundcloud' && existing.source !== 'soundcloud') {
        existing.scUserId = existing.scUserId || a.scUserId;
        existing.artistUrl = existing.artistUrl || a.artistUrl;
        if (!existing.avatarUrl && a.avatarUrl) existing.avatarUrl = a.avatarUrl;
        if (!existing.subscribers && a.subscribers) existing.subscribers = a.subscribers;
      } else if (nextAud > existingAud) {
        const merged: SearchRankArtistInput = {
          ...existing,
          ...a,
          scUserId: a.scUserId || existing.scUserId,
          artistUrl: a.artistUrl || existing.artistUrl,
          avatarUrl: a.avatarUrl || existing.avatarUrl,
        };
        richByNorm.set(key, merged);
        const idx = dedupedRaw.indexOf(existing);
        if (idx >= 0) dedupedRaw[idx] = merged;
      }
      continue;
    }
    const copy: SearchRankArtistInput = { ...a, source: a.source || 'youtube' };
    richByNorm.set(key, copy);
    dedupedRaw.push(copy);
  }

  if (!queryNorm) {
    return dedupedRaw.slice(0, maxTotal);
  }

  const tiers = extractSongEntityTiers({
    query,
    tracks,
    extraArtistTracks,
    rawArtists: dedupedRaw,
  });

  const out: SearchRankArtistInput[] = [];
  const emittedNorms = new Set<string>();

  const emitTierCandidate = (cand: TieredArtistCandidate) => {
    if (emittedNorms.has(cand.normName)) return;
    emittedNorms.add(cand.normName);
    const rich = richByNorm.get(cand.normName);
    if (rich) {
      out.push({
        ...rich,
        avatarUrl: rich.avatarUrl || cand.coverUrl,
        artistUrl: rich.artistUrl || cand.artistUrl,
      });
      return;
    }
    out.push({
      id: cand.id || buildSyntheticArtistRefId(cand.name),
      name: cand.name,
      avatarUrl: cand.coverUrl,
      source: cand.source || 'youtube',
      ...(cand.artistUrl ? { artistUrl: cand.artistUrl } : {}),
    });
  };

  // Tier 1: Main artists of this song
  for (const main of tiers.primaryArtists) {
    emitTierCandidate(main);
  }

  // Tier 2: Collaborator artists who recorded a track with Tier 1 main artists
  for (const collab of tiers.collaboratorArtists) {
    emitTierCandidate(collab);
  }

  // Tier 3: All remaining random / name-matching artists, sorted by real audience descending
  const tier3Candidates = dedupedRaw
    .filter((a) => {
      const key = normalizeArtistKey(a.name);
      return Boolean(key) && !emittedNorms.has(key);
    })
    .map((artist, idx) => {
      const aud = parseAudienceCount(artist.subscribers, artist.followersCount);
      const nameNorm = normalizeArtistKey(artist.name);
      const exactName = nameNorm === queryNorm ? 1 : 0;
      // Audience dominates Tier 3 so real channels beat 1-follower accounts named after the song
      const audScore = aud > 0 ? Math.log10(aud + 1) * 20 : 0;
      const ytBonus = artist.source === 'youtube' ? 6 : 0;
      const nameBonus = exactName && aud >= 500 ? 18 : exactName ? 4 : 0;
      return { artist, score: audScore + ytBonus + nameBonus, idx };
    })
    .sort((a, b) => b.score - a.score || a.idx - b.idx);

  for (const { artist } of tier3Candidates) {
    const key = normalizeArtistKey(artist.name);
    if (emittedNorms.has(key)) continue;
    emittedNorms.add(key);
    out.push(artist);
    if (out.length >= maxTotal) break;
  }

  return out.slice(0, maxTotal);
}

/**
 * Produces the final 3-tier ranked Playlists list (mirroring Artists):
 *   Tier 1: Playlists connected to Tier 1 Main Artists of the searched song
 *   Tier 2: Playlists connected to Tier 2 Collaborator Artists
 *   Tier 3: Remaining music playlists matching the query (junk non-music playlists filtered out)
 */
export function rankSearchPlaylistsBySongTiers(params: {
  query: string;
  tracks: SearchRankTrackInput[];
  extraArtistTracks?: SearchRankTrackInput[];
  rawPlaylists: SearchRankPlaylistInput[];
  artistTargetedPlaylists?: SearchRankPlaylistInput[];
  collabTargetedPlaylists?: SearchRankPlaylistInput[];
  maxTotal?: number;
}): SearchRankPlaylistInput[] {
  const {
    query,
    tracks,
    extraArtistTracks = [],
    rawPlaylists,
    artistTargetedPlaylists = [],
    collabTargetedPlaylists = [],
    maxTotal = 14,
  } = params;

  const queryNorm = normalizeTextForMatch(query);
  const tiers = extractSongEntityTiers({
    query,
    tracks,
    extraArtistTracks,
  });

  const primaryNorms = tiers.primaryArtists.map((a) => a.normName);
  const collabNorms = tiers.collaboratorArtists.map((a) => a.normName);

  const seenIds = new Set<string>();
  const primaryTargetedIds = new Set<string>();
  const collabTargetedIds = new Set<string>();

  const combined: SearchRankPlaylistInput[] = [];
  for (const pl of artistTargetedPlaylists) {
    if (!pl?.id || seenIds.has(pl.id)) continue;
    if (isJunkNonMusicPlaylist(pl.title, pl.author)) continue;
    seenIds.add(pl.id);
    primaryTargetedIds.add(pl.id);
    combined.push(pl);
  }
  for (const pl of collabTargetedPlaylists) {
    if (!pl?.id || seenIds.has(pl.id)) continue;
    if (isJunkNonMusicPlaylist(pl.title, pl.author)) continue;
    seenIds.add(pl.id);
    collabTargetedIds.add(pl.id);
    combined.push(pl);
  }
  for (const pl of rawPlaylists) {
    if (!pl?.id || seenIds.has(pl.id)) continue;
    if (isJunkNonMusicPlaylist(pl.title, pl.author)) continue;
    seenIds.add(pl.id);
    combined.push(pl);
  }

  if (!queryNorm || combined.length === 0) {
    return combined.slice(0, maxTotal);
  }

  const tier1: Array<{ pl: SearchRankPlaylistInput; score: number; idx: number }> = [];
  const tier2: Array<{ pl: SearchRankPlaylistInput; score: number; idx: number }> = [];
  const tier3: Array<{ pl: SearchRankPlaylistInput; score: number; idx: number }> = [];

  combined.forEach((pl, idx) => {
    const title = pl.title || '';
    const author = pl.author || '';
    const count = parsePlaylistTrackCount(pl.itemCount, pl.trackCount);
    const officialBonus =
      /youtube\s*music|presenting|essentials|this\s*is|best\s*of|top\s*tracks|complete/i.test(
        `${title} ${author}`
      )
        ? 24
        : 0;
    const countScore = count > 0 ? Math.min(20, Math.log10(count + 1) * 10) : 0;
    const queryHitBonus = textMentionsArtist(title, queryNorm) ? 10 : 0;
    const baseScore = officialBonus + countScore + queryHitBonus;

    const explicitPrimaryHit = primaryNorms.some(
      (pNorm) => textMentionsArtist(title, pNorm) || textMentionsArtist(author, pNorm)
    );
    const explicitCollabHit = collabNorms.some(
      (cNorm) => textMentionsArtist(title, cNorm) || textMentionsArtist(author, cNorm)
    );

    if (explicitPrimaryHit) {
      const directArtistBonus = primaryNorms.some((pNorm) => textMentionsArtist(title, pNorm))
        ? 32
        : 26;
      tier1.push({ pl, score: baseScore + directArtistBonus, idx });
      return;
    }

    if (explicitCollabHit) {
      const directCollabBonus = collabNorms.some((cNorm) => textMentionsArtist(title, cNorm))
        ? 24
        : 18;
      tier2.push({ pl, score: baseScore + directCollabBonus, idx });
      return;
    }

    if (primaryTargetedIds.has(pl.id)) {
      tier1.push({ pl, score: baseScore + 10, idx });
      return;
    }

    if (collabTargetedIds.has(pl.id)) {
      tier2.push({ pl, score: baseScore + 8, idx });
      return;
    }

    tier3.push({ pl, score: baseScore, idx });
  });

  const sortBucket = (
    list: Array<{ pl: SearchRankPlaylistInput; score: number; idx: number }>
  ) => list.sort((a, b) => b.score - a.score || a.idx - b.idx).map((e) => e.pl);

  return [...sortBucket(tier1), ...sortBucket(tier2), ...sortBucket(tier3)].slice(0, maxTotal);
}
