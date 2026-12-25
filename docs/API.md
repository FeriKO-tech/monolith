# ECHOLITH Stream Node HTTP API Reference

The Stream Node runs as a Next.js standalone server behind Caddy (`https://monolith-node.duckdns.org` in production) and `scripts/server-entry.mjs` (loopback `Content-Length` framing proxy).

## Global Conventions

- **CORS**: Every route validates `Origin` against the configured allowlist (`src/lib/cors.ts`) and supports `OPTIONS` preflight. Disallowed origins receive HTTP `403`.
- **Rate limiting**: Sliding-window per-IP rate limits (`src/lib/rateLimit.ts`) use trusted proxy headers (`x-monolith-client-ip`, `x-real-ip`, rightmost non-loopback `x-forwarded-for`). Exceeding a limit returns HTTP `429` with `Retry-After` (seconds) and `{ error, retryAfter }`.
- **Request tracing**: Validated routes attach `X-Request-Id` on responses and log structured NDJSON records via `src/lib/observability/serverLogger.ts`.
- **Admin authentication**: Admin endpoints require `Authorization: Bearer <MONOLITH_ADMIN_TOKEN>` or `x-admin-token` (`src/lib/adminAuth.ts`), verified with constant-time comparison and protected by rate limits (`RATE_LIMITS.admin = 20 req/min`). Missing or invalid tokens return HTTP `401` or `403`; unconfigured server token returns `503`.
- **Firebase ID token authentication**: User-scoped endpoints verify a Google-signed RS256 Firebase ID token from `Authorization: Bearer <idToken>` against Google X.509 certs (`src/lib/security/firebaseIdToken.ts`).

---

## Health and Observability

| Method | Path | Auth | Rate Limit (req/min) | Key Params / Body | Common Status & Error Codes |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/health` | Public | `120` (`health`) | None | `200` (`{ ok, service, version, commit, ts, providerBreakers }`), `429`, `503` (draining) |
| `GET` | `/api/metrics` | Admin token | `20` (`admin`) | Query: `format=prometheus\|json` | `200` (Prometheus 0.0.4 text or JSON), `401`, `403`, `429`, `503` |
| `POST` | `/api/csp-report` | Public | `30` (`cspReport`) | JSON CSP violation report (`csp-report` or Reporting API array) | `204` (recorded in SQLite WAL), `400`, `413`, `429` |

---

## Audio Streaming and Prefetch

| Method | Path | Auth | Rate Limit (req/min) | Key Params / Body | Common Status & Error Codes |
| --- | --- | --- | --- | --- | --- |
| `GET`, `HEAD` | `/api/music/stream` | Public | `180` (`stream`) | Query: `provider=youtube\|soundcloud\|spotify`, `id`, optional `title`, `artist`, `duration`, `quality=high\|low`, `compat=ios`, `download=1`; header `Range` | `200`, `206` (audio bytes + `X-Stream-Content-Length`), `400`, `403`, `404`, `429`, `502`, `503` |
| `GET`, `HEAD` | `/api/music/hls/[asset]` | Public | `180` (`stream` for `.m3u8`) / `360` (`hlsSegment` for `init.mp4`, `seg-N.m4s`) | Path: `index.m3u8`, `init.mp4`, `seg-<n>.m4s`; query: `id`, optional `quality` | `200` (HLS v7 VOD playlist or CMAF MP4 segment), `400`, `404`, `429`, `502`, `503` |
| `GET`, `HEAD` | `/api/music/sc-hls` | Public | `180` (`stream` for manifest) / `360` (`hlsSegment` for signed segment) | Query: `id` (manifest) or `seg` + `exp` + `sig` (HMAC-SHA256 signed segment) | `200`, `400`, `403` (invalid/expired HMAC or disallowed host), `429`, `502`, `503` |
| `GET` | `/api/music/prefetch` | Public | `20` (`prefetch`) | Query: `provider=youtube\|soundcloud\|spotify`, `id` or `title`/`artist`, optional `compat=ios`, `quality` | `200` (`{ ok, warmed, ... }`), `400`, `429`, `502`, `503` |
| `GET` | `/api/music/video-clip` | Public | `30` (`videoClip`) | Query: `id` (11-char YouTube ID) or `title`/`artist` | `200`, `400`, `404`, `429`, `502` |

---

## Music Discovery, Catalog, Imports, and Lyrics

| Method | Path | Auth | Rate Limit (req/min) | Key Params / Body | Common Status & Error Codes |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/music/search` | Public | `45` (`search`) | Query: `q`, optional `source`, `limit`, `filter` | `200`, `400`, `429`, `502` |
| `GET` | `/api/music/suggest` | Public | `45` (`suggest`) | Query: `q` | `200`, `400`, `429` |
| `GET`, `POST` | `/api/music/resolve-track` | Public | `45` (`resolveTrack`) | Query or JSON: `title`, `artist`, optional `duration`, `source` | `200`, `400`, `404`, `429`, `502` |
| `GET` | `/api/music/artist` | Public | `30` (`artist`) | Query: `name` or `id`, optional `provider=youtube\|soundcloud` | `200`, `400`, `404`, `429`, `502` |
| `GET` | `/api/music/album` | Public | `30` (`album`) | Query: `id`, optional `provider`, `title`, `artist` | `200`, `400`, `404`, `429`, `502` |
| `GET` | `/api/music/playlist` | Public | `12` (`playlist`) | Query: `url` or `id` (YouTube / YT Music playlist) | `200`, `400`, `404`, `429`, `502` |
| `POST` | `/api/music/for-you` | Public | `15` (`forYou`) | JSON taste profile payload (seeds, recent tracks, top artists, disliked IDs) | `200`, `400`, `429`, `502` |
| `GET`, `POST` | `/api/music/recommend` | Public | `20` (`recommend`) | Query or JSON: `videoId` / `seedTracks`, optional `mode`, `radar` coordinates | `200`, `400`, `429`, `502` |
| `POST` | `/api/music/metadata/batch` | Public | `30` (`metadataBatch`) | JSON: `{ tracks: Array<{ id, title?, artist?, duration? }> }` | `200`, `400`, `429` |
| `POST` | `/api/music/import-spotify` | Public (optional user token) | `10` (`importSpotify`) | JSON: `{ url }` (Spotify playlist/track/album URL) | `200`, `400`, `404`, `429`, `502` |
| `POST` | `/api/music/import-soundcloud` | Public | `15` (`importSoundcloud`) | JSON: `{ url }` (SoundCloud set/track/likes URL) | `200`, `400`, `404`, `429`, `502` |
| `GET` | `/api/music/lyrics` | Public | `30` (`lyrics`) | Query: `title`, `artist`, optional `album`, `duration`, `videoId` | `200`, `400`, `404`, `429` |
| `GET` | `/api/lyrics` | Public | `30` (`lyrics`) | Legacy alias for `/api/music/lyrics` | `200`, `400`, `404`, `429` |
| `POST` | `/api/lyrics/translate` | Public | `20` (`lyricsTranslate`) | JSON: `{ lines: string[], targetLang }` | `200`, `400`, `429`, `502` |

---

## Voice Search, Audio Recognition, Scrobbling, and Sharing

| Method | Path | Auth | Rate Limit (req/min) | Key Params / Body | Common Status & Error Codes |
| --- | --- | --- | --- | --- | --- |
| `POST` | `/api/music/transcribe` | Public | `12` (`transcribe`) | Multipart audio clip (`<= 2 MB`, WAV/WebM/MP4/OGG) + optional `lang` | `200` (`{ ok, text, provider }`), `400`, `413`, `429`, `502`, `503` |
| `POST` | `/api/music/recognize` | Public | `10` (`recognize`) | Multipart audio clip (`<= 2 MB`) | `200` (`{ ok, match }`), `400`, `413`, `429`, `502`, `503` |
| `POST` | `/api/scrobble` | Provider creds in body | `60` (`scrobble`) | JSON: Last.fm / ListenBrainz scrobble or now-playing payload | `200`, `400`, `401`, `429`, `502` |
| `GET` | `/api/share/og` | Public | `30` (`shareOgOembed`) | Query: `title`, `artist`, optional `cover`, `format` | `200` (SVG/PNG OG card or oEmbed JSON), `400`, `429` |

---

## Account, Access, Telemetry, and Support

| Method | Path | Auth | Rate Limit (req/min) | Key Params / Body | Common Status & Error Codes |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/access/check` | Public | `12` (`accessCheck`) | Query: `email` | `200` (`{ allowed, openAccess, ... }`), `400`, `429` |
| `POST` | `/api/access/redeem` | Public | `10` (`accessRedeem`) | JSON: `{ email, code }` | `200`, `400`, `403`, `404`, `429` |
| `POST`, `DELETE` | `/api/account/delete` | Firebase ID token (`Bearer`) | `5` (`accountDelete`) | Header `Authorization: Bearer <idToken>`; deletes `usage_users` and `access_emails` rows for verified UID/email | `200` (`{ ok, deletedUsageRows, deletedAccessRows }`), `401`, `429`, `500`, `503` |
| `POST` | `/api/usage/heartbeat` | Public | `20` (`usageHeartbeat`) | JSON: `{ uid, displayName?, platform?, version?, listeningSec? }` | `200`, `400`, `429` |
| `GET` | `/api/support/config` | Public | `40` (`supportConfig`) | None | `200`, `429` |
| `POST` | `/api/feedback` | Public | `3` (`feedback`) | JSON: `{ type, message, contact?, locale?, version? }` | `200`, `400`, `429`, `502` |

---

## Admin Endpoints (Protected)

All routes below require a valid `MONOLITH_ADMIN_TOKEN` header (`x-admin-token` or `Authorization: Bearer <token>`) and enforce `RATE_LIMITS.admin = 20 req/min`.

| Method | Path | Purpose | Common Status & Error Codes |
| --- | --- | --- | --- |
| `GET` | `/api/admin/status` | Node uptime, resolver telemetry, cache stats, `yt-dlp` pool, cookie pool, `providerBreakers`, persistent `cspReports` summary, ring-buffer metrics | `200`, `401`, `403`, `429`, `503` |
| `GET`, `POST` | `/api/admin/access` | Inspect or update open-access toggle, invite codes, and email allowlist in SQLite WAL | `200`, `400`, `401`, `403`, `429`, `503` |
| `POST` | `/api/admin/backup` | Trigger atomic `VACUUM INTO` SQLite snapshot + gzip + optional AES-256-GCM encryption to Telegram (`{ ok, encrypted, ... }`) | `200`, `401`, `403`, `429`, `500`, `503` |
| `GET`, `POST` | `/api/admin/cookies` | Inspect cookie pool health or upload/rotate YouTube `cookies.txt` slots | `200`, `400`, `401`, `403`, `429`, `503` |
| `POST` | `/api/admin/resolver-reset` | Clear YouTube stream cache and reset resolver / `yt-dlp` daemon state | `200`, `401`, `403`, `429`, `503` |
| `GET`, `POST`, `PUT` | `/api/admin/support` | Read or update supporter tiers, donation links, and announcement config in SQLite WAL | `200`, `400`, `401`, `403`, `429`, `503` |
| `POST` | `/api/admin/test-alert` | Send a synthetic Telegram alert to verify bot credentials and chat ID | `200`, `401`, `403`, `429`, `502`, `503` |
| `GET` | `/api/admin/usage` | Query aggregated daily/user usage telemetry from SQLite WAL | `200`, `401`, `403`, `429`, `503` |
