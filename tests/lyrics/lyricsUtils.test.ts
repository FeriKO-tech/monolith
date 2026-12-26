import { describe, expect, it } from 'vitest';
import {
  buildAutoFlowLines,
  buildKaraokeWordSegments,
  cleanArtistForLyrics,
  cleanTrackTitleForLyrics,
  computeActiveLineProgress,
  computeAutoFlowActiveIndex,
  computeKaraokeLineProgress,
  computeLyricsScrollTarget,
  computeScrollDampingStep,
  computeSyncedLineSweepWindow,
  extractEmbeddedArtistAndTitle,
  extractGeniusLyricsFromHtml,
  extractLyricsFromYoutubeDescription,
  extractMusicAttributionFromDescription,
  extractMusicAttributionFromYtNextRaw,
  extractVideoDetailsFromYtNextRaw,
  hasCyrillicText,
  isSectionHeaderLine,
  isStrictArtistMatchForLyrics,
  isStrictTitleMatchForLyrics,
  normalizeLyricsCompareText,
  normalizeLyricsPhoneticLatin,
  normalizeTrackQuery,
  parseLrc,
  scoreLyricsCandidate,
  stripAnyBracketsForLyrics,
  transliterateCyrillicToLatin,
} from '@/lib/lyricsUtils';

describe('lyricsUtils - normalization, strict matching, LRC parsing, and attribution', () => {
  it('handles Cyrillic transliteration, phonetic normalization, and noise stripping', () => {
    expect(hasCyrillicText('Пошлая Молли')).toBe(true);
    expect(hasCyrillicText('Poshlaya Molly')).toBe(false);
    expect(transliterateCyrillicToLatin('Пошлая Молли - Контракт')).toBe('poshlaya molli kontrakt');
    expect(normalizeLyricsPhoneticLatin('Пошлая Молли')).toBe(
      normalizeLyricsPhoneticLatin('Poshlaya Molly')
    );
    expect(normalizeLyricsCompareText('Ёлка! (Live)')).toBe('елка live');

    expect(cleanTrackTitleForLyrics('After Dark (Official Music Video) [Slowed + Reverb]')).toBe(
      'After Dark'
    );
    expect(cleanTrackTitleForLyrics('ЯКОРЪ - Э')).toBe('ЯКОРЪ - Э');
    expect(stripAnyBracketsForLyrics('Midnight City (Synthwave / Blade Runner ambience...')).toBe(
      'Midnight City'
    );
    expect(cleanArtistForLyrics('Kavinsky - Topic')).toBe('Kavinsky');
    expect(cleanArtistForLyrics('Release')).toBe('');
  });

  it('extracts embedded Artist - Title on reuploads while guarding non-title suffixes and track numbers', () => {
    expect(extractEmbeddedArtistAndTitle('Mr.Kitty - After Dark (Official Audio)')).toEqual({
      embeddedArtist: 'Mr.Kitty',
      embeddedTitle: 'After Dark (Official Audio)',
    });
    expect(extractEmbeddedArtistAndTitle('ЯКОРЪ - Э')).toEqual({
      embeddedArtist: 'ЯКОРЪ',
      embeddedTitle: 'Э',
    });
    expect(extractEmbeddedArtistAndTitle('After Dark - Slowed + Reverb')).toBeNull();
    expect(extractEmbeddedArtistAndTitle('01 - Intro')).toBeNull();

    const reuploadQuery = normalizeTrackQuery(
      'Mr.Kitty - After Dark (Synthwave Edit)',
      'Random Reuploader'
    );
    expect(reuploadQuery.embeddedArtist).toBe('Mr.Kitty');
    expect(reuploadQuery.title).toBe('After Dark');
    expect(reuploadQuery.attempts[0]).toMatchObject({
      artist: 'Mr.Kitty',
      title: 'After Dark',
    });
    expect(reuploadQuery.allAllowedArtists).toEqual(
      expect.arrayContaining(['Mr.Kitty', 'Random Reuploader'])
    );

    const cyrQuery = normalizeTrackQuery('Контракт (feat. Друг)', 'Пошлая Молли');
    expect(cyrQuery.attempts.some((a) => a.title === 'kontrakt')).toBe(true);
  });

  it('parses standard LRC, [offset] headers, blank end markers, and Enhanced LRC word timings', () => {
    const lrc = [
      '[ti:Demo Song]',
      '[offset:+500]',
      '[00:10.50]<00:10.50>Hello <00:11.00>world <00:11.50>',
      '[00:14.00]Second line',
      '[00:17.50]',
      '[00:20.00][00:40.00]Chorus line',
    ].join('\n');

    const lines = parseLrc(lrc);
    expect(lines).toHaveLength(4);
    // +500ms offset shifts timestamps 0.5s earlier per LRC specification
    expect(lines[0].time).toBe(10);
    expect(lines[0].text).toBe('Hello world');
    expect(lines[0].words).toEqual([
      { time: 10, endTime: 10.5, text: 'Hello' },
      { time: 10.5, endTime: 11, text: 'world' },
    ]);
    expect(lines[0].endTime).toBe(11);

    // Blank timestamp marker becomes exact endTime of previous line
    expect(lines[1].time).toBe(13.5);
    expect(lines[1].endTime).toBe(17);

    // Multi-timestamp line expands into both chorus occurrences
    expect(lines[2].time).toBe(19.5);
    expect(lines[3].time).toBe(39.5);
    expect(parseLrc('')).toEqual([]);
  });

  it('enforces strict artist and title matching across scripts and rejects wrong songs cleanly', () => {
    expect(isStrictArtistMatchForLyrics('Poshlaya Molly', ['Пошлая Молли'])).toBe(true);
    expect(isStrictArtistMatchForLyrics('mthu', ['Пошлая Молли'])).toBe(false);

    expect(isStrictTitleMatchForLyrics('Kontrakt', 'Контракт').exact).toBe(true);
    expect(isStrictTitleMatchForLyrics('Pitiful', 'Контракт').matched).toBe(false);
    // 1-2 char titles require exact match
    expect(isStrictTitleMatchForLyrics('Эхо', 'Э').matched).toBe(false);
    expect(isStrictTitleMatchForLyrics('Э', 'Э').exact).toBe(true);

    const wrongSongScore = scoreLyricsCandidate(
      {
        trackName: 'Pitiful',
        artistName: 'mthu',
        duration: 180,
        syncedLyrics: '[00:01.00]Wrong lyrics',
      },
      { artist: 'Пошлая Молли', title: 'Контракт', targetDuration: 180 }
    );
    expect(wrongSongScore).toBe(-10000);

    const syncedExact = scoreLyricsCandidate(
      {
        trackName: 'Контракт',
        artistName: 'Пошлая Молли',
        duration: 180,
        syncedLyrics: '[00:01.00]<00:01.00>Line <00:02.00>one\n[00:05.00]Line two',
      },
      { artist: 'Пошлая Молли', title: 'Контракт', targetDuration: 180 }
    );
    const plainDrifted = scoreLyricsCandidate(
      {
        trackName: 'Контракт',
        artistName: 'Пошлая Молли',
        duration: 215,
        plainLyrics: 'Plain line one\nPlain line two',
      },
      { artist: 'Пошлая Молли', title: 'Контракт', targetDuration: 180 }
    );
    expect(syncedExact).toBeGreaterThan(plainDrifted);
  });

  it('computes AUTO-FLOW timings, tap-to-sync anchors, karaoke sweeps, and smooth scroll damping', () => {
    expect(isSectionHeaderLine('[Куплет 1]')).toBe(true);
    expect(isSectionHeaderLine('[Chorus: Guest]')).toBe(true);
    expect(isSectionHeaderLine('Just singing along tonight')).toBe(false);

    const plain = [
      '[Verse 1]',
      'First line of the song',
      'Second line follows here',
      '',
      '[Chorus]',
      'Third chorus line',
      'Fourth ending line',
    ].join('\n');

    const flow = buildAutoFlowLines(plain, 120);
    expect(flow).toHaveLength(7);
    expect(flow[0].isSectionHeader).toBe(true);
    expect(flow[3].isBlank).toBe(true);
    expect(flow[1].estimatedTime).toBeLessThan(flow[2].estimatedTime);
    expect(flow[2].estimatedTime).toBeLessThan(flow[5].estimatedTime);

    // Anchor recalibration pins target line precisely
    const anchored = buildAutoFlowLines(plain, 120, { lineIndex: 5, anchorTimeSec: 60 });
    expect(anchored[5].estimatedTime).toBe(60);
    expect(anchored[1].estimatedTime).toBeLessThan(60);
    expect(anchored[6].estimatedTime).toBeGreaterThan(60);

    // Active index skips blank & section header lines
    expect(computeAutoFlowActiveIndex(anchored, 0, 0)).toBe(1);
    expect(computeAutoFlowActiveIndex(anchored, 60.2, 0)).toBe(5);

    // Sweep window caps long instrumental solo gap
    const cappedWindow = computeSyncedLineSweepWindow({
      line: { time: 10, text: 'Short vocal phrase' },
      nextLineTime: 45,
      trackDurationSec: 180,
    });
    expect(cappedWindow.startSec).toBe(10);
    expect(cappedWindow.endSec).toBeLessThan(20);

    // Karaoke word segments and word-level progress
    const segments = buildKaraokeWordSegments('Hello neon world');
    expect(segments.filter((s) => !s.isSpace)).toHaveLength(3);
    const wordProgress = computeKaraokeLineProgress({
      nowSec: 11.25,
      startSec: 10,
      endSec: 13,
      lineWords: [
        { time: 10, endTime: 11, text: 'Hello' },
        { time: 11, endTime: 12, text: 'neon' },
        { time: 12, endTime: 13, text: 'world' },
      ],
      segments,
    });
    expect(wordProgress).toBeGreaterThan(0.3);
    expect(wordProgress).toBeLessThan(0.7);
    expect(computeActiveLineProgress(11.5, 10, 13)).toBeCloseTo(0.5, 4);

    // Scroll target and exponential damping
    expect(
      computeLyricsScrollTarget({
        containerHeight: 400,
        scrollHeight: 1200,
        lineOffsetTop: 500,
        lineHeight: 40,
      })
    ).toBe(360);
    const step = computeScrollDampingStep(100, 200, 0.016);
    expect(step.settled).toBe(false);
    expect(step.nextScrollTop).toBeGreaterThan(100);
    expect(computeScrollDampingStep(199.8, 200, 0.016)).toEqual({
      nextScrollTop: 200,
      settled: true,
    });
  });

  it('extracts YouTube Content ID attribution, description lyrics, and Genius nested HTML blocks', () => {
    const ytNextPayload = {
      contents: {
        twoColumnWatchNextResults: {
          results: {
            results: {
              contents: [
                {
                  videoPrimaryInfoRenderer: {
                    title: { runs: [{ text: 'Full Untruncated Video Title' }] },
                  },
                },
                {
                  videoSecondaryInfoRenderer: {
                    owner: {
                      videoOwnerRenderer: {
                        title: { simpleText: 'Music Channel' },
                      },
                    },
                    attributedDescription: {
                      content: 'Provided to YouTube by Label\nNightcall · Kavinsky',
                    },
                  },
                },
              ],
            },
          },
        },
      },
      engagementPanels: [
        {
          videoAttributeViewModel: {
            title: { content: 'Nightcall' },
            subtitle: { content: 'Kavinsky' },
          },
        },
        {
          rows: [
            {
              metadataRowRenderer: {
                title: { simpleText: 'Song' },
                contents: [{ simpleText: 'Resonance' }],
              },
            },
            {
              metadataRowRenderer: {
                title: { simpleText: 'Artist' },
                contents: [{ simpleText: 'HOME' }],
              },
            },
          ],
        },
      ],
    };

    const attr = extractMusicAttributionFromYtNextRaw(ytNextPayload);
    expect(attr).toEqual([
      { artist: 'Kavinsky', title: 'Nightcall', source: 'yt-content-id' },
      { artist: 'HOME', title: 'Resonance', source: 'yt-content-id' },
    ]);

    const details = extractVideoDetailsFromYtNextRaw(ytNextPayload);
    expect(details.fullTitle).toBe('Full Untruncated Video Title');
    expect(details.channelName).toBe('Music Channel');
    expect(details.description).toContain('Provided to YouTube by Label');

    const descAttr = extractMusicAttributionFromDescription(
      'Provided to YouTube by Label\nNightcall · Kavinsky\nSong: After Dark\nArtist: Mr.Kitty'
    );
    expect(descAttr).toEqual([
      { artist: 'Kavinsky', title: 'Nightcall', source: 'yt-description' },
      { artist: 'Mr.Kitty', title: 'After Dark', source: 'yt-description' },
    ]);

    const descWithLyrics = [
      'Official audio upload',
      'Lyrics:',
      '[Verse 1]',
      'Neon skyline glowing in the rain tonight',
      'Driving past the empty midnight highway lights',
      'Heartbeat pulsing to the analog bassline',
      'Every shadow fading in the chrome skyline',
      'Hold the frequency until the morning breaks',
      'Never looking back at every turn we take',
      'Instagram: @example',
    ].join('\n');
    const extractedDescLyrics = extractLyricsFromYoutubeDescription(descWithLyrics);
    expect(extractedDescLyrics).toContain('Neon skyline glowing');
    expect(extractedDescLyrics).not.toContain('Instagram:');

    const geniusHtml =
      '<div data-lyrics-container="true">' +
      '<div data-exclude-from-selection="true"><div>42 Contributors</div></div>' +
      '<span>Line one &amp; two<br/>Line three&#39;s echo</span>' +
      '</div>';
    expect(extractGeniusLyricsFromHtml(geniusHtml)).toBe("Line one & two\nLine three's echo");
    expect(extractGeniusLyricsFromHtml('<div>no lyrics</div>')).toBeNull();
  });
});
