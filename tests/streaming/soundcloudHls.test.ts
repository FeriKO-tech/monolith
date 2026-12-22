import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  detectAudioStreamContainer,
  formatHlsByteRangeHeader,
  isAllowedSoundCloudHlsHost,
  isAllowedSoundCloudHlsUrl,
  parseHlsPlaylist,
  resetSoundCloudHlsSigningSecretForTests,
  resolveSoundCloudHlsSigningSecret,
  rewriteSoundCloudHlsPlaylist,
  shouldRunFfmpegRemuxForSoundCloudHls,
  signSoundCloudHlsProxyToken,
  sliceBufferForHttpRange,
  verifySoundCloudHlsProxyToken,
} from '@/lib/soundcloudHls';

describe('soundcloudHls', () => {
  const playlistUrl = 'https://cf-hls-media.sndcdn.com/playlist/track-123/index.m3u8';

  afterEach(() => {
    resetSoundCloudHlsSigningSecretForTests();
    vi.restoreAllMocks();
  });

  it('parses and rewrites fMP4 playlist preserving #EXT-X-MAP, #EXT-X-BYTERANGE, and #EXTINF', () => {
    const rawM3u8 = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-TARGETDURATION:10',
      '#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"',
      '#EXTINF:9.984512,',
      '#EXT-X-BYTERANGE:16000@720',
      'media.m4s',
      '#EXTINF:4.500000,',
      '#EXT-X-BYTERANGE:8000',
      'media.m4s',
      '#EXT-X-ENDLIST',
    ].join('\n');

    const parsed = parseHlsPlaylist(rawM3u8, playlistUrl);
    expect(parsed.kind).toBe('media');
    if (parsed.kind !== 'media') return;

    expect(parsed.initSegment).toEqual({
      url: 'https://cf-hls-media.sndcdn.com/playlist/track-123/init.mp4',
      byteRange: { length: 720, offset: 0 },
    });
    expect(parsed.segments).toHaveLength(2);
    expect(parsed.segments[0].byteRange).toEqual({ length: 16000, offset: 720 });
    // Implicit byte-range offset continues seamlessly at 720 + 16000 = 16720
    expect(parsed.segments[1].byteRange).toEqual({ length: 8000, offset: 16720 });
    expect(formatHlsByteRangeHeader(parsed.segments[1].byteRange!)).toBe('bytes=16720-24719');

    const rewritten = rewriteSoundCloudHlsPlaylist(parsed, {
      buildSegmentProxyUrl: (seg, isInit) =>
        `/api/music/sc-hls?init=${isInit ? 1 : 0}&u=${encodeURIComponent(seg.url)}`,
    });

    expect(rewritten).not.toBeNull();
    expect(rewritten).toContain('#EXT-X-VERSION:7');
    expect(rewritten).toContain('#EXT-X-PLAYLIST-TYPE:VOD');
    expect(rewritten).toContain('#EXT-X-TARGETDURATION:10');
    expect(rewritten).toContain('#EXT-X-INDEPENDENT-SEGMENTS');
    expect(rewritten).toContain(
      '#EXT-X-MAP:URI="/api/music/sc-hls?init=1&u=https%3A%2F%2Fcf-hls-media.sndcdn.com%2Fplaylist%2Ftrack-123%2Finit.mp4",BYTERANGE="720@0"'
    );
    expect(rewritten).toContain('#EXTINF:9.984512,');
    expect(rewritten).toContain('#EXT-X-BYTERANGE:16000@720');
    expect(rewritten).toContain('#EXTINF:4.500000,');
    expect(rewritten).toContain('#EXT-X-BYTERANGE:8000@16720');
    expect(rewritten).toContain('#EXT-X-ENDLIST');
  });

  it('drops segments on disallowed domains and rejects playlists with untrusted #EXT-X-MAP', () => {
    const rewrittenPartial = rewriteSoundCloudHlsPlaylist(
      {
        initSegment: null,
        segments: [
          { url: 'https://evil.example.com/steal.ts', durationSec: 5 },
          { url: 'https://cf-hls-media.sndcdn.com/seg-1.mp3', durationSec: 6.2 },
        ],
      },
      {
        buildSegmentProxyUrl: (seg) => `https://proxy.test/?u=${encodeURIComponent(seg.url)}`,
      }
    );

    expect(rewrittenPartial).not.toBeNull();
    expect(rewrittenPartial).toContain('#EXT-X-VERSION:3');
    expect(rewrittenPartial).not.toContain('evil.example.com');
    expect(rewrittenPartial).toContain('cf-hls-media.sndcdn.com');

    // Untrusted init segment invalidates the whole rewritten playlist
    const blockedInit = rewriteSoundCloudHlsPlaylist(
      {
        initSegment: { url: 'https://attacker.com/init.mp4' },
        segments: [{ url: 'https://cf-hls-media.sndcdn.com/seg-1.m4s', durationSec: 5 }],
      },
      { buildSegmentProxyUrl: (seg) => seg.url }
    );
    expect(blockedInit).toBeNull();

    // All segments blocked -> null
    const allBlocked = rewriteSoundCloudHlsPlaylist(
      {
        initSegment: null,
        segments: [{ url: 'http://169.254.169.254/latest/meta-data/', durationSec: 5 }],
      },
      { buildSegmentProxyUrl: (seg) => seg.url }
    );
    expect(allBlocked).toBeNull();
  });

  it('enforces strict anti-SSRF host and URL allowlist', () => {
    expect(isAllowedSoundCloudHlsHost('cf-hls-media.sndcdn.com')).toBe(true);
    expect(isAllowedSoundCloudHlsHost('soundcloud.com')).toBe(true);
    expect(isAllowedSoundCloudHlsHost('edge.soundcloud.cloud.')).toBe(true);
    expect(isAllowedSoundCloudHlsHost('evil-sndcdn.com')).toBe(false);
    expect(isAllowedSoundCloudHlsHost('sndcdn.com.attacker.net')).toBe(false);
    expect(isAllowedSoundCloudHlsHost('')).toBe(false);

    expect(
      isAllowedSoundCloudHlsUrl('https://cf-hls-media.sndcdn.com/media/1/2.m4s')
    ).not.toBeNull();
    expect(
      isAllowedSoundCloudHlsUrl('https://cf-hls-media.sndcdn.com:443/media/1/2.m4s')
    ).not.toBeNull();

    // Block non-HTTPS, credentials, custom ports, private IPs, foreign hosts
    expect(isAllowedSoundCloudHlsUrl('http://cf-hls-media.sndcdn.com/media/1.m4s')).toBeNull();
    expect(isAllowedSoundCloudHlsUrl('https://user:pass@cf-hls-media.sndcdn.com/a.m4s')).toBeNull();
    expect(isAllowedSoundCloudHlsUrl('https://cf-hls-media.sndcdn.com:8443/a.m4s')).toBeNull();
    expect(isAllowedSoundCloudHlsUrl('https://127.0.0.1/a.m4s')).toBeNull();
    expect(isAllowedSoundCloudHlsUrl('https://169.254.169.254/latest/meta-data')).toBeNull();
    expect(isAllowedSoundCloudHlsUrl('https://googlevideo.com/videoplayback')).toBeNull();
    expect(isAllowedSoundCloudHlsUrl('not-a-url')).toBeNull();
  });

  it('signs and verifies HMAC proxy tokens and rejects tampered or expired tokens', () => {
    const targetUrl = 'https://cf-hls-media.sndcdn.com/media/seg0.m4s';
    const secret = 'unit-test-hmac-secret-key';
    const exp = 2_000_000_000;

    const sig = signSoundCloudHlsProxyToken(targetUrl, exp, secret, 'mp4');
    expect(sig).toHaveLength(24);

    // Valid before expiration
    expect(verifySoundCloudHlsProxyToken(targetUrl, exp, sig, secret, 'mp4', exp - 1)).toBe(true);

    // Expired at exact boundary and after expiration
    expect(verifySoundCloudHlsProxyToken(targetUrl, exp, sig, secret, 'mp4', exp)).toBe(false);
    expect(verifySoundCloudHlsProxyToken(targetUrl, exp, sig, secret, 'mp4', exp + 60)).toBe(false);

    // Tampered URL, tag, secret, or signature
    expect(
      verifySoundCloudHlsProxyToken(`${targetUrl}?x=1`, exp, sig, secret, 'mp4', exp - 10)
    ).toBe(false);
    expect(verifySoundCloudHlsProxyToken(targetUrl, exp, sig, secret, 'mp3', exp - 10)).toBe(false);
    expect(verifySoundCloudHlsProxyToken(targetUrl, exp, sig, 'wrong-secret', 'mp4', exp - 10)).toBe(
      false
    );
    const tamperedSig = `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`;
    expect(
      verifySoundCloudHlsProxyToken(targetUrl, exp, tamperedSig, secret, 'mp4', exp - 10)
    ).toBe(false);
    expect(verifySoundCloudHlsProxyToken(targetUrl, exp, '', secret, 'mp4', exp - 10)).toBe(false);
  });

  it('prefers mp4a/highest-bandwidth master variants, sniffs containers, and slices HTTP byte ranges', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="mp3"',
      'low-mp3.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=96000,CODECS="mp4a.40.2"',
      'aac-96.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2"',
      'aac-160.m3u8',
    ].join('\n');

    const parsed = parseHlsPlaylist(master, playlistUrl);
    expect(parsed.kind).toBe('master');
    if (parsed.kind === 'master') {
      expect(parsed.variants[0].url).toBe('https://cf-hls-media.sndcdn.com/playlist/track-123/aac-160.m3u8');
      expect(parsed.variants[1].url).toBe('https://cf-hls-media.sndcdn.com/playlist/track-123/aac-96.m3u8');
    }

    const ftypHeader = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
    expect(detectAudioStreamContainer(ftypHeader)).toBe('fmp4');
    expect(shouldRunFfmpegRemuxForSoundCloudHls('fmp4')).toBe(false);
    expect(shouldRunFfmpegRemuxForSoundCloudHls('mpegts')).toBe(true);
    expect(shouldRunFfmpegRemuxForSoundCloudHls('adts')).toBe(true);

    const payload = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const partial = sliceBufferForHttpRange(payload, 'bytes=2-5');
    expect(partial.status).toBe(206);
    expect(partial.contentRange).toBe('bytes 2-5/10');
    expect(Array.from(partial.body || [])).toEqual([2, 3, 4, 5]);
    expect(sliceBufferForHttpRange(payload, 'bytes=20-30').status).toBe(416);
  });

  it('never falls back to MONOLITH_ADMIN_TOKEN for sc-hls signing and logs an error in production when SC_HLS_TOKEN_SECRET is unset', () => {
    const adminToken = 'admin-bearer-token-must-never-sign-hls';
    const targetUrl = 'https://cf-hls-media.sndcdn.com/media/seg0.m4s';
    const exp = 2_000_000_000;

    // 1. In test/dev with only MONOLITH_ADMIN_TOKEN set, an ephemeral secret is generated instead
    const testEnv = {
      NODE_ENV: 'test',
      MONOLITH_ADMIN_TOKEN: adminToken,
    } as unknown as NodeJS.ProcessEnv;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const ephemeralSecret = resolveSoundCloudHlsSigningSecret(testEnv);
    expect(ephemeralSecret).not.toBe(adminToken);
    expect(ephemeralSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(resolveSoundCloudHlsSigningSecret(testEnv)).toBe(ephemeralSecret);
    expect(errorSpy).not.toHaveBeenCalled();

    // Token signed with MONOLITH_ADMIN_TOKEN must be rejected by the sc-hls verifier
    const adminSignedToken = signSoundCloudHlsProxyToken(targetUrl, exp, adminToken, 'mp4');
    expect(
      verifySoundCloudHlsProxyToken(targetUrl, exp, adminSignedToken, ephemeralSecret, 'mp4', exp - 10)
    ).toBe(false);

    const validToken = signSoundCloudHlsProxyToken(targetUrl, exp, ephemeralSecret, 'mp4');
    expect(
      verifySoundCloudHlsProxyToken(targetUrl, exp, validToken, ephemeralSecret, 'mp4', exp - 10)
    ).toBe(true);

    // 2. In production without SC_HLS_TOKEN_SECRET, logs an explicit error once and still ignores MONOLITH_ADMIN_TOKEN
    resetSoundCloudHlsSigningSecretForTests();
    const prodEnvMissing = {
      NODE_ENV: 'production',
      MONOLITH_ADMIN_TOKEN: adminToken,
    } as unknown as NodeJS.ProcessEnv;
    const prodEphemeral = resolveSoundCloudHlsSigningSecret(prodEnvMissing);
    expect(prodEphemeral).not.toBe(adminToken);
    expect(prodEphemeral).toMatch(/^[0-9a-f]{64}$/);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0]?.[0] || '')).toContain('SC_HLS_TOKEN_SECRET');

    // Second call reuses the same ephemeral secret without spamming logs
    expect(resolveSoundCloudHlsSigningSecret(prodEnvMissing)).toBe(prodEphemeral);
    expect(errorSpy).toHaveBeenCalledTimes(1);

    // 3. Explicit SC_HLS_TOKEN_SECRET is always preferred over ephemeral/admin values
    const prodEnvConfigured = {
      NODE_ENV: 'production',
      MONOLITH_ADMIN_TOKEN: adminToken,
      SC_HLS_TOKEN_SECRET: '  dedicated-sc-hls-secret-value  ',
    } as unknown as NodeJS.ProcessEnv;
    expect(resolveSoundCloudHlsSigningSecret(prodEnvConfigured)).toBe(
      'dedicated-sc-hls-secret-value'
    );
  });
});
