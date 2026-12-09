'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { coverToDataURL, isValidImageSrc } from '@/lib/utils';

interface CoverArtProps {
  seed?: number;
  coverUrl?: string;
  coverFallbacks?: string[];
  size?: number;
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
  if (!host || SHARED_CDN_HOSTS.has(host)) return false;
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
    if (host && !SHARED_CDN_HOSTS.has(host)) {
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

function deriveCompactThumbnailUrl(url: string): string | null {
  const host = extractCoverHost(url);
  if (!host) return null;
  if (host === 'i.ytimg.com' || host === 'img.youtube.com') {
    const compact = url.replace(
      /\/(?:maxresdefault|sddefault|hqdefault)\.jpg(?=$|\?)/i,
      '/mqdefault.jpg'
    );
    return compact !== url ? compact : null;
  }
  if (
    host === 'lh3.googleusercontent.com' ||
    host === 'yt3.ggpht.com' ||
    host === 'yt3.googleusercontent.com'
  ) {
    const whMatch = url.match(/=w(\d+)-h(\d+)([^/?#]*)$/);
    if (whMatch && (Number(whMatch[1]) > 150 || Number(whMatch[2]) > 150)) {
      return url.replace(/=w\d+-h\d+[^/?#]*$/, '=w120-h120-l90-rj');
    }
    const sMatch = url.match(/=s(\d+)([^/?#]*)$/);
    if (sMatch && Number(sMatch[1]) > 150) {
      return url.replace(/=s\d+[^/?#]*$/, '=s120-c-k-c0x00ffffff-no-rj');
    }
  }
  return null;
}

function isCompactArtworkUrl(url: string): boolean {
  return (
    /(?:\/|_)150x150(?:\.|_|$|\?)/i.test(url) ||
    /\/(?:mqdefault|default)\.jpg(?=$|\?)/i.test(url) ||
    /=w(?:60|80|96|120)-h(?:60|80|96|120)/i.test(url) ||
    /=s(?:60|80|96|120)(?:-|$)/i.test(url)
  );
}

export const CoverArt: React.FC<CoverArtProps> = React.memo(({
  seed = 0,
  coverUrl,
  coverFallbacks,
  size = 200,
  className = '',
  alt = 'Cover Art',
  forceMonochrome = false,
}) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const preferCompactThumb = size <= 64;

  // List of validated candidate image URLs excluding already-failed / timed-out URLs & dead hosts,
  // deduplicated by hostname for non-shared CDNs (prevents 480x480 -> 1000x1000 -> 150x150 cascade on dead nodes).
  // For small thumbnail slots (size <= 64), prefer compact 120-150px / mqdefault URLs with full-res kept as fallback.
  const candidateUrls = useMemo(() => {
    const baseRaw = [coverUrl, ...(coverFallbacks || [])]
      .map((u) => (typeof u === 'string' ? u.trim() : ''))
      .filter((u): u is string => isValidImageSrc(u));

    let orderedRaw = baseRaw;
    if (preferCompactThumb && baseRaw.length > 0) {
      const compactFirst: string[] = [];
      const rest: string[] = [];
      for (const u of baseRaw) {
        if (isCompactArtworkUrl(u)) {
          compactFirst.push(u);
        } else {
          const derived = deriveCompactThumbnailUrl(u);
          if (derived) compactFirst.push(derived);
          rest.push(u);
        }
      }
      orderedRaw = [...compactFirst, ...rest];
    }

    const raw = orderedRaw.filter((u) => !isCoverUrlBlocked(u));

    const seenUrls = new Set<string>();
    const seenExternalHosts = new Set<string>();
    const result: string[] = [];

    for (const url of raw) {
      if (seenUrls.has(url)) continue;
      const host = extractCoverHost(url);
      if (host && !SHARED_CDN_HOSTS.has(host)) {
        if (seenExternalHosts.has(host)) continue;
        seenExternalHosts.add(host);
      }
      seenUrls.add(url);
      result.push(url);
    }

    return result;
  }, [coverUrl, coverFallbacks, preferCompactThumb]);
  const candidateUrlsKey = candidateUrls.join('|');

  const [urlIndex, setUrlIndex] = useState(0);
  const [isLoaded, setIsLoaded] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
  const [svgFailed, setSvgFailed] = useState(false);
  const [isInView, setIsInView] = useState(false);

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

  // Handle already-complete cached images + guard visible loads against ERR_CONNECTION_TIMED_OUT hangs
  useEffect(() => {
    if (!shouldRenderImg || isLoaded || !currentImgSrc) return;
    const img = imgRef.current;
    if (img && img.complete) {
      if (img.naturalWidth > 0) {
        setIsLoaded(true);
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
        setIsLoaded(true);
        return;
      }
      advanceToFallback(currentImgSrc, true);
    }, COVER_LOAD_TIMEOUT_MS);

    return () => clearTimeout(timer);
  }, [shouldRenderImg, isLoaded, isInView, currentImgSrc, advanceToFallback]);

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

      {/* 2. External cover image layer with negative-cached instant failover */}
      {shouldRenderImg && (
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
          loading="lazy"
          onLoad={() => setIsLoaded(true)}
          onError={() => advanceToFallback(currentImgSrc, false)}
          className={`absolute inset-0 w-full h-full object-cover ${
            isLoaded ? 'opacity-100' : 'opacity-0'
          } ${
            forceMonochrome
              ? 'monochrome-cover monochrome-cover-hover'
              : 'cover-art-img cover-art-img-hover'
          }`}
        />
      )}

      {/* 3. Subtle overlay gradient */}
      <div className="absolute inset-0 pointer-events-none bg-gradient-to-t from-black/40 via-transparent to-white/[0.03]" />
    </div>
  );
});

CoverArt.displayName = 'CoverArt';

export default CoverArt;
