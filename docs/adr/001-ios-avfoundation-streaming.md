# ADR 001: iOS AVFoundation Streaming and Duration Normalization

- Status: Accepted
- Scope: `src/lib/audioEngine.ts`, `src/lib/mp4IosFix.ts`, `src/lib/ytCacheKey.ts`, `src/lib/ytHeadChunkCache.ts`, `src/lib/offlineCacheLru.ts`, `src/lib/mediaSessionUtils.ts`, `src/app/api/music/hls/[asset]/route.ts`, `scripts/server-entry.mjs`

## Context

Proxying YouTube and SoundCloud audio to iOS Safari and installed iOS PWAs surfaced four interacting AVFoundation and AppleCoreMedia failure modes:

1. Routing an `HTMLAudioElement` through `AudioContext.createMediaElementSource()` breaks background and lockscreen playback when iOS suspends the Web Audio graph.
2. YouTube delivers `itag 140` (AAC-LC, 44.1 kHz) as a DASH fragmented MP4 (`ftyp: dash`, `moov` + `mvex`, zero samples in `stsz`, followed by `sidx` and `moof`/`mdat` fragments) with total track duration stored in `mvhd`, `tkhd`, `mdhd`, and `elst`, but no `mehd` box. CoreMedia sums `moov` duration plus `moof` durations, reporting roughly 2x track length and playing silence after the real end. HE-AAC `itag 139` (`mp4a.40.5`, 22.05 kHz) triggers similar timing distortion.
3. Next.js 16 Route Handlers strip `Content-Length` (`FORBIDDEN_HEADERS`), forcing `Transfer-Encoding: chunked` on `206 Partial Content`. Stricter AppleCoreMedia builds reject chunked `206` responses, while newer builds split playback into repeated 160-512 KB range reconnects.
4. Progressive fMP4 playback issues overlapping `bytes=0-1` and `bytes=0-524287` probes per track start, inflating latency and `googlevideo.com` HTTP 403 errors.

## Decision

### 1. Direct Element Playback on iOS
- `src/lib/audioEngine.ts` enables `_directElementMode` on iOS and reuses a single gesture-unlocked `HTMLAudioElement` (`deckA`), bypassing `AudioContext` and `createMediaElementSource`.

### 2. Format Selection and Shared Cache Isolation
- `src/lib/ytCacheKey.ts` maps both `high` and `low` iOS stream requests to one shared `${videoId}:ios-mp4` cache key.
- Stream selection prioritizes AAC-LC `itag 140`, and `shouldCacheYtStreamForKey` blocks fallback HE-AAC `itag 139` (`mp4a.40.5`) or non-MP4 formats from poisoning the `:ios-mp4` cache slot.

### 3. In-Place `moov` Rewrite and Native Apple HLS v7 VOD
- `src/lib/mp4IosFix.ts` (`normalizeLeadingYoutubeMp4Chunk`) zeroes `mvhd`, `tkhd`, `mdhd`, and single-entry `elst` durations, inserts an ISO/IEC 14496-12 `mehd` box inside `mvex`, and shrinks trailing `udta` or `free` padding by `mehd.length`. Because `moov.size` stays byte-identical, all `sidx`, `moof`, and HTTP `Range` offsets remain valid.
- `src/app/api/music/hls/[asset]/route.ts` parses `ftyp + moov + sidx` (`parseMp4HlsIndex`, `buildIosHlsInitSegment`) into an RFC 8216 v7 VOD playlist with standalone `init.mp4` and `seg-N.m4s` `200 OK` assets and explicit `#EXTINF` durations, avoiding `bytes=0-1` probes and `#EXT-X-BYTERANGE` quirks.

### 4. Bounded RAM Head-Chunk Cache and Exact Framing Proxy
- `src/lib/ytHeadChunkCache.ts` caches normalized first 512 KB slices (`YT_HEAD_CHUNK_BYTES = 524_288`) for up to 6 tracks (3 MB RAM cap, 120s TTL) plus 60 HLS init/sidx entries (~120 KB, 10m TTL). Singleflight early-header release returns `.m3u8` and `bytes=0-1` on the first TCP packets while draining the rest of the 512 KB head into RAM.
- `scripts/server-entry.mjs` wraps Next.js standalone `server.js` on loopback (`127.0.0.1:3001`) inside the same Node process and restores exact `Content-Length` whenever a stream route emits `X-Stream-Content-Length`, removing `Transfer-Encoding: chunked` with zero buffering.

### 5. Client-Side iOS Storage and Lockscreen Guards
- `src/lib/offlineCacheLru.ts` bounds automatic offline caching to `AUTO_CACHE_MAX_TRACKS = 8` and `AUTO_CACHE_MAX_BYTES = 60 MB` (while keeping manually pinned tracks immune) and rejects WebM/Opus/Ogg blobs on iOS via `isValidOfflineAudioMime`.
- `src/lib/mediaSessionUtils.ts` converts YouTube WebP and Google `-rw` artwork URLs to JPEG for iOS Lock Screen compatibility and guards `setPositionState` against 2x duration inflation (`computeSafePositionState`).

## Consequences

- **Positive**: Background and lockscreen audio survive screen lock on iOS Safari and PWAs; track durations match actual audio length; repeat Safari Range probes and initial HLS segments serve from RAM in under 1 ms without duplicate upstream requests.
- **Negative**: Web Audio DSP features (10-band EQ, reverb, Mid/Side vocal cut, 8D panner) are disabled on iOS while `_directElementMode` is active.
- **Operational note**: `Dockerfile` must keep `scripts/server-entry.mjs` as its entrypoint so `X-Stream-Content-Length` is translated to `Content-Length` and stripped before reaching Caddy or clients.
- **Verification**: Cache key isolation, Range helpers, offline MIME/LRU bounds, and lockscreen guards are unit-tested in `tests/streaming/ytCacheKey.test.ts`, `tests/streaming/rangeUtils.test.ts`, `tests/audio/offlineCacheLru.test.ts`, and `tests/media/mediaSessionUtils.test.ts`.
