import { describe, expect, it } from 'vitest';
import {
  buildYtHeadCacheKey,
  buildYtStreamCacheKey,
  isHeAacStreamUrl,
  isIosCompatibleAudio,
  shouldCacheYtStreamForKey,
} from '@/lib/ytCacheKey';

describe('ytCacheKey', () => {
  it('shares a single :ios-mp4 stream cache key across high and low quality when preferMp4 is true', () => {
    const highIos = buildYtStreamCacheKey('kXYiU_JCYtU', 'high', true);
    const lowIos = buildYtStreamCacheKey('kXYiU_JCYtU', 'low', true);

    expect(highIos).toBe('kXYiU_JCYtU:ios-mp4');
    expect(lowIos).toBe('kXYiU_JCYtU:ios-mp4');
    expect(highIos).toBe(lowIos);
  });

  it('keeps high and low stream cache keys separate on desktop/Android when preferMp4 is false', () => {
    expect(buildYtStreamCacheKey('kXYiU_JCYtU', 'high', false)).toBe('kXYiU_JCYtU:high');
    expect(buildYtStreamCacheKey('kXYiU_JCYtU', 'low', false)).toBe('kXYiU_JCYtU:low');
    expect(buildYtStreamCacheKey('kXYiU_JCYtU')).toBe('kXYiU_JCYtU:high');
  });

  it('builds head-chunk cache keys with ios-mp4 vs any scope and x fallbacks', () => {
    expect(buildYtHeadCacheKey('abc123', true, '140', '3456789')).toBe(
      'abc123:ios-mp4:140:3456789'
    );
    expect(buildYtHeadCacheKey('abc123', false, '251', '2100000')).toBe(
      'abc123:any:251:2100000'
    );
    expect(buildYtHeadCacheKey('abc123', true, null, null)).toBe('abc123:ios-mp4:x:x');
  });

  it('validates iOS-compatible audio formats and rejects WebM/Opus/Ogg containers', () => {
    expect(isIosCompatibleAudio('audio/mp4; codecs="mp4a.40.2"', 'm4a')).toBe(true);
    expect(isIosCompatibleAudio('audio/x-m4a', null)).toBe(true);
    expect(isIosCompatibleAudio('audio/mpeg', 'mp3')).toBe(true);
    expect(isIosCompatibleAudio(null, '.m4a')).toBe(true);

    expect(isIosCompatibleAudio('audio/webm; codecs="opus"', 'webm')).toBe(false);
    expect(isIosCompatibleAudio('audio/ogg; codecs="vorbis"', 'ogg')).toBe(false);
    expect(isIosCompatibleAudio('audio/mp4', 'webm')).toBe(false);
    expect(isIosCompatibleAudio('audio/opus', 'm4a')).toBe(false);
    expect(isIosCompatibleAudio('', '')).toBe(false);
  });

  it('detects HE-AAC streams via mp4a.40.5 codec or itag=139 without false positives on itag=1390/140', () => {
    expect(isHeAacStreamUrl(null, 'audio/mp4; codecs="mp4a.40.5"')).toBe(true);
    expect(isHeAacStreamUrl(null, 'AUDIO/MP4; CODECS="MP4A.40.5"')).toBe(true);
    expect(
      isHeAacStreamUrl('https://rr1.googlevideo.com/videoplayback?itag=139&clen=12345', 'audio/mp4')
    ).toBe(true);
    expect(
      isHeAacStreamUrl('https://rr1.googlevideo.com/videoplayback?foo=1&itag=139', null)
    ).toBe(true);

    expect(
      isHeAacStreamUrl('https://rr1.googlevideo.com/videoplayback?itag=140&clen=12345', 'audio/mp4; codecs="mp4a.40.2"')
    ).toBe(false);
    expect(
      isHeAacStreamUrl('https://rr1.googlevideo.com/videoplayback?itag=1390&clen=12345', 'audio/mp4')
    ).toBe(false);
  });

  it('blocks itag 139, mp4a.40.5, and WebM/Opus from poisoning the shared :ios-mp4 cache slot', () => {
    const iosKey = buildYtStreamCacheKey('track1', 'low', true);
    const desktopKey = buildYtStreamCacheKey('track1', 'low', false);

    // Clean AAC-LC itag 140 is cached for iOS
    expect(
      shouldCacheYtStreamForKey(iosKey, {
        url: 'https://rr1.googlevideo.com/videoplayback?itag=140&clen=4000000',
        mimeType: 'audio/mp4; codecs="mp4a.40.2"',
        ext: 'm4a',
      })
    ).toBe(true);

    // HE-AAC by itag=139 is rejected even if mimeType hides codec
    expect(
      shouldCacheYtStreamForKey(iosKey, {
        url: 'https://rr1.googlevideo.com/videoplayback?itag=139&clen=1500000',
        mimeType: 'audio/mp4',
        ext: 'm4a',
      })
    ).toBe(false);

    // HE-AAC by mp4a.40.5 codec is rejected even without itag param
    expect(
      shouldCacheYtStreamForKey(iosKey, {
        url: 'https://rr1.googlevideo.com/videoplayback?clen=1500000',
        mimeType: 'audio/mp4; codecs="mp4a.40.5"',
        ext: 'm4a',
      })
    ).toBe(false);

    // Opus/WebM is rejected for iOS slot
    expect(
      shouldCacheYtStreamForKey(iosKey, {
        url: 'https://rr1.googlevideo.com/videoplayback?itag=251',
        mimeType: 'audio/webm; codecs="opus"',
        ext: 'webm',
      })
    ).toBe(false);

    // Desktop cache slots continue accepting Opus and low-bitrate streams
    expect(
      shouldCacheYtStreamForKey(desktopKey, {
        url: 'https://rr1.googlevideo.com/videoplayback?itag=251',
        mimeType: 'audio/webm; codecs="opus"',
        ext: 'webm',
      })
    ).toBe(true);
    expect(
      shouldCacheYtStreamForKey(desktopKey, {
        url: 'https://rr1.googlevideo.com/videoplayback?itag=139',
        mimeType: 'audio/mp4; codecs="mp4a.40.5"',
        ext: 'm4a',
      })
    ).toBe(true);
  });
});
