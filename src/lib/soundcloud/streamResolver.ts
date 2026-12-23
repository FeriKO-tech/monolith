// ECHOLITH - SoundCloud Go+ SNIP Filter, Transcoding Ranking & Stream Resolver
import {
  MAX_TRACK_DURATION_MS,
  META_CACHE_MAX,
  META_CACHE_TTL_MS,
  MIN_TRACK_DURATION_MS,
  SC_API_BASE,
  STREAM_CACHE_MAX,
  STREAM_CACHE_TTL_MS,
  type RawSoundCloudTrack,
  type ResolvedSoundCloudStream,
  type SoundCloudCachedMeta,
  type SoundCloudTranscoding,
} from './types';
import { getScState, isValidSoundCloudTrackId, lruGet, lruSet } from './state';
import { scApiFetchJsonDetailed } from './apiClient';

function getTranscodingBaseMime(tr: SoundCloudTranscoding): string {
  return (tr.format?.mime_type || '').split(';')[0].trim().toLowerCase();
}

function extractTranscodingKbps(tr: SoundCloudTranscoding): number {
  const preset = (tr.preset || '').toLowerCase();
  const presetMatch = preset.match(/(\d{2,3})k\b/);
  if (presetMatch) return Number.parseInt(presetMatch[1], 10) || 0;
  const urlMatch = (tr.url || '').toLowerCase().match(/(?:aac|mp3|opus)_(\d{2,3})k/);
  if (urlMatch) return Number.parseInt(urlMatch[1], 10) || 0;
  return 0;
}

export function isUnsupportedSoundCloudTranscoding(tr: SoundCloudTranscoding): boolean {
  if (!tr || typeof tr.url !== 'string' || !tr.url.startsWith('https://')) return true;
  if (tr.snipped === true) return true;

  const proto = (tr.format?.protocol || '').trim().toLowerCase();
  if (proto !== 'progressive' && proto !== 'hls') return true;

  const rawMime = (tr.format?.mime_type || '').trim().toLowerCase();
  const baseMime = getTranscodingBaseMime(tr);
  const preset = (tr.preset || '').trim().toLowerCase();

  // Exclude broken/unsupported adaptive presets (e.g. abr_sq / audio/mpegurl which return 404)
  if (
    baseMime === 'audio/mpegurl' ||
    rawMime.includes('mpegurl') ||
    preset === 'abr_sq' ||
    preset.startsWith('abr_')
  ) {
    return true;
  }

  return false;
}

function scoreTranscodingPriority(tr: SoundCloudTranscoding): { tier: number; kbps: number } {
  const proto = (tr.format?.protocol || '').trim().toLowerCase();
  const rawMime = (tr.format?.mime_type || '').trim().toLowerCase();
  const baseMime = getTranscodingBaseMime(tr);
  const preset = (tr.preset || '').trim().toLowerCase();
  const kbps = extractTranscodingKbps(tr);

  // 1. progressive + audio/mpeg
  if (proto === 'progressive' && baseMime === 'audio/mpeg') {
    return { tier: 1, kbps: kbps || 128 };
  }

  // 2. hls + audio/mp4 with aac_160k (or highest-bitrate >=128k mp4a)
  if (proto === 'hls' && baseMime === 'audio/mp4') {
    const isHighBitrateMp4 =
      preset === 'aac_160k' ||
      kbps >= 128 ||
      (kbps === 0 && rawMime.includes('mp4a') && !preset.includes('96') && !preset.includes('64'));
    if (isHighBitrateMp4) {
      return { tier: 2, kbps: kbps || 160 };
    }
  }

  // 3. hls + audio/mpeg
  if (proto === 'hls' && baseMime === 'audio/mpeg') {
    return { tier: 3, kbps: kbps || 128 };
  }

  // 4. hls + audio/mp4 (aac_96k / any other audio/mp4)
  if (proto === 'hls' && baseMime === 'audio/mp4') {
    return { tier: 4, kbps: kbps || 96 };
  }

  // 5. hls + audio/ogg
  if (proto === 'hls' && baseMime === 'audio/ogg') {
    return { tier: 5, kbps: kbps || 64 };
  }

  // 6. Fallback: any remaining supported non-snipped progressive or HLS stream
  return { tier: proto === 'progressive' ? 6 : 7, kbps };
}

export function rankSoundCloudTranscodings(
  transcodings: SoundCloudTranscoding[]
): SoundCloudTranscoding[] {
  if (!Array.isArray(transcodings) || transcodings.length === 0) return [];
  const supported = transcodings.filter((tr) => !isUnsupportedSoundCloudTranscoding(tr));
  return supported
    .map((tr, idx) => ({ tr, idx, ...scoreTranscodingPriority(tr) }))
    .sort((a, b) => a.tier - b.tier || b.kbps - a.kbps || a.idx - b.idx)
    .map((entry) => entry.tr);
}

export function selectPreferredSoundCloudTranscoding(
  transcodings: SoundCloudTranscoding[]
): SoundCloudTranscoding | null {
  return rankSoundCloudTranscodings(transcodings)[0] || null;
}

/**
 * Strict filter rejecting SoundCloud Go+ 30-second previews (SNIP), unstreamable tracks,
 * and tracks outside [20s, 90m].
 */
export function isSoundCloudGoPlusSnipOrInvalid(raw: RawSoundCloudTrack): boolean {
  if (!raw || typeof raw !== 'object') return true;
  if (raw.streamable === false) return true;

  const policy = typeof raw.policy === 'string' ? raw.policy.trim().toUpperCase() : '';
  if (policy === 'SNIP' || policy === 'BLOCK') return true;

  const durationMs = Number(raw.duration ?? 0);
  const fullDurationMs = Number(raw.full_duration ?? durationMs);
  if (!Number.isFinite(durationMs) || durationMs < MIN_TRACK_DURATION_MS) return true;
  if (durationMs > MAX_TRACK_DURATION_MS || fullDurationMs > MAX_TRACK_DURATION_MS) return true;

  const monetization =
    typeof raw.monetization_model === 'string' ? raw.monetization_model.trim().toUpperCase() : '';
  if (monetization === 'SUB_HIGH_TIER' && fullDurationMs > durationMs + 15_000) {
    return true;
  }

  // Also reject obvious preview truncation where full_duration vastly exceeds playable duration
  if (fullDurationMs > 45_000 && durationMs <= 35_000 && fullDurationMs > durationMs + 15_000) {
    return true;
  }

  const transcodings = raw.media?.transcodings;
  if (!Array.isArray(transcodings) || transcodings.length === 0) {
    return true;
  }

  if (rankSoundCloudTranscodings(transcodings).length === 0) {
    return true;
  }

  return false;
}

export function cacheTrackMetaFromRaw(raw: RawSoundCloudTrack): void {
  const idStr = raw?.id !== undefined && raw?.id !== null ? String(raw.id).trim() : '';
  if (!isValidSoundCloudTrackId(idStr)) return;
  const transcodings = raw.media?.transcodings;
  if (!Array.isArray(transcodings) || transcodings.length === 0) return;

  const durationMs = Number(raw.full_duration || raw.duration || 0);
  const durationSec = durationMs > 0 ? Math.max(1, Math.round(durationMs / 1000)) : 0;
  lruSet(
    getScState().metaCache,
    idStr,
    {
      transcodings,
      ...(typeof raw.track_authorization === 'string' && raw.track_authorization
        ? { trackAuthorization: raw.track_authorization }
        : {}),
      durationSec,
    },
    META_CACHE_TTL_MS,
    META_CACHE_MAX
  );
}

export function invalidateSoundCloudStream(trackId: string): void {
  const cleanId = (trackId || '').trim();
  if (!cleanId) return;
  const state = getScState();
  state.streamCache.delete(cleanId);
  state.metaCache.delete(cleanId);
}

export function getCachedSoundCloudDurationSec(trackId: string): number {
  const cleanId = (trackId || '').trim();
  if (!cleanId) return 0;
  const state = getScState();
  const streamHit = lruGet(state.streamCache, cleanId);
  if (streamHit && streamHit.durationSec > 0) return streamHit.durationSec;
  const metaHit = lruGet(state.metaCache, cleanId);
  if (metaHit && metaHit.durationSec > 0) return metaHit.durationSec;
  return 0;
}

/**
 * Resolve a playable SoundCloud CDN audio URL using ranked transcoding priority
 * (progressive MP3 -> HLS AAC 160k -> HLS MP3 -> HLS AAC/MP4 -> HLS OGG),
 * automatically stepping through fallback transcodings if one returns 404/invalid.
 */
export async function resolveSoundCloudStream(
  trackId: string,
  options?: { signal?: AbortSignal; bypassCache?: boolean }
): Promise<ResolvedSoundCloudStream | null> {
  const cleanId = (trackId || '').trim();
  if (!isValidSoundCloudTrackId(cleanId)) return null;

  const state = getScState();
  if (!options?.bypassCache) {
    const cachedStream = lruGet(state.streamCache, cleanId);
    if (cachedStream) {
      return { ...cachedStream, cached: true };
    }
  }

  const fetchFreshMeta = async (): Promise<SoundCloudCachedMeta | null> => {
    const trackRes = await scApiFetchJsonDetailed<RawSoundCloudTrack>(
      (clientId) =>
        `${SC_API_BASE}/tracks/${encodeURIComponent(cleanId)}?client_id=${encodeURIComponent(
          clientId
        )}`,
      { timeoutMs: 3500, signal: options?.signal }
    );
    if (!trackRes.data) {
      console.warn(
        `[SC RESOLVER] Track metadata fetch failed for ${cleanId} (status=${trackRes.status})`
      );
      return null;
    }
    if (isSoundCloudGoPlusSnipOrInvalid(trackRes.data)) {
      console.warn(
        `[SC RESOLVER] Track ${cleanId} rejected as Go+ SNIP/unstreamable (policy=${trackRes.data.policy || '?'}, streamable=${String(trackRes.data.streamable)})`
      );
      return null;
    }
    cacheTrackMetaFromRaw(trackRes.data);
    return lruGet(state.metaCache, cleanId);
  };

  const tryMetaTranscodings = async (
    meta: SoundCloudCachedMeta
  ): Promise<ResolvedSoundCloudStream | null> => {
    const ranked = rankSoundCloudTranscodings(meta.transcodings);
    if (ranked.length === 0) {
      console.warn(`[SC RESOLVER] No supported transcodings for ${cleanId}`);
      return null;
    }

    for (const candidate of ranked) {
      if (options?.signal?.aborted) return null;
      const protoRaw = (candidate.format?.protocol || '').trim().toLowerCase();
      const mimeRaw = (candidate.format?.mime_type || 'audio/mpeg').trim();
      const preset = (candidate.preset || '').trim() || undefined;

      const transcodingRes = await scApiFetchJsonDetailed<{ url?: string }>(
        (clientId) => {
          const u = new URL(candidate.url);
          u.searchParams.set('client_id', clientId);
          if (meta.trackAuthorization) {
            u.searchParams.set('track_authorization', meta.trackAuthorization);
          }
          return u.toString();
        },
        { timeoutMs: 3500, signal: options?.signal }
      );

      const mediaUrl =
        typeof transcodingRes.data?.url === 'string' ? transcodingRes.data.url.trim() : '';
      if (mediaUrl.startsWith('https://')) {
        const protocol: 'progressive' | 'hls' = protoRaw === 'progressive' ? 'progressive' : 'hls';
        const baseMime = mimeRaw.split(';')[0].trim().toLowerCase();
        const mimeType = baseMime.startsWith('audio/') ? baseMime : 'audio/mpeg';

        const resolved: ResolvedSoundCloudStream = {
          url: mediaUrl,
          protocol,
          mimeType,
          ...(preset ? { preset } : {}),
          durationSec: meta.durationSec,
          isHls: protocol === 'hls',
        };
        lruSet(state.streamCache, cleanId, resolved, STREAM_CACHE_TTL_MS, STREAM_CACHE_MAX);
        return resolved;
      }

      console.warn(
        `[SC RESOLVER] Transcoding failed for ${cleanId} (status=${transcodingRes.status}, protocol=${protoRaw || '?'}, mime=${mimeRaw || '?'}, preset=${preset || '?'})`
      );
    }

    return null;
  };

  let usedCachedMeta = false;
  let meta = options?.bypassCache ? null : lruGet(state.metaCache, cleanId);
  if (meta) {
    usedCachedMeta = true;
  } else {
    meta = await fetchFreshMeta();
  }

  if (!meta || meta.transcodings.length === 0) return null;

  const firstAttempt = await tryMetaTranscodings(meta);
  if (firstAttempt) return firstAttempt;

  // If cached meta failed across all transcodings (e.g. expired track_authorization), refresh metadata once
  if (usedCachedMeta && !options?.signal?.aborted) {
    state.metaCache.delete(cleanId);
    const freshMeta = await fetchFreshMeta();
    if (freshMeta) {
      const retryAttempt = await tryMetaTranscodings(freshMeta);
      if (retryAttempt) return retryAttempt;
    }
  }

  console.warn(`[SC RESOLVER] All transcodings exhausted for ${cleanId}`);
  return null;
}
