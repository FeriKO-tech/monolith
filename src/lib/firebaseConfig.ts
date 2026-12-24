// ECHOLITH - Pure Firebase Environment Configuration & Admin Allowlist (Zero Firebase SDK Imports)
'use client';

const configuredAuthDomain = (process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || '').trim();
const SAME_ORIGIN_AUTH_HOSTS = new Set([
  'echolith.web.app',
  'echolith.firebaseapp.com',
  'monolith-audio.web.app',
  'monolith-audio.firebaseapp.com',
]);
const resolvedAuthDomain =
  configuredAuthDomain &&
  typeof window !== 'undefined' &&
  SAME_ORIGIN_AUTH_HOSTS.has(window.location.hostname)
    ? window.location.hostname
    : configuredAuthDomain;

export interface FirebaseClientConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

export const firebaseConfig: FirebaseClientConfig = {
  apiKey: (process.env.NEXT_PUBLIC_FIREBASE_API_KEY || '').trim(),
  authDomain: resolvedAuthDomain,
  projectId: (process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || '').trim(),
  storageBucket: (process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || '').trim(),
  messagingSenderId: (process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '').trim(),
  appId: (process.env.NEXT_PUBLIC_FIREBASE_APP_ID || '').trim(),
};

const PLACEHOLDER_VALUE_RE =
  /^(?:<[^>]+>|your[_-]|replace[_-]|placeholder|changeme|example[_-]|todo|null|undefined)$/i;

export function isUsableFirebaseConfigField(value: string): boolean {
  const clean = value.trim();
  if (clean.length < 3) return false;
  return !PLACEHOLDER_VALUE_RE.test(clean);
}

export function isFirebaseConfigComplete(config: Partial<FirebaseClientConfig>): boolean {
  const apiKey = (config.apiKey || '').trim();
  const authDomain = (config.authDomain || '').trim();
  const projectId = (config.projectId || '').trim();
  const appId = (config.appId || '').trim();

  if (
    !isUsableFirebaseConfigField(apiKey) ||
    !isUsableFirebaseConfigField(authDomain) ||
    !isUsableFirebaseConfigField(projectId) ||
    !isUsableFirebaseConfigField(appId)
  ) {
    return false;
  }

  return authDomain === 'localhost' || authDomain.includes('.');
}

const rawAllowedEmails = (process.env.NEXT_PUBLIC_ALLOWED_EMAILS || '').trim();
export const appCheckSiteKey = (process.env.NEXT_PUBLIC_FIREBASE_APP_CHECK_SITE_KEY || '').trim();

export const isFirebaseConfigured = isFirebaseConfigComplete(firebaseConfig);
export const isAppCheckConfigured = Boolean(
  isFirebaseConfigured && isUsableFirebaseConfigField(appCheckSiteKey)
);

export const AUTH_HINT_STORAGE_KEY = 'monolith_auth_hint_v1';
export const AUTH_REDIRECT_PENDING_KEY = 'monolith_auth_redirect_pending';

export function markAuthSessionHint(active: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (active) {
      window.localStorage.setItem(AUTH_HINT_STORAGE_KEY, '1');
    } else {
      window.localStorage.removeItem(AUTH_HINT_STORAGE_KEY);
    }
  } catch {}
}

export function hasAuthSessionHint(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(AUTH_HINT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markAuthRedirectPending(pending: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (pending) {
      window.sessionStorage.setItem(AUTH_REDIRECT_PENDING_KEY, '1');
    } else {
      window.sessionStorage.removeItem(AUTH_REDIRECT_PENDING_KEY);
    }
  } catch {}
}

export function hasAuthRedirectPending(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(AUTH_REDIRECT_PENDING_KEY) === '1';
  } catch {
    return false;
  }
}

export function getSuperAdminEmails(): string[] {
  if (!rawAllowedEmails) return [];
  return Array.from(
    new Set(
      rawAllowedEmails
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
    )
  );
}

export function isSuperAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const admins = getSuperAdminEmails();
  if (admins.length === 0) return false;
  return admins.includes(email.trim().toLowerCase());
}

/**
 * Fallback synchronous check for client build-time super-admins.
 */
export function isEmailAllowed(email: string | null | undefined): boolean {
  if (!rawAllowedEmails) return true;
  return isSuperAdminEmail(email);
}
