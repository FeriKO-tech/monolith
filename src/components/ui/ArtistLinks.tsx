'use client';

import React, { useMemo } from 'react';
import { splitCollabArtists } from '@/lib/artistUtils';

interface ArtistLinksProps {
  artist: string;
  onOpenArtist: (artistName: string) => void;
  className?: string;
  buttonClassName?: string;
  separatorClassName?: string;
  titlePrefix?: string;
  stopPropagation?: boolean;
}

/**
 * Renders single or multi-artist collaboration strings as individual clickable artist links,
 * allowing direct navigation to any collaborator's official profile without breaking compact rows.
 */
export const ArtistLinks: React.FC<ArtistLinksProps> = React.memo(
  ({
    artist,
    onOpenArtist,
    className = '',
    buttonClassName = '',
    separatorClassName = '',
    titlePrefix,
    stopPropagation = false,
  }) => {
    const artists = useMemo(() => splitCollabArtists(artist), [artist]);

    if (artists.length === 0) return null;

    if (artists.length === 1) {
      const single = artists[0];
      return (
        <button
          type="button"
          onClick={(e) => {
            if (stopPropagation) e.stopPropagation();
            onOpenArtist(single);
          }}
          className={`min-w-0 max-w-full block ${className} ${buttonClassName}`.trim()}
          title={titlePrefix ? `${titlePrefix}: ${single}` : single}
        >
          {single}
        </button>
      );
    }

    return (
      <span className={`min-w-0 max-w-full block truncate ${className}`.trim()}>
        {artists.map((name, idx) => (
          <React.Fragment key={`${name}-${idx}`}>
            {idx > 0 && (
              <span className={separatorClassName || 'opacity-60'} aria-hidden="true">
                {', '}
              </span>
            )}
            <button
              type="button"
              onClick={(e) => {
                if (stopPropagation) e.stopPropagation();
                onOpenArtist(name);
              }}
              className={`inline hover:underline transition-colors ${buttonClassName}`.trim()}
              title={titlePrefix ? `${titlePrefix}: ${name}` : name}
            >
              {name}
            </button>
          </React.Fragment>
        ))}
      </span>
    );
  }
);

ArtistLinks.displayName = 'ArtistLinks';

export default ArtistLinks;
