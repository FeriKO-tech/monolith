import type { Page } from 'playwright/test';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

export const TINY_PNG = Buffer.from(TINY_PNG_BASE64, 'base64');

/**
 * Generates a valid PCM 16-bit mono WAV buffer in memory with an audible low-amplitude sine wave
 * so real browser HTMLAudioElement / WebAudio decoders advance currentTime deterministically.
 */
export function buildValidWavBuffer(durationSec = 12, sampleRate = 22050, freqHz = 440): Buffer {
  const numSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  const amplitude = 2400; // subtle non-zero waveform so media decoders stay active
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amplitude);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

export const TWELVE_SECOND_WAV = buildValidWavBuffer(12, 22050, 440);

export const E2E_MOCK_TRACKS = [
  {
    id: 'yt-dQw4w9WgXcQ',
    title: 'Midnight Signal',
    artist: 'Chrome Echo',
    album: 'Neon Archive',
    genre: 'Electronic',
    duration: 12,
    coverUrl: '/icons/icon-192.png',
    source: 'youtube',
    streamUrl: '/api/music/stream?provider=youtube&id=dQw4w9WgXcQ',
    externalId: 'dQw4w9WgXcQ',
    bpm: 124,
  },
  {
    id: 'yt-kXYiU_JCYtU',
    title: 'Static Horizon',
    artist: 'Glass Circuit',
    album: 'Obsidian Tape',
    genre: 'Electronic',
    duration: 12,
    coverUrl: '/icons/icon-192.png',
    source: 'youtube',
    streamUrl: '/api/music/stream?provider=youtube&id=kXYiU_JCYtU',
    externalId: 'kXYiU_JCYtU',
    bpm: 118,
  },
  {
    id: 'yt-fJ9rUzIMcZQ',
    title: 'Neon Pulse',
    artist: 'Velvet Wire',
    album: 'Night Grid',
    genre: 'Synthwave',
    duration: 12,
    coverUrl: '/icons/icon-192.png',
    source: 'youtube',
    streamUrl: '/api/music/stream?provider=youtube&id=fJ9rUzIMcZQ',
    externalId: 'fJ9rUzIMcZQ',
    bpm: 122,
  },
];

export interface ByteRangeParseResult {
  valid: boolean;
  start: number;
  end: number;
}

export function parseByteRange(rangeHeader: string, totalBytes: number): ByteRangeParseResult {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match || totalBytes <= 0) {
    return { valid: false, start: 0, end: 0 };
  }
  const rawStart = match[1];
  const rawEnd = match[2];
  if (!rawStart && !rawEnd) {
    return { valid: false, start: 0, end: 0 };
  }

  let start = 0;
  let end = totalBytes - 1;
  if (!rawStart && rawEnd) {
    const suffixLen = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
      return { valid: false, start: 0, end: 0 };
    }
    start = Math.max(0, totalBytes - suffixLen);
    end = totalBytes - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : totalBytes - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalBytes) {
      return { valid: false, start: 0, end: 0 };
    }
    end = Math.min(end, totalBytes - 1);
    if (end < start) {
      return { valid: false, start: 0, end: 0 };
    }
  }
  return { valid: true, start, end };
}

export interface AudioElementSnapshot {
  src: string;
  currentTime: number;
  duration: number;
  paused: boolean;
  readyState: number;
  ended: boolean;
  errorCode: number | null;
}

/**
 * Transparently records real native HTMLAudioElement instances constructed by AudioEngine
 * so tests can inspect genuine playback progress without mocking media playback.
 */
export async function installRealAudioElementProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __e2eAudioElements?: HTMLAudioElement[];
      Audio: typeof Audio;
    };
    if (w.__e2eAudioElements) return;
    const tracked: HTMLAudioElement[] = [];
    w.__e2eAudioElements = tracked;

    const NativeAudio = w.Audio;
    const TrackedAudio = function TrackedAudioConstructor(src?: string): HTMLAudioElement {
      const el = src !== undefined ? new NativeAudio(src) : new NativeAudio();
      tracked.push(el);
      return el;
    } as unknown as typeof Audio;
    TrackedAudio.prototype = NativeAudio.prototype;
    w.Audio = TrackedAudio;
  });
}

export async function readActiveAudioSnapshots(page: Page): Promise<AudioElementSnapshot[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __e2eAudioElements?: HTMLAudioElement[] };
    const domAudio = Array.from(document.querySelectorAll('audio'));
    const all = Array.from(new Set([...(w.__e2eAudioElements || []), ...domAudio]));
    return all.map((el) => ({
      src: el.currentSrc || el.src || '',
      currentTime: Number.isFinite(el.currentTime) ? el.currentTime : 0,
      duration: Number.isFinite(el.duration) ? el.duration : 0,
      paused: el.paused,
      readyState: el.readyState,
      ended: el.ended,
      errorCode: el.error ? el.error.code : null,
    }));
  });
}

/**
 * Runtime probe checking whether the current browser media backend can play a valid WAV blob: URL.
 * Chromium, macOS/iOS Safari (AVFoundation), and WebKitGTK with GStreamer return true.
 * Playwright Windows WebKit (WinCairo MediaFoundation) returns false (MEDIA_ERR_SRC_NOT_SUPPORTED).
 */
export async function probeBlobAudioPlaybackSupport(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    const sampleRate = 8000;
    const numSamples = 2000;
    const buf = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buf);
    const writeStr = (offset: number, s: string) => {
      for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);

    const url = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    const audio = document.createElement('audio');
    audio.muted = true;
    audio.src = url;
    try {
      await Promise.race([
        audio.play(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 1200)),
      ]);
      audio.pause();
      return !audio.error;
    } catch {
      return false;
    } finally {
      audio.removeAttribute('src');
      URL.revokeObjectURL(url);
    }
  });
}

export interface ErrorCollector {
  pageErrors: string[];
  consoleErrors: string[];
}

export function attachErrorCollectors(page: Page): ErrorCollector {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on('pageerror', (err) => {
    pageErrors.push(err.message || String(err));
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  return { pageErrors, consoleErrors };
}

export interface DeterministicRouteController {
  setBlockNetworkApi: (blocked: boolean) => void;
  getStreamRequests: () => Array<{ url: string; method: string; range: string | null; status: number }>;
  resetStreamRequests: () => void;
}

export async function installDeterministicMediaRoutes(
  page: Page,
  options?: { locale?: 'en' | 'ru' | 'uk'; wavBuffer?: Buffer }
): Promise<DeterministicRouteController> {
  const locale = options?.locale ?? 'en';
  const wavBuffer = options?.wavBuffer ?? TWELVE_SECOND_WAV;
  let blockNetworkApi = false;
  const streamRequests: Array<{ url: string; method: string; range: string | null; status: number }> =
    [];

  await page.addInitScript((loc) => {
    try {
      localStorage.setItem('monolith_locale_v1', loc);
      localStorage.setItem('monolith_onboarding_done_v1', '1');
      localStorage.setItem('monolith_taste_onboarding_done_v1', '1');
      localStorage.setItem('monolith_guide_v1_seen', '1');
      localStorage.setItem('monolith_ios_install_dismissed_v1', String(Date.now()));
    } catch {}
  }, locale);

  await page.route('**/*', async (route) => {
    const req = route.request();
    const urlStr = req.url();
    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch {
      await route.continue();
      return;
    }

    const isLocalHost = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
    const pathname = parsed.pathname;

    // Allow local static assets from out/ (HTML, JS, CSS, SW, manifest, icons)
    if (isLocalHost && !pathname.startsWith('/api/')) {
      await route.continue();
      return;
    }

    // When testing true offline mode, abort every network API and stream request
    if (blockNetworkApi) {
      if (pathname.startsWith('/api/music/stream')) {
        streamRequests.push({
          url: urlStr,
          method: req.method(),
          range: req.headers()['range'] ?? null,
          status: 0,
        });
      }
      await route.abort('internetdisconnected');
      return;
    }

    if (pathname.startsWith('/api/')) {
      if (pathname === '/api/health') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, service: 'monolith-node', ts: Date.now() }),
        });
        return;
      }

      if (pathname === '/api/support/config') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            enabled: true,
            goalTitle: 'Server and streaming',
            goalDescription: 'Zero-ad community streaming node.',
            currentAmount: 500,
            goalAmount: 2000,
            currency: 'USD',
            monobankJarUrl: '',
            monobankBaseUrl: '',
            tributeUrl: '',
            kofiUrl: '',
            usdtTrc20: '',
            tonAddress: '',
            contactTelegram: '',
            telegramChatUrl: 'https://t.me/echolith_chat',
            supportersCount: 1,
            updatedAt: Date.now(),
          }),
        });
        return;
      }

      if (pathname === '/api/access/check') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            allowed: true,
            openAccess: true,
            superAdmin: false,
            supporterTier: 'none',
          }),
        });
        return;
      }

      if (pathname === '/api/music/for-you') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tracks: E2E_MOCK_TRACKS,
            basedOn: ['Chrome Echo'],
            mode: 'wave',
            coldStart: false,
          }),
        });
        return;
      }

      if (pathname === '/api/music/search') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tracks: E2E_MOCK_TRACKS,
            artists: [],
            playlists: [],
            provider: 'all',
          }),
        });
        return;
      }

      if (pathname === '/api/music/suggest') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ suggestions: ['Midnight Signal'] }),
        });
        return;
      }

      if (pathname === '/api/music/stream') {
        const origin = req.headers()['origin'] || '*';
        const method = req.method().toUpperCase();
        const rangeHeader = req.headers()['range'] ?? null;
        const total = wavBuffer.byteLength;
        const baseHeaders: Record<string, string> = {
          'Content-Type': 'audio/wav',
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
          'Cache-Control': 'no-store',
        };

        if (method === 'HEAD') {
          streamRequests.push({ url: urlStr, method, range: rangeHeader, status: 200 });
          await route.fulfill({
            status: 200,
            headers: {
              ...baseHeaders,
              'Content-Length': String(total),
            },
            body: Buffer.alloc(0),
          });
          return;
        }

        if (rangeHeader) {
          const parsedRange = parseByteRange(rangeHeader, total);
          if (!parsedRange.valid) {
            streamRequests.push({ url: urlStr, method, range: rangeHeader, status: 416 });
            await route.fulfill({
              status: 416,
              headers: {
                ...baseHeaders,
                'Content-Range': `bytes */${total}`,
              },
              body: Buffer.alloc(0),
            });
            return;
          }

          const slice = wavBuffer.subarray(parsedRange.start, parsedRange.end + 1);
          streamRequests.push({ url: urlStr, method, range: rangeHeader, status: 206 });
          await route.fulfill({
            status: 206,
            headers: {
              ...baseHeaders,
              'Content-Length': String(slice.byteLength),
              'Content-Range': `bytes ${parsedRange.start}-${parsedRange.end}/${total}`,
            },
            body: slice,
          });
          return;
        }

        streamRequests.push({ url: urlStr, method, range: null, status: 200 });
        await route.fulfill({
          status: 200,
          headers: {
            ...baseHeaders,
            'Content-Length': String(total),
          },
          body: wavBuffer,
        });
        return;
      }

      if (pathname === '/api/music/lyrics' || pathname === '/api/lyrics') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ found: false }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, tracks: [], items: [] }),
      });
      return;
    }

    // Mock external images with 1x1 PNG
    if (
      parsed.hostname.includes('ytimg.com') ||
      parsed.hostname.includes('googleusercontent.com') ||
      parsed.hostname.includes('sndcdn.com') ||
      /\.(?:png|jpe?g|webp|gif)$/i.test(pathname)
    ) {
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: TINY_PNG,
      });
      return;
    }

    // Mock Google Fonts cleanly
    if (parsed.hostname === 'fonts.googleapis.com' || parsed.hostname === 'fonts.gstatic.com') {
      await route.fulfill({
        status: 200,
        contentType: 'text/css; charset=utf-8',
        body: '',
      });
      return;
    }

    // External scripts (e.g. Google/Firebase helpers) must receive empty JS so WebKit never throws SyntaxError
    if (req.resourceType() === 'script') {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        body: '',
      });
      return;
    }

    // Intercept all other external origins so CI/offline runs never hit the public internet
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, data: [] }),
    });
  });

  return {
    setBlockNetworkApi: (blocked: boolean) => {
      blockNetworkApi = blocked;
    },
    getStreamRequests: () => [...streamRequests],
    resetStreamRequests: () => {
      streamRequests.length = 0;
    },
  };
}

export async function waitForServiceWorkerShellReady(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    if (!('serviceWorker' in navigator) || !('caches' in window)) {
      return false;
    }
    try {
      await navigator.serviceWorker.ready;
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const cacheNames = await caches.keys();
        const shellCacheName = cacheNames.find((n) => n.startsWith('monolith-shell-'));
        if (shellCacheName) {
          const cache = await caches.open(shellCacheName);
          const rootMatch = (await cache.match('/')) || (await cache.match('/index.html'));
          if (rootMatch && navigator.serviceWorker.controller) {
            return true;
          }
        }
        await new Promise((r) => setTimeout(r, 150));
      }
    } catch {
      return false;
    }
    return false;
  });
}
