'use client';

import React from 'react';

interface MiniEqualizerProps {
  isPlaying: boolean;
  className?: string;
}

export const MiniEqualizer: React.FC<MiniEqualizerProps> = ({ isPlaying, className = '' }) => {
  return (
    <div
      className={`inline-flex items-end gap-[2px] h-3.5 w-4 px-0.5 justify-center ${className}`}
      title={isPlaying ? 'Playing' : 'Paused'}
    >
      <span
        className={`w-[2px] h-3.5 origin-bottom bg-current rounded-full transition-opacity duration-200 ${
          isPlaying ? 'eq-bar-1' : 'scale-y-[0.28] opacity-40'
        }`}
      />
      <span
        className={`w-[2px] h-3.5 origin-bottom bg-current rounded-full transition-opacity duration-200 ${
          isPlaying ? 'eq-bar-2' : 'scale-y-[0.55] opacity-40'
        }`}
      />
      <span
        className={`w-[2px] h-3.5 origin-bottom bg-current rounded-full transition-opacity duration-200 ${
          isPlaying ? 'eq-bar-3' : 'scale-y-[0.42] opacity-40'
        }`}
      />
      <span
        className={`w-[2px] h-3.5 origin-bottom bg-current rounded-full transition-opacity duration-200 ${
          isPlaying ? 'eq-bar-4' : 'scale-y-[0.68] opacity-40'
        }`}
      />
    </div>
  );
};

export default MiniEqualizer;
