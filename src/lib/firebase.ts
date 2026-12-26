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
  deleteUser,
  reauthenticateWithPopup,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import {
  getFirestore,
  Firestore,
  collection,
  deleteDoc,
  doc,
  getDocs,
  query,
  where,
} from 'firebase/firestore';
import { resolveApiUrl } from './streamNode';
import {
  checkEmailAccessWithNode,
  getPendingInviteCode,
  redeemInviteWithNode,
  setPendingInviteCode,
} from './accessClient';
import { isCapacitor, isTauri } from './platform';
import {
  appCheckSiteKey,
  firebaseConfig,
  getSuperAdminEmails,
  isAppCheckConfigured,
  isEmailAllowed,
  isFirebaseConfigComplete,
  isFirebaseConfigured,
  isSuperAdminEmail,
  markAuthRedirectPending,
  markAuthSessionHint,
  type FirebaseClientConfig,
} from './firebaseConfig';

export {
  getSuperAdminEmails,
  isAppCheckConfigured,
  isEmailAllowed,
  isFirebaseConfigComplete,
  isFirebaseConfigured,
  isSuperAdminEmail,
};
export type { FirebaseClientConfig };

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let db: Firestore | null = null;
let googleProvider: GoogleAuthProvider | null = null;
let appCheckInitialized = false;

if (typeof window !== 'undefined' && isFirebaseConfigured) {
  try {
    app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });

    // Optional Firebase App Check (lazy-loaded only when NEXT_PUBLIC_FIREBASE_APP_CHECK_SITE_KEY is set)
    if (isAppCheckConfigured && app && !appCheckInitialized) {
      appCheckInitialized = true;
      const activeApp = app;
      void import('firebase/app-check')
        .then(({ initializeAppCheck, ReCaptchaV3Provider }) => {
          initializeAppCheck(activeApp, {
            provider: new ReCaptchaV3Provider(appCheckSiteKey),
            isTokenAutoRefreshEnabled: true,
          });
        })
        .catch(() => {
          appCheckInitialized = false;
        });
    }
  } catch (err) {
    console.warn('[FIREBASE INIT] Failed to initialize Firebase SDK:', err);
  }
}

export { app, auth, db, googleProvider };
export type { User };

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
  if (code.includes('requires-recent-login')) {
    return 'For security, please sign in again before deleting your account.';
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
  user: User,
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

  let idToken: string | null = null;
  try {
    idToken = await user.getIdToken();
  } catch {
    idToken = null;
  }

  const pendingInvite = getPendingInviteCode();
  const nodeCheckPromise = checkEmailAccessWithNode(normalized, pendingInvite, { idToken });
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
    const redeemRes = await redeemInviteWithNode(pendingInvite, normalized, idToken);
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
  user: User | null | undefined,
  mode: 'interactive' | 'restore'
): Promise<{ allowed: boolean; reason?: string }> {
  const normalized = (user?.email || '').trim().toLowerCase();
  if (!user || !normalized) {
    return { allowed: false, reason: 'Account does not have a valid email address.' };
  }

  const key = `${mode}:${normalized}`;
  const existing = inflightAccessChecks.get(key);
  if (existing) {
    return existing;
  }

  const promise = runDynamicAccessCheck(user, normalized, mode).finally(() => {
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
    markAuthRedirectPending(true);
    await signInWithRedirect(auth, googleProvider);
    return { user: null, redirected: true };
  }

  try {
    const result = await signInWithPopup(auth, googleProvider);
    const access = await verifyDynamicAccessAfterAuth(result.user, 'interactive');
    if (!access.allowed) {
      await signOut(auth);
      markAuthSessionHint(false);
      throw new Error(access.reason || 'Access restricted to invited accounts');
    }
    markAuthRedirectPending(false);
    markAuthSessionHint(true);
    return { user: result.user, redirected: false };
  } catch (err) {
    if (shouldFallbackToRedirect(err)) {
      markAuthRedirectPending(true);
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
      markAuthRedirectPending(false);
      if (!result?.user) {
        return { user: null, error: null };
      }

      // Ensure any ?invite= code is captured cleanly before running dynamic access check
      getPendingInviteCode();

      const normalized = (result.user.email || '').trim().toLowerCase();
      const access = await verifyDynamicAccessAfterAuth(result.user, 'interactive');
      if (normalized) {
        verifiedRedirectEmails.set(normalized, access);
      }

      if (!access.allowed) {
        const reason = access.reason || 'Access restricted to invited accounts';
        lastRedirectAuthError = reason;
        await signOut(activeAuth);
        markAuthSessionHint(false);
        return { user: null, error: reason };
      }

      lastRedirectAuthError = null;
      markAuthSessionHint(true);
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
  const access = await verifyDynamicAccessAfterAuth(result.user, 'interactive');
  if (!access.allowed) {
    await signOut(auth);
    markAuthSessionHint(false);
    throw new Error(access.reason || 'Access restricted to invited accounts');
  }
  markAuthSessionHint(true);
  return result.user;
}

export async function signUpWithEmail(email: string, password: string): Promise<User> {
  if (!auth) {
    throw new Error('Firebase Auth is not configured');
  }
  const normalized = email.trim().toLowerCase();

  // Pre-verify global openAccess or invite code without leaking per-email whitelist status
  if (!isSuperAdminEmail(normalized)) {
    const pendingInvite = getPendingInviteCode();
    const preCheck = await checkEmailAccessWithNode('', pendingInvite, { anonymousOnly: true });
    if (!preCheck.reachable) {
      throw new Error(
        'Stream Node is offline. Registration requires an active node to check whitelist or invite.'
      );
    }
    if (!preCheck.openAccess && pendingInvite && preCheck.inviteValid === false) {
      throw new Error(
        preCheck.inviteReason ||
          'Registration is invite-only. Open a ?invite= link or ask the admin to whitelist your email.'
      );
    }
  }

  const result = await createUserWithEmailAndPassword(auth, normalized, password);
  const access = await verifyDynamicAccessAfterAuth(result.user, 'interactive');
  if (!access.allowed) {
    try {
      await deleteUser(result.user);
    } catch {
      await signOut(auth).catch(() => {});
    }
    markAuthSessionHint(false);
    throw new Error(access.reason || 'Access restricted to invited accounts');
  }
  markAuthSessionHint(true);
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
  markAuthSessionHint(false);
  markAuthRedirectPending(false);
  if (!auth) return;
  await signOut(auth);
}

const RECENT_LOGIN_MAX_AGE_MS = 4.5 * 60 * 1000;

export interface AccountDeletionResult {
  ok: boolean;
  requiresRecentLogin?: boolean;
  nodeDeleted?: boolean;
  error?: string;
}

export function canReauthenticateWithGooglePopup(): boolean {
  if (!auth?.currentUser || !googleProvider || isTauri() || isCapacitor()) {
    return false;
  }
  return auth.currentUser.providerData.some((p) => p.providerId === 'google.com');
}

export async function reauthenticateCurrentUserWithGoogle(): Promise<void> {
  if (!auth?.currentUser || !googleProvider) {
    throw new Error('Firebase Auth is not configured');
  }
  await reauthenticateWithPopup(auth.currentUser, googleProvider);
}

/**
 * Deletes the currently signed-in user's Firestore documents, Stream Node SQLite rows,
 * and Firebase Auth user. Checks session freshness first so a stale session returns
 * { ok: false, requiresRecentLogin: true } before deleting any user data.
 */
export async function deleteCurrentUserAccountAndData(): Promise<AccountDeletionResult> {
  if (!auth?.currentUser) {
    return { ok: false, error: 'No signed-in account found.' };
  }

  const currentUser = auth.currentUser;
  const uid = currentUser.uid;

  let idToken = '';
  try {
    const tokenResult = await currentUser.getIdTokenResult(true);
    idToken = tokenResult.token;
    const authTimeMs = Date.parse(tokenResult.authTime);
    if (Number.isFinite(authTimeMs) && Date.now() - authTimeMs > RECENT_LOGIN_MAX_AGE_MS) {
      return {
        ok: false,
        requiresRecentLogin: true,
        error: 'For security, please sign in again before deleting your account.',
      };
    }
  } catch (err) {
    const code = String((err as { code?: unknown })?.code || '').toLowerCase();
    if (code.includes('requires-recent-login')) {
      return {
        ok: false,
        requiresRecentLogin: true,
        error: formatFirebaseAuthError(err),
      };
    }
    return { ok: false, error: formatFirebaseAuthError(err) };
  }

  // Stop background listeners so cloud sync does not recreate deleted user docs
  try {
    const bridge = await import('./store/cloudBridge');
    bridge.stopCloudSyncLazy();
    bridge.stopCollabPlaylistsSubscriptionLazy();
    bridge.stopJamRoomListenersLazy();
  } catch {}

  // 1. Delete user-owned Firestore documents permitted by firestore.rules
  if (db) {
    try {
      const devicesSnap = await getDocs(collection(db, 'users', uid, 'devices'));
      await Promise.all(devicesSnap.docs.map((d) => deleteDoc(d.ref).catch(() => {})));
    } catch {}

    await Promise.allSettled([
      deleteDoc(doc(db, 'users', uid)),
      deleteDoc(doc(db, 'publicProfiles', uid)),
    ]);

    try {
      const { getFriendCodeForUid } = await import('./socialProfiles');
      const code = getFriendCodeForUid(uid);
      if (code) {
        await deleteDoc(doc(db, 'friendCodes', code));
      }
    } catch {}

    try {
      const [sentSnap, receivedSnap] = await Promise.all([
        getDocs(query(collection(db, 'friendRequests'), where('fromUid', '==', uid))),
        getDocs(query(collection(db, 'friendRequests'), where('toUid', '==', uid))),
      ]);
      const allReqs = [...sentSnap.docs, ...receivedSnap.docs];
      await Promise.all(allReqs.map((d) => deleteDoc(d.ref).catch(() => {})));
    } catch {}
  }

  // 2. Delete user rows from Stream Node SQLite (usage_daily, usage_users, allowed_emails)
  let nodeDeleted = false;
  if (idToken) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(resolveApiUrl('/api/account/delete'), {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${idToken}`,
          },
          signal: controller.signal,
        });
        nodeDeleted = res.ok;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      nodeDeleted = false;
    }
  }

  // 3. Delete Firebase Authentication account
  try {
    await deleteUser(currentUser);
    markAuthSessionHint(false);
    markAuthRedirectPending(false);
    return { ok: true, nodeDeleted };
  } catch (err) {
    const code = String((err as { code?: unknown })?.code || '').toLowerCase();
    if (code.includes('requires-recent-login')) {
      return {
        ok: false,
        requiresRecentLogin: true,
        nodeDeleted,
        error: formatFirebaseAuthError(err),
      };
    }
    return {
      ok: false,
      nodeDeleted,
      error: formatFirebaseAuthError(err),
    };
  }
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

    const access = await verifyDynamicAccessAfterAuth(user, 'restore');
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
