# Changelog

All notable changes to ECHOLITH are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and release tags follow Semantic Versioning.

## [Unreleased]

### Added
- Unified `MusicSource` provider interface (`youtube`, `soundcloud`, `spotify`, `audius`) and reusable 3-state `CircuitBreaker` (`src/lib/music/`) wired into `/api/music/search` with `providerBreakers` telemetry in `/api/health` and `/api/admin/status`.
- Scoped ESLint layer boundary rules (`no-restricted-imports`) in `eslint.config.mjs` preventing `src/lib/**` from importing UI/App Router modules and `src/components/**` from importing API routes or server-only Node packages.
- Single-source `Content-Security-Policy-Report-Only` policy in `src/lib/security/csp.ts`, applied in `firebase.json` (both hosting targets) and `next.config.ts` (server mode), with sync verification tests.
- Open-source and release documentation: `LICENSE` (MIT), `SECURITY.md`, `CHANGELOG.md`, Zero-Config local startup guide, and unit tests for zero-config Firebase startup, `CircuitBreaker`, `MusicSource`, SoundCloud helpers, and YouTube Music node parsers.

### Changed
- Decomposed `PlaylistsView.tsx` (3516 -> 308 lines) and `DiscoverSearch.tsx` (2724 -> 261 lines) into modular components, custom hooks, and pure helpers under `src/components/playlists/` and `src/components/discover/`.
- Decomposed `src/lib/soundcloud.ts` (2465 -> 61 lines) into `src/lib/soundcloud/*` and `src/lib/yt-music-helpers.ts` (2612 -> 49 lines) into `src/lib/youtube/music/*` while preserving 100% backward-compatible facade exports.
- Restored Shuffle and Repeat controls directly on the desktop `DockPlayer` transport bar.
- Grouped `.env.example` into clear optional local-dev, Firebase, VPS Node, and optional integration sections.

### Fixed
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
