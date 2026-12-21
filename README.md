# ECHOLITH

Cross-platform music client and audio streaming proxy for Web/PWA, Windows desktop (Electron), and Android/iOS (Capacitor). Pairs a static Next.js 16 / React 19 client on Firebase Hosting with a single-node streaming, metadata, and voice-search backend engineered to run inside a 1 GB RAM VPS.

- Production web app: https://echolith.web.app
- Desktop and mobile releases: https://github.com/FeriKO-tech/echolith-releases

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
  Ytdlp["Persistent yt-dlp Daemon + bgutil POT (:4416)"]
  Hls["Native HLS & Range Proxies (YouTube, SoundCloud)"]
  Stt["Server STT Fallback (Cloudflare AI, Groq, Python)"]

  Clients --> Firebase
  Clients --> Caddy
  Caddy --> Framing
  Framing --> Node
  Node --> Ytdlp
  Node --> Hls
  Node --> Stt
```

### Repository Layout

| Path | Responsibility |
| --- | --- |
| `src/lib/store/` | Modular Zustand 5 store split into 7 slices (`playback`, `queue`, `library`, `playlists`, `dsp`, `social`, `ui`), re-exported via the `src/lib/store.ts` compatibility facade. |
| `src/lib/streaming/` | Provider-specific audio streaming modules (`youtubeStream.ts`, `soundcloudStream.ts`, `catalogStream.ts`, `youtubeDiskCache.ts`, `proxyResponse.ts`, `rangeUtils.ts`) wired into `src/app/api/music/stream/route.ts`. |
| `src/lib/audioEngine.ts` | Dual-deck Web Audio DSP graph (10-band EQ, reverb, Mid/Side vocal cut, 8D panner, FFT analysis) on Desktop/Android, and direct `HTMLAudioElement` playback on iOS. |
| `src/app/api/music/hls/` | Zero-ffmpeg RFC 8216 v7 CMAF/HLS VOD route (`[asset]/route.ts`) for YouTube `itag 140` playback on iOS. |
| `src/app/api/music/sc-hls/` | Zero-disk SoundCloud HLS manifest rewriter and HMAC-signed segment proxy (`route.ts`). |
| `scripts/mobile/` | Idempotent Android and iOS Capacitor patch modules (`androidJava.mjs`, `androidManifest.mjs`, `iosProject.mjs`, `fsUtils.mjs`) invoked by `scripts/configure-mobile.mjs`. |
| `electron/` | Windows desktop wrapper (`main.js`, `preload.js`, `discordRpc.js`): frameless window, tray, mini-player, global shortcuts, Discord RPC, and GitHub Releases updater. |
| `discord-bot/` | Standalone Discord community bot with resumable Gateway v10 reconnect backoff (`discord-bot/src/gatewayPolicy.js`) and AutoMod sync. |
| `tests/` | Offline Vitest 4 unit suite covering streaming ranges, iOS cache keys, offline LRU, STT routing, pure-JS FLAC encoding, Zustand slices, and Android templates. |

## Engineering Constraints & Decisions

| Constraint / Problem | Decision | Verified Implementation |
| --- | --- | --- |
| Oracle E2.1.Micro (1 GB RAM, 1/8 OCPU) | Hard container caps, single-concurrency `yt-dlp` daemon, no `ffmpeg` on hot paths, zero-disk SoundCloud HLS | `docker-compose.yml` (`monolith` 550 MB / Node heap 384 MB, `bgutil-provider` 220 MB); `MAX_CONCURRENT_YTDLP = 1` in `src/lib/ytdlp.ts`; pure-JS `src/lib/wavToFlac.ts`; `src/app/api/music/sc-hls/route.ts` |
| iOS AVFoundation 2x duration and repeated 512 KB probes | Direct `HTMLAudioElement`, `itag 140` priority, in-place `moov`/`mehd` normalization, `:ios-mp4` key blocking `itag 139`, RAM head LRU, native HLS v7 | `src/lib/mp4IosFix.ts`, `src/lib/ytCacheKey.ts`, `src/lib/ytHeadChunkCache.ts` (6 x 512 KB = 3 MB RAM cap), `scripts/server-entry.mjs`, `src/app/api/music/hls/[asset]/route.ts` |
| Zero-cost voice search at scale | Client-first 4-tier STT cascade keeping ML weights out of the initial bundle and off the VPS | `src/lib/voiceSearchHeuristic.ts`, `src/lib/nativeSpeech.ts`, lazy dynamic `src/lib/browserWhisper.ts` (WebGPU -> WASM q8), `src/app/api/music/transcribe/route.ts` (Cloudflare Workers AI -> Groq -> `scripts/transcribe_audio.py`) |
| Android background audio without ghost notifications | Lazy Foreground Service start, `START_NOT_STICKY`, task-removal teardown, pause detach, bounded WakeLock, 90s idle shutdown | `scripts/mobile/androidJava.mjs` (`WAKELOCK_SAFETY_TIMEOUT_MS = 15m`, `IDLE_PAUSE_SHUTDOWN_MS = 90s`), `scripts/mobile/androidManifest.mjs` (`stopWithTask="true"`), `src/lib/mediaSessionUtils.ts`, `src/hooks/useMediaSession.ts` |

Architecture decision records:

- [ADR 001: iOS AVFoundation Streaming and Duration Normalization](docs/adr/001-ios-avfoundation-streaming.md)
- [ADR 002: Operating Within a 1 GB RAM / 1/8 OCPU VPS Budget](docs/adr/002-1gb-vps-resource-budget.md)
- [ADR 003: Zero-Cost Tiered Speech-to-Text Architecture](docs/adr/003-zero-cost-tiered-stt.md)
- [ADR 004: Android Foreground Service and MediaSession Lifecycle](docs/adr/004-android-foreground-service-lifecycle.md)

## Local Development & Verification

Prerequisites: Node.js 22+ and npm. Local YouTube stream resolution also requires `yt-dlp` (optional when running UI or unit tests only).

```bash
npm ci
cp .env.example .env.local
npm run dev
```

Verification commands (matching `.github/workflows/ci.yml`):

```bash
npm run check         # TypeScript typecheck, Vitest unit suite, Node syntax checks
npm run build         # Full Next.js server build (with API routes)
npm run build:static  # Static export to out/ for Firebase Hosting and Capacitor
```

## Known Trade-offs & Limitations

- **Unofficial upstream dependencies**: Audio resolution relies on YouTube Innertube, `yt-dlp` (with `bgutil-ytdlp-pot-provider` PO tokens and rotated `cookies.txt` slots in `src/lib/cookiePool.ts`), and SoundCloud API v2. Upstream anti-bot changes can require manual cookie rotation or `yt-dlp` upgrades.
- **Single-node JSON file persistence**: Access control, usage telemetry, support configuration, and track metadata cache persist as atomic-rename JSON files under `/app/data/` (`access.json`, `usage.json`, `support.json`, `track-meta-cache.json` via `src/lib/accessStore.ts`, `src/lib/usageStore.ts`, `src/lib/supportStore.ts`, `src/lib/trackMetaCache.ts`). This avoids running a database daemon inside a 1 GB RAM budget; scaling beyond a single node requires migrating these stores to SQLite (WAL) or PostgreSQL.
- **Vertical compute ceiling**: A 1/8 OCPU node enforcing `MAX_CONCURRENT_YTDLP = 1` handles cache-assisted playback comfortably, but concurrent bursts of uncached YouTube cold resolves queue up to `MAX_QUEUED_YTDLP = 4` requests before returning HTTP 503. Higher concurrency requires separating stream resolution into a scaled worker pool behind a shared cache.
