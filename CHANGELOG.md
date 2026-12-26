# Changelog

All notable changes to ECHOLITH are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and release tags follow Semantic Versioning.

## [Unreleased]

### Added
- Automated production Firebase deployment workflow (`.github/workflows/deploy-firebase.yml`) gated behind `reusable-ci-gate.yml` in `.github/workflows/ci.yml` with fail-fast Firebase secret validation, isolated non-cancelling `deploy-firebase-prod` concurrency, temporary `GOOGLE_APPLICATION_CREDENTIALS` cleanup, and ordered `firestore:rules -> hosting` rollout.
- Fork-safe Firebase PR Preview Channels workflow (`.github/workflows/firebase-preview.yml`) deploying 7-day preview builds (`pr-<number>`) on site `echolith` with automatic sticky PR comments.

## [3.9.0] - 2026-12-26

### Added
- Static SSR Hero shell (`src/components/shell/StaticShell.tsx`) matching `HeroSection` geometry and typography for immediate Mobile LCP (`0.9s`) and `0` CLS in production Lighthouse runs.
- SoundCloud (`-t500x500` -> `-t200x200`) and Audius (official and decentralized content nodes `480x480`/`1000x1000` -> `150x150`) cover sizing for small slots (`<= 200px`) with automatic full-resolution fallback in `src/lib/coverUrl.ts`, `src/lib/coverArt.ts`, and `src/components/ui/CoverArt.tsx`.
- `Cross-Origin-Opener-Policy: same-origin-allow-popups` header synchronized across `src/lib/security/csp.ts`, `firebase.json` (both hosting targets), and `next.config.ts`, verified by unit tests.
- Built-in SQLite `PRAGMA integrity_check` verification in `scripts/decrypt-backup.mjs` with an end-to-end CLI encryption/decryption roundtrip test in `tests/db/telegramBackup.test.ts`.
- Persistent SQLite WAL CSP violation telemetry (`src/lib/security/cspReports.ts`), authenticated `/api/account/delete` endpoint with RS256 Firebase ID token verification, AES-256-GCM encrypted Telegram SQLite backups, and `/privacy` policy page.
- v2 Firestore subcollections for Jam (`jamRooms/{roomId}/queueItems/{itemId}`) and Collaborative Playlists (`collabPlaylists/{collabId}/trackItems/{itemId}`) with dual-read legacy compatibility, strict per-item ownership rules in `firestore.rules`, UI/store parity allowing members to remove tracks they personally added, and real Firestore Emulator tests (`npm run test:rules`).
- Dedicated unit test suites covering `lyricsUtils`, `searchEntityRanking`, `playlistSync`, `spotifyCatalog`, `cloudSync`, `storage`, `themeEngine`, `ytHeadChunkCache`, `proxyResponse`, `youtubeDiskCache`, `catalogStream`, `shutdown`, `uiSlice`, `librarySlice`, `socialSlice`, `streamNode`, `trackTableHelpers`, and `discordPresenceHelpers`, raising global Vitest thresholds (`23%` lines / `22%` statements / `21%` functions / `19%` branches) and enforcing 22 per-file coverage gates.
- Unified `MusicSource` provider interface (`youtube`, `soundcloud`, `spotify`, `audius`) and reusable 3-state `CircuitBreaker` (`src/lib/music/`) wired into `/api/music/search` with `providerBreakers` telemetry in `/api/health` and `/api/admin/status`.
- Scoped ESLint layer boundary rules (`no-restricted-imports`, `max-lines: 800`) in `eslint.config.mjs` preventing `src/lib/**` from importing UI/App Router modules and `src/components/**` from importing API routes or server-only Node packages.
- Open-source and release documentation: `LICENSE` (MIT), `SECURITY.md`, `CHANGELOG.md`, Zero-Config local startup guide, and unit tests for zero-config Firebase startup, `CircuitBreaker`, `MusicSource`, SoundCloud helpers, and YouTube Music node parsers.

### Changed
- Removed `framer-motion` from all eager first-paint components (`Sidebar`, `Header`, `RightPanel`, `DockPlayer`, `TrackTable`, `UpdateBanner`), replacing them with `prefers-reduced-motion`-aware CSS animations and enforcing `MotionConfig`/`LayoutGroup` exclusion in `scripts/check-bundle-budget.mjs`.
- Decomposed `src/app/page.tsx` (2275 -> 879 lines), `src/components/layout/Header.tsx` (1354 -> 589 lines), and `src/components/discover/TrackTable.tsx` (1935 -> 707 lines) into modular components with lazy-loaded `MobileMenuSheet`, `TrackContextMenu`, and desktop-only `DesktopPresenceBridges`.
- Updated `img-src` in `Content-Security-Policy-Report-Only` to allow decentralized HTTPS cover art nodes (`img-src 'self' data: blob: https:`) while keeping script, frame, object, and connect directives strict.
- Pinned all GitHub Actions by commit SHA, grouped Dependabot updates with global `semver-major` ignores in `.github/dependabot.yml`, and switched CI to blocking `ci-gate -> deploy-node`.
- Decomposed `PlaylistsView.tsx` (3516 -> 308 lines) and `DiscoverSearch.tsx` (2724 -> 261 lines) into modular components, custom hooks, and pure helpers under `src/components/playlists/` and `src/components/discover/`.
- Decomposed `src/lib/soundcloud.ts` (2465 -> 61 lines) into `src/lib/soundcloud/*` and `src/lib/yt-music-helpers.ts` (2612 -> 49 lines) into `src/lib/youtube/music/*` while preserving 100% backward-compatible facade exports.
- Restored Shuffle and Repeat controls directly on the desktop `DockPlayer` transport bar.
- Grouped `.env.example` into clear optional local-dev, Firebase, VPS Node, and optional integration sections.

### Fixed
- Fixed Unicode word-boundary matching in `src/lib/searchEntityRanking.ts` so Cyrillic non-music junk playlists are filtered reliably alongside English terms.
- Hardened WebKit/Safari Offline Vault playback by synchronously priming `AudioContext` and audio decks on user gesture before async playback transitions.
- Pinned `undici@7` and routed `ytProxy.ts` and `soundcloudHlsCache.ts` through `undici.fetch` for Node 22 `Agent`/`ProxyAgent` dispatcher compatibility.
- Updated the CI `firestore-rules` job to Java 25 for compatibility with current `firebase-tools` emulator builds.

## [3.6.0] - 2026-12-23

### Added
- Playwright E2E coverage for real WAV playback with HTTP `206` Range requests, Offline Vault IndexedDB save/reload/playback, two-user Jam invite deep-link flow, WebKit project execution, and desktop/mobile control screenshots.
- Unit test suites covering `mp4IosFix`, `rateLimit`, `adminAuth`, `tasteEngine`, `audioEngine`, and core Zustand slices with enforced Vitest coverage thresholds.
- Strict `firestore.rules` disabling `publicProfiles` enumeration via `friendCodes/{code}` lookup, restricting Jam vote-skip playback mutations to the room host, and adding Firestore Emulator rules tests (`npm run test:rules`).
- Layout E2E assertions verifying mobile (`360px`/`390px`) overflow/clipping across `en`, `ru`, and `uk` locales and desktop (`1280px`/`1366px`) above-the-fold shelf geometry.

### Changed
- Eliminated all `@typescript-eslint/no-explicit-any` errors and React Hooks/runtime ESLint issues and enabled `npm run lint` as a required gate in CI and deploy workflows.
- Simplified mobile and desktop navigation hierarchy and removed micro-font labels (`< 12px`) from primary controls.

### Fixed
- Fixed Safari/WebKit IndexedDB `blob:` audio playback bug in Offline Vault.
- Enforced dedicated `SC_HLS_TOKEN_SECRET` in production without falling back to `MONOLITH_ADMIN_TOKEN`, and removed the legacy `yt-search` dependency in favor of `youtubei.js`.

## [3.5.0] - 2026-12-22

### Added
- CI JavaScript initial bundle budget gate (`scripts/check-bundle-budget.mjs`), mocked Playwright E2E smoke suite (`tests/e2e/smoke.spec.ts`), reproducible streaming benchmark script (`scripts/bench-stream.mjs`), and `docs/RUNBOOK.md`.
- Structured NDJSON server logger with secret/email redaction (`src/lib/observability/serverLogger.ts`), bounded ring-buffer metrics (`/api/metrics`), zero-dependency POST/query schema validators (`src/lib/validation/apiSchemas.ts`), and `SIGTERM`/`SIGINT` graceful shutdown.
- Built-in `node:sqlite` WAL persistence (`src/lib/db/`) migrating `accessStore`, `usageStore`, and `supportStore` from flat JSON files with transactional one-time legacy import and `VACUUM INTO` Telegram snapshots.
- Permanent Vitest unit test suite, `.gitattributes` LF normalization, GitHub Actions CI gate (`.github/workflows/ci.yml`), updated `README.md`, and 4 ADRs under `docs/adr/`.

### Changed
- Decomposed monolithic `audioEngine.ts`, `yt-stream-resolver.ts`, Zustand `store.ts` (7 domain slices), `src/app/api/music/stream/route.ts` (`src/lib/streaming/`), and `scripts/configure-mobile.mjs` (`scripts/mobile/`).

## [3.4.6] - 2026-12-21

### Added
- Native SoundCloud Apple HLS proxy (`src/app/api/music/sc-hls/route.ts`), shared iOS audio cache, auto-offline LRU management, Theater Mode touch swipes, and Lock Screen media polish.

### Fixed
- Converted Android `AudioKeepAliveService` to lazy startup with `START_NOT_STICKY`, task-removal teardown (`stopWithTask="true"`), bounded WakeLock timeout, and 90-second idle pause dismissal.

## [3.4.5] - 2026-12-21

### Added
- Multi-platform zero-cost speech-to-text cascade: Capacitor native speech recognition, lazy on-device Browser Whisper (`@huggingface/transformers` WebGPU/WASM q8), and Cloudflare Workers AI / Groq server fallback.
- Zero-ffmpeg native Apple HLS v7 VOD route (`src/app/api/music/hls/[asset]/route.ts`) for iOS YouTube `itag 140` playback.
- Resumable Discord Gateway v10 reconnect backoff (`discord-bot/src/gatewayPolicy.js`) and Electron microphone permission handling.

## [3.4.4] - 2026-12-20

### Added
- 512 KB RAM head-chunk LRU cache (`src/lib/ytHeadChunkCache.ts`) for iOS Safari Range probes, bilingual auto-detect STT with in-memory JS WAV-to-FLAC encoding, and mobile `RECORD_AUDIO` permissions.
- Playlist delta auto-sync, YouTube + SoundCloud dual-graph recommendations and home shelves, Taste Migration wizard, Voice/Shazamio search, and Sonic Radar 2.0.

## [3.4.3] - 2026-12-14

### Added
- Smart iOS PWA onboarding, iOS splash screens, unified `/install` page, visual step-by-step iOS `.ipa` install guide (SideStore, Sideloadly, TrollStore), and auto-updated `altstore-source.json`.

## [3.1.0] - 2026-12-09

### Changed
- Migrated the Windows desktop wrapper from Tauri to Electron (`electron/`) for native frameless windowing, system tray, mini-player, Discord RPC, and GitHub Releases auto-updates.

## [3.0.0] - 2026-12-09

### Changed
- Rebranded the application to ECHOLITH and switched the canonical web origin to `https://echolith.web.app`.
