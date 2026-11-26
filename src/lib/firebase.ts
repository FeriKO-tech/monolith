// MONOLITH — Firebase App, Auth & Firestore Initialization
'use client';

import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import {
  getAuth,
  Auth,
  GoogleAuthProvider,
  signInWithPopup,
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

// Static env reads required for Next.js / Turbopack client bundle replacement
const firebaseConfig = {
  apiKey: (process.env.NEXT_PUBLIC_FIREBASE_API_KEY || '').trim(),
  authDomain: (process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || '').trim(),
  projectId: (process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || '').trim(),
  storageBucket: (process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || '').trim(),
  messagingSenderId: (process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '').trim(),
  appId: (process.env.NEXT_PUBLIC_FIREBASE_APP_ID || '').trim(),
};

const rawAllowedEmails = (process.env.NEXT_PUBLIC_ALLOWED_EMAILS || '').trim();

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.authDomain &&
    firebaseConfig.projectId &&
    firebaseConfig.appId
);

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
    return 'Password is too weak — use at least 6 characters.';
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
  return message || 'Authentication failed';
}

const inflightAccessChecks = new Map<string, Promise<{ allowed: boolean; reason?: string }>>();

async function runDynamicAccessCheck(
  normalized: string,
  mode: 'interactive' | 'restore'
): Promise<{ allowed: boolean; reason?: string }> {
  // Super-admin fallback always grants access even if Stream Node is offline
  if (isSuperAdminEmail(normalized)) {
    return { allowed: true };
  }

  const pendingInvite = getPendingInviteCode();
  const nodeCheck = await checkEmailAccessWithNode(normalized, pendingInvite);

  if (!nodeCheck.reachable) {
    if (mode === 'restore') {
      // Allow offline PWA session restore when node is restarting or offline
      return { allowed: true };
    }
    return {
      allowed: false,
      reason:
        'Stream Node is currently offline — dynamic access whitelist and invite links cannot be verified.',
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

  const existing = inflightAccessChecks.get(normalized);
  if (existing) {
    return existing;
  }

  const promise = runDynamicAccessCheck(normalized, mode).finally(() => {
    inflightAccessChecks.delete(normalized);
  });
  inflightAccessChecks.set(normalized, promise);
  return promise;
}

export async function signInWithGoogle(): Promise<User> {
  if (!auth || !googleProvider) {
    throw new Error('Firebase Auth is not configured');
  }
  const result = await signInWithPopup(auth, googleProvider);
  const access = await verifyDynamicAccessAfterAuth(result.user.email, 'interactive');
  if (!access.allowed) {
    await signOut(auth);
    throw new Error(access.reason || 'Access restricted to invited accounts');
  }
  return result.user;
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
        'Stream Node is offline — registration requires an active node to check whitelist or invite.'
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

  return onAuthStateChanged(auth, async (user) => {
    if (!user) {
      onUserChange(null);
      return;
    }

    const access = await verifyDynamicAccessAfterAuth(user.email, 'restore');
    if (!access.allowed) {
      try {
        await signOut(auth!);
      } catch {}
      onUserChange(null, access.reason || 'Access restricted to invited accounts');
      return;
    }

    onUserChange(user);
  });
}
