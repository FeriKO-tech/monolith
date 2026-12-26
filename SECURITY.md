# Security Policy

## Supported Versions

Security fixes are applied to the `main` branch and shipped in the next release tag.

| Version | Supported |
| --- | --- |
| `main` | Yes |
| `v3.9.0` (latest release tag) | Yes |
| `< v3.9.0` | No |

## Reporting a Vulnerability

Do not open a public GitHub issue for suspected security vulnerabilities.

Report vulnerabilities privately through GitHub Private Vulnerability Reporting (Security Advisories) for this repository:

- https://github.com/FeriKO-tech/monolith/security/advisories/new

Include as much of the following as possible so the issue can be reproduced and fixed quickly:

- Affected component, route, file path, or platform target (Web/PWA, VPS Node, Electron, Android/iOS Capacitor).
- Minimal reproduction steps or proof-of-concept payload.
- Observed security impact and any suggested mitigation.

## Scope

The following surfaces are in scope for security reports:

- **Stream Node HTTP API (`/api/*`)**: authentication and authorization on `/api/admin/*` (`MONOLITH_ADMIN_TOKEN`), RS256 Firebase ID token verification on `/api/account/delete`, `/api/usage/heartbeat`, `/api/access/redeem`, and authenticated `/api/access/check`, anti-spoofing IP rate limiting (`src/lib/rateLimit.ts`, `deploy/Caddyfile.example`), CORS policy (`src/lib/cors.ts`), input validation (`src/lib/validation/apiSchemas.ts`), and SSRF/redirect guards.
- **Anonymous Guest Endpoints**: `/api/music/stream`, `/api/music/search`, `/api/music/recognize`, and `/api/music/transcribe` intentionally allow local-first guest listening without an account, bounded by unspoofable rightmost-`X-Forwarded-For` IP rate limits, 2 MB upload caps, and single-concurrency resolver limits on the VPS.
- **Signed HLS Proxy (`/api/music/sc-hls`)**: HMAC token generation, expiry enforcement, and secret handling (`SC_HLS_TOKEN_SECRET`).
- **Firestore Security Rules (`firestore.rules`)**: access control boundaries across `users`, `publicProfiles`, `friendCodes`, `friendRequests`, `jamRooms`, `collabPlaylists`, and `sharedPlaylists`.
- **Desktop and Mobile Bridges**: Electron main/preload IPC boundaries (`electron/main.js`, `electron/preload.js`), Capacitor native plugin and Android/iOS patch configurations (`scripts/mobile/`), and Tauri bridge code (`src/lib/tauriBridge.ts`, `src-tauri/`).
- **Web Client Security Headers**: `Content-Security-Policy-Report-Only`, HSTS, frame options, and static export output (`firebase.json`, `next.config.ts`).

Out of scope:

- Vulnerabilities inside third-party upstream services (YouTube, SoundCloud, Spotify, Audius, Firebase platform infrastructure).
- Self-hosted deployments with modified CORS allowlists, exposed admin tokens, or weakened environment secrets.

## Response and Disclosure Timeline

- **Initial acknowledgement**: within 72 hours of receiving the advisory.
- **Triage and severity assessment**: within 7 days, including confirmation of whether the report is reproducible and in scope.
- **Fix and coordinated disclosure**: patches for high and critical issues are targeted within 30 days. Public disclosure follows once the fix is merged and deployed to production.
