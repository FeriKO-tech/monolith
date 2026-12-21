import { describe, expect, it } from 'vitest';
import {
  buildYtDlpFormatSelector,
  buildYtStreamCacheKey,
  extractYtStreamItagAndClen,
  isByteIdenticalFastStartUrl,
  pickAndDecipherAudioFormat,
  rankAudioFormats,
  shouldCacheYtStreamForKey,
  type AudioFormatLike,
} from '@/lib/youtube/formatSelector';

describe('youtube/formatSelector', () => {
  describe('preferMp4 / iOS itag 140 selection', () => {
    it('prioritizes itag 140 first in yt-dlp selector when preferMp4=true even for quality=low', () => {
      const highIos = buildYtDlpFormatSelector('high', true);
      const lowIos = buildYtDlpFormatSelector('low', true);

      expect(highIos.startsWith('140/')).toBe(true);
      expect(lowIos.startsWith('140/')).toBe(true);
      expect(highIos.indexOf('140')).toBeLessThan(highIos.indexOf('139'));
      expect(lowIos.indexOf('140')).toBeLessThan(lowIos.indexOf('139'));

      const lowDesktop = buildYtDlpFormatSelector('low', false);
      expect(lowDesktop.startsWith('worstaudio[abr>=48]')).toBe(true);
    });

    it('ranks itag 140 (AAC-LC) ahead of itag 139 (HE-AAC) and excludes WebM/Opus & SABR when preferMp4=true', () => {
      const formats: AudioFormatLike[] = [
        {
          itag: 251,
          mime_type: 'audio/webm; codecs="opus"',
          bitrate: 160000,
          has_audio: true,
          has_video: false,
          url: 'https://rr1.googlevideo.com/videoplayback?itag=251&clen=4000000',
        },
        {
          itag: 139,
          mime_type: 'audio/mp4; codecs="mp4a.40.5"',
          bitrate: 48800,
          has_audio: true,
          has_video: false,
          url: 'https://rr1.googlevideo.com/videoplayback?itag=139&clen=1200000',
        },
        {
          itag: 140,
          mime_type: 'audio/mp4; codecs="mp4a.40.2"',
          bitrate: 129500,
          has_audio: true,
          has_video: false,
          url: 'https://rr1.googlevideo.com/videoplayback?itag=140&clen=3200000&sabr=1',
        },
        {
          itag: 140,
          mime_type: 'audio/mp4; codecs="mp4a.40.2"',
          bitrate: 129500,
          has_audio: true,
          has_video: false,
          url: 'https://rr2.googlevideo.com/videoplayback?itag=140&clen=3200000',
        },
      ];

      for (const quality of ['high', 'low'] as const) {
        const ranked = rankAudioFormats(formats, quality, true);
        expect(ranked.sawSabr).toBe(true);
        expect(ranked.candidates.map((f) => f.itag)).toEqual([140, 139]);
        expect(ranked.candidates[0].url).toContain('rr2.googlevideo.com');
      }
    });

    it('rejects WebM-only formats with no_mp4_audio_format when preferMp4=true', () => {
      const webmOnly: AudioFormatLike[] = [
        {
          itag: 251,
          mime_type: 'audio/webm; codecs="opus"',
          bitrate: 160000,
          has_audio: true,
          has_video: false,
          url: 'https://rr1.googlevideo.com/videoplayback?itag=251&clen=4000000',
        },
      ];

      const ranked = rankAudioFormats(webmOnly, 'high', true);
      expect(ranked.candidates).toEqual([]);
      expect(ranked.emptyReason).toBe('no_mp4_audio_format');
    });

    it('skips HE-AAC itag 139 returned by chooseFormat under preferMp4=true and selects itag 140 from adaptive_formats', async () => {
      const itag139 = {
        itag: 139,
        mime_type: 'audio/mp4; codecs="mp4a.40.5"',
        bitrate: 48800,
        has_audio: true,
        has_video: false,
        is_type_otf: false,
        url: 'https://rr1.googlevideo.com/videoplayback?itag=139&clen=1200000',
        decipher: async () => 'https://rr1.googlevideo.com/videoplayback?itag=139&clen=1200000',
      };
      const itag140 = {
        itag: 140,
        mime_type: 'audio/mp4; codecs="mp4a.40.2"',
        bitrate: 129500,
        has_audio: true,
        has_video: false,
        is_type_otf: false,
        url: 'https://rr2.googlevideo.com/videoplayback?itag=140&clen=3200000',
        decipher: async () => 'https://rr2.googlevideo.com/videoplayback?itag=140&clen=3200000',
      };

      const fakeInfo = {
        chooseFormat: () => itag139,
        streaming_data: {
          adaptive_formats: [itag139, itag140],
          formats: [],
        },
      } as unknown as Parameters<typeof pickAndDecipherAudioFormat>[0];

      const res = await pickAndDecipherAudioFormat(fakeInfo, undefined, 'low', {
        preferMp4: true,
        videoId: 'dQw4w9WgXcQ',
      });

      expect(res.hit).not.toBeNull();
      expect(res.hit?.format.itag).toBe(140);
      expect(res.hit?.url).toContain('itag=140');
    });
  });

  describe(':ios-mp4 shared cache protection against itag 139', () => {
    it('maps both high and low preferMp4 requests to shared :ios-mp4 key', () => {
      expect(buildYtStreamCacheKey('kXYiU_JCYtU', 'high', true)).toBe('kXYiU_JCYtU:ios-mp4');
      expect(buildYtStreamCacheKey('kXYiU_JCYtU', 'low', true)).toBe('kXYiU_JCYtU:ios-mp4');
      expect(buildYtStreamCacheKey('kXYiU_JCYtU', 'high', false)).toBe('kXYiU_JCYtU:high');
      expect(buildYtStreamCacheKey('kXYiU_JCYtU', 'low', false)).toBe('kXYiU_JCYtU:low');
    });

    it('refuses to cache itag 139 (HE-AAC) or WebM into :ios-mp4 cache', () => {
      const iosKey = buildYtStreamCacheKey('kXYiU_JCYtU', 'high', true);

      // itag 139 via URL query
      expect(
        shouldCacheYtStreamForKey(iosKey, {
          url: 'https://rr1.googlevideo.com/videoplayback?itag=139&clen=1234567',
          mimeType: 'audio/mp4',
          ext: 'm4a',
        })
      ).toBe(false);

      // itag 139 via mp4a.40.5 codec string
      expect(
        shouldCacheYtStreamForKey(iosKey, {
          url: 'https://rr1.googlevideo.com/videoplayback?clen=1234567',
          mimeType: 'audio/mp4; codecs="mp4a.40.5"',
          ext: 'm4a',
        })
      ).toBe(false);

      // WebM / Opus is incompatible with iOS AVFoundation
      expect(
        shouldCacheYtStreamForKey(iosKey, {
          url: 'https://rr1.googlevideo.com/videoplayback?itag=251&clen=4000000',
          mimeType: 'audio/webm',
          ext: 'webm',
        })
      ).toBe(false);

      // Standard AAC-LC itag 140 is accepted into :ios-mp4
      expect(
        shouldCacheYtStreamForKey(iosKey, {
          url: 'https://rr2.googlevideo.com/videoplayback?itag=140&clen=3456789',
          mimeType: 'audio/mp4',
          ext: 'm4a',
        })
      ).toBe(true);

      // Non-iOS :low cache still permits itag 139
      expect(
        shouldCacheYtStreamForKey('kXYiU_JCYtU:low', {
          url: 'https://rr1.googlevideo.com/videoplayback?itag=139&clen=1234567',
          mimeType: 'audio/mp4',
          ext: 'm4a',
        })
      ).toBe(true);
    });
  });

  describe('strict byte-identical fastStartUrl check (itag + clen)', () => {
    it('extracts itag and clen from valid URLs and raw fallback strings', () => {
      expect(
        extractYtStreamItagAndClen(
          'https://rr3---sn-abc.googlevideo.com/videoplayback?expire=1799999999&itag=140&clen=3982144&mime=audio%2Fmp4'
        )
      ).toEqual({ itag: '140', clen: '3982144' });

      expect(extractYtStreamItagAndClen('not-a-url?itag=140&clen=55555')).toEqual({
        itag: '140',
        clen: '55555',
      });

      expect(extractYtStreamItagAndClen(null)).toEqual({ itag: null, clen: null });
    });

    it('returns true only when BOTH itag and clen match identically', () => {
      const tvPrimary =
        'https://rr1---sn-a.googlevideo.com/videoplayback?c=TVHTML5&itag=140&clen=4123456&sig=aaa';
      const webCreatorFastStart =
        'https://rr4---sn-b.googlevideo.com/videoplayback?c=WEB_CREATOR&itag=140&clen=4123456&sig=bbb';

      expect(isByteIdenticalFastStartUrl(tvPrimary, webCreatorFastStart)).toBe(true);
    });

    it('returns false when clen differs, itag differs, or either parameter is missing', () => {
      const primary =
        'https://rr1.googlevideo.com/videoplayback?c=TVHTML5&itag=140&clen=4123456';

      // Different clen (even if same itag=140)
      expect(
        isByteIdenticalFastStartUrl(
          primary,
          'https://rr2.googlevideo.com/videoplayback?c=WEB_CREATOR&itag=140&clen=4123999'
        )
      ).toBe(false);

      // Different itag (e.g. 139 vs 140)
      expect(
        isByteIdenticalFastStartUrl(
          primary,
          'https://rr2.googlevideo.com/videoplayback?c=WEB_CREATOR&itag=139&clen=4123456'
        )
      ).toBe(false);

      // Missing clen
      expect(
        isByteIdenticalFastStartUrl(
          primary,
          'https://rr2.googlevideo.com/videoplayback?c=WEB_CREATOR&itag=140'
        )
      ).toBe(false);

      // Missing itag
      expect(
        isByteIdenticalFastStartUrl(
          primary,
          'https://rr2.googlevideo.com/videoplayback?c=WEB_CREATOR&clen=4123456'
        )
      ).toBe(false);

      // Empty or null inputs
      expect(isByteIdenticalFastStartUrl(primary, null)).toBe(false);
      expect(isByteIdenticalFastStartUrl(null, primary)).toBe(false);
      expect(isByteIdenticalFastStartUrl('', '')).toBe(false);
    });
  });
});
