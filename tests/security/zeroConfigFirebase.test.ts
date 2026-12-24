import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const FIREBASE_ENV_KEYS = [
  'NEXT_PUBLIC_FIREBASE_API_KEY',
  'NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN',
  'NEXT_PUBLIC_FIREBASE_PROJECT_ID',
  'NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET',
  'NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID',
  'NEXT_PUBLIC_FIREBASE_APP_ID',
  'NEXT_PUBLIC_FIREBASE_APP_CHECK_SITE_KEY',
  'NEXT_PUBLIC_ALLOWED_EMAILS',
] as const;

describe('Zero-Config Local Mode - Firebase module without NEXT_PUBLIC_FIREBASE_* keys', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    vi.resetModules();
    for (const key of FIREBASE_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', origin: 'http://localhost:3000', pathname: '/' },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const key of FIREBASE_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  it('imports cleanly without throwing, without console.error/warn, and disables Firebase SDK', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const fb = await import('@/lib/firebase');

    expect(fb.isFirebaseConfigured).toBe(false);
    expect(fb.isAppCheckConfigured).toBe(false);
    expect(fb.app).toBeNull();
    expect(fb.auth).toBeNull();
    expect(fb.db).toBeNull();
    expect(fb.googleProvider).toBeNull();
    expect(fb.getSuperAdminEmails()).toEqual([]);
    expect(fb.isEmailAllowed('guest@example.com')).toBe(true);
    expect(fb.getLastGoogleRedirectError()).toBeNull();

    // Redirect check, auth subscription, and sign-out behave as safe noops
    await expect(fb.consumeGoogleRedirectResult()).resolves.toEqual({ user: null, error: null });
    await expect(fb.signOutUser()).resolves.toBeUndefined();

    const onUserChange = vi.fn();
    const unsub = fb.subscribeToAuthChanges(onUserChange);
    expect(onUserChange).toHaveBeenCalledWith(null);
    expect(() => unsub()).not.toThrow();

    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('rejects template placeholder config values instead of triggering Firebase invalid-api-key errors', async () => {
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY = 'your_api_key';
    process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN = 'placeholder';
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = '<project-id>';
    process.env.NEXT_PUBLIC_FIREBASE_APP_ID = 'replace_me';

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const fb = await import('@/lib/firebase');

    expect(fb.isFirebaseConfigured).toBe(false);
    expect(fb.isAppCheckConfigured).toBe(false);
    expect(fb.app).toBeNull();
    expect(fb.auth).toBeNull();
    expect(fb.db).toBeNull();
    expect(
      fb.isFirebaseConfigComplete({
        apiKey: 'AIzaSyFakeValidLookingKey123456',
        authDomain: 'echolith.firebaseapp.com',
        projectId: 'echolith',
        appId: '1:123456:web:abcdef',
      })
    ).toBe(true);
    expect(
      fb.isFirebaseConfigComplete({
        apiKey: 'AIzaSyFakeValidLookingKey123456',
        authDomain: 'not-a-domain',
        projectId: 'echolith',
        appId: '1:123456:web:abcdef',
      })
    ).toBe(false);

    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
