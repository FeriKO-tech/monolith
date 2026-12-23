// ECHOLITH - Firebase App, Auth & Firestore Initialization
'use client';

import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import {
  getAuth,
  Auth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import { getFirestore, Firestore } from 'firebase/firestore';
import {
  checkEmailAccessWithNode,
  getPendingInviteCode,
  redeemInviteWithNode,
  setPendingInviteCode,
} from './accessClient';
import { isCapacitor, isTauri } from './platform';

// Static env reads required for Next.js / Turbopack client bundle replacement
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

const firebaseConfig = {
  apiKey: (process.env.NEXT_PUBLIC_FIREBASE_API_KEY || '').trim(),
  authDomain: resolvedAuthDomain,
  projectId: (process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || '').trim(),
  storageBucket: (process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || '').trim(),
  messagingSenderId: (process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '').trim(),
  appId: (process.env.NEXT_PUBLIC_FIREBASE_APP_ID || '').trim(),
};

const PLACEHOLDER_VALUE_RE =
  /^(?:<[^>]+>|your[_-]|replace[_-]|placeholder|changeme|example[_-]|todo|null|undefined)$/i;

export interface FirebaseClientConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

function isUsableConfigField(value: string): boolean {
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
    !isUsableConfigField(apiKey) ||
    !isUsableConfigField(authDomain) ||
    !isUsableConfigField(projectId) ||
    !isUsableConfigField(appId)
  ) {
    return false;
  }

  return authDomain === 'localhost' || authDomain.includes('.');
}

const rawAllowedEmails = (process.env.NEXT_PUBLIC_ALLOWED_EMAILS || '').trim();

export const isFirebaseConfigured = isFirebaseConfigComplete(firebaseConfig);

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let db: Firestore | null = null;
let googleProvider: GoogleAuthProvider | null = null;

if (typeof window !== 'undefined' && isFirebaseConfigured) {
  try {
    app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });
  } catch (err) {
    console.warn('[FIREBASE INIT] Failed to initialize Firebase SDK:', err);
  }
}

export { app, auth, db, googleProvider };
export type { User };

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

export function formatFirebaseAuthError(err: unknown): string {
  const code = String((err as { code?: unknown })?.code || '').toLowerCase();
  const message = err instanceof Error ? err.message : String(err || '');

  if (code.includes('email-already-in-use')) {
    return 'An account with this email already exists. Try signing in instead.';
  }
  if (code.includes('invalid-credential') || code.includes('wrong-password')) {
    return 'Invalid email or password.';
  }
  if (code.includes('user-not-found')) {
    return 'No account found with this email. Switch to Create Account to register.';
  }
  if (code.includes('weak-password')) {
    return 'Password is too weak. Use at least 6 characters.';
  }
  if (code.includes('invalid-email')) {
    return 'Enter a valid email address.';
  }
  if (code.includes('too-many-requests')) {
    return 'Too many attempts. Please wait a moment and try again.';
  }
  if (code.includes('popup-closed-by-user')) {
    return 'Google sign-in popup was closed before completing authentication.';
  }
  if (code.includes('popup-blocked')) {
    return 'Popup sign-in was blocked. Switching to redirect authentication.';
  }
  if (code.includes('account-exists-with-different-credential')) {
    return 'An account already exists with the same email using a different sign-in method.';
  }
  return message || 'Authentication failed';
}

export interface GoogleSignInResult {
  user: User | null;
  redirected: boolean;
}

export interface RedirectAuthOutcome {
  user: User | null;
  error: string | null;
}

const inflightAccessChecks = new Map<string, Promise<{ allowed: boolean; reason?: string }>>();
const verifiedRedirectEmails = new Map<string, { allowed: boolean; reason?: string }>();
let consumedRedirectPromise: Promise<RedirectAuthOutcome> | null = null;
let lastRedirectAuthError: string | null = null;

export function getLastGoogleRedirectError(): string | null {
  return lastRedirectAuthError;
}

export function clearLastGoogleRedirectError(): void {
  lastRedirectAuthError = null;
}

const STARTUP_AUTH_TIMEOUT_MS = 2000;

function withAuthTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race([
    promise,
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function runDynamicAccessCheck(
  normalized: string,
  mode: 'interactive' | 'restore'
): Promise<{ allowed: boolean; reason?: string }> {
  // Super-admin fallback always grants access even if Stream Node is offline
  if (isSuperAdminEmail(normalized)) {
    return { allowed: true };
  }

  // Instant offline session restore: never block startup on network access checks when offline
  if (mode === 'restore' && typeof navigator !== 'undefined' && !navigator.onLine) {
    return { allowed: true };
  }

  const pendingInvite = getPendingInviteCode();
  const nodeCheckPromise = checkEmailAccessWithNode(normalized, pendingInvite);
  const nodeCheck =
    mode === 'restore'
      ? await withAuthTimeout(nodeCheckPromise, STARTUP_AUTH_TIMEOUT_MS, {
          reachable: false,
          allowed: false,
          openAccess: false,
        })
      : await nodeCheckPromise;

  if (!nodeCheck.reachable) {
    if (mode === 'restore') {
      // Allow offline PWA / APK session restore when node is restarting, slow, or offline
      return { allowed: true };
    }
    return {
      allowed: false,
      reason:
        'Stream Node is currently offline. Dynamic access whitelist and invite links cannot be verified.',
    };
  }

  if (nodeCheck.allowed) {
    return { allowed: true };
  }

  if (pendingInvite) {
    const redeemRes = await redeemInviteWithNode(pendingInvite, normalized);
    if (redeemRes.ok) {
      setPendingInviteCode(null);
      return { allowed: true };
    }
    if (redeemRes.status === 404 || redeemRes.status === 410) {
      setPendingInviteCode(null);
    }
    return {
      allowed: false,
      reason: redeemRes.error || 'Invite code could not be redeemed.',
    };
  }

  return {
    allowed: false,
    reason: 'Access restricted to invited accounts. Request an invite link from the node admin.',
  };
}

async function verifyDynamicAccessAfterAuth(
  email: string | null | undefined,
  mode: 'interactive' | 'restore'
): Promise<{ allowed: boolean; reason?: string }> {
  const normalized = (email || '').trim().toLowerCase();
  if (!normalized) {
    return { allowed: false, reason: 'Account does not have a valid email address.' };
  }

  const key = `${mode}:${normalized}`;
  const existing = inflightAccessChecks.get(key);
  if (existing) {
    return existing;
  }

  const promise = runDynamicAccessCheck(normalized, mode).finally(() => {
    inflightAccessChecks.delete(key);
  });
  inflightAccessChecks.set(key, promise);
  return promise;
}

function shouldFallbackToRedirect(err: unknown): boolean {
  const code = String((err as { code?: unknown })?.code || '').toLowerCase();
  const message =
    err instanceof Error ? err.message.toLowerCase() : String(err || '').toLowerCase();
  return (
    code.includes('auth/popup-blocked') ||
    code.includes('auth/operation-not-supported-in-this-environment') ||
    message.includes('auth/popup-blocked') ||
    message.includes('operation-not-supported-in-this-environment')
  );
}

export async function signInWithGoogle(): Promise<GoogleSignInResult> {
  if (!auth || !googleProvider) {
    throw new Error('Firebase Auth is not configured');
  }

  // Native WebViews (Tauri Desktop / Capacitor Mobile) cannot rely on OAuth popups
  if (isTauri() || isCapacitor()) {
    await signInWithRedirect(auth, googleProvider);
    return { user: null, redirected: true };
  }

  try {
    const result = await signInWithPopup(auth, googleProvider);
    const access = await verifyDynamicAccessAfterAuth(result.user.email, 'interactive');
    if (!access.allowed) {
      await signOut(auth);
      throw new Error(access.reason || 'Access restricted to invited accounts');
    }
    return { user: result.user, redirected: false };
  } catch (err) {
    if (shouldFallbackToRedirect(err)) {
      await signInWithRedirect(auth, googleProvider);
      return { user: null, redirected: true };
    }
    throw err;
  }
}

export function consumeGoogleRedirectResult(): Promise<RedirectAuthOutcome> {
  if (typeof window === 'undefined' || !isFirebaseConfigured || !auth) {
    return Promise.resolve({ user: null, error: null });
  }
  // Never block startup waiting for OAuth redirect check when device is offline
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return Promise.resolve({ user: null, error: null });
  }
  if (consumedRedirectPromise) {
    return consumedRedirectPromise;
  }

  const activeAuth = auth;
  consumedRedirectPromise = (async (): Promise<RedirectAuthOutcome> => {
    try {
      const result = await withAuthTimeout(
        getRedirectResult(activeAuth),
        STARTUP_AUTH_TIMEOUT_MS,
        null
      );
      if (!result?.user) {
        return { user: null, error: null };
      }

      // Ensure any ?invite= code is captured cleanly before running dynamic access check
      getPendingInviteCode();

      const normalized = (result.user.email || '').trim().toLowerCase();
      const access = await verifyDynamicAccessAfterAuth(result.user.email, 'interactive');
      if (normalized) {
        verifiedRedirectEmails.set(normalized, access);
      }

      if (!access.allowed) {
        const reason = access.reason || 'Access restricted to invited accounts';
        lastRedirectAuthError = reason;
        await signOut(activeAuth);
        return { user: null, error: reason };
      }

      lastRedirectAuthError = null;
      return { user: result.user, error: null };
    } catch (err) {
      const msg = formatFirebaseAuthError(err);
      lastRedirectAuthError = msg;
      return { user: null, error: msg };
    }
  })();

  return consumedRedirectPromise;
}

export async function signInWithEmail(email: string, password: string): Promise<User> {
  if (!auth) {
    throw new Error('Firebase Auth is not configured');
  }
  const result = await signInWithEmailAndPassword(auth, email.trim(), password);
  const access = await verifyDynamicAccessAfterAuth(result.user.email, 'interactive');
  if (!access.allowed) {
    await signOut(auth);
    throw new Error(access.reason || 'Access restricted to invited accounts');
  }
  return result.user;
}

export async function signUpWithEmail(email: string, password: string): Promise<User> {
  if (!auth) {
    throw new Error('Firebase Auth is not configured');
  }
  const normalized = email.trim().toLowerCase();

  // Pre-verify dynamic access or invite before creating Firebase user to avoid orphan accounts
  if (!isSuperAdminEmail(normalized)) {
    const pendingInvite = getPendingInviteCode();
    const preCheck = await checkEmailAccessWithNode(normalized, pendingInvite);
    if (!preCheck.reachable) {
      throw new Error(
        'Stream Node is offline. Registration requires an active node to check whitelist or invite.'
      );
    }
    if (!preCheck.allowed && (!pendingInvite || !preCheck.inviteValid)) {
      throw new Error(
        preCheck.inviteReason ||
          'Registration is invite-only. Open a ?invite= link or ask the admin to whitelist your email.'
      );
    }
  }

  const result = await createUserWithEmailAndPassword(auth, normalized, password);
  const access = await verifyDynamicAccessAfterAuth(result.user.email, 'interactive');
  if (!access.allowed) {
    await signOut(auth);
    throw new Error(access.reason || 'Access restricted to invited accounts');
  }
  return result.user;
}

export async function resetPasswordForEmail(email: string): Promise<void> {
  if (!auth) {
    throw new Error('Firebase Auth is not configured');
  }
  const cleanEmail = email.trim();
  if (!cleanEmail) {
    throw new Error('Enter your email address first.');
  }
  await sendPasswordResetEmail(auth, cleanEmail);
}

export async function signOutUser(): Promise<void> {
  if (!auth) return;
  await signOut(auth);
}

export function subscribeToAuthChanges(
  onUserChange: (user: User | null, restrictedMessage?: string) => void
): () => void {
  if (!auth) {
    onUserChange(null);
    return () => {};
  }

  let authSeq = 0;
  let unsubscribed = false;

  const unsubscribe = onAuthStateChanged(auth, async (user) => {
    const seq = ++authSeq;
    const isStaleForUser = (uid: string) =>
      unsubscribed || seq !== authSeq || auth?.currentUser?.uid !== uid;

    if (!user) {
      if (!unsubscribed) {
        onUserChange(null);
      }
      return;
    }

    // Wait for any in-flight redirect result check so whitelist/invite redemption runs once
    if (consumedRedirectPromise) {
      await consumedRedirectPromise;
      if (isStaleForUser(user.uid)) return;
    }

    const normalized = (user.email || '').trim().toLowerCase();
    const cachedRedirectAccess = normalized
      ? verifiedRedirectEmails.get(normalized)
      : undefined;

    if (cachedRedirectAccess) {
      verifiedRedirectEmails.delete(normalized);
      if (!cachedRedirectAccess.allowed) {
        try {
          await signOut(auth!);
        } catch {}
        if (unsubscribed || auth?.currentUser) return;
        onUserChange(
          null,
          cachedRedirectAccess.reason || 'Access restricted to invited accounts'
        );
        return;
      }
      if (isStaleForUser(user.uid)) return;
      onUserChange(user);
      return;
    }

    const access = await verifyDynamicAccessAfterAuth(user.email, 'restore');
    if (isStaleForUser(user.uid)) return;
    if (!access.allowed) {
      try {
        await signOut(auth!);
      } catch {}
      if (unsubscribed || auth?.currentUser) return;
      onUserChange(null, access.reason || 'Access restricted to invited accounts');
      return;
    }

    if (isStaleForUser(user.uid)) return;
    onUserChange(user);
  });

  return () => {
    unsubscribed = true;
    authSeq += 1;
    unsubscribe();
  };
}
