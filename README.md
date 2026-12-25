# ECHOLITH

[![CI](https://github.com/FeriKO-tech/monolith/actions/workflows/ci.yml/badge.svg)](https://github.com/FeriKO-tech/monolith/actions/workflows/ci.yml)

Cross-platform music client and audio streaming proxy for Web/PWA, Windows desktop (Electron), and Android/iOS (Capacitor). Pairs a static Next.js 16 / React 19 client on Firebase Hosting with a single-node streaming, metadata, and voice-search backend engineered to run inside a 1 GB RAM VPS.

- Production web app: https://echolith.web.app
- Desktop and mobile releases: https://github.com/FeriKO-tech/echolith-releases
- Production incident procedures: [docs/RUNBOOK.md](docs/RUNBOOK.md)
- Stream Node HTTP API reference: [docs/API.md](docs/API.md)
- Contributing guide: [CONTRIBUTING.md](CONTRIBUTING.md)
- Release history: [CHANGELOG.md](CHANGELOG.md)
- Security policy: [SECURITY.md](SECURITY.md)
- License: [LICENSE](LICENSE) (MIT)

<!--
Screenshots: add desktop and mobile PNG captures and embed them here once captured.
-->

## Architecture

```mermaid
flowchart LR
  Clients["Clients (Web/PWA, Electron, Capacitor)"]
  Firebase["Firebase Hosting (Static Next.js) + Firestore"]
  Caddy["Caddy Reverse Proxy (TLS, lb_try_duration)"]
  Framing["Loopback Framing Proxy (scripts/server-entry.mjs)"]
  Node["Oracle VPS Node (Next.js Standalone :3000)"]
  Sqlite["SQLite WAL (/app/data/echolith.db)"]
  Ytdlp["Persistent yt-dlp Daemon + bgutil POT (:4416)"]
  Hls["Native HLS & Range Proxies (YouTube, SoundCloud)"]
  Stt["Server STT Fallback (Cloudflare AI, Groq, Python)"]

  Clients --> Firebase
  Clients --> Caddy
  Caddy --> Framing
  Framing --> Node
  Node --> Sqlite
  Node --> Ytdlp
  Node --> Hls
  Node --> Stt
```

### Repository Layout

| Path | Responsibility |
| --- | --- |
| `src/lib/store/` | Modular Zustand 5 store split into 7 slices (`playback`, `queue`, `library`, `playlists`, `dsp`, `social`, `ui`), re-exported via `src/lib/store.ts`. |
| `src/lib/audio/` | Dual-deck audio engine modules (`dspChain.ts`, `crossfade.ts`, `stallRecovery.ts`, `deckManager.ts`, `types.ts`) orchestrated by `src/lib/audioEngine.ts`. |
| `src/lib/youtube/` | YouTube stream resolver modules (`formatSelector.ts`, `state.ts`, `daemonStrategy.ts`, `innertubeStrategy.ts`, `webSearch.ts`, `types.ts`) behind `src/lib/yt-stream-resolver.ts`, plus Innertube music helpers in `src/lib/youtube/music/` behind `src/lib/yt-music-helpers.ts`. |
| `src/lib/soundcloud/` | Modular SoundCloud API v2 client (`types.ts`, `state.ts`, `clientId.ts`, `apiClient.ts`, `streamResolver.ts`, `normalizers.ts`, `catalog.ts`, `profiles.ts`) behind `src/lib/soundcloud.ts`. |
| `src/lib/music/` | Unified `MusicSource` provider interface (`musicSource.ts`) and 3-state `CircuitBreaker` (`circuitBreaker.ts`) protecting search/catalog upstream calls and exposing `providerBreakers` telemetry in `/api/health` and `/api/admin/status`. |
| `src/lib/security/` | Single-source `Content-Security-Policy-Report-Only` policy builder (`csp.ts`) shared across `firebase.json` and `next.config.ts`. |
| `src/lib/streaming/` | Provider-specific audio streaming modules (`youtubeStream.ts`, `soundcloudStream.ts`, `catalogStream.ts`, `youtubeDiskCache.ts`, `proxyResponse.ts`, `rangeUtils.ts`) wired into `src/app/api/music/stream/route.ts`. |
| `src/components/playlists/`, `src/components/discover/` | Modular UI views, custom hooks, and pure helpers behind `PlaylistsView.tsx` and `DiscoverSearch.tsx`. |
| `src/lib/db/` | Built-in `node:sqlite` WAL persistence (`sqlite.ts`, `migrations.ts`, `legacyImport.ts`) backing access invites, usage telemetry, support config, and `VACUUM INTO` Telegram snapshots. |
| `src/lib/observability/` | Structured NDJSON server logger with secret/email redaction (`serverLogger.ts`), bounded 200-sample ring-buffer metrics (`metrics.ts`, `GET /api/metrics`), and `SIGTERM`/`SIGINT` graceful shutdown (`shutdown.ts`, `src/instrumentation.ts`). |
| `src/lib/validation/` | Zero-dependency schema validators (`apiSchemas.ts`) guarding POST bodies and streaming query parameters with HTTP 400 + `X-Request-Id`. |
| `src/app/api/music/hls/` | Zero-ffmpeg RFC 8216 v7 CMAF/HLS VOD route (`[asset]/route.ts`) for YouTube `itag 140` playback on iOS. |
| `src/app/api/music/sc-hls/` | Zero-disk SoundCloud HLS manifest rewriter and HMAC-signed segment proxy (`route.ts`). |
| `scripts/mobile/` | Idempotent Android and iOS Capacitor patch modules (`androidJava.mjs`, `androidManifest.mjs`, `iosProject.mjs`, `fsUtils.mjs`) invoked by `scripts/configure-mobile.mjs`. |
| `electron/` | Windows desktop wrapper (`main.js`, `preload.js`, `discordRpc.js`): frameless window, tray, mini-player, global shortcuts, Discord RPC, and GitHub Releases updater. |
| `discord-bot/` | Standalone Discord community bot with resumable Gateway v10 reconnect backoff (`discord-bot/src/gatewayPolicy.js`) and AutoMod sync. |
| `tests/` | Offline Vitest 4 unit/integration suite (`audio/`, `youtube/`, `soundcloud/`, `music/`, `security/`, `db/`, `observability/`, `validation/`, `streaming/`, `store/`, `playlists/`, `discover/`, `mobile/`, `voice/`, `rules/`) and deterministic Chromium + WebKit Playwright E2E suites (`tests/e2e/`). |

## Engineering Constraints & Decisions

| Constraint / Problem | Decision | Verified Implementation |
| --- | --- | --- |
| Oracle E2.1.Micro (1 GB RAM, 1/8 OCPU) | Hard container caps, single-concurrency `yt-dlp` daemon, no `ffmpeg` on hot paths, zero-disk SoundCloud HLS, built-in `node:sqlite` WAL | `docker-compose.yml` (`monolith` 550 MB / Node heap 384 MB, `bgutil-provider` 220 MB); `MAX_CONCURRENT_YTDLP = 1` in `src/lib/ytdlp.ts`; `src/lib/db/sqlite.ts` (`cache_size = -4000`); `src/lib/wavToFlac.ts`; `src/app/api/music/sc-hls/route.ts` |
| iOS AVFoundation 2x duration and repeated 512 KB probes | Direct `HTMLAudioElement`, `itag 140` priority, in-place `moov`/`mehd` normalization, `:ios-mp4` key blocking `itag 139`, RAM head LRU, native HLS v7 | `src/lib/mp4IosFix.ts`, `src/lib/ytCacheKey.ts`, `src/lib/ytHeadChunkCache.ts` (6 x 512 KB = 3 MB RAM cap), `scripts/server-entry.mjs`, `src/app/api/music/hls/[asset]/route.ts` |
| Zero-cost voice search at scale | Client-first 4-tier STT cascade keeping ML weights out of the initial bundle and off the VPS | `src/lib/voiceSearchHeuristic.ts`, `src/lib/nativeSpeech.ts`, lazy dynamic `src/lib/browserWhisper.ts` (WebGPU -> WASM q8), `src/app/api/music/transcribe/route.ts` (Cloudflare Workers AI -> Groq -> `scripts/transcribe_audio.py`) |
| Android background audio without ghost notifications | Lazy Foreground Service start, `START_NOT_STICKY`, task-removal teardown, pause detach, bounded WakeLock, 90s idle shutdown | `scripts/mobile/androidJava.mjs` (`WAKELOCK_SAFETY_TIMEOUT_MS = 15m`, `IDLE_PAUSE_SHUTDOWN_MS = 90s`), `scripts/mobile/androidManifest.mjs` (`stopWithTask="true"`), `src/lib/mediaSessionUtils.ts`, `src/hooks/useMediaSession.ts` |

Architecture decision records and operations docs:

- [ADR 001: iOS AVFoundation Streaming and Duration Normalization](docs/adr/001-ios-avfoundation-streaming.md)
- [ADR 002: Operating Within a 1 GB RAM / 1/8 OCPU VPS Budget](docs/adr/002-1gb-vps-resource-budget.md)
- [ADR 003: Zero-Cost Tiered Speech-to-Text Architecture](docs/adr/003-zero-cost-tiered-stt.md)
- [ADR 004: Android Foreground Service and MediaSession Lifecycle](docs/adr/004-android-foreground-service-lifecycle.md)
- [ADR 005: Guest Lazy Firebase Loading and Lightweight Firestore REST Stream Node Discovery](docs/adr/005-guest-lazy-firebase-and-rest-stream-node.md)
- [Stream Node HTTP API Reference](docs/API.md)
- [Operations Runbook: Incident Response, Rollback, and SQLite Recovery](docs/RUNBOOK.md)

## Zero-Config Local Run

ECHOLITH starts locally with zero environment variables, zero Firebase keys, and zero VPS secrets:

```bash
npm ci
npm run dev
```

Open `http://localhost:3000`. Without `NEXT_PUBLIC_FIREBASE_*` keys, the app runs cleanly in Local-First mode (local playback, likes, playlists, DSP chain, and Offline Vault work without errors), while Auth, Cloud Sync, Jam, and Collaborative Playlists stay disabled until Firebase credentials are provided in `.env.local` (see `.env.example`).

## Local Development & Verification

Prerequisites: Node.js 22.13+ (required for built-in `node:sqlite`) and npm. Local YouTube stream resolution also requires `yt-dlp` (optional when running UI, unit tests, or mocked E2E tests).

```bash
npm ci
cp .env.example .env.local   # Optional: only needed for Firebase cloud sync or VPS/STT integrations
npm run dev
```

Verification and benchmark commands (matching `.github/workflows/ci.yml`):

```bash
npm run lint          # ESLint (zero errors/warnings + enforced src/lib and src/components layer boundaries)
npm run typecheck     # TypeScript strict typecheck (tsc --noEmit)
npm test              # Vitest unit and integration suite
npm run test:coverage # Vitest coverage run with enforced thresholds
npm run test:rules    # Firestore security rules suite against the local Firebase Emulator (requires Java)
npm run build         # Full Next.js server build (with API routes and /api/metrics)
npm run build:static  # Static export to out/ for Firebase Hosting and Capacitor
npm run check:bundle  # Enforce initial JS bundle budget and verify zero lazy/server dep leaks
npm run test:e2e      # Run deterministic Chromium + WebKit Playwright E2E suite against mocked out/
node scripts/bench-stream.mjs --base-url https://monolith-node.duckdns.org --video-id fJ9rUzIMcZQ
```

## Known Trade-offs & Limitations

- **Unofficial upstream dependencies**: Audio resolution relies on YouTube Innertube, `yt-dlp` (with `bgutil-ytdlp-pot-provider` PO tokens and rotated `cookies.txt` slots in `src/lib/cookiePool.ts`), and SoundCloud API v2. Upstream anti-bot changes can require cookie rotation (see [docs/RUNBOOK.md](docs/RUNBOOK.md)) or `yt-dlp` upgrades.
- **Single-node SQLite persistence**: Access invites, usage telemetry, and support config persist in SQLite WAL (`/app/data/echolith.db`) with atomic `VACUUM INTO` Telegram snapshots, avoiding an external database daemon inside a 1 GB RAM budget. Horizontal multi-node scaling would require moving these tables to a shared PostgreSQL instance.
- **Vertical compute ceiling**: A 1/8 OCPU node enforcing `MAX_CONCURRENT_YTDLP = 1` handles cache-assisted playback comfortably, but concurrent bursts of uncached YouTube cold resolves queue up to `MAX_QUEUED_YTDLP = 4` requests before returning HTTP 503. Higher concurrency requires separating stream resolution into a scaled worker pool behind a shared cache.
