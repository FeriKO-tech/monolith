'use client';

import React from 'react';

export const FilmGrain: React.FC = () => {
  return (
    <div
      className="fixed inset-0 pointer-events-none z-50 overflow-hidden opacity-[0.028]"
      aria-hidden="true"
    >
      <svg
        className="w-[200%] h-[200%] -top-[50%] -left-[50%] absolute animate-grain"
        xmlns="http://www.w3.org/2000/svg"
      >
        <filter id="monolith-grain">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.8"
            numOctaves="3"
            stitchTiles="stitch"
          />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width="100%" height="100%" filter="url(#monolith-grain)" />
      </svg>
    </div>
  );
};

export default FilmGrain;
