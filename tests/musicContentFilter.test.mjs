import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractDirectYoutubeUrlVideoId,
  filterMusicOnlyTracks,
  isLikelyMusicTrack,
} from '../src/lib/musicContentFilter.ts';

describe('musicContentFilter', () => {
  it('rejects MrBeast 41-minute video across youtube-web and ytmusic-video', () => {
    const mrBeast = {
      title: '50 YouTubers Fight For $1,000,000',
      artist: 'MrBeast',
      channel: 'MrBeast',
      duration: 2487,
    };

    assert.equal(isLikelyMusicTrack(mrBeast, { origin: 'youtube-web' }), false);
    assert.equal(isLikelyMusicTrack(mrBeast, { origin: 'ytmusic-video' }), false);
    assert.equal(isLikelyMusicTrack(mrBeast, { origin: 'ytmusic-song' }), false);
  });

  it('rejects Marrying in Portugal legal advice video on youtube-web and ytmusic-video', () => {
    const portugal = {
      title: 'Marrying in Portugal as a Foreigner - What You NEED to Know',
      artist: 'Fresh - Legal Advice for Expats in Portugal',
      channel: 'Fresh - Legal Advice for Expats in Portugal',
      duration: 520,
    };

    assert.equal(isLikelyMusicTrack(portugal, { origin: 'youtube-web' }), false);
    assert.equal(isLikelyMusicTrack(portugal, { origin: 'ytmusic-video' }), false);
  });

  it('rejects 35-minute podcast, Shorts (< 40s), missing duration on youtube-web, and 6-minute vlogs/tutorials', () => {
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Joe Rogan Experience #2100 Podcast', artist: 'PowerfulJRE', duration: 2100 },
        { origin: 'youtube-web' }
      ),
      false
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Подкаст про музыку выпуск #14', artist: 'Music Talk', duration: 2100 },
        { origin: 'ytmusic-song' }
      ),
      false
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'A Day in Lisbon - Travel Morning Routine', artist: 'Alex Travels', duration: 360 },
        { origin: 'youtube-web' }
      ),
      false
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'How to Build a Desk Setup Tutorial', artist: 'Tech Guy', duration: 360 },
        { origin: 'youtube-web' }
      ),
      false
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Мой влог из Токио', artist: 'Dima Channel', duration: 360 },
        { origin: 'ytmusic-video' }
      ),
      false
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Quick Riff Short', artist: 'Guitarist - Topic', duration: 28 },
        { origin: 'ytmusic-song' }
      ),
      false
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Mr. Kitty - After Dark', artist: 'Mr. Kitty', duration: 0 },
        { origin: 'youtube-web' }
      ),
      false
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Mr. Kitty - After Dark', artist: 'Mr. Kitty', duration: Number.NaN },
        { origin: 'youtube-web' }
      ),
      false
    );
  });

  it('allows genuine music tracks including short Cyrillic titles and long progressive rock songs', () => {
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Mr. Kitty - After Dark', artist: 'Mr. Kitty', duration: 259 },
        { origin: 'ytmusic-song' }
      ),
      true
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Mr. Kitty - After Dark', artist: 'Mr. Kitty', duration: 259 },
        { origin: 'youtube-web' }
      ),
      true
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'unhappy', artist: 's0rrow', duration: 99 },
        { origin: 'ytmusic-song' }
      ),
      true
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Э', artist: 'НАВЕРНОЕ ПОЭТ, ЯКОРЪ', duration: 124 },
        { origin: 'ytmusic-song' }
      ),
      true
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Deftones - Be Quiet and Drive', artist: 'Deftones', duration: 308 },
        { origin: 'youtube-web' }
      ),
      true
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Deftones - Be Quiet and Drive', artist: 'Deftones', duration: 308 },
        { origin: 'ytmusic-song' }
      ),
      true
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Pink Floyd - Shine On', artist: 'Pink Floyd', duration: 540 },
        { origin: 'youtube-web' }
      ),
      true
    );
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Pink Floyd - Shine On', artist: 'Pink Floyd', duration: 540 },
        { origin: 'ytmusic-song' }
      ),
      true
    );
    // Soft words like "News" must not drop genuine YouTube Music songs
    assert.equal(
      isLikelyMusicTrack(
        { title: 'Good News', artist: 'Mac Miller', duration: 342 },
        { origin: 'ytmusic-song' }
      ),
      true
    );
  });

  it('filters mixed lists cleanly via filterMusicOnlyTracks', () => {
    const mixed = [
      { id: '1', title: '50 YouTubers Fight For $1,000,000', artist: 'MrBeast', duration: 2487 },
      { id: '2', title: 'Mr. Kitty - After Dark', artist: 'Mr. Kitty', duration: 259 },
      {
        id: '3',
        title: 'Marrying in Portugal as a Foreigner - What You NEED to Know',
        artist: 'Fresh - Legal Advice for Expats in Portugal',
        duration: 520,
      },
      { id: '4', title: 'Deftones - Be Quiet and Drive', artist: 'DeftonesVEVO', duration: 308 },
    ];
    const kept = filterMusicOnlyTracks(mixed, { origin: 'youtube-web' });
    assert.deepEqual(
      kept.map((t) => t.id),
      ['2', '4']
    );
  });

  it('extracts direct YouTube URL video IDs for bypass', () => {
    assert.equal(
      extractDirectYoutubeUrlVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s'),
      'dQw4w9WgXcQ'
    );
    assert.equal(
      extractDirectYoutubeUrlVideoId('https://youtu.be/dQw4w9WgXcQ?si=abc'),
      'dQw4w9WgXcQ'
    );
    assert.equal(
      extractDirectYoutubeUrlVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ'),
      'dQw4w9WgXcQ'
    );
    assert.equal(
      extractDirectYoutubeUrlVideoId('youtube.com/watch?v=dQw4w9WgXcQ'),
      'dQw4w9WgXcQ'
    );
    assert.equal(extractDirectYoutubeUrlVideoId('Mr. Kitty After Dark'), null);
  });
});
