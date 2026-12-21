# ADR 004: Android Foreground Service and MediaSession Lifecycle

- Status: Accepted
- Scope: `scripts/mobile/androidJava.mjs`, `scripts/mobile/androidManifest.mjs`, `src/lib/mediaSessionUtils.ts`, `src/hooks/useMediaSession.ts`

## Context

On Android Capacitor builds, `AudioKeepAliveService` maintains a `mediaPlayback` Foreground Service, native `MediaSession`, and partial `WakeLock` so WebView audio survives screen lock and backgrounding. The original implementation had four lifecycle bugs that caused stuck notifications and background battery drain:

1. `AudioKeepAliveService` started eagerly as soon as persisted track metadata hydrated on cold app launch, even when the restored track was paused and playback had not started.
2. Returning `START_STICKY` allowed Android to restart the service with a `null` intent after process reclamation, resurfacing a phantom media pill.
3. Missing `android:stopWithTask="true"` and `onTaskRemoved()` cleanup left the notification alive after swiping ECHOLITH away from Recents.
4. Acquiring `PARTIAL_WAKE_LOCK` without a safety timeout and holding foreground priority indefinitely while paused risked keeping the CPU awake unnecessarily.

## Decision

### 1. Lazy MediaSession and Service Activation
- `shouldPublishMediaSession` (`src/lib/mediaSessionUtils.ts`) returns `false` unless `hasTrack` is true and (`isPlaying || hasPlayedInSession`).
- In `scripts/mobile/androidJava.mjs`, `MainActivity.MonolithAndroidMediaBridge` caches track metadata locally and refuses to start `AudioKeepAliveService` on `updateMetadata()` or paused `updatePlaybackState()` calls while `!AudioKeepAliveService.isServiceRunning()`.

### 2. Non-Sticky Restart and Task-Removal Teardown
- `AudioKeepAliveService.onStartCommand` shuts down immediately on `null` or unknown idle intents and always returns `START_NOT_STICKY`.
- `scripts/mobile/androidManifest.mjs` registers the service with `android:foregroundServiceType="mediaPlayback"` and `android:stopWithTask="true"`.
- Both `AudioKeepAliveService.onTaskRemoved()` and `MainActivity.onDestroy()` (when `isFinishing()`) dispatch pause, set `PlaybackState.STATE_STOPPED`, deactivate `MediaSession`, remove the notification, and call `stopSelf()`.

### 3. Pause Detachment, 90s Idle Shutdown, and Bounded WakeLock
- Pausing releases the `WakeLock`, calls `ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)` so the notification becomes swipe-dismissible (`setOngoing(false)`), and schedules `IDLE_PAUSE_SHUTDOWN_MS = 90_000L` (90 seconds) auto-teardown. `src/hooks/useMediaSession.ts` mirrors this with `MEDIA_SESSION_IDLE_PAUSE_DISMISS_MS = 90_000` and a `pagehide` handler.
- `PARTIAL_WAKE_LOCK` is non-reference-counted (`setReferenceCounted(false)`) and acquired with `WAKELOCK_SAFETY_TIMEOUT_MS = 15L * 60L * 1000L` (15 minutes), refreshed on playback updates and released immediately on pause, stop, or destroy.

| State Transition | Foreground Service | Partial WakeLock | Media Notification |
| --- | --- | --- | --- |
| Cold launch (restored paused) | Stopped | Released | Hidden |
| Play pressed | Foreground (`mediaPlayback`) | Acquired (15m cap) | Ongoing (`setOngoing(true)`) |
| Pause pressed | Detached (`STOP_FOREGROUND_DETACH`) | Released | Dismissible (`setOngoing(false)`) |
| Paused for 90s (`IDLE_PAUSE_SHUTDOWN_MS`) | Stopped (`stopSelf`) | Released | Canceled |
| Swiped from Recents (`onTaskRemoved`) | Stopped (`stopSelf`) | Released | Canceled |

## Consequences

- **Positive**: Cold launches and OS restarts no longer create phantom media pills; swiping ECHOLITH from Recents clears notifications immediately; idle paused sessions release foreground priority and wake locks automatically.
- **Negative**: After 90 seconds of pause, Android notification controls are dismissed and the user must reopen the app to resume playback.
- **Verification**: Manifest flags and Java lifecycle invariants (`START_NOT_STICKY`, `stopWithTask`, `IDLE_PAUSE_SHUTDOWN_MS`, `WAKELOCK_SAFETY_TIMEOUT_MS`, `STOP_FOREGROUND_DETACH`) are asserted by `tests/mobile/configureMobileTemplates.test.ts`; JS session publication guards are covered by `tests/media/mediaSessionUtils.test.ts`.
