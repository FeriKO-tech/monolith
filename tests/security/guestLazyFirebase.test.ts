import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_HINT_STORAGE_KEY,
  AUTH_REDIRECT_PENDING_KEY,
  hasAuthRedirectPending,
  hasAuthSessionHint,
  markAuthRedirectPending,
  markAuthSessionHint,
} from '@/lib/firebaseConfig';
import { parseStreamNodeFirestoreRestDoc } from '@/lib/streamNode';
import {
  ensureFirebaseAuthWired,
  hasFirebaseAuthBootSignal,
  registerFirebaseAuthTrigger,
} from '@/lib/store/cloudBridge';

interface MockStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  clear: () => void;
}

function createMemoryStorage(): MockStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
    clear: () => {
      map.clear();
    },
  };
}

function installMockBrowser(url = 'https://echolith.web.app/') {
  const parsed = new URL(url);
  const localStorage = createMemoryStorage();
  const sessionStorage = createMemoryStorage();
  const mockWindow = {
    location: {
      href: parsed.href,
      origin: parsed.origin,
      hostname: parsed.hostname,
      pathname: parsed.pathname,
      search: parsed.search,
      hash: parsed.hash,
    },
    localStorage,
    sessionStorage,
  };
  vi.stubGlobal('window', mockWindow);
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('sessionStorage', sessionStorage);
  return { mockWindow, localStorage, sessionStorage };
}

describe('parseStreamNodeFirestoreRestDoc', () => {
  it('extracts and normalizes url and online/offline status from Firestore REST JSON', () => {
    expect(
      parseStreamNodeFirestoreRestDoc({
        name: 'projects/echolith/databases/(default)/documents/system/streamNode',
        fields: {
          url: { stringValue: 'https://monolith-node.duckdns.org///' },
          status: { stringValue: 'online' },
        },
      })
    ).toEqual({
      url: 'https://monolith-node.duckdns.org',
      explicitlyOffline: false,
    });

    expect(
      parseStreamNodeFirestoreRestDoc({
        fields: {
          url: { stringValue: 'https://monolith-node.duckdns.org' },
          status: { stringValue: 'offline' },
        },
      })
    ).toEqual({
      url: 'https://monolith-node.duckdns.org',
      explicitlyOffline: true,
    });
  });

  it('rejects non-HTTP urls and malformed payloads safely', () => {
    expect(
      parseStreamNodeFirestoreRestDoc({
        fields: {
          url: { stringValue: 'javascript:alert(1)' },
        },
      })
    ).toEqual({
      url: '',
      explicitlyOffline: false,
    });

    expect(parseStreamNodeFirestoreRestDoc(null)).toBeNull();
    expect(parseStreamNodeFirestoreRestDoc({})).toBeNull();
    expect(parseStreamNodeFirestoreRestDoc([])).toBeNull();
  });
});

describe('guest cold-start Firebase boot gating', () => {
  beforeEach(() => {
    installMockBrowser('https://echolith.web.app/');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns false for a clean guest with no auth hint or social deep-links', () => {
    expect(hasAuthSessionHint()).toBe(false);
    expect(hasAuthRedirectPending()).toBe(false);
    expect(hasFirebaseAuthBootSignal()).toBe(false);
  });

  it('returns true when auth session hint or OAuth redirect pending marker is set', () => {
    markAuthSessionHint(true);
    expect(window.localStorage.getItem(AUTH_HINT_STORAGE_KEY)).toBe('1');
    expect(hasFirebaseAuthBootSignal()).toBe(true);

    markAuthSessionHint(false);
    expect(hasFirebaseAuthBootSignal()).toBe(false);

    markAuthRedirectPending(true);
    expect(window.sessionStorage.getItem(AUTH_REDIRECT_PENDING_KEY)).toBe('1');
    expect(hasFirebaseAuthBootSignal()).toBe(true);

    markAuthRedirectPending(false);
    expect(hasFirebaseAuthBootSignal()).toBe(false);
  });

  it('returns true for cloud/social deep-link params and hash shares', () => {
    for (const url of [
      'https://echolith.web.app/?jam=MNL-4K9A7B2C',
      'https://echolith.web.app/?collab=cpl_abc',
      'https://echolith.web.app/?share=1',
      'https://echolith.web.app/?playlist=pl_123',
      'https://echolith.web.app/?friend=MNL-ABC123',
      'https://echolith.web.app/?invite=ECHOLITH2026',
      'https://echolith.web.app/#share=eyJ2IjoxfQ',
    ]) {
      installMockBrowser(url);
      expect(hasFirebaseAuthBootSignal(), `expected boot signal for ${url}`).toBe(true);
    }
  });

  it('invokes lazy Firebase auth trigger immediately once registered', () => {
    const trigger = vi.fn();
    registerFirebaseAuthTrigger(trigger);
    expect(trigger).not.toHaveBeenCalled();

    ensureFirebaseAuthWired();
    expect(trigger).toHaveBeenCalledTimes(1);
  });
});
