import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'playwright/test';
import {
  attachErrorCollectors,
  installDeterministicMediaRoutes,
  installRealAudioElementProbe,
  probeBlobAudioPlaybackSupport,
  readActiveAudioSnapshots,
  TWELVE_SECOND_WAV,
  waitForServiceWorkerShellReady,
  type AudioElementSnapshot,
} from './helpers';

test.describe('ECHOLITH Real Playback, Offline Vault & Viewport Screenshots', () => {
  test('1. Real track playback advances HTMLAudioElement currentTime with 12s WAV and 206 Range support', async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { pageErrors, consoleErrors } = attachErrorCollectors(page);
    await installRealAudioElementProbe(page);
    const routes = await installDeterministicMediaRoutes(page, { locale: 'en' });
    await request.delete('/__e2e/stream-log').catch(() => {});

    await page.goto('/', { waitUntil: 'domcontentloaded' });

    const searchInput = page.locator('input[type="search"]').first();
    await expect(searchInput).toBeVisible();
    await searchInput.fill('Midnight');
    await searchInput.press('Enter');

    const resultTrack = page.getByText('Midnight Signal').first();
    await expect(resultTrack).toBeVisible();
    await resultTrack.click();

    const dockPlayer = page.locator('[data-desktop-dock-player="true"]');
    await expect(dockPlayer).toBeVisible();

    // Wait for real HTMLAudioElement playback to start and advance past 0s
    await expect
      .poll(
        async () => {
          const snaps = await readActiveAudioSnapshots(page);
          const active = snaps.find(
            (s) => s.src.includes('/api/music/stream') && !s.paused && s.currentTime > 0.05
          );
          return active ? active.currentTime : 0;
        },
        { timeout: 10_000, intervals: [100, 150, 200] }
      )
      .toBeGreaterThan(0.05);

    const beforeSnaps = await readActiveAudioSnapshots(page);
    const playingBefore = beforeSnaps.find(
      (s) => s.src.includes('/api/music/stream') && !s.paused
    );
    expect(playingBefore).toBeDefined();
    const t1 = playingBefore!.currentTime;
    expect(t1).toBeGreaterThan(0);
    expect(playingBefore!.duration).toBeGreaterThanOrEqual(11);
    expect(playingBefore!.errorCode).toBeNull();

    // Wait 750ms of real playback and verify genuine clock advancement
    await page.waitForTimeout(750);

    const afterSnaps = await readActiveAudioSnapshots(page);
    const playingAfter = afterSnaps.find((s) => s.src.includes('/api/music/stream'));
    expect(playingAfter).toBeDefined();
    const t2 = playingAfter!.currentTime;
    expect(t2).toBeGreaterThan(t1 + 0.35);
    expect(playingAfter!.errorCode).toBeNull();

    // Confirm our local WAV fixture actually served the stream (via page.route in Chromium or local E2E server in WebKit)
    const routeStreamReqs = routes.getStreamRequests();
    const serverLogRes = await request.get('/__e2e/stream-log').catch(() => null);
    const serverStreamReqs: Array<{ status: number }> = serverLogRes?.ok()
      ? ((await serverLogRes.json()) as { requests?: Array<{ status: number }> }).requests || []
      : [];
    const combinedStreamReqs = [...routeStreamReqs, ...serverStreamReqs];
    expect(combinedStreamReqs.length).toBeGreaterThanOrEqual(1);
    expect(combinedStreamReqs.every((r) => r.status === 200 || r.status === 206)).toBe(true);

    // No playback errors shown to the user
    await expect(page.getByText(/Stream unavailable|Track unavailable|Something went wrong/i)).toHaveCount(0);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('2. Offline Vault: save track via UI, go fully offline, reload, and play from IndexedDB blob cache', async ({
    page,
    context,
    request,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { pageErrors } = attachErrorCollectors(page);
    await installRealAudioElementProbe(page);
    const routes = await installDeterministicMediaRoutes(page, { locale: 'en' });

    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.locator('input[type="search"]').first()).toBeVisible();

    const blobAudioSupported = await probeBlobAudioPlaybackSupport(page);
    if (testInfo.project.name === 'chromium') {
      expect(blobAudioSupported).toBe(true);
    }

    // Ensure SW shell is active and warmed before testing offline reload
    const swReady = await waitForServiceWorkerShellReady(page);
    if (swReady) {
      await page.reload({ waitUntil: 'networkidle' });
      await expect(page.locator('input[type="search"]').first()).toBeVisible();
    }

    // Play the mocked track so DockPlayer loads it
    const trackCard = page.getByText('Midnight Signal').first();
    await expect(trackCard).toBeVisible();
    await trackCard.click();

    const dockPlayer = page.locator('[data-desktop-dock-player="true"]');
    await expect(dockPlayer).toBeVisible();

    // Open DockPlayer overflow menu and trigger real Offline Vault download
    const moreTrigger = dockPlayer.locator('[data-dock-more-menu-trigger="true"]');
    await expect(moreTrigger).toBeVisible();
    await moreTrigger.click();

    const saveOfflineBtn = page
      .locator('[data-dock-more-menu="true"] button[role="menuitem"]', {
        hasText: /Save Offline/i,
      })
      .first();
    await expect(saveOfflineBtn).toBeVisible();
    await saveOfflineBtn.click();

    // Navigate to Vault Library -> Offline Saved tab and wait until the saved track appears
    const sidebarVaultBtn = page
      .locator('aside button', { hasText: /Vault Library|Library/i })
      .first();
    await expect(sidebarVaultBtn).toBeVisible();
    await sidebarVaultBtn.click();

    const offlineTabBtn = page.getByRole('button', { name: /Offline Saved/i }).first();
    await expect(offlineTabBtn).toBeVisible();
    await expect(offlineTabBtn).toContainText(/Offline Saved \(1\)/i, { timeout: 10_000 });
    await offlineTabBtn.click();

    await expect(page.getByText('Pinned Offline Vault').first()).toBeVisible();
    const offlineVaultRowBeforeReload = page
      .locator('main [data-track-row="true"]', { hasText: 'Midnight Signal' })
      .first();
    await expect(offlineVaultRowBeforeReload).toBeVisible();

    // Pause current playback explicitly via DockPlayer Pause button (not Space while tab button has focus)
    const pauseBtn = dockPlayer.getByRole('button', { name: /^Pause$/i }).first();
    if (await pauseBtn.isVisible()) {
      await pauseBtn.click();
      await page.waitForTimeout(200);
    }

    // Go completely offline: block all API/stream network routes AND toggle browser offline mode
    routes.resetStreamRequests();
    await request.delete('/__e2e/stream-log').catch(() => {});
    routes.setBlockNetworkApi(true);
    await context.setOffline(true);

    try {
      if (swReady) {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.locator('body')).toContainText(/ECHOLITH/i);
        const vaultAfterReload = page
          .locator('aside button', { hasText: /Vault Library|Library/i })
          .first();
        await expect(vaultAfterReload).toBeVisible();
        await vaultAfterReload.click();

        const offlineTabAfterReload = page.getByRole('button', { name: /Offline Saved/i }).first();
        await expect(offlineTabAfterReload).toBeVisible();
        await offlineTabAfterReload.click();
      }

      // Target the exact row inside the Offline Saved TrackTable (never DockPlayer)
      const cachedTrackRow = page
        .locator('main [data-track-row="true"]', { hasText: 'Midnight Signal' })
        .first();
      await expect(cachedTrackRow).toBeVisible();
      await cachedTrackRow.click();

      if (blobAudioSupported) {
        // Verify audio plays straight from local blob: URL (IndexedDB Offline Vault)
        let lastSnaps: AudioElementSnapshot[] = [];
        try {
          await expect
            .poll(
              async () => {
                lastSnaps = await readActiveAudioSnapshots(page);
                const active = lastSnaps.find(
                  (s) => s.src.startsWith('blob:') && !s.paused && s.currentTime > 0.05
                );
                return active ? active.currentTime : 0;
              },
              { timeout: 10_000, intervals: [100, 150, 200] }
            )
            .toBeGreaterThan(0.05);
        } catch (err) {
          const diag = JSON.stringify(
            lastSnaps.map((s) => ({
              src: s.src.slice(0, 80),
              paused: s.paused,
              currentTime: s.currentTime,
              duration: s.duration,
              readyState: s.readyState,
              ended: s.ended,
              errorCode: s.errorCode,
            }))
          );
          throw new Error(
            `Offline blob: playback did not advance past 0.05s. Audio snapshots: ${diag}. Cause: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }

        const snaps1 = await readActiveAudioSnapshots(page);
        const active1 = snaps1.find((s) => s.src.startsWith('blob:') && !s.paused);
        expect(active1).toBeDefined();
        const t1 = active1!.currentTime;
        expect(t1).toBeGreaterThan(0);
        expect(active1!.duration).toBeGreaterThanOrEqual(11);
        expect(active1!.errorCode).toBeNull();

        await page.waitForTimeout(750);

        const snaps2 = await readActiveAudioSnapshots(page);
        const active2 = snaps2.find((s) => s.src.startsWith('blob:'));
        expect(active2).toBeDefined();
        expect(
          active2!.currentTime,
          `Expected blob: playback to progress past t1 + 0.35 (t1=${t1}, after=${JSON.stringify(active2)})`
        ).toBeGreaterThan(t1 + 0.35);
        expect(active2!.errorCode).toBeNull();
      } else {
        // Environment limitation (Playwright Windows WebKit / WinCairo MediaFoundation):
        // MediaFoundation rejects blob: URLs in HTMLAudioElement with MEDIA_ERR_SRC_NOT_SUPPORTED.
        // Verify full Offline Vault pipeline: OFFLINE VAULT telemetry, valid RIFF/WAVE bytes in IndexedDB,
        // and zero network stream requests while offline.
        testInfo.annotations.push({
          type: 'env-limitation',
          description:
            'Browser media backend rejected blob: WAV probe (WinCairo MediaFoundation MEDIA_ERR_SRC_NOT_SUPPORTED). Verified IndexedDB offline save, offline SW reload, OFFLINE VAULT activation, WAV payload integrity, and 0 network stream calls.',
        });

        await expect(page.getByText('OFFLINE VAULT').first()).toBeVisible({ timeout: 8_000 });
        const storedCheck = await page.evaluate(async () => {
          const req = indexedDB.open('monolith-vault', 2);
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          try {
            const tx = db.transaction('offlineAudio', 'readonly');
            const getReq = tx.objectStore('offlineAudio').get('yt-dQw4w9WgXcQ');
            const record = await new Promise<{
              blob?: Blob;
              data?: ArrayBuffer;
              sizeBytes?: number;
            } | null>((resolve, reject) => {
              getReq.onsuccess = () => resolve((getReq.result as typeof record) ?? null);
              getReq.onerror = () => reject(getReq.error);
            });
            if (!record) return { found: false, byteLength: 0, header: '' };
            const ab = record.data
              ? record.data
              : record.blob
              ? await record.blob.arrayBuffer()
              : new ArrayBuffer(0);
            const bytes = new Uint8Array(ab.slice(0, 12));
            const header = Array.from(bytes)
              .map((b) => String.fromCharCode(b))
              .join('');
            return { found: true, byteLength: ab.byteLength, header };
          } finally {
            db.close();
          }
        });
        expect(storedCheck.found).toBe(true);
        expect(storedCheck.byteLength).toBe(TWELVE_SECOND_WAV.byteLength);
        expect(storedCheck.header.startsWith('RIFF')).toBe(true);
        expect(storedCheck.header.slice(8, 12)).toBe('WAVE');
      }

      // Strictly zero network requests reached /api/music/stream while offline
      expect(routes.getStreamRequests()).toEqual([]);
      const offlineServerLog = await request.get('/__e2e/stream-log').catch(() => null);
      if (offlineServerLog?.ok()) {
        const body = (await offlineServerLog.json()) as { requests?: unknown[] };
        expect(body.requests || []).toEqual([]);
      }

      // Zero offline error toasts shown to the user
      await expect(
        page.getByText(/Track not cached offline|Stream unavailable|Something went wrong/i)
      ).toHaveCount(0);
    } finally {
      await context.setOffline(false);
      routes.setBlockNetworkApi(false);
    }

    expect(pageErrors).toEqual([]);
  });

  test('3. Control viewport screenshots: desktop (1280x800) and mobile (390x844)', async ({
    page,
  }, testInfo) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(page);
    await installDeterministicMediaRoutes(page, { locale: 'en' });

    const outDir = path.resolve(
      process.cwd(),
      'test-results',
      'screenshots',
      testInfo.project.name
    );
    fs.mkdirSync(outDir, { recursive: true });

    // Desktop 1280x800
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.locator('[data-discover-top-block="true"]')).toBeVisible();
    await expect(page.locator('[data-first-music-shelf="true"]').first()).toBeVisible();

    const desktopOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(desktopOverflow.scrollWidth).toBeLessThanOrEqual(desktopOverflow.clientWidth);

    const desktopPath = path.join(outDir, 'desktop-1280x800.png');
    await page.screenshot({ path: desktopPath, fullPage: false });
    expect(fs.statSync(desktopPath).size).toBeGreaterThan(1000);
    await testInfo.attach(`desktop-1280x800-${testInfo.project.name}`, {
      path: desktopPath,
      contentType: 'image/png',
    });

    // Mobile 390x844
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.locator('[data-mobile-quick-hero="true"]')).toBeVisible();
    await expect(page.locator('nav[aria-label="Mobile Navigation"]')).toBeVisible();

    const mobileOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(mobileOverflow.scrollWidth).toBeLessThanOrEqual(mobileOverflow.clientWidth);

    const mobilePath = path.join(outDir, 'mobile-390x844.png');
    await page.screenshot({ path: mobilePath, fullPage: false });
    expect(fs.statSync(mobilePath).size).toBeGreaterThan(1000);
    await testInfo.attach(`mobile-390x844-${testInfo.project.name}`, {
      path: mobilePath,
      contentType: 'image/png',
    });

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
