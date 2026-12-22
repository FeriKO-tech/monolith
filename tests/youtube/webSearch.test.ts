import { describe, expect, it } from 'vitest';
import { normalizeYoutubeSearchVideo } from '@/lib/youtube/webSearch';

describe('youtube/webSearch normalizeYoutubeSearchVideo', () => {
  it('normalizes a standard youtubei.js Video node into YtWebVideoCandidate', () => {
    const item = normalizeYoutubeSearchVideo({
      video_id: 'dQw4w9WgXcQ',
      title: { text: 'Never Gonna Give You Up (Official Audio)' },
      author: { name: 'Rick Astley - Topic' },
      duration: { seconds: 213, text: '3:33' },
      thumbnails: [
        { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg', width: 320 },
        { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', width: 480 },
      ],
      is_live: false,
      is_upcoming: false,
      badges: [],
    });

    expect(item).not.toBeNull();
    expect(item?.videoId).toBe('dQw4w9WgXcQ');
    expect(item?.title).toBe('Never Gonna Give You Up (Official Audio)');
    expect(item?.author.name).toBe('Rick Astley - Topic');
    expect(item?.seconds).toBe(213);
    expect(item?.timestamp).toBe('3:33');
    expect(item?.thumbnail).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(item?.image).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(item?.live).toBe(false);
  });

  it('parses duration from length_text when numeric seconds are missing and marks live streams', () => {
    const parsedDuration = normalizeYoutubeSearchVideo({
      id: 'kXYiU_JCYtU',
      title: { runs: [{ text: 'Linkin Park - Numb' }] },
      author: 'Linkin Park',
      length_text: { text: '3:07' },
      best_thumbnail: { url: '//i.ytimg.com/vi/kXYiU_JCYtU/hqdefault.jpg' },
    });
    expect(parsedDuration?.seconds).toBe(187);
    expect(parsedDuration?.thumbnail).toBe('https://i.ytimg.com/vi/kXYiU_JCYtU/hqdefault.jpg');
    expect(parsedDuration?.live).toBe(false);

    const liveStream = normalizeYoutubeSearchVideo({
      video_id: 'jfKfPfyJRdk',
      title: { text: 'lofi hip hop radio' },
      author: { name: 'Lofi Girl' },
      length_text: { text: 'LIVE' },
      is_live: true,
    });
    expect(liveStream?.live).toBe(true);
    expect(liveStream?.is_live).toBe(true);
  });

  it('rejects nodes without a valid 11-character videoId or title', () => {
    expect(normalizeYoutubeSearchVideo(null)).toBeNull();
    expect(normalizeYoutubeSearchVideo({ video_id: 'bad', title: 'Test' })).toBeNull();
    expect(normalizeYoutubeSearchVideo({ video_id: 'dQw4w9WgXcQ', title: '' })).toBeNull();
  });
});
