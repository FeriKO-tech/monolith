# ADR 002: Operating Within a 1 GB RAM / 1/8 OCPU VPS Budget

- Status: Accepted
- Scope: `docker-compose.yml`, `Dockerfile`, `.github/workflows/deploy-node.yml`, `src/lib/ytdlp.ts`, `scripts/ytdlp-daemon.py`, `src/lib/wavToFlac.ts`, `src/lib/soundcloudHls.ts`, `src/lib/soundcloudHlsCache.ts`, `src/app/api/music/sc-hls/route.ts`

## Context

The production streaming node runs on an Oracle Cloud E2.1.Micro VM with 1 GB physical RAM and 1/8 OCPU. Running Next.js, a PO-token sidecar, `yt-dlp` resolution, `ffmpeg` audio processing, and Docker image pulls inside this footprint caused three recurring failures:

1. OOM kills and swap storms when concurrent `yt-dlp` processes or live container pulls exceeded available memory.
2. 15-20 second CPU stalls when spawning `ffmpeg` on 1/8 OCPU for voice-clip FLAC conversion, SoundCloud fMP4 HLS remuxing, or background BPM analysis.
3. Short HTTP 502 Bad Gateway bursts during container redeploys while Next.js restarted on `127.0.0.1:3000`.

## Decision

### 1. Explicit Container and Heap Ceilings
- `docker-compose.yml` caps `monolith` at `mem_limit: 550m` (`memswap_limit: 1200m`, `NODE_OPTIONS=--max-old-space-size=384 --max-http-header-size=65536`) and `bgutil-provider` at `mem_limit: 220m` (`memswap_limit: 512m`).
- Optional `warp` (96 MB) and `discord-bot` (80 MB) containers are placed behind Compose profiles so they do not consume RAM by default.
- `.github/workflows/deploy-node.yml` stops the running `monolith` container before `docker compose pull` to prevent memory spikes, verifies `/api/health` for up to 75s, and automatically rolls back to `monolith-node:prev` on failure.

### 2. Single-Concurrency Persistent `yt-dlp` Daemon
- `src/lib/ytdlp.ts` enforces `MAX_CONCURRENT_YTDLP = 1` and `MAX_QUEUED_YTDLP = 4`, backed by a persistent Python worker (`scripts/ytdlp-daemon.py`) that keeps up to 2 warm `YoutubeDL` instances and recycles after 40 requests (`DAEMON_MAX_REQUESTS`) or 130 MB RSS (`DAEMON_MAX_RSS_MB`).
- Process-group `SIGKILL` reaps orphaned JS challenge solvers on timeout or client abort.
- Background server `ffmpeg` BPM analysis defaults to `ENABLE_SERVER_BPM_ANALYSIS=false` (`src/lib/trackMetaCache.ts`).

### 3. Remove `ffmpeg` from Request Hot Paths
- `src/lib/wavToFlac.ts` encodes 16-bit mono PCM WAV clips into RFC 9639 Verbatim FLAC in pure Node.js (~1 ms, zero subprocess spawn).
- `src/lib/soundcloudHls.ts` (`shouldRunFfmpegRemuxForSoundCloudHls`) skips `ffmpeg` for `fmp4`, `mp3`, and `ogg`, restricting `-c copy` stream remux to `mpegts`/`adts` only (audio re-encoding is never used).
- `src/app/api/music/sc-hls/route.ts` proxies SoundCloud HLS playlists and segments over `ReadableStream` with zero disk I/O, HMAC-SHA256 tokens (20-minute TTL), and a strict HTTPS CDN allowlist (`sndcdn.com`, `soundcloud.com`, `soundcloud.cloud`).

### 4. Bounded Ephemeral Disk Caches and Proxy Retries
- Disk LRU caches are capped at 30 files / 250 MB for YouTube (`src/lib/streaming/youtubeDiskCache.ts`) and 15 files / 120 MB for SoundCloud (`src/lib/soundcloudHlsCache.ts`, 45 MB single-file limit).
- The host Caddy reverse proxy terminates TLS in front of `127.0.0.1:3000` using `lb_try_duration` and `lb_try_interval` retries so brief container restarts queue upstream requests instead of immediately returning HTTP 502.

## Consequences

- **Positive**: Steady-state RAM stays inside the 1 GB envelope; hot-path streaming and voice transcription avoid `ffmpeg` CPU stalls; broken releases revert cleanly via `monolith-node:prev`.
- **Negative**: Concurrent bursts of uncached YouTube cold resolves serialize behind `MAX_CONCURRENT_YTDLP = 1` and shed load with HTTP 503 once the 4-request queue fills.
- **Operational note**: Stopping `monolith` before pulling a new image avoids swap storms, but slow image pulls exceeding Caddy's `lb_try_duration` window still cause a brief pause during upgrades.
- **Verification**: Pure-JS FLAC encoding and zero-ffmpeg SoundCloud HLS rules are verified in `tests/voice/wavToFlac.test.ts` and `tests/streaming/soundcloudHls.test.ts`.
