'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { coverToDataURL, isValidImageSrc } from '@/lib/utils';
import { useMonolithStore } from '@/lib/store';

interface CoverArtProps {
  seed?: number;
  coverUrl?: string;
  coverFallbacks?: string[];
  size?: number;
  className?: string;
  alt?: string;
  forceMonochrome?: boolean;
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
  const isMonochrome = useMonolithStore((s) => s.isMonochromeCover);

  // Procedural SVG background data URL is always available as permanent base layer
  const proceduralSvgUrl = useMemo(() => {
    return coverToDataURL(seed, Math.min(size * 2, 400));
  }, [seed, size]);

  // List of validated candidate image URLs to try in order
  const candidateUrls = useMemo(() => {
    const list = [coverUrl, ...(coverFallbacks || [])]
      .map((u) => (typeof u === 'string' ? u.trim() : ''))
      .filter((u): u is string => isValidImageSrc(u));
    return Array.from(new Set(list));
  }, [coverUrl, coverFallbacks]);
  const candidateUrlsKey = candidateUrls.join('|');

  const [urlIndex, setUrlIndex] = useState(0);
  const [isLoaded, setIsLoaded] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
  const [svgFailed, setSvgFailed] = useState(false);

  useEffect(() => {
    setSvgFailed(false);
  }, [proceduralSvgUrl]);

  // Reset state whenever candidate image URLs change
  useEffect(() => {
    setUrlIndex(0);
    setIsLoaded(false);
    setHasFailed(false);
  }, [candidateUrlsKey]);

  const currentImgSrc = candidateUrls[urlIndex];
  const shouldRenderImg = isValidImageSrc(currentImgSrc) && !hasFailed;

  const handleImgError = () => {
    if (urlIndex + 1 < candidateUrls.length) {
      setUrlIndex((prev) => prev + 1);
      setIsLoaded(false);
    } else {
      setHasFailed(true);
    }
  };

  return (
    <div
      role="img"
      aria-label={alt}
      className={`relative overflow-hidden rounded-md bg-[#0a0a0a] border border-white/[0.08] select-none ${className}`}
      style={{ width: size, height: size }}
    >
      {/* 1. Procedural SVG base layer */}
      {proceduralSvgUrl && !svgFailed && (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img
          src={proceduralSvgUrl}
          alt=""
          aria-hidden="true"
          width={size}
          height={size}
          onError={() => setSvgFailed(true)}
          className={`absolute inset-0 w-full h-full object-cover pointer-events-none transition-[filter] duration-300 ${
            isMonochrome || forceMonochrome
              ? 'monochrome-cover'
              : 'grayscale-0 brightness-100'
          }`}
        />
      )}

      {/* 2. External cover image layer with graceful fallback */}
      {shouldRenderImg && (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img
          key={currentImgSrc}
          src={currentImgSrc}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          decoding="async"
          loading="lazy"
          onLoad={() => setIsLoaded(true)}
          onError={handleImgError}
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${
            isLoaded ? 'opacity-100' : 'opacity-0'
          } ${
            isMonochrome || forceMonochrome
              ? 'monochrome-cover monochrome-cover-hover'
              : 'grayscale-0 brightness-100 hover:scale-105'
          }`}
        />
      )}

      {/* 3. Subtle overlay grain/gradient */}
      <div className="absolute inset-0 pointer-events-none bg-gradient-to-t from-black/40 via-transparent to-white/[0.03]" />
    </div>
  );
});

CoverArt.displayName = 'CoverArt';

export default CoverArt;
