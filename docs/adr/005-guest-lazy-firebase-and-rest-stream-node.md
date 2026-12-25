# ADR 005: Guest Lazy Firebase Loading and Lightweight Firestore REST Stream Node Discovery

- Status: Accepted
- Scope: `src/lib/firebaseConfig.ts`, `src/lib/firebase.ts`, `src/lib/streamNode.ts`, `src/lib/store/bindings.ts`, `src/components/auth/AuthModal.tsx`, `scripts/check-bundle-budget.mjs`

## Context

ECHOLITH operates as a Local-First music client where guests can search, stream, manage local likes and playlists, use the Web Audio DSP chain, and save offline tracks without creating an account.

In earlier releases, eager top-level imports of `firebase/app`, `firebase/auth`, and `firebase/firestore` in `src/lib/streamNode.ts` and store startup pulled roughly 662 KB raw (~165 KB gzip) of Firebase Web SDK code into the initial entry chunk for every guest page load, purely to:

1. Read a single public document (`system/streamNode`) containing the active Stream Node URL.
2. Subscribe to `onAuthStateChanged` even on first-time guest visits that had never signed in.

This inflated First Contentful Paint, Time to Interactive, and initial JavaScript parse cost on low-end mobile devices, and also caused crashes or noisy console errors when developers ran the app locally without Firebase keys.

## Decision

### 1. Split Pure Config from Firebase Web SDK Imports
- `src/lib/firebaseConfig.ts` contains zero `firebase/*` imports. It exports validated environment flags (`isFirebaseConfigured`, `isAppCheckConfigured`, `firebaseConfig`), admin email helpers, and lightweight session hints (`AUTH_HINT_STORAGE_KEY`, `AUTH_REDIRECT_PENDING_KEY`).
- `src/lib/firebase.ts` holds all `firebase/app`, `firebase/auth`, and `firebase/firestore` imports and is loaded strictly through dynamic `import()` behind a cached module loader.

### 2. Lazy Auth Boot Gated by Explicit Signals
- `src/lib/store/bindings.ts` skips importing `src/lib/firebase.ts` completely on clean guest visits.
- Firebase Auth loads only when one of the following signals is present:
  - Immediate (`hasUrgentFirebaseBootSignal`): pending OAuth redirect (`monolith_auth_redirect_pending`), or a deep link requiring auth (Jam room or collaborative playlist invite).
  - Deferred (`hasFirebaseAuthBootSignal`, 900 ms + `requestIdleCallback`): returning signed-in user indicated by `monolith_auth_hint_v1` in `localStorage`.
  - User-initiated: clicking Sign In or opening an account/social modal triggers `registerFirebaseAuthTrigger`.
- Returning-session Firestore sync (`startCloudSyncLazy` and collab subscriptions) is further deferred by 1000 ms so local cached state paints first.

### 3. Public `system/streamNode` Discovery via Firestore REST API
- `src/lib/streamNode.ts` (`fetchStreamNodeDocViaRest` + `parseStreamNodeFirestoreRestDoc`) queries:
  `GET https://firestore.googleapis.com/v1/projects/{projectId}/databases/(default)/documents/system/streamNode`
  with standard `fetch`, an `AbortController` timeout, and a cached `localStorage` last-working node URL (`monolith_last_node_url`) for instant optimistic routing.
- Guests therefore download **0 KB** of `firebase/auth` and `firebase/firestore` while still discovering live Stream Node URL updates automatically.

## Consequences

- **Positive**:
  - Guest cold loads execute 0 KB of Firebase Web SDK code (enforced automatically by `scripts/check-bundle-budget.mjs` and verified in headless Chromium).
  - Zero-config local runs without `NEXT_PUBLIC_FIREBASE_*` keys succeed cleanly with zero SDK initialization errors.
  - Stream Node URL discovery stays under 1 KB of client code and survives offline starts via `monolith_last_node_url`.
- **Negative**:
  - `system/streamNode` must remain publicly readable in `firestore.rules` (read-only; writes stay restricted to super-admins).
  - If Firebase App Check enforcement is enabled globally on Firestore in the future, unauthenticated REST reads to `system/streamNode` will either need to remain exempt from App Check enforcement or migrate to a static edge endpoint / DNS record.
  - First-time sign-in incurs a one-time dynamic chunk download (~165 KB gzip) when the user opens `AuthModal`.
- **Verification**:
  - `scripts/check-bundle-budget.mjs` fails CI if `firebase/auth` or `firebase/firestore` leaks into initial HTML chunks.
  - `tests/lib/streamNodeRest.test.ts` and `tests/lib/firebaseConfig.test.ts` cover REST document parsing and zero-config gating.
