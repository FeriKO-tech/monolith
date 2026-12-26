import { describe, expect, it } from 'vitest';
import {
  buildClientYtPrefetchKey,
  extractSoundCloudId,
  extractYoutubeId,
  parseStreamNodeFirestoreRestDoc,
  resolveApiUrl,
  resolveStreamUrl,
  setActiveAudiusHost,
} from '@/lib/streamNode';

describe('streamNode routing, ID extraction, and URL resolution', () => {
  it('extracts valid YouTube 11-char IDs and SoundCloud numeric IDs strictly', () => {
    expect(extractYoutubeId({ id: 'yt-dQw4w9WgXcQ', source: 'youtube' })).toBe('dQw4w9WgXcQ');
    expect(extractYoutubeId({ id: 'yt-dQw4w9WgXcQ' })).toBe('dQw4w9WgXcQ');
    expect(extractYoutubeId({ id: 'yt-short', source: 'youtube' })).toBeNull();
    expect(extractYoutubeId({ id: 'sc-123456789', source: 'soundcloud' })).toBeNull();
    expect(extractYoutubeId(null)).toBeNull();

    expect(extractSoundCloudId({ id: 'sc-641083998', source: 'soundcloud' })).toBe('641083998');
    expect(extractSoundCloudId({ id: 'sc-641083998' })).toBe('641083998');
    expect(extractSoundCloudId({ id: 'sc-12', source: 'soundcloud' })).toBeNull();
    expect(extractSoundCloudId({ id: 'yt-dQw4w9WgXcQ', source: 'youtube' })).toBeNull();
  });

  it('builds consistent YouTube prefetch keys (sharing :ios-mp4 across quality tiers on iOS)', () => {
    expect(buildClientYtPrefetchKey('dQw4w9WgXcQ', 'high', false)).toBe('yt:dQw4w9WgXcQ:high');
    expect(buildClientYtPrefetchKey('dQw4w9WgXcQ', 'low', false)).toBe('yt:dQw4w9WgXcQ:low');
    expect(buildClientYtPrefetchKey('dQw4w9WgXcQ', 'high', true)).toBe('yt:dQw4w9WgXcQ:ios-mp4');
    expect(buildClientYtPrefetchKey('dQw4w9WgXcQ', 'low', true)).toBe('yt:dQw4w9WgXcQ:ios-mp4');
  });

  it('parses Firestore REST system/streamNode payloads safely and strips trailing slashes', () => {
    expect(
      parseStreamNodeFirestoreRestDoc({
        fields: {
          url: { stringValue: 'https://monolith-node.duckdns.org///' },
          status: { stringValue: 'online' },
        },
      })
    ).toEqual({
      url: 'https://monolith-node.duckdns.org',
      explicitlyOffline: false,
    });

    expect(
      parseStreamNodeFirestoreRestDoc({
        fields: {
          url: { stringValue: 'https://monolith-node.duckdns.org' },
          status: { stringValue: 'offline' },
        },
      })
    ).toEqual({
      url: 'https://monolith-node.duckdns.org',
      explicitlyOffline: true,
    });

    // Rejects javascript: or malformed URLs
    expect(
      parseStreamNodeFirestoreRestDoc({
        fields: {
          url: { stringValue: 'javascript:alert(1)' },
        },
      })
    ).toEqual({
      url: '',
      explicitlyOffline: false,
    });

    expect(parseStreamNodeFirestoreRestDoc(null)).toBeNull();
    expect(parseStreamNodeFirestoreRestDoc([])).toBeNull();
    expect(parseStreamNodeFirestoreRestDoc({})).toBeNull();
  });

  it('resolves stream URLs for blob, direct HTTPS, Audius direct offload, and YouTube/SoundCloud downloads', () => {
    expect(resolveStreamUrl('')).toBe('');
    expect(resolveStreamUrl('blob:https://echolith.web.app/uuid-1')).toBe(
      'blob:https://echolith.web.app/uuid-1'
    );
    expect(resolveStreamUrl('https://cdn.example.com/audio.mp3')).toBe(
      'https://cdn.example.com/audio.mp3'
    );

    // Audius always offloads directly to discovery node (never proxies 320kbps MP3 through Oracle VPS)
    setActiveAudiusHost('https://audius-node.example.org/');
    expect(resolveStreamUrl('/api/music/stream?provider=audius&id=track99')).toBe(
      'https://audius-node.example.org/v1/tracks/track99/stream?app_name=ECHOLITH'
    );

    // YouTube stream attaches real title/artist metadata but ignores placeholder titles/artists
    const ytResolved = resolveStreamUrl('/api/music/stream?provider=youtube&id=dQw4w9WgXcQ', {
      title: 'Never Gonna Give You Up',
      artist: 'Rick Astley',
    });
    expect(ytResolved).toContain('/api/music/stream?');
    expect(ytResolved).toContain('provider=youtube');
    expect(ytResolved).toContain('id=dQw4w9WgXcQ');
    expect(ytResolved).toContain('title=Never+Gonna+Give+You+Up');
    expect(ytResolved).toContain('artist=Rick+Astley');

    const ytPlaceholder = resolveStreamUrl('/api/music/stream?provider=youtube&id=dQw4w9WgXcQ', {
      title: 'YouTube Stream (dQw4w9WgXcQ)',
      artist: 'YouTube Artist',
    });
    expect(ytPlaceholder).not.toContain('title=');
    expect(ytPlaceholder).not.toContain('artist=');

    // Download mode converts HLS routes back to progressive /api/music/stream with download=1
    const scDownload = resolveStreamUrl('/api/music/sc-hls?mode=playlist&id=641083998', {
      download: true,
    });
    expect(scDownload).toContain('/api/music/stream?');
    expect(scDownload).toContain('provider=soundcloud');
    expect(scDownload).toContain('id=641083998');
    expect(scDownload).toContain('download=1');
    expect(scDownload).not.toContain('mode=');

    const ytDownload = resolveStreamUrl('/api/music/hls/playlist.m3u8?provider=youtube&id=dQw4w9WgXcQ', {
      download: true,
    });
    expect(ytDownload).toContain('/api/music/stream?');
    expect(ytDownload).toContain('download=1');

    // Relative API URL normalization
    expect(resolveApiUrl('api/health')).toBe('/api/health');
    expect(resolveApiUrl('/api/health')).toBe('/api/health');
  });
});
