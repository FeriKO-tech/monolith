'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { coverToDataURL, isValidImageSrc } from '@/lib/utils';
import { useMonolithStore } from '@/lib/store';
import {
  buildCoverCascade,
  CoverSizePreset,
  isLetterboxedYtThumbUrl,
  isYoutubeHighResProbeUrl,
} from '@/lib/coverArt';

interface CoverArtProps {
  seed?: number;
  coverUrl?: string;
  coverFallbacks?: string[];
  size?: number;
  quality?: CoverSizePreset;
  priority?: boolean;
  className?: string;
  alt?: string;
  forceMonochrome?: boolean;
}

const MAX_FAILED_COVER_URLS = 500;
const MAX_PROCEDURAL_SVG_CACHE = 120;
const COVER_LOAD_TIMEOUT_MS = 6000;
const HOST_COOLDOWN_MS = 3 * 60 * 1000;
const HOST_TIMEOUT_STRIKE_LIMIT = 1;

const SHARED_CDN_HOSTS = new Set([
  'i.ytimg.com',
  'img.youtube.com',
  'lh3.googleusercontent.com',
  'yt3.ggpht.com',
  'yt3.googleusercontent.com',
]);

function isSharedCdnHost(host: string): boolean {
  return SHARED_CDN_HOSTS.has(host) || host === 'sndcdn.com' || host.endsWith('.sndcdn.com');
}

// Process-wide negative caches so broken/timed-out external covers are never re-requested
const failedCoverUrls = new Set<string>();
const failedCoverHosts = new Map<string, { strikes: number; cooldownUntil: number }>();
const proceduralSvgCache = new Map<string, string>();
let onlineCacheListenerAttached = false;

function ensureOnlineCacheResetListener(): void {
  if (onlineCacheListenerAttached || typeof window === 'undefined') return;
  onlineCacheListenerAttached = true;
  window.addEventListener('online', () => {
    failedCoverUrls.clear();
    failedCoverHosts.clear();
  });
}

// Single shared IntersectionObserver so lazy below-the-fold covers never falsely time out
let sharedCoverObserver: IntersectionObserver | null = null;
const coverVisibilityCallbacks = new WeakMap<Element, () => void>();

function observeCoverVisibility(el: Element, onVisible: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onVisible();
    return () => {};
  }
  if (!sharedCoverObserver) {
    sharedCoverObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const cb = coverVisibilityCallbacks.get(entry.target);
            if (cb) {
              coverVisibilityCallbacks.delete(entry.target);
              sharedCoverObserver?.unobserve(entry.target);
              cb();
            }
          }
        }
      },
      { rootMargin: '200px 0px' }
    );
  }
  coverVisibilityCallbacks.set(el, onVisible);
  sharedCoverObserver.observe(el);
  return () => {
    coverVisibilityCallbacks.delete(el);
    sharedCoverObserver?.unobserve(el);
  };
}

function extractCoverHost(url: string): string | null {
  if (!url.startsWith('http://') && !url.startsWith('https://')) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isCoverUrlBlocked(url: string): boolean {
  if (failedCoverUrls.has(url)) return true;
  const host = extractCoverHost(url);
  if (!host || isSharedCdnHost(host)) return false;
  const entry = failedCoverHosts.get(host);
  if (!entry) return false;
  if (entry.cooldownUntil > 0) {
    if (Date.now() < entry.cooldownUntil) return true;
    failedCoverHosts.delete(host);
  }
  return false;
}

function markCoverUrlFailed(url: string, isTimeout: boolean): void {
  if (!url) return;
  if (
    (typeof navigator !== 'undefined' && !navigator.onLine) ||
    (typeof document !== 'undefined' && document.hidden)
  ) {
    return;
  }
  if (failedCoverUrls.size >= MAX_FAILED_COVER_URLS) {
    const oldest = failedCoverUrls.values().next().value;
    if (oldest) failedCoverUrls.delete(oldest);
  }
  failedCoverUrls.add(url);

  if (isTimeout) {
    const host = extractCoverHost(url);
    if (host && !isSharedCdnHost(host)) {
      const prev = failedCoverHosts.get(host) || { strikes: 0, cooldownUntil: 0 };
      const strikes = prev.strikes + 1;
      failedCoverHosts.set(host, {
        strikes,
        cooldownUntil: strikes >= HOST_TIMEOUT_STRIKE_LIMIT ? Date.now() + HOST_COOLDOWN_MS : 0,
      });
    }
  }
}

function getCachedProceduralCover(seed: number, px: number): string {
  const key = `${seed}:${px}`;
  const hit = proceduralSvgCache.get(key);
  if (hit) return hit;
  const url = coverToDataURL(seed, px);
  if (url) {
    if (proceduralSvgCache.size >= MAX_PROCEDURAL_SVG_CACHE) {
      const oldest = proceduralSvgCache.keys().next().value;
      if (oldest) proceduralSvgCache.delete(oldest);
    }
    proceduralSvgCache.set(key, url);
  }
  return url;
}

export const CoverArt: React.FC<CoverArtProps> = React.memo(({
  seed = 0,
  coverUrl,
  coverFallbacks,
  size = 200,
  quality,
  priority = false,
  className = '',
  alt = 'Cover Art',
  forceMonochrome = false,
}) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dataSaver = useMonolithStore((s) => s.audioQuality === 'saver');
  const effectiveSizeOrPreset: CoverSizePreset | number = quality ?? size;
  const isHeroCover =
    priority || quality === 'lg' || quality === 'xl' || (!quality && size >= 200);

  // List of validated candidate image URLs upgraded for the target slot resolution (respecting Data Saver),
  // excluding already-failed / timed-out URLs & dead hosts, deduplicated by hostname for non-shared CDNs.
  const candidateUrls = useMemo(() => {
    const cascaded = buildCoverCascade(coverUrl, coverFallbacks, effectiveSizeOrPreset, {
      dataSaver,
    }).filter((u) => isValidImageSrc(u));

    const raw = cascaded.filter((u) => !isCoverUrlBlocked(u));

    const rawPrimary = (coverUrl || '').trim();
    const seenUrls = new Set<string>();
    const seenExternalHosts = new Set<string>();
    const result: string[] = [];

    for (const url of raw) {
      if (seenUrls.has(url)) continue;
      const host = extractCoverHost(url);
      if (host && !isSharedCdnHost(host)) {
        // Keep the original primary URL right behind its resized variant for zero-404 fallback;
        // host timeouts still cool down the whole host via failedCoverHosts.
        if (seenExternalHosts.has(host) && url !== rawPrimary) continue;
        seenExternalHosts.add(host);
      }
      seenUrls.add(url);
      result.push(url);
    }

    return result;
  }, [coverUrl, coverFallbacks, effectiveSizeOrPreset, dataSaver]);
  const candidateUrlsKey = candidateUrls.join('|');

  const [urlIndex, setUrlIndex] = useState(0);
  const [isLoaded, setIsLoaded] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
  const [svgFailed, setSvgFailed] = useState(false);
  const [isInView, setIsInView] = useState(isHeroCover);

  useEffect(() => {
    ensureOnlineCacheResetListener();
  }, []);

  // Reset state whenever candidate image URLs change
  useEffect(() => {
    setUrlIndex(0);
    setIsLoaded(false);
    setHasFailed(false);
  }, [candidateUrlsKey]);

  // Track viewport visibility once via shared observer so timeout only guards actively loading covers
  useEffect(() => {
    if (isInView) return;
    const el = rootRef.current;
    if (!el) return;
    return observeCoverVisibility(el, () => setIsInView(true));
  }, [isInView]);

  // If current candidate became blocked in the shared negative cache, advance immediately to the first unblocked candidate
  const rawCurrentSrc = candidateUrls[urlIndex];
  let effectiveUrlIndex = urlIndex;
  if (!hasFailed && rawCurrentSrc && isCoverUrlBlocked(rawCurrentSrc)) {
    let nextIdx = urlIndex + 1;
    while (nextIdx < candidateUrls.length && isCoverUrlBlocked(candidateUrls[nextIdx])) {
      nextIdx++;
    }
    effectiveUrlIndex = nextIdx < candidateUrls.length ? nextIdx : -1;
  }

  useEffect(() => {
    if (hasFailed) return;
    if (effectiveUrlIndex === -1 && rawCurrentSrc && isCoverUrlBlocked(rawCurrentSrc)) {
      setHasFailed(true);
    } else if (effectiveUrlIndex >= 0 && effectiveUrlIndex !== urlIndex) {
      setUrlIndex(effectiveUrlIndex);
      setIsLoaded(false);
    }
  }, [effectiveUrlIndex, urlIndex, rawCurrentSrc, hasFailed]);

  const currentImgSrc = effectiveUrlIndex >= 0 ? candidateUrls[effectiveUrlIndex] : undefined;
  const shouldRenderImg =
    Boolean(currentImgSrc) &&
    isValidImageSrc(currentImgSrc) &&
    !hasFailed &&
    !isCoverUrlBlocked(currentImgSrc);

  const advanceToFallback = useCallback(
    (failedSrc: string | undefined, isTimeout: boolean) => {
      const failedHost = failedSrc ? extractCoverHost(failedSrc) : null;
      const skipSameHost = Boolean(
        failedHost && (isTimeout || !SHARED_CDN_HOSTS.has(failedHost))
      );
      if (failedSrc) {
        markCoverUrlFailed(failedSrc, isTimeout);
      }
      setIsLoaded(false);
      setUrlIndex((prev) => {
        let next = prev + 1;
        while (next < candidateUrls.length) {
          const candidate = candidateUrls[next];
          const sameFailedHost =
            skipSameHost && extractCoverHost(candidate) === failedHost;
          if (!isCoverUrlBlocked(candidate) && !sameFailedHost) {
            break;
          }
          next++;
        }
        if (next < candidateUrls.length) {
          return next;
        }
        setHasFailed(true);
        return prev;
      });
    },
    [candidateUrls]
  );

  const handleVerifiedImageLoad = useCallback(
    (img: HTMLImageElement | null, src: string | undefined) => {
      if (!img || !src) return;
      // YouTube returns a 120x90 grey placeholder (HTTP 200) when maxresdefault/sddefault does not exist
      if (
        isYoutubeHighResProbeUrl(src) &&
        img.naturalWidth > 0 &&
        img.naturalWidth <= 120
      ) {
        advanceToFallback(src, false);
        return;
      }
      setIsLoaded(true);
    },
    [advanceToFallback]
  );

  // Handle already-complete cached images + guard visible loads against ERR_CONNECTION_TIMED_OUT hangs
  useEffect(() => {
    if (!shouldRenderImg || isLoaded || !currentImgSrc) return;
    const img = imgRef.current;
    if (img && img.complete) {
      if (img.naturalWidth > 0) {
        handleVerifiedImageLoad(img, currentImgSrc);
        return;
      }
      if (isInView) {
        advanceToFallback(currentImgSrc, false);
        return;
      }
    }

    if (!isInView) return;
    if (!currentImgSrc.startsWith('http://') && !currentImgSrc.startsWith('https://')) return;

    const timer = setTimeout(() => {
      const liveImg = imgRef.current;
      if (liveImg && liveImg.complete && liveImg.naturalWidth > 0) {
        handleVerifiedImageLoad(liveImg, currentImgSrc);
        return;
      }
      advanceToFallback(currentImgSrc, true);
    }, COVER_LOAD_TIMEOUT_MS);

    return () => clearTimeout(timer);
  }, [shouldRenderImg, isLoaded, isInView, currentImgSrc, advanceToFallback, handleVerifiedImageLoad]);

  // Generate & render procedural fallback SVG ONLY when needed (zero hidden <feTurbulence> SVGs under loaded covers)
  const needsProceduralFallback = !shouldRenderImg;
  const proceduralSvgUrl = useMemo(() => {
    if (!needsProceduralFallback) return '';
    return getCachedProceduralCover(seed, Math.min(size * 2, 400));
  }, [needsProceduralFallback, seed, size]);

  useEffect(() => {
    if (proceduralSvgUrl) {
      setSvgFailed(false);
    }
  }, [proceduralSvgUrl]);

  const hasFullWidth = /(?:^|\s)!?w-full(?:\s|$)/.test(className);
  const hasFullHeight = /(?:^|\s)!?h-full(?:\s|$)/.test(className);
  const containerStyle =
    hasFullWidth && hasFullHeight
      ? undefined
      : {
          ...(hasFullWidth ? {} : { width: size }),
          ...(hasFullHeight ? {} : { height: size }),
        };

  return (
    <div
      ref={rootRef}
      role="img"
      aria-label={alt}
      className={`relative overflow-hidden rounded-md bg-[#0a0a0a] border border-white/[0.08] select-none ${className}`}
      style={containerStyle}
    >
      {/* 1. Cached local procedural cover (rendered immediately on missing/failed/timed-out external art) */}
      {needsProceduralFallback && proceduralSvgUrl && !svgFailed && (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img
          src={proceduralSvgUrl}
          alt=""
          aria-hidden="true"
          width={size}
          height={size}
          decoding="async"
          onError={() => setSvgFailed(true)}
          className={`absolute inset-0 w-full h-full object-cover pointer-events-none ${
            forceMonochrome ? 'monochrome-cover' : 'cover-art-img-fallback'
          }`}
        />
      )}

      {/* 2. External cover image layer with negative-cached instant failover & 4:3 YT letterbox crop */}
      {shouldRenderImg && (() => {
        const cropLetterbox = isLetterboxedYtThumbUrl(currentImgSrc);
        const imgNode = (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img
            ref={imgRef}
            key={currentImgSrc}
            src={currentImgSrc}
            alt=""
            aria-hidden="true"
            width={size}
            height={size}
            referrerPolicy="no-referrer"
            decoding="async"
            loading={isHeroCover ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : undefined}
            onLoad={(e) => handleVerifiedImageLoad(e.currentTarget, currentImgSrc)}
            onError={() => advanceToFallback(currentImgSrc, false)}
            className={`absolute inset-0 w-full h-full object-cover ${
              isLoaded ? 'opacity-100' : 'opacity-0'
            } ${
              forceMonochrome
                ? 'monochrome-cover monochrome-cover-hover'
                : 'cover-art-img cover-art-img-hover'
            }`}
          />
        );

        return cropLetterbox ? (
          <div className="absolute inset-0 w-full h-full scale-[1.35]">
            {imgNode}
          </div>
        ) : (
          imgNode
        );
      })()}

      {/* 3. Subtle overlay gradient */}
      <div className="absolute inset-0 pointer-events-none bg-gradient-to-t from-black/40 via-transparent to-white/[0.03]" />
    </div>
  );
});

CoverArt.displayName = 'CoverArt';

export default CoverArt;
