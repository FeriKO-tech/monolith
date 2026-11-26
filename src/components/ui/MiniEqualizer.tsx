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
        className={`w-[2px] bg-current rounded-full transition-all duration-300 ${
          isPlaying ? 'eq-bar-1' : 'h-1 opacity-40'
        }`}
      />
      <span
        className={`w-[2px] bg-current rounded-full transition-all duration-300 ${
          isPlaying ? 'eq-bar-2' : 'h-2 opacity-40'
        }`}
      />
      <span
        className={`w-[2px] bg-current rounded-full transition-all duration-300 ${
          isPlaying ? 'eq-bar-3' : 'h-1.5 opacity-40'
        }`}
      />
      <span
        className={`w-[2px] bg-current rounded-full transition-all duration-300 ${
          isPlaying ? 'eq-bar-4' : 'h-2.5 opacity-40'
        }`}
      />
    </div>
  );
};

export default MiniEqualizer;
