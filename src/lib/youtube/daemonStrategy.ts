// ECHOLITH - Layer 3 YouTube Resolution via Warm Persistent ytdlp-daemon (TVHTML5 + WEB_CREATOR fastStartUrl)
import {
  classifyCookieError,
  isAbortLikeError,
  isTransientNetworkError,
  reportCookieSlotSuccess,
} from '../cookiePool';
import {
  getDefaultYtDlpTimeoutMs,
  getWritableCookiesPath,
  isYtDlpBusyError,
  resolveYtStreamViaDaemon,
} from '../ytdlp';
import { getYtProxyUrl, isYtProxyEnabled } from '../ytProxy';
import { isIosCompatibleAudio, type YtStreamQuality } from '../ytCacheKey';
import {
  buildYtDlpFormatSelector,
  getInvalidAudioStreamUrlReason,
  inferMimeAndExt,
  isByteIdenticalFastStartUrl,
  sanitizeYtDlpHeaders,
} from './formatSelector';
import {
  computeExpiresAt,
  getStickyCookieSlot,
  getYtState,
  isAnonPassAllowedNow,
  isYtProxyUsableNow,
  markYtVideoLive,
  recordAnonLoginRequiredHit,
  recordCookieAuthDegradation,
  recordProxyConnectFailure,
  rotateStickyCookieSlot,
} from './state';
import {
  extractErrorMessage,
  isAnonAgeOrVideoGateError,
  isAnonIpBotBlockError,
  isFatalVideoUnavailableError,
  isNoPlayableStreamExtractionError,
  isProxyConnectionError,
  SHORT_UNAVAILABLE_TTL_MS,
  type DirectResolveOutcome,
  type ResolvedYtStream,
} from './types';

export async function resolveViaYtDlp(
  videoId: string,
  quality: YtStreamQuality = 'high',
  signal?: AbortSignal,
  skipAnonymous = false,
  preferMp4 = false
): Promise<DirectResolveOutcome> {
  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }

  const formatSelector = buildYtDlpFormatSelector(quality, preferMp4);
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const potBaseUrl = process.env.YTDLP_POT_BASE_URL?.trim() || null;

  const buildResolvedStream = (
    rawUrl: string,
    extRaw: string,
    rawHeaders: Record<string, unknown> | undefined,
    viaProxy: boolean,
    usedCookies: boolean,
    rawFastStartUrl?: string
  ): ResolvedYtStream | null => {
    const finalUrl = rawUrl?.trim();
    if (!finalUrl || getInvalidAudioStreamUrlReason(finalUrl)) return null;
    const cleanFast = rawFastStartUrl?.trim();
    const fastStartUrl =
      cleanFast &&
      !getInvalidAudioStreamUrlReason(cleanFast) &&
      isByteIdenticalFastStartUrl(finalUrl, cleanFast)
        ? cleanFast
        : undefined;
    const { mimeType, ext } = inferMimeAndExt(undefined, extRaw);
    if (preferMp4 && !isIosCompatibleAudio(mimeType, ext)) {
      console.warn(
        `[YT RESOLVER] Rejecting non-iOS format (${mimeType}/${ext}) for ${videoId}`
      );
      return null;
    }
    return {
      url: finalUrl,
      ext,
      mimeType,
      headers: sanitizeYtDlpHeaders(rawHeaders),
      expiresAt: computeExpiresAt(finalUrl),
      resolvedAt: Date.now(),
      ...(fastStartUrl ? { fastStartUrl } : {}),
      source: 'yt-dlp',
      viaProxy,
      usedCookies,
    };
  };

  // Step 3a: Try yt-dlp anonymously via YT_PROXY + bgutil-provider WITHOUT --cookies
  if (!skipAnonymous && isYtProxyUsableNow() && isAnonPassAllowedNow()) {
    const proxyUrl = getYtProxyUrl();
    if (proxyUrl) {
      const anonStart = Date.now();
      try {
        const res = await resolveYtStreamViaDaemon({
          url: watchUrl,
          cookieFile: null,
          skipCookies: true,
          potBaseUrl,
          proxyUrl,
          format: formatSelector,
          timeoutMs: getDefaultYtDlpTimeoutMs(),
          signal,
        });
        if (res?.isLive) {
          markYtVideoLive(videoId);
          return { stream: null, unavailable: false, isLive: true };
        }
        const parsed = res?.url
          ? buildResolvedStream(res.url, res.ext, res.http_headers, true, false, res.fastStartUrl)
          : null;
        if (parsed) {
          getYtState().anonLoginRequiredStreak = 0;
          console.log(
            `[YT RESOLVER] Resolved ${videoId} via layer3 (ytdlp-daemon-anon, proxy=true) in ${Date.now() - anonStart}ms`
          );
          return { stream: parsed, unavailable: false };
        }
      } catch (err) {
        const errMsg = extractErrorMessage(err);
        if (isAbortLikeError(errMsg)) {
          return { stream: null, unavailable: false };
        }
        if (isYtDlpBusyError(err)) {
          throw err;
        }
        if (isProxyConnectionError(errMsg)) {
          recordProxyConnectFailure(errMsg);
        } else if (errMsg.toLowerCase().includes('timed out')) {
          console.warn(`[YT RESOLVER] Anon yt-dlp (proxy) timed out for ${videoId}; aborting retry`);
          return { stream: null, unavailable: false, timedOut: true, transientNetwork: true };
        } else if (isAnonIpBotBlockError(errMsg)) {
          recordAnonLoginRequiredHit();
        } else if (!isAnonAgeOrVideoGateError(errMsg) && isFatalVideoUnavailableError(errMsg)) {
          console.warn(`[YT RESOLVER] Video unavailable via anon yt-dlp for ${videoId}:`, errMsg);
          return { stream: null, unavailable: true };
        } else {
          console.warn(`[YT RESOLVER] Anon yt-dlp (WARP) failed for ${videoId}:`, errMsg);
        }
      }
    }
  }

  // Step 3b: Warm persistent Python daemon with ONE healthy sticky cookie slot (direct IP)
  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }
  const slot = getStickyCookieSlot();
  const cookieFile = slot ? getWritableCookiesPath(slot.filePath) : null;
  const directStart = Date.now();
  try {
    const res = await resolveYtStreamViaDaemon({
      url: watchUrl,
      cookieFile,
      slotOverride: slot,
      skipCookies: !slot,
      potBaseUrl,
      proxyUrl: null,
      format: formatSelector,
      timeoutMs: getDefaultYtDlpTimeoutMs(),
      signal,
    });

    if (res?.isLive) {
      markYtVideoLive(videoId);
      return { stream: null, unavailable: false, isLive: true };
    }

    const parsed = res?.url
      ? buildResolvedStream(res.url, res.ext, res.http_headers, false, Boolean(slot), res.fastStartUrl)
      : null;
    if (!parsed) {
      return {
        stream: null,
        unavailable: !isYtProxyEnabled(),
        unavailableTtlMs: SHORT_UNAVAILABLE_TTL_MS,
        daemonAlreadyTried: true,
      };
    }

    if (slot) {
      reportCookieSlotSuccess(slot.id);
    }
    console.log(
      `[YT RESOLVER] Resolved ${videoId} via layer3 (ytdlp-daemon, proxy=false) in ${Date.now() - directStart}ms`
    );
    return { stream: parsed, unavailable: false, daemonAlreadyTried: true };
  } catch (err) {
    const errMsg = extractErrorMessage(err);
    if (isAbortLikeError(errMsg)) {
      return { stream: null, unavailable: false };
    }
    if (isYtDlpBusyError(err)) {
      throw err;
    }
    if (isFatalVideoUnavailableError(errMsg)) {
      console.warn(`[YT RESOLVER] Video unavailable via yt-dlp for ${videoId}:`, errMsg);
      return { stream: null, unavailable: true, daemonAlreadyTried: true };
    }
    if (isNoPlayableStreamExtractionError(errMsg)) {
      console.warn(
        `[YT RESOLVER] No playable stream extracted via yt-dlp for ${videoId}; marking unavailable (30m):`,
        errMsg
      );
      return {
        stream: null,
        unavailable: true,
        unavailableTtlMs: SHORT_UNAVAILABLE_TTL_MS,
        daemonAlreadyTried: true,
      };
    }
    console.warn(
      `[YT RESOLVER] yt-dlp failed for ${videoId} (slot ${slot?.label || 'none'}):`,
      errMsg
    );

    const severity = classifyCookieError(errMsg);
    if (severity && slot) {
      if (!slot.isLegacy) {
        rotateStickyCookieSlot(slot, errMsg, severity);
      }
      recordCookieAuthDegradation(`yt-dlp cookie failure on ${videoId}: ${errMsg}`);
    }
    const isTimeout = errMsg.toLowerCase().includes('timed out');
    if (isTimeout || isTransientNetworkError(errMsg)) {
      return {
        stream: null,
        unavailable: false,
        timedOut: isTimeout,
        transientNetwork: true,
        daemonAlreadyTried: true,
      };
    }
    return { stream: null, unavailable: false, daemonAlreadyTried: true };
  }
}
