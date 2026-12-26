import { expect, test, type Page } from 'playwright/test';
import { waitForServiceWorkerShellReady } from './helpers';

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
  {
    id: 'yt-fJ9rUzIMcZQ',
    title: 'Neon Pulse',
    artist: 'Velvet Wire',
    album: 'Night Grid',
    duration: 204,
    coverUrl: '/icons/icon-192.png',
    source: 'youtube',
    streamUrl: '/api/music/stream?provider=youtube&id=fJ9rUzIMcZQ',
    externalId: 'fJ9rUzIMcZQ',
    bpm: 122,
  },
  {
    id: 'yt-tW8H1qlcXQc',
    title: 'Subzero Drift',
    artist: 'Chrome Echo',
    album: 'Neon Archive',
    duration: 210,
    coverUrl: '/icons/icon-192.png',
    source: 'youtube',
    streamUrl: '/api/music/stream?provider=youtube&id=tW8H1qlcXQc',
    externalId: 'tW8H1qlcXQc',
    bpm: 128,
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

async function installDeterministicApiMocks(
  page: Page,
  locale: 'en' | 'ru' | 'uk' = 'en'
): Promise<void> {
  // Force deterministic locale and suppress first-run onboarding popups
  await page.addInitScript((loc) => {
    try {
      const existingRaw = localStorage.getItem('monolith_settings');
      const existing = existingRaw ? (JSON.parse(existingRaw) as Record<string, unknown>) : {};
      localStorage.setItem('monolith_settings', JSON.stringify({ ...existing, locale: loc }));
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

    // Mock all API endpoints (whether same-origin or external monolith-node.duckdns.org)
    const corsOrigin = req.headers()['origin'] || '*';
    const corsHeaders = {
      'Access-Control-Allow-Origin': corsOrigin,
      'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, Range',
    };

    if (pathname.startsWith('/api/')) {
      if (pathname === '/api/health') {
        await route.fulfill({
          status: 200,
          headers: corsHeaders,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, service: 'monolith-node', ts: Date.now() }),
        });
        return;
      }
      if (pathname === '/api/support/config') {
        await route.fulfill({
          status: 200,
          headers: corsHeaders,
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
          headers: corsHeaders,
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
          headers: corsHeaders,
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
          headers: corsHeaders,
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
          headers: corsHeaders,
          contentType: 'application/json',
          body: JSON.stringify({ suggestions: ['Midnight Signal'] }),
        });
        return;
      }
      if (pathname === '/api/music/stream') {
        await route.fulfill({
          status: 200,
          headers: {
            ...corsHeaders,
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
          headers: corsHeaders,
          contentType: 'application/json',
          body: JSON.stringify({ found: false }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        headers: corsHeaders,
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

    // External scripts (e.g. Firebase/Google Auth SDK helpers) must receive valid JS so WebKit never throws SyntaxError
    if (req.resourceType() === 'script') {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        body: '',
      });
      return;
    }

    // Block all other external origins cleanly with empty JSON so offline/CI never leaks network
    await route.fulfill({
      status: 200,
      headers: corsHeaders,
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

      // Must render cached ECHOLITH shell cleanly and hydrate without error screen
      await expect(page.locator('body')).toContainText(/ECHOLITH/i);
      await expect(page.locator('[data-static-shell="true"]')).toHaveCount(0);
      const renderedLen = await page.evaluate(() => document.body.innerText.trim().length);
      expect(renderedLen).toBeGreaterThan(20);
      await expect(page.getByText('Something went wrong')).toHaveCount(0);
    } finally {
      await context.setOffline(false);
    }

    expect(pageErrors).toEqual([]);
    const unexpectedOfflineConsoleErrors = consoleErrors.filter(
      (msg) => !/WebKit encountered an internal error/i.test(msg)
    );
    expect(unexpectedOfflineConsoleErrors).toEqual([]);
  });

  test('5. Mobile UX (360x800): zero overflow, zero clipped first-screen labels, >= 44px touch targets, and deferred tour across en, ru, uk', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    const { pageErrors, consoleErrors } = attachErrorCollectors(page);
    await installDeterministicApiMocks(page, 'en');

    for (const loc of ['en', 'ru', 'uk'] as const) {
      await page.addInitScript((nextLoc) => {
        try {
          const existingRaw = localStorage.getItem('monolith_settings');
          const existing = existingRaw
            ? (JSON.parse(existingRaw) as Record<string, unknown>)
            : {};
          localStorage.setItem(
            'monolith_settings',
            JSON.stringify({ ...existing, locale: nextLoc })
          );
          localStorage.setItem('monolith_locale_v1', nextLoc);
          if (nextLoc === 'en') {
            // Verify cold-start visit does NOT auto-open the 6-step guide modal
            localStorage.removeItem('monolith_guide_v1_seen');
          }
        } catch {}
      }, loc);

      await page.goto('/', { waitUntil: 'networkidle' });

      const mobileHero = page.locator('[data-mobile-quick-hero="true"]');
      await expect(mobileHero).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => document.documentElement.lang))
        .toBe(loc);

      if (loc === 'en') {
        // Wait past the legacy 1400ms auto-open delay and verify no tour modal blocks first paint
        await page.waitForTimeout(1600);
        await expect(page.getByText(/Monolitik Guide|Гид Monolitik|Гід Monolitik/i)).toHaveCount(0);
      }

      // Desktop greeting / Wave action row must stay hidden on mobile (no duplicate CTAs)
      await expect(page.locator('[data-desktop-greeting-bar="true"]')).toBeHidden();

      // Viewport meta must not disable pinch-to-zoom (WCAG / Lighthouse)
      const viewportContent = await page.evaluate(
        () => document.querySelector('meta[name="viewport"]')?.getAttribute('content') || ''
      );
      expect(viewportContent).not.toMatch(/maximum-scale\s*=\s*1(?:\b|$)/i);
      expect(viewportContent).not.toMatch(/user-scalable\s*=\s*(?:no|0)/i);

      // Zero horizontal scroll at 360px
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(overflow.scrollWidth, `overflow in locale=${loc}`).toBeLessThanOrEqual(
        overflow.clientWidth
      );

      // Every Hero action chip must have height >= 44px, font >= 12px, and zero clipping
      const chipButtons = page.locator('[data-mobile-hero-chips="true"] button');
      await expect(chipButtons).toHaveCount(3);

      const chipMetrics = await chipButtons.evaluateAll((els) =>
        els.map((el) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          const span = el.querySelector('span');
          return {
            text: (el.textContent || '').trim(),
            height: rect.height,
            fontSize: parseFloat(style.fontSize),
            btnScrollW: el.scrollWidth,
            btnClientW: el.clientWidth,
            spanScrollW: span ? span.scrollWidth : 0,
            spanClientW: span ? span.clientWidth : 0,
          };
        })
      );

      for (const chip of chipMetrics) {
        expect(chip.height, `height of "${chip.text}" (${loc})`).toBeGreaterThanOrEqual(44);
        expect(chip.fontSize, `fontSize of "${chip.text}" (${loc})`).toBeGreaterThanOrEqual(12);
        expect(chip.btnScrollW, `button clip "${chip.text}" (${loc})`).toBeLessThanOrEqual(
          chip.btnClientW + 1
        );
        expect(chip.spanScrollW, `label clip "${chip.text}" (${loc})`).toBeLessThanOrEqual(
          chip.spanClientW + 1
        );
      }

      // First-screen audit: ZERO clipped labels on visible buttons/tabs and >= 44x44px touch targets
      const firstScreenAudit = await page.evaluate(() => {
        const vh = window.innerHeight;
        const clipped: Array<{ label: string; text: string; sw: number; cw: number }> = [];
        const smallTargets: Array<{ label: string; w: number; h: number }> = [];

        const selectors = [
          'header button',
          '[data-mobile-quick-hero="true"] button',
          '[data-discover-top-block="true"] button',
          'nav[aria-label="Mobile Navigation"] button',
          '[data-track-row="true"] button',
        ];
        const seen = new Set<Element>();

        for (const sel of selectors) {
          document.querySelectorAll(sel).forEach((el) => {
            if (seen.has(el)) return;
            seen.add(el);
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            if (rect.bottom <= 0 || rect.top >= vh) return;
            const style = getComputedStyle(el);
            if (
              style.visibility === 'hidden' ||
              style.display === 'none' ||
              Number(style.opacity) === 0
            ) {
              return;
            }

            const label = (
              (el.textContent || '').replace(/\s+/g, ' ').trim() ||
              el.getAttribute('aria-label') ||
              el.getAttribute('title') ||
              sel
            ).slice(0, 48);

            if (rect.width < 43.5 || rect.height < 43.5) {
              smallTargets.push({
                label,
                w: Math.round(rect.width),
                h: Math.round(rect.height),
              });
            }

            // Skip dynamic track/artist names inside track rows when checking UI chrome label clipping
            if (el.closest('[data-track-row="true"]')) return;

            el.querySelectorAll('span, div').forEach((child) => {
              if (child.children.length > 0) return;
              const txt = (child.textContent || '').trim();
              if (!txt) return;
              const cr = child.getBoundingClientRect();
              if (cr.width <= 0 || cr.height <= 0) return;
              if (child.scrollWidth > child.clientWidth + 1) {
                clipped.push({
                  label,
                  text: txt,
                  sw: child.scrollWidth,
                  cw: child.clientWidth,
                });
              }
            });
          });
        }

        return { clipped, smallTargets };
      });

      expect(
        firstScreenAudit.clipped,
        `clipped first-screen labels in locale=${loc}`
      ).toEqual([]);
      expect(
        firstScreenAudit.smallTargets,
        `first-screen buttons < 44x44px in locale=${loc}`
      ).toEqual([]);

      // MobileNav buttons must also have >= 12px labels
      const navFontSizes = await page
        .locator('nav[aria-label="Mobile Navigation"] button span')
        .evaluateAll((els) =>
          els
            .filter((el) => (el.textContent || '').trim().length > 0)
            .map((el) => parseFloat(getComputedStyle(el).fontSize))
        );
      for (const fs of navFontSizes) {
        expect(fs, `MobileNav fontSize (${loc})`).toBeGreaterThanOrEqual(12);
      }

      // Discover track table title ("Персональный микс // Живая очередь рекомендаций") must NOT clip on 360px
      const tableTitle = page.locator('[data-track-table-title="true"]').first();
      await expect(tableTitle).toBeVisible();
      const titleClip = await tableTitle.evaluate((el) => ({
        sw: el.scrollWidth,
        cw: el.clientWidth,
        text: (el.textContent || '').trim(),
      }));
      expect(titleClip.sw, `Discover title clip "${titleClip.text}" (${loc})`).toBeLessThanOrEqual(
        titleClip.cw + 1
      );

      // Play a track so Mobile Mini-Player appears and verify all mini-player buttons are >= 44x44px
      const playRow = page.getByText('Midnight Signal').first();
      await expect(playRow).toBeVisible();
      await playRow.click();

      const miniPlayer = page.locator('[data-mobile-mini-player="true"]');
      await expect(miniPlayer).toBeVisible();
      const miniControlMetrics = await miniPlayer
        .locator('[data-mobile-mini-controls="true"] button')
        .evaluateAll((els) =>
          els.map((el) => {
            const r = el.getBoundingClientRect();
            return {
              label: el.getAttribute('aria-label') || '',
              w: Math.round(r.width),
              h: Math.round(r.height),
            };
          })
        );
      expect(miniControlMetrics.length, `mini-player buttons (${loc})`).toBeGreaterThanOrEqual(2);
      for (const btn of miniControlMetrics) {
        expect(btn.w, `mini-player "${btn.label}" width (${loc})`).toBeGreaterThanOrEqual(44);
        expect(btn.h, `mini-player "${btn.label}" height (${loc})`).toBeGreaterThanOrEqual(44);
      }

      // Navigate to Library via MobileNav (index 4: Home, Search, Wave, Playlists, Library)
      const mobileNavButtons = page.locator('nav[aria-label="Mobile Navigation"] button');
      await mobileNavButtons.nth(4).click();
      const libraryView = page.locator('[data-library-view="true"]');
      await expect(libraryView).toBeVisible();
      await expect(libraryView.locator('h1')).toBeVisible();

      const libraryGenreSelect = libraryView.locator('select').first();
      await expect(libraryGenreSelect).toBeVisible();
      const selectAria = await libraryGenreSelect.getAttribute('aria-label');
      expect((selectAria || '').trim().length, `Library genre select aria-label (${loc})`).toBeGreaterThan(0);

      const libTabMetrics = await libraryView
        .locator('[data-library-tabs="true"] button')
        .evaluateAll((els) =>
          els.map((el) => {
            const r = el.getBoundingClientRect();
            return {
              text: (el.textContent || '').trim(),
              h: Math.round(r.height),
            };
          })
        );
      expect(libTabMetrics.length).toBe(4);
      for (const tab of libTabMetrics) {
        expect(tab.h, `Library tab "${tab.text}" height (${loc})`).toBeGreaterThanOrEqual(44);
      }

      const libOverflow = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
      }));
      expect(libOverflow.sw, `Library horizontal overflow (${loc})`).toBeLessThanOrEqual(
        libOverflow.cw
      );

      // Navigate to Playlists via MobileNav (index 3)
      await mobileNavButtons.nth(3).click();
      const playlistsView = page.locator('[data-playlists-view="true"]');
      await expect(playlistsView).toBeVisible();
      const playlistsH1 = playlistsView.locator('h1').first();
      await expect(playlistsH1).toBeVisible();
      const plTitleClip = await playlistsH1.evaluate((el) => ({
        sw: el.scrollWidth,
        cw: el.clientWidth,
      }));
      expect(plTitleClip.sw, `Playlists h1 clip (${loc})`).toBeLessThanOrEqual(plTitleClip.cw + 1);

      const plBtnMetrics = await playlistsView
        .locator('[data-playlists-header="true"] button')
        .evaluateAll((els) =>
          els.map((el) => {
            const r = el.getBoundingClientRect();
            return {
              label: (el.textContent || el.getAttribute('aria-label') || '').trim(),
              h: Math.round(r.height),
              sw: el.scrollWidth,
              cw: el.clientWidth,
            };
          })
        );
      expect(plBtnMetrics.length).toBeGreaterThanOrEqual(2);
      for (const btn of plBtnMetrics) {
        expect(btn.h, `Playlists button "${btn.label}" height (${loc})`).toBeGreaterThanOrEqual(44);
        expect(btn.sw, `Playlists button "${btn.label}" clip (${loc})`).toBeLessThanOrEqual(
          btn.cw + 1
        );
      }

      const plOverflow = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
      }));
      expect(plOverflow.sw, `Playlists horizontal overflow (${loc})`).toBeLessThanOrEqual(
        plOverflow.cw
      );
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('6. Desktop UX (1366x768 & 1280x800): compact top block, first shelf above fold, single DSP, accessible Dock overflow menu', async ({
    page,
  }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(page);
    await installDeterministicApiMocks(page, 'en');

    for (const vp of [
      { width: 1366, height: 768 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(vp);
      await page.goto('/', { waitUntil: 'networkidle' });

      const topBlock = page.locator('[data-discover-top-block="true"]');
      await expect(topBlock).toBeVisible();

      // Single My Wave CTA in top block; zero duplicate Sonic Radar / Local Drop buttons inside Discover top block
      await expect(topBlock.locator('[data-desktop-my-wave-cta="true"]')).toHaveCount(1);
      await expect(topBlock.getByRole('button', { name: /Sonic Radar/i })).toHaveCount(0);
      await expect(topBlock.getByRole('button', { name: /Local Drop/i })).toHaveCount(0);

      // Wait for first music shelf to render and confirm the ENTIRE first shelf fits inside the viewport without scrolling
      const firstShelf = page.locator('[data-first-music-shelf="true"]').first();
      await expect(firstShelf).toBeVisible();
      const shelfBox = await firstShelf.boundingBox();
      expect(shelfBox, `shelf box at ${vp.width}x${vp.height}`).not.toBeNull();
      if (shelfBox) {
        expect(shelfBox.y, `shelf top at ${vp.width}x${vp.height}`).toBeGreaterThanOrEqual(0);
        expect(
          shelfBox.y + shelfBox.height,
          `shelf bottom at ${vp.width}x${vp.height}`
        ).toBeLessThanOrEqual(vp.height);
      }
    }

    // Play a track so Desktop DockPlayer renders
    const trackCard = page.getByText('Midnight Signal').first();
    await expect(trackCard).toBeVisible();
    await trackCard.click();

    const dockPlayer = page.locator('[data-desktop-dock-player="true"]');
    await expect(dockPlayer).toBeVisible();

    // Single DSP entry on desktop: in Header, NOT duplicated in DockPlayer
    await expect(page.locator('[data-header-dsp-btn="true"]')).toBeVisible();
    await expect(dockPlayer.locator('button[title*="DSP" i]')).toHaveCount(0);

    // Shuffle and Repeat stay directly accessible in the Dock transport controls
    await expect(dockPlayer.getByRole('button', { name: /Shuffle/i })).toBeVisible();
    await expect(dockPlayer.getByRole('button', { name: /Repeat/i })).toBeVisible();

    // Dock "..." overflow menu opens with labeled actions, closes on Escape, and closes on outside click
    const moreTrigger = dockPlayer.locator('[data-dock-more-menu-trigger="true"]');
    await expect(moreTrigger).toBeVisible();
    await moreTrigger.click();

    const moreMenu = page.locator('[data-dock-more-menu="true"]');
    await expect(moreMenu).toBeVisible();
    await expect(moreMenu).toContainText('Live Lyrics');
    await expect(moreMenu).toContainText('Connect Devices');
    await expect(moreMenu).not.toContainText('Shuffle');
    await expect(moreMenu).not.toContainText('Repeat');

    // Close with Escape
    await page.keyboard.press('Escape');
    await expect(moreMenu).toBeHidden();

    // Reopen and close with outside click
    await moreTrigger.click();
    await expect(moreMenu).toBeVisible();
    await page.locator('header').first().click({ position: { x: 20, y: 20 } });
    await expect(moreMenu).toBeHidden();

    // Single desktop Sign-In entry (in Sidebar, NOT duplicated in Header) and no Audio Lab / Stream Telemetry clutter
    await expect(page.locator('header').getByText(/Local · Sign in/i)).toHaveCount(0);
    await expect(page.locator('aside').getByText(/Local · Sign in/i)).toHaveCount(1);
    await expect(page.locator('header').getByText(/AUDIO LAB/i)).toHaveCount(0);
    await expect(page.locator('aside').getByText(/STREAM TELEMETRY/i)).toHaveCount(0);

    // Visualizer switcher buttons expose accessible labels and pressed state
    const visGroup = page.locator('header [role="group"]').first();
    await expect(visGroup).toBeVisible();
    await expect(visGroup.locator('button[aria-pressed]')).toHaveCount(4);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('7. Desktop Sonic Radar & Lazy Locales (1366x768 & 1920x1080): zero preset clipping, zero DockPlayer overlap, and en/ru/uk switching', async ({
    page,
  }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(page);
    await installDeterministicApiMocks(page, 'ru');

    for (const vp of [
      { width: 1366, height: 768 },
      { width: 1920, height: 1080 },
    ]) {
      await page.setViewportSize(vp);
      await page.goto('/', { waitUntil: 'networkidle' });

      await expect
        .poll(() => page.evaluate(() => document.documentElement.lang))
        .toBe('ru');

      // Start playback so DockPlayer sits at the bottom of the viewport
      const trackCard = page.getByText('Midnight Signal').first();
      await expect(trackCard).toBeVisible();
      await trackCard.click();

      const dockPlayer = page.locator('[data-desktop-dock-player="true"]');
      await expect(dockPlayer).toBeVisible();

      // Open Sonic Radar via Sidebar
      await page.locator('aside button', { hasText: /Радар|Sonic Radar/i }).first().click();
      const radarView = page.locator('[data-sonic-radar-view="true"]');
      await expect(radarView).toBeVisible();
      await expect(radarView.locator('h1')).toBeVisible();

      const presetButtons = radarView.locator('[data-radar-preset-btn="true"]');
      await expect(presetButtons).toHaveCount(4);

      const dockBox = await dockPlayer.boundingBox();
      expect(dockBox, `dock box at ${vp.width}x${vp.height}`).not.toBeNull();

      const presetAudit = await presetButtons.evaluateAll((els) =>
        els.map((el) => {
          const rect = el.getBoundingClientRect();
          const clippedChildren: string[] = [];
          el.querySelectorAll('span').forEach((span) => {
            if (span.scrollWidth > span.clientWidth + 1) {
              clippedChildren.push((span.textContent || '').trim());
            }
          });
          return {
            text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
            top: rect.top,
            bottom: rect.bottom,
            sw: el.scrollWidth,
            cw: el.clientWidth,
            clippedChildren,
          };
        })
      );

      for (const preset of presetAudit) {
        expect(
          preset.clippedChildren,
          `clipped preset labels "${preset.text}" at ${vp.width}x${vp.height}`
        ).toEqual([]);
        expect(
          preset.sw,
          `preset button overflow "${preset.text}" at ${vp.width}x${vp.height}`
        ).toBeLessThanOrEqual(preset.cw + 1);
        if (dockBox) {
          expect(
            preset.bottom,
            `preset "${preset.text}" overlaps DockPlayer at ${vp.width}x${vp.height}`
          ).toBeLessThanOrEqual(dockBox.y + 1);
        }
      }
    }

    // Verify interactive lazy locale switching RU -> UA -> EN updates UI dynamically without errors
    const profileSettingsBtn = page.locator('aside button[aria-haspopup="menu"]').first();
    await profileSettingsBtn.click();
    await page.getByRole('button', { name: 'UA', exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.lang))
      .toBe('uk');
    await expect(page.locator('aside')).toContainText('Бібліотека');

    await page.getByRole('button', { name: 'EN', exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.lang))
      .toBe('en');
    await expect(page.locator('aside')).toContainText('Library');

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('8. Footer links (/about/, /privacy/) and non-slash redirects work with active Service Worker', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { pageErrors, consoleErrors } = attachErrorCollectors(page);
    await installDeterministicApiMocks(page, 'en');

    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.locator('input[type="search"]').first()).toBeVisible();

    const swReady = await waitForServiceWorkerShellReady(page);
    if (testInfo.project.name === 'chromium') {
      expect(swReady).toBe(true);
    }

    // Click footer "About & FAQ" link (must navigate to /about/ with real About content)
    const aboutLink = page.locator('footer a[href="/about/"]').first();
    await expect(aboutLink).toBeVisible();
    await aboutLink.click();
    await page.waitForURL(/\/about\/$/);
    await expect(page.locator('h1')).toContainText(/ECHOLITH: Music Player/i);

    // Click "Privacy" link inside /about/ footer -> /privacy/
    await page.locator('footer a[href="/privacy/"]').first().click();
    await page.waitForURL(/\/privacy\/$/);
    await expect(page.locator('h1')).toContainText(/Privacy Policy/i);

    // Return home and click footer "Privacy" link directly from player footer
    await page.goto('/', { waitUntil: 'networkidle' });
    const privacyLink = page.locator('footer a[href="/privacy/"]').first();
    await expect(privacyLink).toBeVisible();
    await privacyLink.click();
    await page.waitForURL(/\/privacy\/$/);
    await expect(page.locator('h1')).toContainText(/Privacy Policy/i);

    // Direct navigation WITHOUT trailing slash while Service Worker is active must follow 301 redirect
    await page.goto('/about', { waitUntil: 'networkidle' });
    expect(new URL(page.url()).pathname).toBe('/about/');
    await expect(page.locator('h1')).toContainText(/ECHOLITH: Music Player/i);

    await page.goto('/privacy', { waitUntil: 'networkidle' });
    expect(new URL(page.url()).pathname).toBe('/privacy/');
    await expect(page.locator('h1')).toContainText(/Privacy Policy/i);

    await page.goto('/install', { waitUntil: 'networkidle' });
    expect(new URL(page.url()).pathname).toBe('/install/');
    await expect(page.locator('h1')).toBeVisible();
    await expect(page.locator('input[type="search"]')).toHaveCount(0);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
