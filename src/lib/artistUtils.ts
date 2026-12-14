// Shared isomorphic helpers for parsing collab artist strings, normalizing artist names,
// and strictly validating artist discography matches / filtering fan-uploaded junk.

const PROTECTED_SINGLE_ARTIST_NAMES = new Set([
  'tyler, the creator',
  'earth, wind & fire',
  'earth, wind and fire',
  'crosby, stills & nash',
  'crosby, stills, nash & young',
  'peter, paul and mary',
  'peter, paul & mary',
  'emerson, lake & palmer',
  'blood, sweat & tears',
  'simon & garfunkel',
  'hall & oates',
  'daryl hall & john oates',
  'above & beyond',
  'chase & status',
  'florence + the machine',
  'florence and the machine',
  'florence & the machine',
  'of mice & men',
  'mumford & sons',
  'tegan and sara',
  'tegan & sara',
  'angus & julia stone',
  'belle & sebastian',
  'belle and sebastian',
  'brooks & dunn',
  'dan + shay',
  'she & him',
  'iron & wine',
  'kool & the gang',
  'sly & the family stone',
  'tom petty & the heartbreakers',
  'nick cave & the bad seeds',
  'bruce springsteen & the e street band',
  'bob marley & the wailers',
  'huey lewis & the news',
  'king gizzard & the lizard wizard',
  'ac/dc',
  'the xx',
  'lil nas x',
  'charli xcx',
  'xxxtentacion',
  'король и шут',
  'я и друг мой грузовик',
  'би-2',
]);

const PROTECTED_ENTITY_REGEXES: Array<{ re: RegExp; placeholder: string; value: string }> = [
  { re: /\btyler,\s*the\s+creator\b/gi, placeholder: '__ART_TYLER__', value: 'Tyler, The Creator' },
  { re: /\bearth,\s*wind\s*(?:&|and)\s*fire\b/gi, placeholder: '__ART_EWF__', value: 'Earth, Wind & Fire' },
  { re: /\bcrosby,\s*stills,\s*nash\s*(?:&|and)\s*young\b/gi, placeholder: '__ART_CSNY__', value: 'Crosby, Stills, Nash & Young' },
  { re: /\bcrosby,\s*stills\s*(?:&|and)\s*nash\b/gi, placeholder: '__ART_CSN__', value: 'Crosby, Stills & Nash' },
  { re: /\bemerson,\s*lake\s*(?:&|and)\s*palmer\b/gi, placeholder: '__ART_ELP__', value: 'Emerson, Lake & Palmer' },
  { re: /\bblood,\s*sweat\s*(?:&|and)\s*tears\b/gi, placeholder: '__ART_BST__', value: 'Blood, Sweat & Tears' },
  { re: /\bsimon\s*&\s*garfunkel\b/gi, placeholder: '__ART_SG__', value: 'Simon & Garfunkel' },
  { re: /\bhall\s*&\s*oates\b/gi, placeholder: '__ART_HO__', value: 'Hall & Oates' },
  { re: /\babove\s*&\s*beyond\b/gi, placeholder: '__ART_AB__', value: 'Above & Beyond' },
  { re: /\bchase\s*&\s*status\b/gi, placeholder: '__ART_CS__', value: 'Chase & Status' },
  { re: /\bflorence\s*(?:\+|&|and)\s*the\s+machine\b/gi, placeholder: '__ART_FATM__', value: 'Florence + The Machine' },
  { re: /\bof\s+mice\s*&\s*men\b/gi, placeholder: '__ART_OMM__', value: 'Of Mice & Men' },
  { re: /\bmumford\s*&\s*sons\b/gi, placeholder: '__ART_MS__', value: 'Mumford & Sons' },
  { re: /\biron\s*&\s*wine\b/gi, placeholder: '__ART_IW__', value: 'Iron & Wine' },
  { re: /\bshe\s*&\s*him\b/gi, placeholder: '__ART_SH__', value: 'She & Him' },
  { re: /\bkool\s*&\s*the\s+gang\b/gi, placeholder: '__ART_KG__', value: 'Kool & The Gang' },
  { re: /\bbob\s+marley\s*&\s*the\s+wailers\b/gi, placeholder: '__ART_BMW__', value: 'Bob Marley & The Wailers' },
  { re: /\bnick\s+cave\s*&\s*the\s+bad\s+seeds\b/gi, placeholder: '__ART_NCBS__', value: 'Nick Cave & The Bad Seeds' },
  { re: /\btom\s+petty\s*&\s*the\s+heartbreakers\b/gi, placeholder: '__ART_TPH__', value: 'Tom Petty & The Heartbreakers' },
  { re: /\bac\s*\/\s*dc\b/gi, placeholder: '__ART_ACDC__', value: 'AC/DC' },
];

const GENERIC_ARTIST_TOKENS = new Set([
  '',
  'unknown',
  'unknown artist',
  'youtube',
  'youtube music',
  'youtube artist',
  'youtube audio',
  'various artists',
  'va',
  'artist',
  'stream audio',
  'audius',
  'local artist',
]);

/**
 * Canonical artist normalization for reliable comparison across Cyrillic/Latin scripts:
 * lowercases, folds ё -> е, strips "- Topic" / "VEVO" / "Official", removes punctuation.
 */
export function normalizeArtistForMatch(raw?: string | null): string {
  if (!raw) return '';
  return String(raw)
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s*-\s*topic\b/gi, '')
    .replace(/\bvevo\b/gi, '')
    .replace(/\bofficial(?:\s+(?:channel|music|artist))?\b/gi, '')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isGenericArtistName(raw?: string | null): boolean {
  const norm = normalizeArtistForMatch(raw);
  return GENERIC_ARTIST_TOKENS.has(norm);
}

/**
 * Splits a multi-artist / collaboration string into individual clickable artist names
 * while preserving well-known band names that legitimately contain commas, "&", or "/".
 */
export function splitCollabArtists(rawArtist?: string | null): string[] {
  const trimmed = (rawArtist || '').replace(/\s+/g, ' ').trim();
  if (!trimmed) return [];

  const lowerExact = trimmed.toLowerCase();
  if (PROTECTED_SINGLE_ARTIST_NAMES.has(lowerExact)) {
    return [trimmed];
  }

  let working = trimmed;
  const restored = new Map<string, string>();
  for (const item of PROTECTED_ENTITY_REGEXES) {
    working = working.replace(item.re, (matched) => {
      restored.set(item.placeholder, matched.trim() || item.value);
      return item.placeholder;
    });
  }

  // Convert parenthesized features like "Artist (feat. Guest)" into split markers
  working = working.replace(
    /[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^\)\]]+)[\)\]]/gi,
    ', $1'
  );

  // Split strictly on clear collaboration separators:
  // commas, semicolons, "feat." / "ft." / "featuring", spaced "&", spaced "x" / "×", spaced "/"
  const rawParts = working.split(
    /\s*(?:,|;)\s*|\s+(?:feat\.?|ft\.?|featuring|&|[x×]|\/)\s+/i
  );

  const out: string[] = [];
  const seen = new Set<string>();
  for (let part of rawParts) {
    part = part.trim();
    if (!part) continue;
    for (const [placeholder, original] of restored.entries()) {
      if (part.includes(placeholder)) {
        part = part.replaceAll(placeholder, original);
      }
    }
    part = part
      .replace(/^[\s,;&/x×-]+|[\s,;&/x×-]+$/gi, '')
      .replace(/\s*-\s*Topic$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!part) continue;

    const key = normalizeArtistForMatch(part);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(part);
  }

  return out.length > 0 ? out : [trimmed];
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks whether a normalized haystack contains a normalized artist target on token boundaries
 * (prevents false substring hits inside unrelated words).
 */
export function containsNormalizedArtistToken(haystackNorm: string, targetNorm: string): boolean {
  if (!haystackNorm || !targetNorm) return false;
  if (haystackNorm === targetNorm) return true;
  if (targetNorm.length < 2) return false;
  const padded = ` ${haystackNorm} `;
  if (padded.includes(` ${targetNorm} `)) return true;
  // Also tolerate Cyrillic hard/soft sign typo variants (e.g. "якоръ" vs "якорь") for >= 4 chars
  if (targetNorm.length >= 4 && /[ъь]/.test(targetNorm)) {
    const foldedHaystack = ` ${haystackNorm.replace(/[ъь]/g, 'ь')} `;
    const foldedTarget = targetNorm.replace(/[ъь]/g, 'ь');
    if (foldedHaystack.includes(` ${foldedTarget} `)) return true;
  }
  return false;
}

/**
 * Strict artist identity match between a YouTube Music artist card name and requested targets.
 */
export function isMatchingArtistProfileName(
  candidateName: string,
  targetNames: string[]
): boolean {
  const candNorm = normalizeArtistForMatch(candidateName);
  if (!candNorm || GENERIC_ARTIST_TOKENS.has(candNorm)) return false;

  for (const rawTarget of targetNames) {
    const targetNorm = normalizeArtistForMatch(rawTarget);
    if (!targetNorm || GENERIC_ARTIST_TOKENS.has(targetNorm)) continue;
    if (candNorm === targetNorm) return true;
    // Allow Cyrillic ъ/ь equivalence (e.g. "ЯКОРЪ" vs "Якорь")
    if (
      targetNorm.length >= 4 &&
      candNorm.replace(/[ъь]/g, 'ь') === targetNorm.replace(/[ъь]/g, 'ь')
    ) {
      return true;
    }
    // Allow exact token match when candidate includes a short descriptor (e.g. "Artist Music")
    if (targetNorm.length >= 4 && containsNormalizedArtistToken(candNorm, targetNorm)) {
      const candWords = candNorm.split(' ').length;
      const targetWords = targetNorm.split(' ').length;
      if (candWords <= targetWords + 1) {
        return true;
      }
    }
  }
  return false;
}

interface FanJunkRule {
  re: RegExp;
  bypassRe: RegExp;
}

const ARTIST_FAN_JUNK_RULES: FanJunkRule[] = [
  { re: /\banime\s+clip\b/i, bypassRe: /\banime\b/i },
  { re: /аниме\s+(?:клип|эдит|нарезк|момент)/i, bypassRe: /аниме/i },
  { re: /\bamv\b/i, bypassRe: /\bamv\b/i },
  { re: /\bgmv\b/i, bypassRe: /\bgmv\b/i },
  { re: /\bcharacters?\s+edit\b/i, bypassRe: /\bedit\b/i },
  { re: /(?:^|[\s\[(|/])(?:anime|tiktok|tik\s*tok|fan|sad|sigma|phonk)?\s*edit\s*(?:\]|\)|\||$)/i, bypassRe: /\bedit\b/i },
  { re: /edit\]/i, bypassRe: /\bedit\b/i },
  { re: /\bjujutsu\s+kaisen\b/i, bypassRe: /\bjujutsu\b/i },
  { re: /\bslowed\b/i, bypassRe: /\bslowed\b/i },
  { re: /\breverb\b/i, bypassRe: /\breverb\b/i },
  { re: /\bnightcore\b/i, bypassRe: /\bnightcore\b/i },
  { re: /\bspeed\s*up\b|\bsped\s*up\b/i, bypassRe: /\bspeed\s*up\b|\bsped\s*up\b/i },
  { re: /\b8d\s*(?:audio|music|version|sound)\b|\(\s*8d\s*\)|\[\s*8d\s*\]/i, bypassRe: /\b8d\b/i },
  { re: /\bbass\s*boost(?:ed)?\b/i, bypassRe: /\bbass\s*boost/i },
  { re: /\bcover\s+by\b|\(\s*cover\s*\)|\[\s*cover\s*\]|кавер\s+на\b/i, bypassRe: /\bcover\b|кавер/i },
  { re: /\bkaraoke\b|караоке/i, bypassRe: /\bkaraoke\b|караоке/i },
  { re: /\breaction\b|реакция|реакція|\breacts?\s+to\b/i, bypassRe: /\breaction\b|реакци|реакці/i },
  { re: /\bfestival\b/i, bypassRe: /\bfestival\b/i },
  { re: /\bdisco\s+of\s+the\s+80/i, bypassRe: /\bdisco\b/i },
  { re: /\b80'?s\s+disco\b|\b80s\s+disco\b/i, bypassRe: /\b80'?s\b|\b80s\b/i },
  { re: /\b(?:best|top|golden|greatest)\s+(?:\d+\s+)?hits\s+of\b/i, bypassRe: /\bhits\b/i },
  { re: /\bmashup\b|мэшап|\bmegamix\b/i, bypassRe: /\bmashup\b|мэшап|\bmegamix\b/i },
  { re: /\b(?:compilation|сборник|подборка)\b/i, bypassRe: /\bcompilation\b|сборник|подборка/i },
];

/**
 * Returns true if a track title or uploader channel looks like fan-made reupload/edit/compilation
 * spam that does not belong on an official artist discography page (unless the artist query itself
 * explicitly contains those terms).
 */
export function isFanJunkTrackForArtist(
  title?: string | null,
  channelOrArtist?: string | null,
  requestedArtistCorpus?: string | null
): boolean {
  const combined = `${title || ''} ${channelOrArtist || ''}`.trim();
  if (!combined) return false;
  const queryNorm = (requestedArtistCorpus || '').toLowerCase();

  // Never misclassify legitimate "Radio Edit" or "Album Edit" as a fan edit
  const sanitized = combined.replace(/\b(?:radio|album|single|clean|short|extended)\s+edit\b/gi, '');

  for (const rule of ARTIST_FAN_JUNK_RULES) {
    if (!rule.re.test(sanitized)) continue;
    if (queryNorm && rule.bypassRe.test(queryNorm)) continue;
    return true;
  }
  return false;
}

const OFFICIAL_DISTRIBUTOR_CHANNEL_RE =
  /(?:\s-\s*topic$|\bvevo\b|\bofficial\b|\brecords?\b|\bmusic\b|\blabel\b|\bdistribut|\bsony\b|\buniversal\b|\bwarner\b|\brhymes\b|\bgazgolder\b|\bblack\s*star\b|\bmeloman\b|\bsoyuz\b|\bэффектив|\bзвезда)/i;

export function isOfficialDistributorChannel(channelName?: string | null): boolean {
  if (!channelName) return false;
  return OFFICIAL_DISTRIBUTOR_CHANNEL_RE.test(channelName.trim());
}

/**
 * Verifies that a fallback search track genuinely belongs to one of `targetArtistNames`.
 * Requires the normalized artist name to appear either in the track's artist/author/channel fields
 * OR strictly as the leading "Artist - Track Title" segment on an official/distributor channel.
 */
export function doesTrackMatchRequestedArtists(params: {
  trackArtist?: string | null;
  rawAuthor?: string | null;
  title?: string | null;
  targetArtistNames: string[];
  isYtMusicSong?: boolean;
}): { matched: boolean; exactArtistField: boolean; matchedCount: number } {
  const targets = Array.from(
    new Set(
      params.targetArtistNames
        .map((n) => normalizeArtistForMatch(n))
        .filter((n) => n.length >= 2 && !GENERIC_ARTIST_TOKENS.has(n))
    )
  );
  if (targets.length === 0) {
    return { matched: false, exactArtistField: false, matchedCount: 0 };
  }

  // 1. Check track.artist (including split collab pieces) and raw channel/author
  const authorCandidates = [
    params.trackArtist || '',
    ...splitCollabArtists(params.trackArtist || ''),
    params.rawAuthor || '',
    ...splitCollabArtists(params.rawAuthor || ''),
  ]
    .map((a) => normalizeArtistForMatch(a))
    .filter((a) => a.length >= 2 && !GENERIC_ARTIST_TOKENS.has(a));

  let matchedCount = 0;
  let exactArtistField = false;

  for (const target of targets) {
    const hitInAuthor = authorCandidates.some((cand) =>
      containsNormalizedArtistToken(cand, target)
    );
    if (hitInAuthor) {
      matchedCount += 1;
      exactArtistField = true;
    }
  }

  if (matchedCount > 0) {
    return { matched: true, exactArtistField, matchedCount };
  }

  // 2. Strict "Artist - Title" match ONLY when uploaded by a Topic/VEVO/official/distributor channel
  // or structured YouTube Music song item
  const rawTitle = (params.title || '').trim();
  const rawChannel = (params.rawAuthor || params.trackArtist || '').trim();
  const trustedUploader =
    Boolean(params.isYtMusicSong) || isOfficialDistributorChannel(rawChannel);

  if (trustedUploader && rawTitle) {
    const dashMatch = rawTitle.match(/^(.+?)\s*[-–—|]\s+(.+)$/);
    if (dashMatch && dashMatch[1]) {
      const titleArtistPart = dashMatch[1];
      const titleArtistCandidates = [
        titleArtistPart,
        ...splitCollabArtists(titleArtistPart),
      ]
        .map((a) => normalizeArtistForMatch(a))
        .filter(Boolean);

      for (const target of targets) {
        if (
          titleArtistCandidates.some((cand) => containsNormalizedArtistToken(cand, target))
        ) {
          matchedCount += 1;
        }
      }

      if (matchedCount > 0) {
        return { matched: true, exactArtistField: false, matchedCount };
      }
    }
  }

  // Last check: explicit regex match for multi-word artist name at very start of official song title
  if (params.isYtMusicSong && rawTitle) {
    const normTitle = normalizeArtistForMatch(rawTitle);
    for (const target of targets) {
      if (target.length >= 4 && new RegExp(`^${escapeRegExp(target)}\\b`, 'i').test(normTitle)) {
        return { matched: true, exactArtistField: false, matchedCount: 1 };
      }
    }
  }

  return { matched: false, exactArtistField: false, matchedCount: 0 };
}
