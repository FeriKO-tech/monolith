import { expect, test } from 'playwright/test';
import { attachErrorCollectors, installDeterministicMediaRoutes } from './helpers';

test.describe('ECHOLITH Jam Two-Context UI & Invite Deep-Link Flow', () => {
  test('Host and Guest isolated browser contexts enforce Jam auth gate and preserve deep-link room code', async ({
    browser,
  }) => {
    const inviteCode = 'MNL-4K9A7B2C';
    const hostContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const guestContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });

    try {
      const hostPage = await hostContext.newPage();
      const guestPage = await guestContext.newPage();

      const hostErrors = attachErrorCollectors(hostPage);
      const guestErrors = attachErrorCollectors(guestPage);

      await installDeterministicMediaRoutes(hostPage, { locale: 'en' });
      await installDeterministicMediaRoutes(guestPage, { locale: 'en' });

      // 1) Host loads ECHOLITH, waits for client hydration, and clicks Jam in Header
      await hostPage.goto('/', { waitUntil: 'networkidle' });
      await expect(hostPage.locator('[data-first-music-shelf="true"]').first()).toBeVisible();

      const hostJamBtn = hostPage.locator('header button[title*="Jam" i]').first();
      await expect(hostJamBtn).toBeVisible();
      await hostJamBtn.click();

      // Signed-out Host is cleanly gated to AuthModal with the Jam-specific prompt
      await expect(hostPage.getByText(/ECHOLITH CLOUD VAULT/i).first()).toBeVisible();
      await expect(
        hostPage.getByText(/Sign in to host or join live ECHOLITH Jam sessions/i).first()
      ).toBeVisible();

      // 2) Guest opens direct Jam room invite link in an isolated browser context
      await guestPage.goto(`/?jam=${inviteCode}`, { waitUntil: 'networkidle' });

      const guestJamHeading = guestPage.getByRole('heading', { name: /ECHOLITH Jam/i }).first();
      await expect(guestJamHeading).toBeVisible();
      // Guest sees the exact deep-linked room code without leaking into Host context
      await expect(guestPage.getByText(new RegExp(inviteCode, 'i')).first()).toBeVisible();
      await expect(hostPage.getByText(new RegExp(inviteCode, 'i'))).toHaveCount(0);

      // 3) Guest clicking Sign In inside JamModal opens AuthModal cleanly without page errors
      const guestSignInBtn = guestPage
        .locator('button', { hasText: /^Sign In$/i })
        .last();
      if (await guestSignInBtn.isVisible()) {
        await guestSignInBtn.click();
        await expect(guestPage.getByText(/ECHOLITH CLOUD VAULT/i).first()).toBeVisible();
      }

      expect(hostErrors.pageErrors).toEqual([]);
      expect(hostErrors.consoleErrors).toEqual([]);
      expect(guestErrors.pageErrors).toEqual([]);
      expect(guestErrors.consoleErrors).toEqual([]);
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });
});
