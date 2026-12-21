import { expect, test, type Page } from 'playwright/test';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function buildSilentWavBuffer(): Buffer {
  const sampleRate = 8000;
  const numSamples = 4000; // 0.5 seconds of silence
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
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

const SILENT_WAV = buildSilentWavBuffer();
const TINY_PNG = Buffer.from(TINY_PNG_BASE64, 'base64');

const MOCK_TRACKS = [
  {
    id: 'yt-dQw4w9WgXcQ',
    title: 'Midnight Signal',
    artist: 'Chrome Echo',
    album: 'Neon Archive',
    duration: 214,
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
    duration: 198,
    coverUrl: '/icons/icon-192.png',
    source: 'youtube',
    streamUrl: '/api/music/stream?provider=youtube&id=kXYiU_JCYtU',
    externalId: 'kXYiU_JCYtU',
    bpm: 118,
  },
];

function attachErrorCollectors(page: Page): { pageErrors: string[]; consoleErrors: string[] } {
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

async function installDeterministicApiMocks(page: Page): Promise<void> {
  // Force English locale and suppress first-run onboarding popups deterministically
  await page.addInitScript(() => {
    try {
      localStorage.setItem('monolith_locale_v1', 'en');
      localStorage.setItem('monolith_onboarding_done_v1', '1');
      localStorage.setItem('monolith_taste_onboarding_done_v1', '1');
      localStorage.setItem('monolith_ios_install_dismissed_v1', String(Date.now()));
    } catch {}
  });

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

    // Mock all API endpoints (whether same-origin or external monolith-node.duckdns.org)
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
            currency: '₴',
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
            tracks: MOCK_TRACKS,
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
            tracks: MOCK_TRACKS,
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
        await route.fulfill({
          status: 200,
          headers: {
            'Content-Type': 'audio/wav',
            'Content-Length': String(SILENT_WAV.byteLength),
            'Accept-Ranges': 'bytes',
          },
          body: SILENT_WAV,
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

    // Mock external images (YouTube thumbnails, artwork) with 1x1 PNG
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

    // Block all other external origins cleanly with empty JSON so offline/CI never leaks network
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, data: [] }),
    });
  });
}

test.describe('ECHOLITH E2E Smoke Suite (Mocked Static Bundle)', () => {
  test('1. Desktop (1280x800): cold load, mocked search, TheaterMode, and CommandPalette (Ctrl+K)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { pageErrors, consoleErrors } = attachErrorCollectors(page);
    await installDeterministicApiMocks(page);

    await page.goto('/', { waitUntil: 'domcontentloaded' });

    const searchInput = page.locator('input[type="search"]').first();
    await expect(searchInput).toBeVisible();

    // Run mocked track search
    await searchInput.fill('Synthwave');
    await searchInput.press('Enter');

    const resultTrack = page.getByText('Midnight Signal').first();
    await expect(resultTrack).toBeVisible();

    // Select mocked track so DockPlayer loads it, then open and close Zen Theater
    await resultTrack.click();

    const expandTheaterBtn = page.locator('button[title="Open Zen Theater"]').first();
    await expect(expandTheaterBtn).toBeVisible();
    await expandTheaterBtn.click();

    const theaterBadge = page.getByText('ZEN THEATER').first();
    await expect(theaterBadge).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(theaterBadge).toBeHidden();

    // Open and close Command Palette with Ctrl+K
    await page.keyboard.press('Control+k');
    const paletteInput = page
      .locator('input[placeholder*="command" i], input[placeholder*="Search" i]')
      .last();
    await expect(paletteInput).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.getByText('Open Zen Theater').first()).toBeHidden();

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('2. Mobile (390x844): My Wave hero, 5-button MobileNav, zero horizontal overflow, opaque VoiceSearchModal', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { pageErrors, consoleErrors } = attachErrorCollectors(page);
    await installDeterministicApiMocks(page);

    await page.goto('/', { waitUntil: 'domcontentloaded' });

    // Mobile Hero "My Wave" card
    const mobileHero = page.locator('[data-mobile-quick-hero="true"]');
    await expect(mobileHero).toBeVisible();
    await expect(mobileHero).toContainText(/My Wave|Моя волна/i);

    // 5-button bottom MobileNav
    const mobileNav = page.locator('nav[aria-label="Mobile Navigation"]');
    await expect(mobileNav).toBeVisible();
    await expect(mobileNav.locator('button')).toHaveCount(5);

    // Zero horizontal overflow
    const overflowMetrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflowMetrics.scrollWidth).toBeLessThanOrEqual(overflowMetrics.clientWidth);

    // Open VoiceSearchModal and verify it renders as an opaque solid sheet
    const voiceBtn = page.locator('button[aria-label="Voice / Audio"]').first();
    await expect(voiceBtn).toBeVisible();
    await voiceBtn.click();

    const voiceHeading = page.getByRole('heading', { name: /Voice & Audio Search/i });
    await expect(voiceHeading).toBeVisible();

    const sheetVisuals = await voiceHeading.evaluate((el) => {
      let cur: HTMLElement | null = el as HTMLElement;
      while (cur && cur.parentElement) {
        const bg = getComputedStyle(cur).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
          return {
            opacity: getComputedStyle(cur).opacity,
            backgroundColor: bg,
          };
        }
        cur = cur.parentElement;
      }
      return { opacity: '0', backgroundColor: 'transparent' };
    });

    expect(Number(sheetVisuals.opacity)).toBe(1);
    expect(sheetVisuals.backgroundColor).toMatch(/^rgb\(\d+,\s*\d+,\s*\d+\)$/);

    // Close modal cleanly
    await voiceHeading.locator('..').locator('..').locator('button[aria-label="Close"]').click();
    await expect(voiceHeading).toBeHidden();

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('3. Playlists & State Persistence: create and delete playlist without resurrection after reload', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { pageErrors, consoleErrors } = attachErrorCollectors(page);
    await installDeterministicApiMocks(page);

    await page.goto('/', { waitUntil: 'domcontentloaded' });

    // Open Playlists view via Sidebar
    const sidebarPlaylistsBtn = page.locator('aside button', { hasText: /Playlists/i }).first();
    await expect(sidebarPlaylistsBtn).toBeVisible();
    await sidebarPlaylistsBtn.click();

    // Create new playlist
    const newPlaylistBtn = page.getByRole('button', { name: /New Playlist/i }).first();
    await expect(newPlaylistBtn).toBeVisible();
    await newPlaylistBtn.click();

    const playlistName = 'E2E Persistence Mix';
    const nameInput = page.locator('form input[type="text"]').first();
    await expect(nameInput).toBeVisible();
    await nameInput.fill(playlistName);
    await page.locator('form button[type="submit"]').first().click();

    await expect(page.getByText(playlistName).first()).toBeVisible();

    // Wait briefly for debounced IndexedDB/localStorage flush before reload
    await page.waitForTimeout(350);
    await page.reload({ waitUntil: 'domcontentloaded' });

    const sidebarPlaylistsAfterCreate = page
      .locator('aside button', { hasText: /Playlists/i })
      .first();
    await expect(sidebarPlaylistsAfterCreate).toBeVisible();
    await sidebarPlaylistsAfterCreate.click();
    await expect(page.getByText(playlistName).first()).toBeVisible();

    // Delete the playlist (handle both detail view button and grid card trash button)
    const playlistCardOrTitle = page.getByText(playlistName).first();
    await playlistCardOrTitle.click();

    const deleteBtn = page
      .locator('button[title*="Delete" i], button[aria-label*="Delete" i]')
      .first();
    await expect(deleteBtn).toBeVisible();
    await deleteBtn.click();

    await expect(page.getByText(playlistName)).toHaveCount(0);

    // Reload and verify deleted playlist does NOT resurrect
    await page.waitForTimeout(350);
    await page.reload({ waitUntil: 'domcontentloaded' });

    const sidebarPlaylistsAfterDelete = page
      .locator('aside button', { hasText: /Playlists/i })
      .first();
    await expect(sidebarPlaylistsAfterDelete).toBeVisible();
    await sidebarPlaylistsAfterDelete.click();

    await expect(page.getByRole('button', { name: /New Playlist/i }).first()).toBeVisible();
    await expect(page.getByText(playlistName)).toHaveCount(0);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('4. Offline Shell: service worker serves cached shell cleanly when browser goes offline', async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { pageErrors, consoleErrors } = attachErrorCollectors(page);
    await installDeterministicApiMocks(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.locator('input[type="search"]').first()).toBeVisible();

    // Wait for service worker to finish install + claim and populate shell cache
    await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) {
        throw new Error('Service Worker unavailable in test browser');
      }
      await navigator.serviceWorker.ready;
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const cacheNames = await caches.keys();
        const shellCacheName = cacheNames.find((n) => n.startsWith('monolith-shell-'));
        if (shellCacheName) {
          const cache = await caches.open(shellCacheName);
          const rootMatch = (await cache.match('/')) || (await cache.match('/index.html'));
          if (rootMatch && navigator.serviceWorker.controller) {
            return;
          }
        }
        await new Promise((r) => setTimeout(r, 150));
      }
    });

    // Reload once under active SW control so runtime chunks/fonts warm the SW cache
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.locator('input[type="search"]').first()).toBeVisible();

    // Switch browser offline and reload from service worker cache
    await context.setOffline(true);
    try {
      await page.reload({ waitUntil: 'domcontentloaded' });

      // Must render cached ECHOLITH shell cleanly (never blank/white/black screen)
      await expect(page.locator('body')).toContainText(/ECHOLITH/i);
      const renderedLen = await page.evaluate(() => document.body.innerText.trim().length);
      expect(renderedLen).toBeGreaterThan(20);
      await expect(page.getByText('Something went wrong')).toHaveCount(0);
    } finally {
      await context.setOffline(false);
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
