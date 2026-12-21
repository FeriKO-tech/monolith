// ECHOLITH — Strict Zero-Dependency Type-Safe Input Validation Schemas for API Boundaries

export interface ValidationIssue {
  path: string;
  message: string;
}

export type ValidationResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; issues: ValidationIssue[] };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITE_CODE_RE = /^[A-Z0-9_-]{3,64}$/;
const DELETE_INVITE_CODE_RE = /^[A-Z0-9_-]{1,64}$/;
const YT_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const SC_TRACK_ID_RE = /^\d{4,16}$/;
const AUDIUS_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const COMPAT_PARAM_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const BYTE_RANGE_PARAM_RE = /^\d+-\d+$/;
const SIG_PARAM_RE = /^[a-zA-Z0-9._~+/=-]{8,256}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function fail(path: string, message: string): ValidationResult<never> {
  return {
    ok: false,
    error: path ? `${path}: ${message}` : message,
    issues: [{ path, message }],
  };
}

function failIssues(issues: ValidationIssue[]): ValidationResult<never> {
  const first = issues[0] ?? { path: '', message: 'Invalid request payload.' };
  return {
    ok: false,
    error: first.path ? `${first.path}: ${first.message}` : first.message,
    issues,
  };
}

function validateOptionalString(
  raw: unknown,
  path: string,
  maxLen: number,
  issues: ValidationIssue[],
  options?: { trim?: boolean }
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    issues.push({ path, message: 'Must be a string.' });
    return undefined;
  }
  const value = options?.trim === false ? raw : raw.trim();
  if (value.length > maxLen) {
    issues.push({ path, message: `Must be at most ${maxLen} characters.` });
    return undefined;
  }
  return value || undefined;
}

function validateOptionalFiniteNumber(
  raw: unknown,
  path: string,
  min: number,
  max: number,
  issues: ValidationIssue[],
  options?: { allowNumericString?: boolean }
): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else if (options?.allowNumericString && typeof raw === 'string') {
    num = Number(raw.trim());
  } else {
    issues.push({ path, message: 'Must be a finite number.' });
    return undefined;
  }
  if (!Number.isFinite(num)) {
    issues.push({ path, message: 'Must be a finite number.' });
    return undefined;
  }
  if (num < min || num > max) {
    issues.push({ path, message: `Must be between ${min} and ${max}.` });
    return undefined;
  }
  return num;
}

function validateStringArray(
  raw: unknown,
  path: string,
  maxItems: number,
  maxItemLen: number,
  issues: ValidationIssue[]
): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    issues.push({ path, message: 'Must be an array of strings.' });
    return [];
  }
  if (raw.length > maxItems) {
    issues.push({ path, message: `Array exceeds maximum length of ${maxItems}.` });
    return [];
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== 'string') {
      issues.push({ path: `${path}[${i}]`, message: 'Item must be a string.' });
      return [];
    }
    if (item.length > maxItemLen) {
      issues.push({
        path: `${path}[${i}]`,
        message: `Item exceeds maximum length of ${maxItemLen} characters.`,
      });
      return [];
    }
    const trimmed = item.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. POST /api/usage/heartbeat
// ---------------------------------------------------------------------------

export interface ValidatedUsageHeartbeat {
  email: string;
  displayName?: string;
  photoUrl?: string;
  deltaActiveSec: number;
  deltaListeningSec: number;
  tracksDelta: number;
  platform: 'web' | 'mobile' | 'desktop';
  newSession: boolean;
}

export function parseUsageHeartbeatBody(body: unknown): ValidationResult<ValidatedUsageHeartbeat> {
  if (!isPlainObject(body)) {
    return fail('', 'Malformed usage heartbeat payload.');
  }

  const issues: ValidationIssue[] = [];

  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!rawEmail || rawEmail.length > 254 || !EMAIL_RE.test(rawEmail)) {
    issues.push({ path: 'email', message: 'Valid email address is required.' });
  }

  const displayName = validateOptionalString(body.displayName, 'displayName', 120, issues)?.slice(
    0,
    80
  );
  const photoUrl = validateOptionalString(body.photoUrl, 'photoUrl', 500, issues)?.slice(0, 400);

  const deltaActiveSec =
    validateOptionalFiniteNumber(body.deltaActiveSec, 'deltaActiveSec', 0, 600, issues, {
      allowNumericString: true,
    }) ?? 0;
  const deltaListeningSec =
    validateOptionalFiniteNumber(body.deltaListeningSec, 'deltaListeningSec', 0, 600, issues, {
      allowNumericString: true,
    }) ?? 0;
  const tracksDelta =
    validateOptionalFiniteNumber(body.tracksDelta, 'tracksDelta', 0, 50, issues, {
      allowNumericString: true,
    }) ?? 0;

  let platform: 'web' | 'mobile' | 'desktop' = 'web';
  if (body.platform !== undefined && body.platform !== null && body.platform !== '') {
    if (body.platform === 'web' || body.platform === 'mobile' || body.platform === 'desktop') {
      platform = body.platform;
    } else {
      issues.push({ path: 'platform', message: 'Must be one of: web, mobile, desktop.' });
    }
  }

  let newSession = false;
  if (body.newSession !== undefined) {
    if (typeof body.newSession !== 'boolean') {
      issues.push({ path: 'newSession', message: 'Must be a boolean.' });
    } else {
      newSession = body.newSession;
    }
  }

  if (issues.length > 0) return failIssues(issues);

  return {
    ok: true,
    data: {
      email: rawEmail,
      ...(displayName ? { displayName } : {}),
      ...(photoUrl ? { photoUrl } : {}),
      deltaActiveSec,
      deltaListeningSec,
      tracksDelta,
      platform,
      newSession,
    },
  };
}

// ---------------------------------------------------------------------------
// 2. POST /api/access/redeem
// ---------------------------------------------------------------------------

export interface ValidatedAccessRedeem {
  code: string;
  email: string;
}

export function parseAccessRedeemBody(body: unknown): ValidationResult<ValidatedAccessRedeem> {
  if (!isPlainObject(body)) {
    return fail('', 'Malformed request body.');
  }

  const issues: ValidationIssue[] = [];

  const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
  if (!code) {
    issues.push({ path: 'code', message: 'Missing invite code.' });
  } else if (!INVITE_CODE_RE.test(code)) {
    issues.push({
      path: 'code',
      message: 'Invite code must be 3-64 alphanumeric, dash, or underscore characters.',
    });
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    issues.push({ path: 'email', message: 'Valid email address is required.' });
  }

  if (issues.length > 0) return failIssues(issues);

  return { ok: true, data: { code, email } };
}

// ---------------------------------------------------------------------------
// 3. POST /api/admin/access
// ---------------------------------------------------------------------------

export type ValidatedAdminAccessMutation =
  | { action: 'addEmail'; email: string }
  | { action: 'removeEmail'; email: string }
  | { action: 'setOpenAccess'; openAccess: boolean }
  | { action: 'createInvite'; label?: string; maxUses: number; expiresAt: number | null }
  | { action: 'deleteInvite'; code: string };

export function parseAdminAccessBody(
  body: unknown
): ValidationResult<ValidatedAdminAccessMutation> {
  if (!isPlainObject(body)) {
    return fail('', 'Malformed request body.');
  }

  const action = typeof body.action === 'string' ? body.action.trim() : '';
  const issues: ValidationIssue[] = [];

  switch (action) {
    case 'addEmail':
    case 'removeEmail': {
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
        return fail('email', 'Enter a valid email address.');
      }
      return { ok: true, data: { action, email } };
    }

    case 'setOpenAccess': {
      if (typeof body.openAccess !== 'boolean') {
        return fail('openAccess', 'Must be a boolean.');
      }
      return { ok: true, data: { action: 'setOpenAccess', openAccess: body.openAccess } };
    }

    case 'createInvite': {
      const label = validateOptionalString(body.label, 'label', 100, issues);
      let maxUses = 1;
      if (body.maxUses !== undefined && body.maxUses !== null) {
        const parsedMax = validateOptionalFiniteNumber(body.maxUses, 'maxUses', 0, 10_000, issues, {
          allowNumericString: true,
        });
        if (parsedMax !== undefined) {
          maxUses = Math.floor(parsedMax);
        }
      }

      let expiresAt: number | null = null;
      if (body.expiresAt !== undefined && body.expiresAt !== null) {
        if (typeof body.expiresAt !== 'number' || !Number.isFinite(body.expiresAt) || body.expiresAt <= 0) {
          issues.push({ path: 'expiresAt', message: 'Must be a positive finite timestamp or null.' });
        } else {
          expiresAt = body.expiresAt;
        }
      }

      if (issues.length > 0) return failIssues(issues);
      return {
        ok: true,
        data: {
          action: 'createInvite',
          ...(label ? { label } : {}),
          maxUses,
          expiresAt,
        },
      };
    }

    case 'deleteInvite': {
      const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
      if (!code || !DELETE_INVITE_CODE_RE.test(code)) {
        return fail('code', 'Valid invite code is required.');
      }
      return { ok: true, data: { action: 'deleteInvite', code } };
    }

    default:
      return fail('action', `Unsupported access action: ${action || 'none'}`);
  }
}

// ---------------------------------------------------------------------------
// 4. POST /api/music/for-you
// ---------------------------------------------------------------------------

export interface ValidatedForYouSeed {
  id: string;
  weight?: number;
  title?: string;
  artist?: string;
}

export interface ValidatedForYouBody {
  seeds: ValidatedForYouSeed[];
  excludeIds: string[];
  excludeKeys: string[];
  libraryIds: string[];
  dislikedIds: string[];
  dislikedArtists: string[];
  favoriteArtists: string[];
  mode: 'wave' | 'discover' | 'night' | 'energy';
  limit: number;
  refresh: boolean;
}

export function parseForYouBody(body: unknown): ValidationResult<ValidatedForYouBody> {
  if (!isPlainObject(body)) {
    return fail('', 'Request body must be a JSON object.');
  }

  const issues: ValidationIssue[] = [];

  const seeds: ValidatedForYouSeed[] = [];
  if (body.seeds !== undefined && body.seeds !== null) {
    if (!Array.isArray(body.seeds)) {
      issues.push({ path: 'seeds', message: 'Must be an array.' });
    } else if (body.seeds.length > 50) {
      issues.push({ path: 'seeds', message: 'Array exceeds maximum length of 50.' });
    } else {
      for (let i = 0; i < body.seeds.length; i++) {
        const item = body.seeds[i];
        if (!isPlainObject(item)) {
          issues.push({ path: `seeds[${i}]`, message: 'Seed item must be an object.' });
          break;
        }
        const rawId = typeof item.id === 'string' ? item.id.trim() : '';
        if (!rawId || rawId.length > 128) {
          issues.push({ path: `seeds[${i}].id`, message: 'Seed id must be a 1-128 char string.' });
          break;
        }
        const weight = validateOptionalFiniteNumber(
          item.weight,
          `seeds[${i}].weight`,
          0,
          100,
          issues,
          { allowNumericString: true }
        );
        const title = validateOptionalString(item.title, `seeds[${i}].title`, 200, issues);
        const artist = validateOptionalString(item.artist, `seeds[${i}].artist`, 160, issues);
        seeds.push({
          id: rawId,
          ...(weight !== undefined ? { weight } : {}),
          ...(title ? { title } : {}),
          ...(artist ? { artist } : {}),
        });
      }
    }
  }

  const excludeIds = validateStringArray(body.excludeIds, 'excludeIds', 500, 128, issues);
  const excludeKeys = validateStringArray(body.excludeKeys, 'excludeKeys', 300, 200, issues);
  const libraryIds = validateStringArray(body.libraryIds, 'libraryIds', 2000, 128, issues);
  const dislikedIds = validateStringArray(body.dislikedIds, 'dislikedIds', 500, 128, issues);
  const dislikedArtists = validateStringArray(
    body.dislikedArtists,
    'dislikedArtists',
    300,
    160,
    issues
  );
  const favoriteArtists = validateStringArray(
    body.favoriteArtists,
    'favoriteArtists',
    200,
    160,
    issues
  );

  let mode: 'wave' | 'discover' | 'night' | 'energy' = 'wave';
  if (body.mode !== undefined && body.mode !== null && body.mode !== '') {
    if (
      body.mode === 'wave' ||
      body.mode === 'discover' ||
      body.mode === 'night' ||
      body.mode === 'energy'
    ) {
      mode = body.mode;
    } else {
      issues.push({ path: 'mode', message: 'Must be one of: wave, discover, night, energy.' });
    }
  }

  const parsedLimit = validateOptionalFiniteNumber(body.limit, 'limit', 1, 50, issues, {
    allowNumericString: true,
  });
  const limit = parsedLimit !== undefined ? Math.max(10, Math.min(30, Math.round(parsedLimit))) : 20;

  let refresh = false;
  if (body.refresh !== undefined) {
    if (typeof body.refresh !== 'boolean') {
      issues.push({ path: 'refresh', message: 'Must be a boolean.' });
    } else {
      refresh = body.refresh;
    }
  }

  if (issues.length > 0) return failIssues(issues);

  return {
    ok: true,
    data: {
      seeds,
      excludeIds,
      excludeKeys,
      libraryIds,
      dislikedIds,
      dislikedArtists,
      favoriteArtists,
      mode,
      limit,
      refresh,
    },
  };
}

// ---------------------------------------------------------------------------
// 5. POST /api/feedback
// ---------------------------------------------------------------------------

export interface ValidatedFeedbackBody {
  category: 'bug' | 'idea';
  message: string;
  contact: string;
  context: {
    platform: string;
    locale: string;
    userEmail: string;
    currentTrack: string;
    appVersion: string;
  };
}

export function parseFeedbackBody(body: unknown): ValidationResult<ValidatedFeedbackBody> {
  if (!isPlainObject(body)) {
    return fail('', 'Invalid JSON body.');
  }

  const issues: ValidationIssue[] = [];

  let category: 'bug' | 'idea' = 'bug';
  if (body.category !== undefined && body.category !== null && body.category !== '') {
    if (body.category === 'bug' || body.category === 'idea') {
      category = body.category;
    } else {
      issues.push({ path: 'category', message: 'Must be either "bug" or "idea".' });
    }
  }

  if (typeof body.message !== 'string') {
    issues.push({ path: 'message', message: 'Message must be between 5 and 1500 characters.' });
  }
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (typeof body.message === 'string' && (message.length < 5 || message.length > 1500)) {
    issues.push({ path: 'message', message: 'Message must be between 5 and 1500 characters.' });
  }

  const contact = validateOptionalString(body.contact, 'contact', 120, issues) || '';

  let platform = '';
  let locale = '';
  let userEmail = '';
  let currentTrack = '';
  let appVersion = '';

  if (body.context !== undefined && body.context !== null) {
    if (!isPlainObject(body.context)) {
      issues.push({ path: 'context', message: 'Must be an object.' });
    } else {
      platform = validateOptionalString(body.context.platform, 'context.platform', 40, issues) || '';
      locale = validateOptionalString(body.context.locale, 'context.locale', 16, issues) || '';
      userEmail =
        validateOptionalString(body.context.userEmail, 'context.userEmail', 160, issues) || '';
      currentTrack =
        validateOptionalString(body.context.currentTrack, 'context.currentTrack', 200, issues) || '';
      appVersion =
        validateOptionalString(body.context.appVersion, 'context.appVersion', 32, issues) || '';
    }
  }

  if (issues.length > 0) return failIssues(issues);

  return {
    ok: true,
    data: {
      category,
      message,
      contact,
      context: {
        platform,
        locale,
        userEmail,
        currentTrack,
        appVersion,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// 6. GET / HEAD /api/music/stream query validation
// ---------------------------------------------------------------------------

export interface ValidatedStreamQuery {
  provider: 'youtube' | 'soundcloud' | 'audius';
  id: string;
  isDownload: boolean;
  quality: 'high' | 'low';
  title?: string;
  artist?: string;
}

export function parseStreamQuery(searchParams: URLSearchParams): ValidationResult<ValidatedStreamQuery> {
  const issues: ValidationIssue[] = [];

  const rawProvider = (searchParams.get('provider') || '').trim().toLowerCase();
  const rawId = (searchParams.get('id') || '').trim();

  if (!rawProvider || !rawId) {
    return fail('', 'Missing provider or id.');
  }

  if (rawProvider !== 'youtube' && rawProvider !== 'soundcloud' && rawProvider !== 'audius') {
    return fail('provider', `Unsupported provider: ${rawProvider}`);
  }

  if (rawId.length > 128) {
    return fail('id', 'Track id exceeds maximum length.');
  }

  if (rawProvider === 'youtube' && !YT_VIDEO_ID_RE.test(rawId)) {
    return fail('id', 'Invalid YouTube video ID.');
  }
  if (rawProvider === 'soundcloud' && !SC_TRACK_ID_RE.test(rawId)) {
    return fail('id', 'Invalid SoundCloud track ID.');
  }
  if (rawProvider === 'audius' && !AUDIUS_ID_RE.test(rawId)) {
    return fail('id', 'Invalid Audius track ID.');
  }

  const rawQuality = (searchParams.get('quality') || '').trim().toLowerCase();
  let quality: 'high' | 'low' = 'high';
  if (rawQuality) {
    if (rawQuality === 'high' || rawQuality === 'low') {
      quality = rawQuality;
    } else {
      issues.push({ path: 'quality', message: 'Must be "high" or "low".' });
    }
  }

  const rawDownload = (searchParams.get('download') || '').trim();
  let isDownload = false;
  if (rawDownload) {
    if (rawDownload === '1' || rawDownload === '0') {
      isDownload = rawDownload === '1';
    } else {
      issues.push({ path: 'download', message: 'Must be "0" or "1".' });
    }
  }

  const rawCompat = (searchParams.get('compat') || '').trim();
  if (rawCompat && !COMPAT_PARAM_RE.test(rawCompat)) {
    issues.push({ path: 'compat', message: 'Invalid compat parameter.' });
  }

  const rawTitle = searchParams.get('title');
  if (rawTitle && rawTitle.length > 240) {
    issues.push({ path: 'title', message: 'Title exceeds maximum length of 240 characters.' });
  }
  const rawArtist = searchParams.get('artist');
  if (rawArtist && rawArtist.length > 240) {
    issues.push({ path: 'artist', message: 'Artist exceeds maximum length of 240 characters.' });
  }

  if (issues.length > 0) return failIssues(issues);

  const title = rawTitle?.trim().slice(0, 120) || undefined;
  const artist = rawArtist?.trim().slice(0, 120) || undefined;

  return {
    ok: true,
    data: {
      provider: rawProvider,
      id: rawId,
      isDownload,
      quality,
      ...(title ? { title } : {}),
      ...(artist ? { artist } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// 7. GET / HEAD /api/music/sc-hls query validation
// ---------------------------------------------------------------------------

export type ValidatedScHlsQuery =
  | {
      mode: 'playlist';
      scId: string;
      ctTag: 'mp4' | 'mp3';
    }
  | {
      mode: 'seg';
      rawTarget: string;
      ctTag: 'mp4' | 'mp3';
      exp: number;
      sig: string;
      brParam: string;
    };

export function parseScHlsQuery(
  searchParams: URLSearchParams,
  options?: { allowMinimalHeadSeg?: boolean }
): ValidationResult<ValidatedScHlsQuery> {
  const mode = (searchParams.get('mode') || 'playlist').trim().toLowerCase();
  if (mode !== 'playlist' && mode !== 'seg') {
    return fail('mode', 'Invalid SoundCloud HLS mode.');
  }

  const rawCt = (searchParams.get('ct') || '').trim().toLowerCase();
  if (rawCt && rawCt !== 'mp4' && rawCt !== 'mp3') {
    return fail('ct', 'Invalid container tag (expected mp4 or mp3).');
  }
  const ctTag: 'mp4' | 'mp3' = rawCt === 'mp3' ? 'mp3' : 'mp4';

  if (mode === 'playlist') {
    const scId = (searchParams.get('id') || '').trim().replace(/^sc-/, '');
    if (!SC_TRACK_ID_RE.test(scId)) {
      return fail('id', 'Invalid SoundCloud track ID.');
    }
    return { ok: true, data: { mode: 'playlist', scId, ctTag } };
  }

  if (options?.allowMinimalHeadSeg) {
    return {
      ok: true,
      data: {
        mode: 'seg',
        rawTarget: (searchParams.get('u') || '').trim(),
        ctTag,
        exp: Number.parseInt(searchParams.get('exp') || '0', 10) || 0,
        sig: (searchParams.get('sig') || '').trim(),
        brParam: (searchParams.get('br') || '').trim(),
      },
    };
  }

  const rawTarget = (searchParams.get('u') || '').trim();
  const rawExp = (searchParams.get('exp') || '').trim();
  const sig = (searchParams.get('sig') || '').trim();
  const brParam = (searchParams.get('br') || '').trim();

  if (!rawTarget || rawTarget.length > 2048) {
    return fail('u', 'Missing or oversized segment target URL.');
  }
  if (!/^\d{1,12}$/.test(rawExp)) {
    return fail('exp', 'Invalid segment expiration timestamp.');
  }
  const exp = Number.parseInt(rawExp, 10);
  if (!Number.isSafeInteger(exp) || exp <= 0) {
    return fail('exp', 'Invalid segment expiration timestamp.');
  }
  if (!SIG_PARAM_RE.test(sig)) {
    return fail('sig', 'Missing or malformed segment signature.');
  }
  if (brParam && !BYTE_RANGE_PARAM_RE.test(brParam)) {
    return fail('br', 'Malformed byte range parameter.');
  }

  return {
    ok: true,
    data: {
      mode: 'seg',
      rawTarget,
      ctTag,
      exp,
      sig,
      brParam,
    },
  };
}
