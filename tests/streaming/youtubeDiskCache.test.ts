import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  runYtDlp: vi.fn(),
  isYtVideoUnavailable: vi.fn(() => false),
  markYtVideoUnavailable: vi.fn(),
  isYtProxyUsableNow: vi.fn(() => false),
  isAnonPassAllowedNow: vi.fn(() => false),
  getStickyCookieSlot: vi.fn(() => null as { id: string; isLegacy?: boolean } | null),
  rotateStickyCookieSlot: vi.fn(),
  recordCookieAuthDegradation: vi.fn(),
  recordProxyConnectFailure: vi.fn(),
  getYtProxyUrl: vi.fn(() => null as string | null),
  reportCookieSlotSuccess: vi.fn(),
  classifyCookieError: vi.fn(() => null as 'auth' | 'rate_limit' | null),
}));

vi.mock('@/lib/ytdlp', () => ({
  getDefaultYtDlpTimeoutMs: () => 5000,
  isYtDlpAbortError: (err: unknown) => err instanceof Error && /abort/i.test(err.message),
  isYtDlpBusyError: (err: unknown) => err instanceof Error && /busy/i.test(err.message),
  runYtDlp: mocks.runYtDlp,
}));

vi.mock('@/lib/cookiePool', () => ({
  classifyCookieError: mocks.classifyCookieError,
  reportCookieSlotSuccess: mocks.reportCookieSlotSuccess,
}));

vi.mock('@/lib/yt-stream-resolver', () => ({
  getStickyCookieSlot: mocks.getStickyCookieSlot,
  isAnonAuthGateError: (msg: string) => /sign in/i.test(msg),
  isAnonPassAllowedNow: mocks.isAnonPassAllowedNow,
  isFatalVideoUnavailableError: (msg: string) => /unavailable|private video/i.test(msg),
  isProxyConnectionError: (msg: string) => /ECONNREFUSED/i.test(msg),
  isYtProxyUsableNow: mocks.isYtProxyUsableNow,
  isYtVideoUnavailable: mocks.isYtVideoUnavailable,
  markYtVideoUnavailable: mocks.markYtVideoUnavailable,
  recordCookieAuthDegradation: mocks.recordCookieAuthDegradation,
  recordProxyConnectFailure: mocks.recordProxyConnectFailure,
  rotateStickyCookieSlot: mocks.rotateStickyCookieSlot,
}));

vi.mock('@/lib/ytProxy', () => ({
  getYtProxyUrl: mocks.getYtProxyUrl,
}));

import {
  downloadAndCacheYtAudio,
  findCachedYtDiskFile,
  isVideoUnavailableErr,
  VideoUnavailableError,
} from '@/lib/streaming/youtubeDiskCache';

const CACHE_DIR = path.join(os.tmpdir(), 'monolith-yt-cache');

describe('streaming/youtubeDiskCache - disk lookup, singleflight downloads, and unavailable tracking', () => {
  const createdFiles: string[] = [];
  const testPrefix = `vitest_${Date.now()}_`;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isYtVideoUnavailable.mockReturnValue(false);
    mocks.isYtProxyUsableNow.mockReturnValue(false);
    mocks.isAnonPassAllowedNow.mockReturnValue(false);
    mocks.getStickyCookieSlot.mockReturnValue(null);
    mocks.getYtProxyUrl.mockReturnValue(null);
    mocks.classifyCookieError.mockReturnValue(null);
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  });

  afterEach(() => {
    for (const f of createdFiles.splice(0)) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {}
    }
  });

  it('matches cached audio files respecting preferMp4 (iOS) and ignores tiny corrupt files <= 1024B', () => {
    const webmId = `${testPrefix}webm`;
    const webmPath = path.join(CACHE_DIR, `${webmId}.webm`);
    fs.writeFileSync(webmPath, Buffer.alloc(2048, 0xaa));
    createdFiles.push(webmPath);

    expect(findCachedYtDiskFile(webmId, false)).toBe(webmPath);
    // iOS preferMp4 skips .webm
    expect(findCachedYtDiskFile(webmId, true)).toBeNull();

    const tinyId = `${testPrefix}tiny`;
    const tinyPath = path.join(CACHE_DIR, `${tinyId}.m4a`);
    fs.writeFileSync(tinyPath, Buffer.alloc(512, 0x01));
    createdFiles.push(tinyPath);
    expect(findCachedYtDiskFile(tinyId, true)).toBeNull();

    const err = new VideoUnavailableError('abc123', 'Private video');
    expect(isVideoUnavailableErr(err)).toBe(true);
    expect(isVideoUnavailableErr({ name: 'VideoUnavailableError' })).toBe(true);
    expect(isVideoUnavailableErr(new Error('other'))).toBe(false);
  });

  it('returns cached disk file directly, short-circuits unavailable videos, and respects pre-aborted signals', async () => {
    const cachedId = `${testPrefix}hit`;
    const cachedPath = path.join(CACHE_DIR, `${cachedId}.m4a`);
    fs.writeFileSync(cachedPath, Buffer.alloc(4096, 0xbb));
    createdFiles.push(cachedPath);

    const resolved = await downloadAndCacheYtAudio(cachedId, 'https://youtube.com/watch?v=hit', undefined, true);
    expect(resolved).toBe(cachedPath);
    expect(mocks.runYtDlp).not.toHaveBeenCalled();

    mocks.isYtVideoUnavailable.mockReturnValueOnce(true);
    await expect(
      downloadAndCacheYtAudio(`${testPrefix}unavail`, 'https://youtube.com/watch?v=unavail')
    ).rejects.toThrow(VideoUnavailableError);

    const ac = new AbortController();
    ac.abort();
    await expect(
      downloadAndCacheYtAudio(`${testPrefix}aborted`, 'https://youtube.com/watch?v=ab', ac.signal)
    ).rejects.toThrow(/aborted/i);
  });

  it('deduplicates concurrent downloads via singleflight, rotates failing cookie slots, and marks fatal unavailable videos', async () => {
    const sfId = `${testPrefix}sf`;
    const sfPath = path.join(CACHE_DIR, `${sfId}.m4a`);
    createdFiles.push(sfPath);

    mocks.getStickyCookieSlot.mockReturnValue({ id: 'slot-1', isLegacy: false });
    mocks.runYtDlp.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 15));
      fs.writeFileSync(sfPath, Buffer.alloc(4096, 0xcc));
      return '';
    });

    const [p1, p2] = await Promise.all([
      downloadAndCacheYtAudio(sfId, 'https://youtube.com/watch?v=sf', undefined, true),
      downloadAndCacheYtAudio(sfId, 'https://youtube.com/watch?v=sf', undefined, true),
    ]);
    expect(mocks.runYtDlp).toHaveBeenCalledTimes(1);
    expect(p1).toBe(sfPath);
    expect(p2).toBe(sfPath);
    expect(mocks.reportCookieSlotSuccess).toHaveBeenCalledWith('slot-1');

    // Proxy failure falls back to cookie slot, then fatal unavailable marks video unavailable
    const failId = `${testPrefix}fatal`;
    mocks.isYtProxyUsableNow.mockReturnValue(true);
    mocks.isAnonPassAllowedNow.mockReturnValue(true);
    mocks.getYtProxyUrl.mockReturnValue('socks5://127.0.0.1:40000');
    mocks.runYtDlp
      .mockRejectedValueOnce(new Error('ECONNREFUSED proxy'))
      .mockRejectedValueOnce(new Error('Private video: unavailable'));

    await expect(
      downloadAndCacheYtAudio(failId, 'https://youtube.com/watch?v=fatal')
    ).rejects.toThrow(VideoUnavailableError);
    expect(mocks.recordProxyConnectFailure).toHaveBeenCalledTimes(1);
    expect(mocks.markYtVideoUnavailable).toHaveBeenCalledWith(failId);

    // Cookie auth failure rotates sticky slot and records degradation
    const cookieFailId = `${testPrefix}cookie`;
    mocks.isYtProxyUsableNow.mockReturnValue(false);
    mocks.classifyCookieError.mockReturnValue('auth');
    mocks.runYtDlp.mockRejectedValueOnce(new Error('Sign in to confirm you are not a bot'));
    await expect(
      downloadAndCacheYtAudio(cookieFailId, 'https://youtube.com/watch?v=cookie')
    ).rejects.toThrow(/confirm/i);
    expect(mocks.rotateStickyCookieSlot).toHaveBeenCalled();
    expect(mocks.recordCookieAuthDegradation).toHaveBeenCalled();
  });
});
