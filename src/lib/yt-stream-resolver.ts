// ECHOLITH - YouTube Stream Resolver Facade & Unified Cascade Pipeline
import dns from 'node:dns';
import ytSearch from 'yt-search';
import { checkMemoryThresholdAndAlert } from './telegramAlerts';
import { isYtProxyEnabled } from './ytProxy';
import {
  buildYtStreamCacheKey,
  isHeAacStreamUrl,
  isIosCompatibleAudio,
  shouldCacheYtStreamForKey,
  type YtStreamQuality,
} from './ytCacheKey';
import {
  INFLIGHT_ABORT_GRACE_MS,
  isAnonAuthGateError,
  isConfirmedCookieRefreshError,
  isFatalVideoUnavailableError,
  isNoPlayableStreamExtractionError,
  isProxyConnectionError,
  isValidYtVideoId,
  MAX_MIRROR_DURATION_SEC,
  MIN_MIRROR_DURATION_SEC,
  MIRROR_SEARCH_TIMEOUT_MS,
  PLACEHOLDER_ARTIST_RE,
  PLACEHOLDER_TITLE_RE,
  shouldSkipColdLayer2AfterDaemonFailure,
  UNAVAILABLE_TTL_MS,
  waitForNullableWithAbort,
  YT_VIDEO_ID_REGEX,
  type DirectResolveOutcome,
  type InflightDirectJob,
  type LiveYtStream,
  type MonolithResolverStats,
  type MonolithResolverTelemetry,
  type ResolvedYtStream,
  type ResolveYtOptions,
  type ResolveYtStreamResult,
  type TimedOutYtStream,
  type UnavailableYtStream,
} from './youtube/types';
import {
  buildYtUpstreamRequestHeaders,
  clampYtUpstreamRangeHeader,
  extractYtStreamItagAndClen,
  isByteIdenticalFastStartUrl,
} from './youtube/formatSelector';
import {
  getCachedYtStream,
  getCookiesFilePath,
  getMirrorVideoId,
  getResolverTelemetry,
  getStatsState,
  getStickyCookieSlot,
  getYtState,
  hasCachedYtStream,
  invalidateInnertubeSlot,
  invalidateLightInnertube,
  invalidateYtStream,
  isAnonLayerReady,
  isAnonPassAllowedNow,
  isAuthInnertubeAllowedNow,
  isAuthLayerReady,
  isInnertubeReady,
  isYtProxyUsableNow,
  isYtVideoInnertubeSkipped,
  isYtVideoLive,
  isYtVideoUnavailable,
  markYtVideoInnertube403,
  markYtVideoLive,
  markYtVideoUnavailable,
  recordCookieAuthDegradation,
  recordProxyConnectFailure,
  recordStreamError,
  recordYtdlpFallback,
  resetAnonymousResolver,
  resetInnertubeAndStreamCache,
  rotateStickyCookieSlot,
  setCachedStream,
  setMirrorVideoId,
} from './youtube/state';
import { resolveViaYtDlp } from './youtube/daemonStrategy';
import {
  checkYtVideoIsLive,
  getInnertube,
  getLightInnertube,
  resolveViaAnonAndroidVr,
  resolveViaAuthInnertube,
  warmLayer2ResolverOnce,
} from './youtube/innertubeStrategy';

try {
  // Prefer IPv4 on Oracle/cloud VPS to avoid IPv6 socket stalls & UND_ERR_SOCKET resets
  dns.setDefaultResultOrder?.('ipv4first');
} catch {
  // Ignore on runtimes without setDefaultResultOrder
}

export {
  buildYtStreamCacheKey,
  buildYtUpstreamRequestHeaders,
  checkYtVideoIsLive,
  clampYtUpstreamRangeHeader,
  extractYtStreamItagAndClen,
  getCachedYtStream,
  getCookiesFilePath,
  getInnertube,
  getLightInnertube,
  getMirrorVideoId,
  getResolverTelemetry,
  getStickyCookieSlot,
  hasCachedYtStream,
  invalidateInnertubeSlot,
  invalidateLightInnertube,
  invalidateYtStream,
  isAnonAuthGateError,
  isAnonPassAllowedNow,
  isAuthInnertubeAllowedNow,
  isByteIdenticalFastStartUrl,
  isConfirmedCookieRefreshError,
  isFatalVideoUnavailableError,
  isHeAacStreamUrl,
  isInnertubeReady,
  isIosCompatibleAudio,
  isNoPlayableStreamExtractionError,
  isProxyConnectionError,
  isValidYtVideoId,
  isYtProxyUsableNow,
  isYtVideoInnertubeSkipped,
  isYtVideoLive,
  isYtVideoUnavailable,
  markYtVideoInnertube403,
  markYtVideoLive,
  markYtVideoUnavailable,
  recordCookieAuthDegradation,
  recordProxyConnectFailure,
  recordStreamError,
  recordYtdlpFallback,
  resetAnonymousResolver,
  resetInnertubeAndStreamCache,
  rotateStickyCookieSlot,
  shouldCacheYtStreamForKey,
  shouldSkipColdLayer2AfterDaemonFailure,
  warmLayer2ResolverOnce,
  YT_VIDEO_ID_REGEX,
  type LiveYtStream,
  type MonolithResolverStats,
  type MonolithResolverTelemetry,
  type ResolvedYtStream,
  type ResolveYtOptions,
  type ResolveYtStreamResult,
  type TimedOutYtStream,
  type UnavailableYtStream,
  type YtStreamQuality,
};

async function resolveViaInnertube(
  videoId: string,
  quality: YtStreamQuality = 'high',
  onlyIfReady = false,
  skipAnonymous = false,
  signal?: AbortSignal,
  probeRange?: string | null,
  preferMp4 = false
): Promise<DirectResolveOutcome> {
  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }
  if (onlyIfReady && !isInnertubeReady()) {
    return { stream: null, unavailable: false };
  }

  let anonHitLoginRequired = false;
  let sawTransientNetwork = false;

  // Layer 1: Anonymous ANDROID_VR via YT_PROXY (WARP), zero cookies, retrieve_player: false.
  if (!skipAnonymous && isYtProxyEnabled() && isYtProxyUsableNow() && isAnonPassAllowedNow()) {
    const canRunAnon = !onlyIfReady || isAnonLayerReady();
    if (canRunAnon) {
      const layer1 = await resolveViaAnonAndroidVr(videoId, quality, true, signal, preferMp4);
      if (layer1.stream || layer1.isLive || layer1.unavailable) {
        return layer1;
      }
      anonHitLoginRequired = Boolean(layer1.anonHitLoginRequired);
      sawTransientNetwork = Boolean(layer1.transientNetwork);
    }
  }

  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }

  // Fast Layer 3 first: warm ytdlp-daemon (TVHTML5 + cached JS solver) avoids WEB_CREATOR 403 at ~1:04.
  const daemonFirst = await resolveViaYtDlp(
    videoId,
    quality,
    signal,
    skipAnonymous || anonHitLoginRequired || sawTransientNetwork,
    preferMp4
  );
  if (daemonFirst.stream || daemonFirst.isLive) {
    return {
      stream: daemonFirst.stream,
      unavailable: false,
      isLive: daemonFirst.isLive,
      daemonAlreadyTried: true,
    };
  }

  // Guard against spawning an 18-second cold Innertube.create when ytdlp-daemon already failed
  if (
    daemonFirst.unavailable ||
    shouldSkipColdLayer2AfterDaemonFailure({
      ytProxyEnabled: isYtProxyEnabled(),
      authLayerReady: isAuthLayerReady(),
      daemonUnavailable: Boolean(daemonFirst.unavailable),
      daemonTimedOut: Boolean(daemonFirst.timedOut),
      daemonEmpty: !daemonFirst.stream,
    })
  ) {
    return {
      stream: null,
      unavailable: Boolean(daemonFirst.unavailable),
      unavailableTtlMs: daemonFirst.unavailableTtlMs,
      timedOut: daemonFirst.timedOut,
      transientNetwork: sawTransientNetwork || Boolean(daemonFirst.transientNetwork),
      anonHitLoginRequired,
      daemonAlreadyTried: true,
    };
  }

  // Fallback Layer 2: Authorized Innertube + cookies + bgutil directly (ONLY when Layer 2 is warm or proxy mode).
  if (isAuthInnertubeAllowedNow()) {
    const canRunAuth = !onlyIfReady || isAuthLayerReady();
    if (canRunAuth) {
      const layer2 = await resolveViaAuthInnertube(
        videoId,
        quality,
        onlyIfReady,
        signal,
        probeRange,
        preferMp4
      );
      if (layer2.stream || layer2.isLive || layer2.unavailable) {
        return { ...layer2, daemonAlreadyTried: true };
      }
      sawTransientNetwork = sawTransientNetwork || Boolean(layer2.transientNetwork);
    }
  }

  return {
    stream: null,
    unavailable: false,
    transientNetwork: sawTransientNetwork,
    anonHitLoginRequired,
    daemonAlreadyTried: true,
  };
}

function attachToInflightDirectJob(
  entry: InflightDirectJob,
  signal?: AbortSignal
): Promise<DirectResolveOutcome> {
  if (signal?.aborted) {
    return Promise.resolve({ stream: null, unavailable: false });
  }
  if (entry.graceAbortTimer) {
    clearTimeout(entry.graceAbortTimer);
    entry.graceAbortTimer = null;
  }
  entry.waiters += 1;
  let released = false;
  const release = (abortedByCaller: boolean) => {
    if (released) return;
    released = true;
    entry.waiters = Math.max(0, entry.waiters - 1);
    if (
      abortedByCaller &&
      entry.waiters === 0 &&
      !entry.settled &&
      !entry.controller.signal.aborted &&
      !entry.graceAbortTimer
    ) {
      entry.graceAbortTimer = setTimeout(() => {
        entry.graceAbortTimer = null;
        if (entry.waiters === 0 && !entry.settled && !entry.controller.signal.aborted) {
          const { inflight } = getYtState();
          if (inflight.get(entry.key) === entry) {
            inflight.delete(entry.key);
          }
          entry.controller.abort();
        }
      }, INFLIGHT_ABORT_GRACE_MS);
    }
  };

  if (!signal) {
    return entry.promise.finally(() => release(false));
  }

  return new Promise<DirectResolveOutcome>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      release(true);
      resolve({ stream: null, unavailable: false });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        release(false);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        release(false);
        reject(err);
      }
    );
  });
}

async function resolveDirectYtStream(
  videoId: string,
  quality: YtStreamQuality = 'high',
  signal?: AbortSignal,
  allowYtDlp = true,
  onlyIfInnertubeReady = false,
  skipAnonymous = false,
  bypassCache = false,
  forceYtDlp = false,
  skipInnertube = false,
  probeRange?: string | null,
  preferMp4 = false
): Promise<DirectResolveOutcome> {
  const { cache, inflight } = getYtState();
  const cacheKey = buildYtStreamCacheKey(videoId, quality, preferMp4);
  const videoInnertubeSkipped = isYtVideoInnertubeSkipped(videoId);
  const effectiveSkipInnertube = skipInnertube || forceYtDlp || videoInnertubeSkipped;

  if (!bypassCache) {
    let resolvedCacheKey = cacheKey;
    let cached = cache.get(cacheKey);
    if (!cached && preferMp4) {
      for (const q of ['high', 'low'] as const) {
        const sharedKey = buildYtStreamCacheKey(videoId, q, false);
        const shared = cache.get(sharedKey);
        if (
          shared &&
          isIosCompatibleAudio(shared.mimeType, shared.ext) &&
          !isHeAacStreamUrl(shared.url, shared.mimeType)
        ) {
          cached = shared;
          resolvedCacheKey = sharedKey;
          break;
        }
      }
    }
    if (cached) {
      if (Date.now() < cached.expiresAt) {
        const matchesConstraints =
          (!preferMp4 ||
            (isIosCompatibleAudio(cached.mimeType, cached.ext) &&
              !isHeAacStreamUrl(cached.url, cached.mimeType))) &&
          (!skipAnonymous || cached.usedCookies === true) &&
          (!effectiveSkipInnertube || cached.source === 'yt-dlp');
        if (matchesConstraints) {
          cache.delete(resolvedCacheKey);
          cache.set(resolvedCacheKey, cached);
          return { stream: { ...cached, cached: true }, unavailable: false };
        }
      } else {
        cache.delete(resolvedCacheKey);
      }
    }
  }

  if (isYtVideoUnavailable(videoId)) {
    return { stream: null, unavailable: true };
  }

  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }

  const effectiveAllowYtDlp = forceYtDlp || skipInnertube ? true : allowYtDlp;
  const effectiveSkipAnon = skipAnonymous || videoInnertubeSkipped;
  const fullJobKey = effectiveSkipInnertube
    ? `${cacheKey}:force-ytdlp${effectiveSkipAnon ? ':no-anon' : ''}`
    : effectiveSkipAnon
      ? `${cacheKey}:no-anon`
      : cacheKey;

  if (!bypassCache || effectiveSkipInnertube) {
    const existingFullJob = inflight.get(fullJobKey);
    if (existingFullJob && !existingFullJob.controller.signal.aborted) {
      return attachToInflightDirectJob(existingFullJob, signal);
    }
  }

  const prefetchKey = `${cacheKey}:no-ytdlp`;
  if (!effectiveSkipAnon && !bypassCache && !effectiveSkipInnertube) {
    const existingPrefetchJob = inflight.get(prefetchKey);
    if (existingPrefetchJob && !existingPrefetchJob.controller.signal.aborted) {
      const preResult = await attachToInflightDirectJob(existingPrefetchJob, signal);
      if (
        !effectiveAllowYtDlp ||
        signal?.aborted ||
        preResult.stream ||
        preResult.unavailable ||
        preResult.isLive
      ) {
        return preResult;
      }
      const joinedFull = inflight.get(fullJobKey);
      if (joinedFull && !joinedFull.controller.signal.aborted) {
        return attachToInflightDirectJob(joinedFull, signal);
      }
    }
  }

  if (
    onlyIfInnertubeReady &&
    !forceYtDlp &&
    !skipInnertube &&
    (videoInnertubeSkipped || !isInnertubeReady())
  ) {
    return { stream: null, unavailable: false };
  }

  const inflightKey = effectiveAllowYtDlp ? fullJobKey : prefetchKey;

  const jobController = new AbortController();
  const startGen = getYtState().cacheGeneration;
  const jobPromise = (async (): Promise<DirectResolveOutcome> => {
    const stats = getStatsState();
    if (isYtVideoLive(videoId)) {
      return { stream: null, unavailable: false, isLive: true };
    }

    let primary: DirectResolveOutcome | null = null;
    if (!effectiveSkipInnertube) {
      primary = await resolveViaInnertube(
        videoId,
        quality,
        onlyIfInnertubeReady,
        effectiveSkipAnon,
        jobController.signal,
        probeRange,
        preferMp4
      );
      if (primary.isLive) {
        markYtVideoLive(videoId);
        return { stream: null, unavailable: false, isLive: true };
      }
      if (primary.stream) {
        stats.innertubeHits += 1;
        if (getYtState().cacheGeneration === startGen) {
          setCachedStream(cacheKey, primary.stream);
        }
        return { stream: primary.stream, unavailable: false };
      }
      if (primary.unavailable) {
        markYtVideoUnavailable(videoId, primary.unavailableTtlMs ?? UNAVAILABLE_TTL_MS);
        stats.streamErrors += 1;
        stats.lastError = `Video unavailable on YouTube for ${videoId}`;
        stats.lastErrorAt = Date.now();
        return { stream: null, unavailable: true };
      }
      if (primary.timedOut) {
        stats.streamErrors += 1;
        stats.lastError = `yt-dlp timed out resolving ${videoId}`;
        stats.lastErrorAt = Date.now();
        return { stream: null, unavailable: false, timedOut: true, transientNetwork: true };
      }
      if (primary.daemonAlreadyTried) {
        stats.streamErrors += 1;
        stats.lastError = `Stream resolution returned empty for ${videoId}`;
        stats.lastErrorAt = Date.now();
        return { stream: null, unavailable: false, transientNetwork: primary.transientNetwork };
      }
    }

    if (!effectiveAllowYtDlp || jobController.signal.aborted) {
      return { stream: null, unavailable: false, transientNetwork: primary?.transientNetwork };
    }

    const skipAnonYtDlp =
      effectiveSkipAnon ||
      Boolean(primary?.anonHitLoginRequired) ||
      Boolean(primary?.transientNetwork);
    const fallback = await resolveViaYtDlp(
      videoId,
      quality,
      jobController.signal,
      skipAnonYtDlp,
      preferMp4
    );
    if (fallback.isLive) {
      markYtVideoLive(videoId);
      return { stream: null, unavailable: false, isLive: true };
    }
    if (fallback.stream) {
      stats.ytdlpFallbacks += 1;
      if (getYtState().cacheGeneration === startGen) {
        setCachedStream(cacheKey, fallback.stream);
      }
      return { stream: fallback.stream, unavailable: false };
    }
    if (fallback.unavailable) {
      markYtVideoUnavailable(videoId, fallback.unavailableTtlMs ?? UNAVAILABLE_TTL_MS);
      stats.streamErrors += 1;
      stats.lastError = `Video unavailable on YouTube for ${videoId}`;
      stats.lastErrorAt = Date.now();
      return { stream: null, unavailable: true };
    }
    if (jobController.signal.aborted) {
      return { stream: null, unavailable: false };
    }
    if (fallback.timedOut) {
      stats.streamErrors += 1;
      stats.lastError = `yt-dlp timed out resolving ${videoId}`;
      stats.lastErrorAt = Date.now();
      return { stream: null, unavailable: false, timedOut: true, transientNetwork: true };
    }

    stats.streamErrors += 1;
    stats.lastError = `Stream resolution returned empty for ${videoId}`;
    stats.lastErrorAt = Date.now();
    return { stream: null, unavailable: false };
  })();

  jobPromise.catch(() => {});
  const jobEntry: InflightDirectJob = {
    key: inflightKey,
    promise: jobPromise,
    controller: jobController,
    waiters: 0,
    graceAbortTimer: null,
    settled: false,
  };
  inflight.set(inflightKey, jobEntry);
  jobPromise
    .finally(() => {
      jobEntry.settled = true;
      if (jobEntry.graceAbortTimer) {
        clearTimeout(jobEntry.graceAbortTimer);
        jobEntry.graceAbortTimer = null;
      }
      if (inflight.get(inflightKey) === jobEntry) {
        inflight.delete(inflightKey);
      }
    })
    .catch(() => {});

  checkMemoryThresholdAndAlert();
  return attachToInflightDirectJob(jobEntry, signal);
}

async function runMirrorSearchWithTimeout(query: string): Promise<ytSearch.SearchResult | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), MIRROR_SEARCH_TIMEOUT_MS);
  });

  try {
    return await Promise.race([ytSearch(query), timeoutPromise]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function resolveMirrorForUnavailableVideo(
  originalVideoId: string,
  meta?: ResolveYtOptions
): Promise<ResolveYtStreamResult> {
  const { mirrorMap, mirrorInflight } = getYtState();

  const allowYtDlp = meta?.allowYtDlp !== false;
  const quality: YtStreamQuality = meta?.quality === 'low' ? 'low' : 'high';
  const preferMp4 = Boolean(meta?.preferMp4);
  const cachedTargetId = getMirrorVideoId(originalVideoId);
  if (cachedTargetId) {
    const cachedHit = await resolveDirectYtStream(
      cachedTargetId,
      quality,
      meta?.signal,
      allowYtDlp,
      false,
      false,
      false,
      false,
      false,
      undefined,
      preferMp4
    );
    if (cachedHit.stream) {
      return {
        ...cachedHit.stream,
        mirrorId: cachedTargetId,
        unavailable: false,
      };
    }
    if (cachedHit.unavailable) {
      mirrorMap.delete(originalVideoId);
    }
  }

  const rawTitle = meta?.title?.trim().slice(0, 120) || '';
  const rawArtist = meta?.artist?.trim().slice(0, 120) || '';
  const cleanTitle = rawTitle && !PLACEHOLDER_TITLE_RE.test(rawTitle) ? rawTitle : '';
  const cleanArtist = rawArtist && !PLACEHOLDER_ARTIST_RE.test(rawArtist) ? rawArtist : '';
  const searchQuery = [cleanArtist, cleanTitle].filter(Boolean).join(' ').slice(0, 120);

  if (!searchQuery) {
    return { unavailable: true };
  }

  const existingMirrorJob = mirrorInflight.get(originalVideoId);
  if (existingMirrorJob) {
    const res = await waitForNullableWithAbort(existingMirrorJob, meta?.signal);
    if (res) return res;
  }

  const mirrorJob = (async (): Promise<ResolveYtStreamResult> => {
    const searchRes = await runMirrorSearchWithTimeout(searchQuery);
    const videos = Array.isArray(searchRes?.videos) ? searchRes.videos : [];
    const candidates: string[] = [];
    const seenIds = new Set<string>([originalVideoId]);

    for (const v of videos) {
      const vid = v?.videoId;
      if (!isValidYtVideoId(vid) || seenIds.has(vid)) continue;
      if (isYtVideoUnavailable(vid)) continue;
      const dur = typeof v.seconds === 'number' ? v.seconds : 0;
      if (!Number.isFinite(dur) || dur < MIN_MIRROR_DURATION_SEC || dur > MAX_MIRROR_DURATION_SEC) {
        continue;
      }
      seenIds.add(vid);
      candidates.push(vid);
      if (candidates.length >= 2) break;
    }

    for (const candidateId of candidates) {
      const candidateOutcome = await resolveDirectYtStream(
        candidateId,
        quality,
        undefined,
        allowYtDlp,
        Boolean(meta?.onlyIfInnertubeReady),
        false,
        false,
        false,
        false,
        undefined,
        preferMp4
      );
      if (candidateOutcome.stream) {
        setMirrorVideoId(originalVideoId, candidateId);
        console.log(`[YT MIRROR] ${originalVideoId} -> ${candidateId} ("${searchQuery}")`);
        return {
          ...candidateOutcome.stream,
          mirrorId: candidateId,
          unavailable: false,
        };
      }
    }

    return { unavailable: true };
  })();

  mirrorJob.catch(() => {});
  mirrorInflight.set(originalVideoId, mirrorJob);
  mirrorJob
    .finally(() => {
      if (mirrorInflight.get(originalVideoId) === mirrorJob) {
        mirrorInflight.delete(originalVideoId);
      }
    })
    .catch(() => {});

  const resolvedMirror = await waitForNullableWithAbort(mirrorJob, meta?.signal);
  return resolvedMirror ?? { unavailable: true };
}

/**
 * Resolve a direct googlevideo audio URL for a YouTube video ID with negative cache,
 * Smart Mirror Fallback (via title/artist yt-search), and inflight deduplication.
 */
export async function resolveYtStream(
  videoId: string,
  meta?: ResolveYtOptions
): Promise<ResolveYtStreamResult | null> {
  if (!isValidYtVideoId(videoId)) return null;
  if (isYtVideoLive(videoId)) {
    return { isLive: true };
  }

  const quality: YtStreamQuality = meta?.quality === 'low' ? 'low' : 'high';
  const allowYtDlp = meta?.allowYtDlp !== false;
  const onlyIfInnertubeReady = Boolean(meta?.onlyIfInnertubeReady);
  const skipAnonymous = Boolean(meta?.skipAnonymous);
  const skipInnertube = Boolean(meta?.skipInnertube);
  const bypassCache = Boolean(meta?.bypassCache || meta?.forceRefresh);
  const forceYtDlp = Boolean(meta?.forceYtDlp);
  const preferMp4 = Boolean(meta?.preferMp4);
  const directOutcome = await resolveDirectYtStream(
    videoId,
    quality,
    meta?.signal,
    allowYtDlp,
    onlyIfInnertubeReady,
    skipAnonymous,
    bypassCache,
    forceYtDlp,
    skipInnertube,
    meta?.probeRange,
    preferMp4
  );
  if (directOutcome.isLive) {
    return { isLive: true };
  }
  if (directOutcome.timedOut) {
    return { timedOut: true };
  }
  if (directOutcome.stream) {
    return {
      ...directOutcome.stream,
      cached: Boolean(directOutcome.stream.cached),
      unavailable: false,
    };
  }

  if (directOutcome.unavailable && !onlyIfInnertubeReady && !meta?.skipMirror) {
    return resolveMirrorForUnavailableVideo(videoId, meta);
  }
  if (directOutcome.unavailable) {
    return { unavailable: true };
  }

  return null;
}
