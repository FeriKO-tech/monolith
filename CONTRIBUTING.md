# Contributing to ECHOLITH

## Prerequisites

- **Node.js 22.13+** (pinned to `22` in `.nvmrc`, required for built-in `node:sqlite`).
- **npm** matching Node 22 (`npm ci` installs all pinned dependencies, including `firebase-tools`).
- **Java 21 or 25** (only required when running `npm run test:rules` against the local Firestore Emulator; GitHub Actions uses Temurin Java 25).
- **yt-dlp** (optional; only needed if you want to resolve live YouTube streams locally).

## Zero-Config Local Setup

The app boots locally with zero secrets, zero Firebase keys, and zero VPS configuration:

```bash
npm ci
npm run dev
```

Open `http://localhost:3000`. Without `NEXT_PUBLIC_FIREBASE_*` environment variables, ECHOLITH runs in Local-First mode (local playback, library, likes, playlists, DSP chain, and Offline Vault work cleanly). To test Firebase Auth, Cloud Sync, Jam rooms, or Stream Node integrations locally, copy `.env.example` to `.env.local` and populate the required variables.

## Required Verification Before Opening a PR

All checks below match `.github/workflows/reusable-ci-gate.yml` and must pass before merge:

```bash
npm run lint           # ESLint (0 errors, 0 warnings, layer boundaries, 800-line cap on new files)
npm run typecheck      # TypeScript strict check (tsc --noEmit)
npm run test:coverage  # Vitest unit/integration suite with enforced coverage thresholds
npm run test:rules     # Firestore security rules suite (requires Java 21+ on PATH)
npm run build          # Next.js standalone server build with API routes
npm run build:static   # Static export to out/ (automatically restores src/app/api)
npm run check:bundle   # Initial JS bundle budget and zero lazy/server dependency leak check
npm run test:e2e       # Deterministic Chromium + WebKit Playwright E2E suite against out/
```

If Playwright browsers are not installed yet on your machine:

```bash
npx playwright install --with-deps chromium webkit
```

## Architecture and Code Conventions

- **Layer boundaries** (`eslint.config.mjs`):
  - `src/lib/**` must not import from `src/components/**` or `src/app/**`.
  - `src/components/**` must not import server-only packages (`better-sqlite3`, `undici`, `youtubei.js`, `node:fs`, `node:child_process`) or `src/app/api/**`.
  - New files under `src/**/*.{ts,tsx}` are capped at 800 lines by ESLint `max-lines` (existing legacy files are listed explicitly in `LEGACY_MAX_LINES_EXEMPTIONS`). Split new features into focused modules and hooks rather than growing monolithic files.
- **Type safety**: Avoid `any` (`@typescript-eslint/no-explicit-any` is an error) and do not add inline lint-suppression comments to bypass rules.
- **Localization**: All user-facing strings must be added to `src/lib/i18n/types.ts`, `en.ts`, `ru.ts`, and `uk.ts`. Remember that `ru.ts` and `uk.ts` are lazy-loaded at runtime via `src/lib/i18n/core.ts` so they never inflate the initial English bundle.
- **Static export compatibility**: Never add Next.js 16 `cacheComponents`-incompatible route exports (`export const runtime`, `export const dynamic`) to `src/app/api/**`, and never import from `src/app/api/**` outside route handlers (`scripts/build-static.mjs` temporarily moves `src/app/api` during static builds).
- **1 GB VPS budget**: Keep server changes inside the 550 MB container memory limit (`docs/adr/002-1gb-vps-resource-budget.md`). Do not introduce unbounded in-memory caches or hot-path `ffmpeg` re-encoding.
- **Security**: Never commit `.env*`, cookies, keystores, or credentials. Do not relax `firestore.rules` or weaken CSP headers (`src/lib/security/csp.ts`).
