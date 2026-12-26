# ECHOLITH Operations Runbook

Production incident procedures for the Oracle Cloud E2.1.Micro streaming node (`monolith-node`, 1 GB RAM, 1/8 OCPU, Docker Compose under `~/monolith`).

All admin endpoints require the `MONOLITH_ADMIN_TOKEN` bearer secret:

```bash
export NODE_URL="https://monolith-node.duckdns.org"
export ADMIN_TOKEN="<MONOLITH_ADMIN_TOKEN>"
```

## 1. YouTube Cookie Degradation and Rotation via Node Admin

### Symptoms
- Telegram alert `cookies_degraded` fires, or YouTube cold resolves fail with HTTP 403 / bot-check errors.
- `GET /api/admin/status` shows `cookiePool.healthySlots` dropping or `degraded` slots increasing.
- `echolith_yt_resolver_source_total{source="failed"}` rises in `GET /api/metrics`.

### Procedure
1. Inspect current cookie pool health and resolver state:
   ```bash
   curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" "$NODE_URL/api/admin/status" | jq '{cookiePool, ytResolver: {resolvedCount, failedCount}}'
   ```
2. Export a fresh Netscape-format `cookies.txt` from a clean logged-in YouTube browser profile (private/incognito window closed immediately after export so Google does not rotate the session token).
3. Rotate cookies through the Node Admin UI (`Stream Node -> Admin -> Cookies`) or via HTTP API (`POST /api/admin/cookies`):
   ```bash
   curl -fsS -X POST "$NODE_URL/api/admin/cookies" \
     -H "Authorization: Bearer $ADMIN_TOKEN" \
     -H "Content-Type: application/json" \
     -d "$(jq -Rs '{cookies: .}' < cookies.txt)"
   ```
4. Reset cached YouTube resolver sessions and bad-slot cooldowns:
   ```bash
   curl -fsS -X POST "$NODE_URL/api/admin/resolver-reset" \
     -H "Authorization: Bearer $ADMIN_TOKEN"
   ```
5. Verify stream recovery with the benchmark script:
   ```bash
   node scripts/bench-stream.mjs --base-url "$NODE_URL" --video-id fJ9rUzIMcZQ
   ```

## 2. High RSS Memory (> 450 MB) or OOM on 1 GB Oracle VPS

### Symptoms
- Container `monolith` approaches its 550 MB `mem_limit` (`process_resident_memory_bytes > 471859200`), swap activity rises, or Docker reports `OOMKilled: true`.
- High `echolith_stream_ttfb_ms` p95/p99 or HTTP 503 responses.

### Procedure
1. Check container memory, swap, and Node heap metrics:
   ```bash
   sudo docker stats --no-stream
   curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" "$NODE_URL/api/metrics?format=json" | jq '{uptimeSec, memory, counters}'
   ```
2. Check for orphaned `python3` / `yt-dlp` processes or oversized ephemeral disk caches inside the container:
   ```bash
   sudo docker compose -f ~/monolith/docker-compose.yml exec -T monolith sh -c \
     'ps aux; du -sh /tmp/yt-dlp-cache /tmp/monolith-sc-cache /tmp/monolith-yt-cache 2>/dev/null || true'
   ```
   Normal steady-state caps: `monolith` RSS < 350 MB, Node heap <= 384 MB (`--max-old-space-size=384`), `ytdlp-daemon.py` recycles automatically above 130 MB RSS or 40 requests (`src/lib/ytdlp.ts`), and `bgutil-provider` is capped at 220 MB.
3. If RSS stays above 450 MB or a stuck subprocess is present, clear resolver caches first; if memory does not drop within 60 seconds, perform a controlled restart (the `SIGTERM` handler flushes SQLite WAL and terminates `ytdlp-daemon.py`):
   ```bash
   curl -fsS -X POST "$NODE_URL/api/admin/resolver-reset" \
     -H "Authorization: Bearer $ADMIN_TOKEN"
   sudo docker compose -f ~/monolith/docker-compose.yml restart monolith
   ```
4. Confirm clean recovery:
   ```bash
   curl -fsS --max-time 5 http://127.0.0.1:3000/api/health
   sudo docker stats --no-stream monolith
   ```

## 3. Rolling Back a Failed Deploy to `monolith-node:prev`

`.github/workflows/deploy-node.yml` tags the previous running image as `monolith-node:prev` before pulling a new image and rolls back automatically if `/api/health` fails for 75 seconds. Use this manual rollback if a release passes healthcheck but exhibits runtime regressions.

### Procedure
1. Inspect recent logs from the failing container before switching:
   ```bash
   cd ~/monolith
   sudo docker compose logs --tail=80 monolith
   ```
2. Verify that `monolith-node:prev` exists locally:
   ```bash
   sudo docker image inspect monolith-node:prev --format '{{.Id}} {{.Created}}'
   ```
3. Recreate `monolith` on the previous image:
   ```bash
   sudo env MONOLITH_IMAGE='monolith-node:prev' docker compose up -d --force-recreate monolith
   ```
4. Verify health and stream playback:
   ```bash
   curl -fsS --max-time 5 http://127.0.0.1:3000/api/health
   node scripts/bench-stream.mjs --base-url "$NODE_URL"
   ```

## 4. Restoring SQLite (`echolith.db`) from a Telegram Backup

`src/lib/telegramBackup.ts` creates atomic single-file snapshots via `VACUUM INTO` and uploads daily (or on `POST /api/admin/backup`). When `BACKUP_ENCRYPTION_KEY` is configured, files are AES-256-GCM encrypted and named `echolith-backup-YYYY-MM-DD.db.gz.enc` (without the key, an unencrypted `.db.gz` fallback is sent with a server warning).

### Procedure
1. Copy the desired `echolith-backup-YYYY-MM-DD.db.gz.enc` (or legacy `.db.gz`) file to `~/monolith/` on the VPS.
2. Stop the `monolith` container so no active WAL writer holds `/app/data/echolith.db`:
   ```bash
   cd ~/monolith
   sudo docker compose stop monolith
   ```
3. Archive the current database files (never delete before verifying the restore):
   ```bash
   TS=$(date +%Y%m%d-%H%M%S)
   mkdir -p ~/monolith/data/restore-archive-$TS
   cp -a ~/monolith/data/echolith.db* ~/monolith/data/restore-archive-$TS/ 2>/dev/null || true
   ```
4. Decrypt and decompress the backup into a staging file, remove stale `-wal` and `-shm` sidecar files, and replace `echolith.db`:
   ```bash
   # For AES-256-GCM encrypted backups (.db.gz.enc):
   BACKUP_ENCRYPTION_KEY="<your-key>" node ~/monolith/scripts/decrypt-backup.mjs \
     ~/monolith/echolith-backup-YYYY-MM-DD.db.gz.enc \
     ~/monolith/data/echolith.db.restored

   # For legacy unencrypted backups (.db.gz):
   # gunzip -c ~/monolith/echolith-backup-YYYY-MM-DD.db.gz > ~/monolith/data/echolith.db.restored

   rm -f ~/monolith/data/echolith.db-wal ~/monolith/data/echolith.db-shm
   mv ~/monolith/data/echolith.db.restored ~/monolith/data/echolith.db
   chmod 666 ~/monolith/data/echolith.db
   ```
5. Start the container and verify SQLite integrity and restored row counts:
   ```bash
   sudo docker compose up -d monolith
   sudo docker compose exec -T monolith node -e \
     "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync('/app/data/echolith.db'); console.log(db.prepare('PRAGMA integrity_check').get(), db.prepare('PRAGMA user_version').get(), db.prepare('SELECT COUNT(*) AS emails FROM allowed_emails').get(), db.prepare('SELECT COUNT(*) AS users FROM usage_users').get()); db.close();"
   ```
6. Confirm HTTP endpoints return expected data:
   ```bash
   curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" "$NODE_URL/api/admin/access" | jq '{openAccess, emails: (.allowedEmails | length), invites: (.invites | length)}'
   curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" "$NODE_URL/api/admin/usage?period=all" | jq '.summary'
   ```

## 5. Checking `/api/metrics` and Caddy Reverse Proxy Logs

### Prometheus and JSON Metrics
1. Fetch Prometheus text exposition (`text/plain; version=0.0.4`):
   ```bash
   curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" "$NODE_URL/api/metrics"
   ```
2. Fetch compact JSON summary:
   ```bash
   curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" "$NODE_URL/api/metrics?format=json" | jq .
   ```
3. Key operational indicators:
   - `process_resident_memory_bytes`: investigate if sustained > 450 MB.
   - `echolith_stream_resolve_ms{provider="youtube",quantile="0.95"}`: healthy warm daemon resolves stay under 3000 ms.
   - `echolith_head_chunk_cache_hits_total` vs `echolith_head_chunk_cache_misses_total`: verifies 512 KB RAM head-chunk reuse across iOS Range probes.
   - `echolith_yt_resolver_source_total{source="failed"}` and `echolith_http_errors_5xx_total`: rising counts indicate upstream YouTube throttling, cookie expiry, or `bgutil-provider` downtime.
   - `echolith_sc_hls_segment_errors_total`: rising counts indicate SoundCloud CDN timeouts or expired HMAC segment tokens.
   - `providerBreakers` in `GET /api/health` and `GET /api/admin/status`: shows circuit breaker state (`closed`, `open`, `half-open`) and consecutive failure counts for `youtube`, `soundcloud`, `spotify`, and `audius` search/catalog adapters.
   - `cspReports` in `GET /api/admin/status`: shows bounded SQLite-persisted (max 200 unique keys) Content-Security-Policy-Report-Only violation aggregates reported to `POST /api/csp-report`.
   - External uptime monitoring: HetrixTools continuously probes `GET /api/health` from 4 European locations and routes downtime/recovery alerts directly to Telegram.

### Caddy and Container Logs
1. Inspect host Caddy logs for TLS errors, upstream 502/503 retries (`lb_try_duration`), or slow iOS Range requests:
   ```bash
   sudo journalctl -u caddy --since "30 min ago" --no-pager | tail -n 100
   ```
2. Inspect structured NDJSON logs from `monolith` (correlation via `requestId` matching the `X-Request-Id` response header):
   ```bash
   sudo docker compose -f ~/monolith/docker-compose.yml logs --since 30m monolith | tail -n 100
   ```
3. Verify `bgutil-provider` PO-token sidecar health:
   ```bash
   sudo docker compose -f ~/monolith/docker-compose.yml ps
   sudo docker compose -f ~/monolith/docker-compose.yml logs --tail=30 bgutil-provider
   ```

## 6. Deploying Firebase Hosting and Firestore Security Rules

Strict `firestore.rules` disable collection enumeration on `publicProfiles` (requiring `friendCodes/{code}` lookups), restrict Jam guest writes during vote-skip so only the room host mutates playback state when `allowGuestControl` is `false`, and enforce per-item ownership on v2 Jam/Collab subcollections (`queueItems` and `trackItems`).

### Automated Production Pipeline (`.github/workflows/deploy-firebase.yml`)
1. On every `push` to `main` touching web or Firestore paths, `.github/workflows/ci.yml` runs `reusable-ci-gate.yml` (`quality`, `firestore-rules`, `e2e`) first and then triggers `.github/workflows/deploy-firebase.yml` under dedicated concurrency group `deploy-firebase-prod` (`cancel-in-progress: false`).
2. Before building, the workflow fails fast if `FIREBASE_SERVICE_ACCOUNT` or any of the 6 `NEXT_PUBLIC_FIREBASE_*` secrets is missing (preventing accidental Zero-Config Local Mode production deploys).
3. It runs `npm run build:static` and `npm run check:bundle`, writes `GOOGLE_APPLICATION_CREDENTIALS` to `${RUNNER_TEMP}/firebase-sa.json` with `0600` permissions (removed unconditionally in `if: always()`), and deploys in strict order:
   - `npx firebase-tools deploy --only firestore:rules --project monolith-audio --non-interactive`
   - `npx firebase-tools deploy --only hosting --project monolith-audio --non-interactive` (updates both `echolith` and `monolith-audio` sites)
4. Manual re-deploys can be triggered anytime via `workflow_dispatch` on `.github/workflows/deploy-firebase.yml` (which re-runs `reusable-ci-gate.yml` before deploying).

### PR Preview Channels (`.github/workflows/firebase-preview.yml`)
- Internal pull requests targeting `main` (`head.repo.full_name == github.repository`, forks excluded from secret access) build `out/` and deploy an isolated preview channel `pr-<number>` on the `echolith` site with a 7-day TTL (`--expires 7d --no-authorized-domains`) and post/update a sticky PR comment with the preview URL.

### Local Manual Fallback
```bash
npm run test:rules
npx firebase-tools deploy --only firestore:rules --project monolith-audio
npm run deploy:web
```
Note: Legacy users who have not opened an updated client yet will not have a `friendCodes/{code}` document until their next profile publish; friend code lookup returns `null` ("profile not found") without throwing.

## 7. Pre-Release Manual Mobile Verification Checklist

Run this checklist on physical iOS and Android devices before cutting a mobile PWA, Android APK, or iOS IPA release.

### 1. iOS Lock Screen and Background Audio (Safari / Installed PWA)
1. Start a YouTube track (`itag 140` / HLS) and a SoundCloud track on iOS Safari and inside the Home Screen PWA.
2. Lock the screen and confirm audio continues without stuttering or pausing for at least 60 seconds.
3. Verify Lock Screen and Control Center Media Session card shows track title, artist, artwork, and live playback progress.
4. Test Pause, Resume, Next Track, and Previous Track directly from the Lock Screen; verify audio resumes cleanly without `NotAllowedError` or silent stalls.
5. Switch to another app (camera/browser/messenger) and return to ECHOLITH; verify playback stays active and UI time stays synchronized.

### 2. Android Notification Shade and Foreground Service (APK)
1. Start playback in the Android APK and open the notification shade.
2. Confirm the persistent media notification displays track title, artist, cover art, and working Play/Pause, Next, and Previous controls.
3. Minimize the app and turn the screen off for at least 5 minutes; verify the Foreground Service keeps audio playing without Android killing the WebView process.
4. Pause playback, swipe/close the app from Recents, and confirm the media notification disappears cleanly without reappearing later or keeping background wake locks active.

### 3. Track Duration and End-of-Track Transition Integrity (Safari / iOS)
1. Play at least 3 YouTube tracks with known durations (for example 2:30 to 4:00) on iPhone Safari / PWA.
2. Confirm displayed duration matches the true track duration (no 2x duration inflation such as 5:18 instead of 2:39) and that saved library/playlist metadata is not overwritten with inflated values.
3. Scrub to 10 seconds before the real end of a track and let it play naturally through the end.
4. Verify playback does not continue into a silent tail past the real end and automatically advances to the next track in the queue (including while the screen is locked).
