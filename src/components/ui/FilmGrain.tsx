'use client';

import React, { useEffect, useState } from 'react';

let cachedGrainTileUrl: string | null = null;

function getStaticGrainTileUrl(): string | null {
  if (cachedGrainTileUrl) return cachedGrainTileUrl;
  if (typeof document === 'undefined') return null;

  try {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const img = ctx.createImageData(size, size);
    const data = img.data;
    let seed = 0x9e3779b9;
    for (let i = 0; i < data.length; i += 4) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const v = seed & 0xff;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    cachedGrainTileUrl = canvas.toDataURL('image/png');
    return cachedGrainTileUrl;
  } catch {
    return null;
  }
}

export const FilmGrain: React.FC = React.memo(() => {
  const [tileUrl, setTileUrl] = useState<string | null>(cachedGrainTileUrl);

  useEffect(() => {
    if (!tileUrl) {
      setTileUrl(getStaticGrainTileUrl());
    }
  }, [tileUrl]);

  if (!tileUrl) return null;

  return (
    <div
      className="fixed inset-0 pointer-events-none z-50 opacity-[0.03]"
      style={{
        backgroundImage: `url("${tileUrl}")`,
        backgroundRepeat: 'repeat',
        backgroundSize: '128px 128px',
        contain: 'strict',
      }}
      aria-hidden="true"
    />
  );
});

FilmGrain.displayName = 'FilmGrain';

export default FilmGrain;
