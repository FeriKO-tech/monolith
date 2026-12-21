import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function findFileRecursive(dir, targetName) {
  if (!fs.existsSync(dir)) return null;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findFileRecursive(full, targetName);
      if (hit) return hit;
    } else if (entry.isFile() && entry.name === targetName) {
      return full;
    }
  }
  return null;
}

function buildAudioKeepAliveServiceJava(packageName) {
  return `package ${packageName};

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import androidx.core.app.ServiceCompat;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class AudioKeepAliveService extends Service {

    public static final String ACTION_PREV = "${packageName}.ACTION_PREV";
    public static final String ACTION_TOGGLE = "${packageName}.ACTION_TOGGLE";
    public static final String ACTION_NEXT = "${packageName}.ACTION_NEXT";
    public static final String ACTION_UPDATE_META = "${packageName}.ACTION_UPDATE_META";
    public static final String ACTION_UPDATE_STATE = "${packageName}.ACTION_UPDATE_STATE";
    public static final String ACTION_DISMISS = "${packageName}.ACTION_DISMISS";
    public static final String ACTION_STOP = "${packageName}.ACTION_STOP";

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_ARTIST = "artist";
    public static final String EXTRA_ALBUM = "album";
    public static final String EXTRA_COVER_URL = "coverUrl";
    public static final String EXTRA_DURATION_MS = "durationMs";
    public static final String EXTRA_IS_PLAYING = "isPlaying";
    public static final String EXTRA_POSITION_MS = "positionMs";
    public static final String EXTRA_PLAYBACK_RATE = "playbackRate";

    public interface MediaCommandListener {
        void onMediaCommand(String action, double positionSec);
    }

    private static final String CHANNEL_ID = "monolith_playback";
    private static final int NOTIFICATION_ID = 1001;
    // Automatically dismiss paused media pill & stop service after 90s idle to save battery & RAM
    private static final long IDLE_PAUSE_SHUTDOWN_MS = 90_000L;
    // Bounded WakeLock window (refreshed on playback events) so CPU can never stay stuck awake
    private static final long WAKELOCK_SAFETY_TIMEOUT_MS = 15L * 60L * 1000L;
    private static final long SUPPORTED_ACTIONS =
        PlaybackState.ACTION_PLAY |
        PlaybackState.ACTION_PAUSE |
        PlaybackState.ACTION_PLAY_PAUSE |
        PlaybackState.ACTION_SKIP_TO_NEXT |
        PlaybackState.ACTION_SKIP_TO_PREVIOUS |
        PlaybackState.ACTION_SEEK_TO |
        PlaybackState.ACTION_STOP;

    private static volatile MediaCommandListener commandListener;
    private static volatile boolean serviceRunning = false;

    private PowerManager.WakeLock wakeLock;
    private MediaSession mediaSession;
    private NotificationManager notificationManager;
    private ExecutorService executor;
    private Handler mainHandler;
    private boolean foregroundStarted = false;
    private volatile boolean destroyed = false;

    private final Runnable idleShutdownRunnable = new Runnable() {
        @Override
        public void run() {
            if (!destroyed && !currentIsPlaying) {
                stopPlaybackServiceCleanly(false);
            }
        }
    };

    private String currentTitle = "ECHOLITH";
    private String currentArtist = "Audio Engine Active";
    private String currentAlbum = "ECHOLITH Audio Lab";
    private String currentCoverUrl = "";
    private String cachedCoverUrl = "";
    private Bitmap cachedCoverBitmap = null;
    private long currentDurationMs = 0L;
    private long currentPositionMs = 0L;
    private boolean currentIsPlaying = false;
    private float currentPlaybackRate = 1.0f;

    public static void setMediaCommandListener(MediaCommandListener listener) {
        commandListener = listener;
    }

    public static boolean isServiceRunning() {
        return serviceRunning;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        destroyed = false;
        serviceRunning = true;
        mainHandler = new Handler(Looper.getMainLooper());
        executor = Executors.newSingleThreadExecutor();
        notificationManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);

        createNotificationChannel();
        initMediaSession();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Never allow Android to silently resurrect a ghost media pill with a null intent
        if (intent == null) {
            stopPlaybackServiceCleanly(false);
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_STOP.equals(action) || ACTION_DISMISS.equals(action)) {
            if (ACTION_DISMISS.equals(action)) {
                dispatchCommand("pause", -1.0);
            }
            stopPlaybackServiceCleanly(false);
            return START_NOT_STICKY;
        }

        serviceRunning = true;

        if (ACTION_PREV.equals(action)) {
            dispatchCommand("prev", -1.0);
        } else if (ACTION_TOGGLE.equals(action)) {
            dispatchCommand("toggle", -1.0);
        } else if (ACTION_NEXT.equals(action)) {
            dispatchCommand("next", -1.0);
        } else if (ACTION_UPDATE_META.equals(action)) {
            handleUpdateMetadataIntent(intent);
        } else if (ACTION_UPDATE_STATE.equals(action)) {
            handleUpdateStateIntent(intent);
        } else if (!foregroundStarted) {
            // Unknown empty start command with no active playback -> shut down cleanly
            stopPlaybackServiceCleanly(false);
            return START_NOT_STICKY;
        }

        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // User swiped ECHOLITH away from Recents: immediately clear pill/notification and free RAM
        dispatchCommand("pause", -1.0);
        stopPlaybackServiceCleanly(false);
        super.onTaskRemoved(rootIntent);
    }

    private void cancelIdleShutdown() {
        if (mainHandler != null) {
            mainHandler.removeCallbacks(idleShutdownRunnable);
        }
    }

    private void scheduleIdleShutdown() {
        if (mainHandler != null && !destroyed) {
            mainHandler.removeCallbacks(idleShutdownRunnable);
            mainHandler.postDelayed(idleShutdownRunnable, IDLE_PAUSE_SHUTDOWN_MS);
        }
    }

    private void stopPlaybackServiceCleanly(boolean keepStoppedStateOnly) {
        cancelIdleShutdown();
        currentIsPlaying = false;
        releaseWakeLock();
        if (mediaSession != null) {
            try {
                PlaybackState stoppedState = new PlaybackState.Builder()
                    .setActions(0L)
                    .setState(PlaybackState.STATE_STOPPED, 0L, 0f, SystemClock.elapsedRealtime())
                    .build();
                mediaSession.setPlaybackState(stoppedState);
                mediaSession.setActive(false);
            } catch (Throwable ignored) {}
        }
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Throwable ignored) {}
        foregroundStarted = false;
        if (notificationManager != null) {
            try {
                notificationManager.cancel(NOTIFICATION_ID);
            } catch (Throwable ignored) {}
        }
        if (!keepStoppedStateOnly) {
            serviceRunning = false;
            stopSelf();
        }
    }

    @Override
    public void onDestroy() {
        destroyed = true;
        serviceRunning = false;
        foregroundStarted = false;
        if (mainHandler != null) {
            mainHandler.removeCallbacksAndMessages(null);
        }
        releaseWakeLock();
        if (mediaSession != null) {
            try {
                mediaSession.setActive(false);
                mediaSession.release();
            } catch (Throwable ignored) {}
            mediaSession = null;
        }
        if (executor != null) {
            try {
                executor.shutdownNow();
            } catch (Throwable ignored) {}
        }
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Throwable ignored) {}
        if (notificationManager != null) {
            try {
                notificationManager.cancel(NOTIFICATION_ID);
            } catch (Throwable ignored) {}
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void dispatchCommand(String action, double positionSec) {
        MediaCommandListener listener = commandListener;
        if (listener != null) {
            listener.onMediaCommand(action, positionSec);
        }
    }

    private void initMediaSession() {
        mediaSession = new MediaSession(this, "MonolithMediaSession");
        mediaSession.setFlags(
            MediaSession.FLAG_HANDLES_MEDIA_BUTTONS |
            MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS
        );
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                cancelIdleShutdown();
                currentIsPlaying = true;
                if (mediaSession != null) {
                    try {
                        mediaSession.setActive(true);
                    } catch (Throwable ignored) {}
                }
                acquireWakeLock();
                updatePlaybackState();
                postMediaNotification(true);
                dispatchCommand("play", -1.0);
            }

            @Override
            public void onPause() {
                currentIsPlaying = false;
                releaseWakeLock();
                updatePlaybackState();
                detachForegroundForPause();
                scheduleIdleShutdown();
                dispatchCommand("pause", -1.0);
            }

            @Override
            public void onSkipToNext() {
                dispatchCommand("next", -1.0);
            }

            @Override
            public void onSkipToPrevious() {
                dispatchCommand("prev", -1.0);
            }

            @Override
            public void onSeekTo(long pos) {
                currentPositionMs = Math.max(0L, pos);
                updatePlaybackState();
                dispatchCommand("seek", pos / 1000.0);
            }

            @Override
            public void onStop() {
                dispatchCommand("pause", -1.0);
                stopPlaybackServiceCleanly(false);
            }
        });
        mediaSession.setActive(false);
    }

    private void applyMetadataExtrasIfPresent(Intent intent) {
        if (!intent.hasExtra(EXTRA_TITLE) && !intent.hasExtra(EXTRA_ARTIST)) {
            return;
        }
        String title = intent.getStringExtra(EXTRA_TITLE);
        String artist = intent.getStringExtra(EXTRA_ARTIST);
        String album = intent.getStringExtra(EXTRA_ALBUM);
        String coverUrl = intent.getStringExtra(EXTRA_COVER_URL);
        long durationMs = intent.getLongExtra(EXTRA_DURATION_MS, currentDurationMs);

        currentTitle = (title != null && !title.trim().isEmpty()) ? title.trim() : "ECHOLITH";
        currentArtist = (artist != null && !artist.trim().isEmpty()) ? artist.trim() : "ECHOLITH Artist";
        currentAlbum = (album != null && !album.trim().isEmpty()) ? album.trim() : "ECHOLITH Audio Lab";
        if (durationMs >= 0L) {
            currentDurationMs = durationMs;
        }

        String normalizedCover = coverUrl != null ? coverUrl.trim() : "";
        boolean coverChanged = !normalizedCover.equals(currentCoverUrl);
        currentCoverUrl = normalizedCover;

        updateMediaMetadata();

        if (coverChanged && !normalizedCover.isEmpty() && !normalizedCover.equals(cachedCoverUrl)) {
            fetchCoverArtAsync(normalizedCover);
        }
    }

    private void handleUpdateMetadataIntent(Intent intent) {
        applyMetadataExtrasIfPresent(intent);
        if (currentIsPlaying || foregroundStarted) {
            postMediaNotification(currentIsPlaying);
        } else if (notificationManager != null) {
            try {
                notificationManager.notify(NOTIFICATION_ID, buildMediaNotification());
            } catch (Throwable ignored) {}
        }
    }

    private void handleUpdateStateIntent(Intent intent) {
        applyMetadataExtrasIfPresent(intent);

        boolean nextPlaying = intent.getBooleanExtra(EXTRA_IS_PLAYING, currentIsPlaying);
        currentIsPlaying = nextPlaying;
        currentPositionMs = Math.max(0L, intent.getLongExtra(EXTRA_POSITION_MS, currentPositionMs));
        long maybeDuration = intent.getLongExtra(EXTRA_DURATION_MS, -1L);
        if (maybeDuration >= 0L) {
            currentDurationMs = maybeDuration;
        }
        float rate = intent.getFloatExtra(EXTRA_PLAYBACK_RATE, 1.0f);
        currentPlaybackRate = rate > 0f ? rate : 1.0f;

        if (currentIsPlaying) {
            cancelIdleShutdown();
            if (mediaSession != null) {
                try {
                    mediaSession.setActive(true);
                } catch (Throwable ignored) {}
            }
            acquireWakeLock();
            updateMediaMetadata();
            updatePlaybackState();
            postMediaNotification(true);
        } else {
            releaseWakeLock();
            // On Android O+ startForegroundService requires startForeground once before detaching
            if (!foregroundStarted) {
                postMediaNotification(true);
            }
            updatePlaybackState();
            detachForegroundForPause();
            scheduleIdleShutdown();
        }
    }

    private void detachForegroundForPause() {
        try {
            if (foregroundStarted) {
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH);
                foregroundStarted = false;
            }
            if (notificationManager != null && !destroyed) {
                notificationManager.notify(NOTIFICATION_ID, buildMediaNotification());
            }
        } catch (Throwable ignored) {}
    }

    private Bitmap getActiveCoverBitmap() {
        if (currentCoverUrl != null && currentCoverUrl.equals(cachedCoverUrl)) {
            return cachedCoverBitmap;
        }
        return null;
    }

    private void fetchCoverArtAsync(final String urlStr) {
        if (executor == null || executor.isShutdown()) return;
        if (!urlStr.startsWith("http://") && !urlStr.startsWith("https://")) return;

        executor.execute(() -> {
            HttpURLConnection conn = null;
            InputStream stream = null;
            try {
                String targetUrl = urlStr;
                for (int hop = 0; hop < 4; hop++) {
                    URL url = new URL(targetUrl);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setConnectTimeout(5000);
                    conn.setReadTimeout(5000);
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestProperty("User-Agent", "ECHOLITH/Android");
                    conn.connect();

                    int status = conn.getResponseCode();
                    if (status == HttpURLConnection.HTTP_MOVED_PERM
                        || status == HttpURLConnection.HTTP_MOVED_TEMP
                        || status == HttpURLConnection.HTTP_SEE_OTHER
                        || status == 307
                        || status == 308) {
                        String location = conn.getHeaderField("Location");
                        conn.disconnect();
                        conn = null;
                        if (location == null || location.trim().isEmpty()) {
                            return;
                        }
                        URL resolved = new URL(url, location.trim());
                        String proto = resolved.getProtocol();
                        if (!"http".equalsIgnoreCase(proto) && !"https".equalsIgnoreCase(proto)) {
                            return;
                        }
                        targetUrl = resolved.toString();
                        continue;
                    }

                    if (status < 200 || status >= 300) {
                        return;
                    }
                    break;
                }

                if (conn == null) {
                    return;
                }

                stream = conn.getInputStream();
                Bitmap raw = BitmapFactory.decodeStream(stream);
                if (raw == null) return;

                Bitmap finalBitmap = raw;
                int w = raw.getWidth();
                int h = raw.getHeight();
                if (w > 512 || h > 512) {
                    float scale = 512f / Math.max(w, h);
                    int targetW = Math.max(1, Math.round(w * scale));
                    int targetH = Math.max(1, Math.round(h * scale));
                    finalBitmap = Bitmap.createScaledBitmap(raw, targetW, targetH, true);
                    if (finalBitmap != raw) {
                        raw.recycle();
                    }
                }

                final Bitmap readyBitmap = finalBitmap;
                if (mainHandler != null && !destroyed) {
                    mainHandler.post(() -> {
                        if (destroyed || !urlStr.equals(currentCoverUrl)) return;
                        cachedCoverUrl = urlStr;
                        cachedCoverBitmap = readyBitmap;
                        updateMediaMetadata();
                        if (currentIsPlaying || foregroundStarted) {
                            postMediaNotification(currentIsPlaying);
                        } else if (notificationManager != null) {
                            try {
                                notificationManager.notify(NOTIFICATION_ID, buildMediaNotification());
                            } catch (Throwable ignored2) {}
                        }
                    });
                }
            } catch (Throwable ignored) {
            } finally {
                if (stream != null) {
                    try {
                        stream.close();
                    } catch (Throwable ignored) {}
                }
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Throwable ignored) {}
                }
            }
        });
    }

    private void updateMediaMetadata() {
        if (mediaSession == null) return;
        try {
            MediaMetadata.Builder builder = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, currentArtist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, currentAlbum);

            if (currentDurationMs > 0L) {
                builder.putLong(MediaMetadata.METADATA_KEY_DURATION, currentDurationMs);
            }

            Bitmap art = getActiveCoverBitmap();
            if (art != null && !art.isRecycled()) {
                builder.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
            }

            mediaSession.setMetadata(builder.build());
        } catch (Throwable ignored) {}
    }

    private void updatePlaybackState() {
        if (mediaSession == null) return;
        try {
            int state = currentIsPlaying
                ? PlaybackState.STATE_PLAYING
                : PlaybackState.STATE_PAUSED;
            float speed = currentIsPlaying ? currentPlaybackRate : 0f;
            PlaybackState playbackState = new PlaybackState.Builder()
                .setActions(SUPPORTED_ACTIONS)
                .setState(state, Math.max(0L, currentPositionMs), speed, SystemClock.elapsedRealtime())
                .build();
            mediaSession.setPlaybackState(playbackState);
        } catch (Throwable ignored) {}
    }

    private PendingIntent createServiceActionIntent(String action, int requestCode) {
        Intent intent = new Intent(this, AudioKeepAliveService.class);
        intent.setAction(action);
        int piFlags =
            PendingIntent.FLAG_UPDATE_CURRENT |
            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getService(this, requestCode, intent, piFlags);
    }

    private Notification buildMediaNotification() {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags =
            PendingIntent.FLAG_UPDATE_CURRENT |
            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, launchIntent, piFlags);

        int smallIconRes = getApplicationInfo().icon != 0
            ? getApplicationInfo().icon
            : android.R.drawable.ic_media_play;

        PendingIntent prevPi = createServiceActionIntent(ACTION_PREV, 1);
        PendingIntent togglePi = createServiceActionIntent(ACTION_TOGGLE, 2);
        PendingIntent nextPi = createServiceActionIntent(ACTION_NEXT, 3);
        PendingIntent dismissPi = createServiceActionIntent(ACTION_DISMISS, 4);

        int toggleIcon = currentIsPlaying
            ? android.R.drawable.ic_media_pause
            : android.R.drawable.ic_media_play;
        String toggleLabel = currentIsPlaying ? "Pause" : "Play";

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        builder
            .setSmallIcon(smallIconRes)
            .setContentTitle(currentTitle)
            .setContentText(currentArtist)
            .setContentIntent(contentIntent)
            .setDeleteIntent(dismissPi)
            .setOngoing(currentIsPlaying)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_TRANSPORT);

        Bitmap art = getActiveCoverBitmap();
        if (art != null && !art.isRecycled()) {
            builder.setLargeIcon(art);
        }

        builder.addAction(new Notification.Action.Builder(
            android.R.drawable.ic_media_previous,
            "Previous",
            prevPi
        ).build());
        builder.addAction(new Notification.Action.Builder(
            toggleIcon,
            toggleLabel,
            togglePi
        ).build());
        builder.addAction(new Notification.Action.Builder(
            android.R.drawable.ic_media_next,
            "Next",
            nextPi
        ).build());

        if (mediaSession != null) {
            Notification.MediaStyle mediaStyle = new Notification.MediaStyle()
                .setMediaSession(mediaSession.getSessionToken())
                .setShowActionsInCompactView(0, 1, 2);
            builder.setStyle(mediaStyle);
        }

        return builder.build();
    }

    private void postMediaNotification(boolean ensureForeground) {
        try {
            Notification notification = buildMediaNotification();
            if (ensureForeground || !foregroundStarted) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(
                        NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    );
                } else {
                    startForeground(NOTIFICATION_ID, notification);
                }
                foregroundStarted = true;
            } else if (notificationManager != null) {
                notificationManager.notify(NOTIFICATION_ID, notification);
            }
        } catch (Throwable ignored) {}
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = notificationManager;
            if (manager == null) return;
            NotificationChannel existing = manager.getNotificationChannel(CHANNEL_ID);
            if (existing != null) return;
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "ECHOLITH Audio Playback",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Keeps ECHOLITH audio playback active in the background");
            channel.setShowBadge(false);
            channel.setSound(null, null);
            manager.createNotificationChannel(channel);
        }
    }

    private void acquireWakeLock() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && wakeLock == null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MONOLITH::AudioWakeLock");
                wakeLock.setReferenceCounted(false);
            }
            if (wakeLock != null) {
                // Always acquire with a bounded safety timeout (refreshed on playback updates)
                wakeLock.acquire(WAKELOCK_SAFETY_TIMEOUT_MS);
            }
        } catch (Throwable ignored) {}
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Throwable ignored) {}
    }
}
`;
}

function buildMainActivityJava(packageName) {
  return `package ${packageName};

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkInfo;
import android.net.NetworkRequest;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.ServiceWorkerController;
import android.webkit.ServiceWorkerWebSettings;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.PluginHandle;
import java.lang.reflect.Field;
import java.util.Locale;

public class MainActivity extends BridgeActivity {

    private static final String DEFAULT_SERVER_URL = "https://echolith.web.app";
    private static final String OFFLINE_FALLBACK_BASE_URL = "https://echolith.offline/";

    private volatile boolean offlineCacheRetryAttempted = false;
    private volatile boolean isShowingOfflineErrorPage = false;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ConnectivityManager.NetworkCallback networkCallback = null;
    private OnBackPressedCallback offlineBackCallback = null;

    public final class MonolithAndroidShellBridge {

        @JavascriptInterface
        public void retryLoad() {
            runOnUiThread(() -> retryLoadFromNative());
        }
    }

    public final class MonolithAndroidMediaBridge {

        private volatile String lastMetaTitle = "";
        private volatile String lastMetaArtist = "";
        private volatile String lastMetaAlbum = "";
        private volatile String lastMetaCoverUrl = "";
        private volatile long lastMetaDurationMs = 0L;

        @JavascriptInterface
        public void updateMetadata(
            String title,
            String artist,
            String album,
            String coverUrl,
            double durationSec
        ) {
            long durationMs =
                !Double.isNaN(durationSec) && !Double.isInfinite(durationSec) && durationSec > 0
                    ? Math.round(durationSec * 1000.0)
                    : 0L;

            lastMetaTitle = title != null ? title : "";
            lastMetaArtist = artist != null ? artist : "";
            lastMetaAlbum = album != null ? album : "";
            lastMetaCoverUrl = coverUrl != null ? coverUrl : "";
            lastMetaDurationMs = durationMs;

            // Never start Foreground Service on metadata alone (e.g. cold app launch on pause)
            if (!AudioKeepAliveService.isServiceRunning()) {
                return;
            }

            Intent intent = new Intent(MainActivity.this, AudioKeepAliveService.class);
            intent.setAction(AudioKeepAliveService.ACTION_UPDATE_META);
            intent.putExtra(AudioKeepAliveService.EXTRA_TITLE, lastMetaTitle);
            intent.putExtra(AudioKeepAliveService.EXTRA_ARTIST, lastMetaArtist);
            intent.putExtra(AudioKeepAliveService.EXTRA_ALBUM, lastMetaAlbum);
            intent.putExtra(AudioKeepAliveService.EXTRA_COVER_URL, lastMetaCoverUrl);
            intent.putExtra(AudioKeepAliveService.EXTRA_DURATION_MS, lastMetaDurationMs);
            sendToAudioService(intent, false);
        }

        @JavascriptInterface
        public void updatePlaybackState(
            boolean isPlaying,
            double positionSec,
            double durationSec,
            double playbackRate
        ) {
            // Never wake or spawn a background service when paused/stopped
            if (!isPlaying && !AudioKeepAliveService.isServiceRunning()) {
                return;
            }

            long positionMs =
                !Double.isNaN(positionSec) && !Double.isInfinite(positionSec) && positionSec >= 0
                    ? Math.round(positionSec * 1000.0)
                    : 0L;
            long durationMs =
                !Double.isNaN(durationSec) && !Double.isInfinite(durationSec) && durationSec > 0
                    ? Math.round(durationSec * 1000.0)
                    : -1L;
            float rate =
                !Double.isNaN(playbackRate) && !Double.isInfinite(playbackRate) && playbackRate > 0
                    ? (float) playbackRate
                    : 1.0f;

            Intent intent = new Intent(MainActivity.this, AudioKeepAliveService.class);
            intent.setAction(AudioKeepAliveService.ACTION_UPDATE_STATE);
            intent.putExtra(AudioKeepAliveService.EXTRA_IS_PLAYING, isPlaying);
            intent.putExtra(AudioKeepAliveService.EXTRA_POSITION_MS, positionMs);
            if (durationMs >= 0L) {
                intent.putExtra(AudioKeepAliveService.EXTRA_DURATION_MS, durationMs);
            }
            intent.putExtra(AudioKeepAliveService.EXTRA_PLAYBACK_RATE, rate);

            // Attach cached track metadata when starting service on Play so notification never shows placeholder text
            if (isPlaying && !lastMetaTitle.isEmpty()) {
                intent.putExtra(AudioKeepAliveService.EXTRA_TITLE, lastMetaTitle);
                intent.putExtra(AudioKeepAliveService.EXTRA_ARTIST, lastMetaArtist);
                intent.putExtra(AudioKeepAliveService.EXTRA_ALBUM, lastMetaAlbum);
                intent.putExtra(AudioKeepAliveService.EXTRA_COVER_URL, lastMetaCoverUrl);
                if (durationMs < 0L && lastMetaDurationMs > 0L) {
                    intent.putExtra(AudioKeepAliveService.EXTRA_DURATION_MS, lastMetaDurationMs);
                }
            }

            sendToAudioService(intent, isPlaying);
        }

        @JavascriptInterface
        public void stopPlayback() {
            if (!AudioKeepAliveService.isServiceRunning()) {
                return;
            }
            try {
                stopService(new Intent(MainActivity.this, AudioKeepAliveService.class));
            } catch (Throwable ignored) {}
        }
    }

    private void sendToAudioService(Intent intent, boolean allowStartForeground) {
        try {
            if (AudioKeepAliveService.isServiceRunning()) {
                startService(intent);
            } else if (allowStartForeground) {
                ContextCompat.startForegroundService(this, intent);
            }
        } catch (Throwable ignored) {
            if (allowStartForeground || AudioKeepAliveService.isServiceRunning()) {
                try {
                    startService(intent);
                } catch (Throwable ignored2) {}
            }
        }
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                    ActivityCompat.requestPermissions(
                        this,
                        new String[] { Manifest.permission.POST_NOTIFICATIONS },
                        1002
                    );
                }
            } catch (Throwable ignored) {}
        }
    }

    @SuppressWarnings("deprecation")
    private boolean isNetworkAvailable() {
        try {
            ConnectivityManager cm =
                (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Network activeNetwork = cm.getActiveNetwork();
                if (activeNetwork == null) return false;
                NetworkCapabilities caps = cm.getNetworkCapabilities(activeNetwork);
                if (caps == null) return false;
                boolean hasInternet = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
                boolean hasTransport =
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    || caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                    || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                    || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
                return hasInternet && hasTransport;
            } else {
                NetworkInfo activeInfo = cm.getActiveNetworkInfo();
                return activeInfo != null && activeInfo.isConnected();
            }
        } catch (Throwable ignored) {
            return true;
        }
    }

    private void applyServiceWorkerCacheMode(int cacheMode) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try {
                ServiceWorkerWebSettings swSettings =
                    ServiceWorkerController.getInstance().getServiceWorkerWebSettings();
                if (swSettings != null) {
                    swSettings.setCacheMode(cacheMode);
                    swSettings.setAllowContentAccess(true);
                    swSettings.setAllowFileAccess(true);
                }
            } catch (Throwable ignored) {}
        }
    }

    private void applyWebViewOfflineCacheMode() {
        int cacheMode = isNetworkAvailable()
            ? WebSettings.LOAD_DEFAULT
            : WebSettings.LOAD_CACHE_ELSE_NETWORK;

        applyServiceWorkerCacheMode(cacheMode);

        try {
            if (this.bridge != null && this.bridge.getWebView() != null) {
                WebSettings settings = this.bridge.getWebView().getSettings();
                settings.setDomStorageEnabled(true);
                settings.setCacheMode(cacheMode);
            }
        } catch (Throwable ignored) {}
    }

    private String resolveTargetServerUrl() {
        try {
            if (this.bridge != null) {
                String configured = this.bridge.getServerUrl();
                if (configured != null && !configured.trim().isEmpty()) {
                    return configured.trim();
                }
            }
        } catch (Throwable ignored) {}
        return DEFAULT_SERVER_URL;
    }

    private void dismissNativeSplashScreen() {
        runOnUiThread(() -> {
            try {
                if (this.bridge == null) return;
                PluginHandle handle = this.bridge.getPlugin("SplashScreen");
                if (handle == null) return;
                Object pluginInstance = handle.getInstance();
                if (pluginInstance == null) return;
                Field splashField = pluginInstance.getClass().getDeclaredField("splashScreen");
                splashField.setAccessible(true);
                Object splashObj = splashField.get(pluginInstance);
                if (splashObj != null) {
                    Class<?> settingsClass = Class.forName(
                        "com.capacitorjs.plugins.splashscreen.SplashScreenSettings"
                    );
                    Object settings = settingsClass.getDeclaredConstructor().newInstance();
                    settingsClass.getMethod("setFadeOutDuration", Integer.class).invoke(settings, 220);
                    splashObj.getClass().getMethod("hide", settingsClass).invoke(splashObj, settings);
                }
            } catch (Throwable ignored) {}
        });
    }

    private void retryLoadFromNative() {
        try {
            WebView webView = this.bridge != null ? this.bridge.getWebView() : null;
            if (webView == null) return;
            isShowingOfflineErrorPage = false;
            offlineCacheRetryAttempted = false;
            if (offlineBackCallback != null) {
                offlineBackCallback.setEnabled(false);
            }
            int mode = isNetworkAvailable()
                ? WebSettings.LOAD_DEFAULT
                : WebSettings.LOAD_CACHE_ELSE_NETWORK;
            applyServiceWorkerCacheMode(mode);
            webView.getSettings().setCacheMode(mode);
            webView.stopLoading();
            webView.loadUrl(resolveTargetServerUrl());
        } catch (Throwable ignored) {}
    }

    private String buildOfflineFallbackHtml(String targetUrl) {
        String safeUrl = targetUrl != null ? targetUrl.replace("'", "") : DEFAULT_SERVER_URL;
        return "<!DOCTYPE html>"
            + "<html lang='ru'><head><meta charset='utf-8'/>"
            + "<meta name='viewport' content='width=device-width,initial-scale=1,viewport-fit=cover'/>"
            + "<title>ECHOLITH</title>"
            + "<style>"
            + "*{box-sizing:border-box;-webkit-tap-highlight-color:transparent;}"
            + "html,body{margin:0;padding:0;width:100%;height:100%;background:#09090d;color:#ffffff;"
            + "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;"
            + "display:flex;align-items:center;justify-content:center;user-select:none;overflow:hidden;}"
            + ".wrap{width:100%;max-width:360px;padding:28px 24px;margin:20px;border-radius:24px;"
            + "background:rgba(17,17,23,0.92);border:1px solid rgba(255,255,255,0.12);"
            + "box-shadow:0 24px 60px rgba(0,0,0,0.75);text-align:center;}"
            + ".logo{width:56px;height:56px;margin:0 auto 18px;border-radius:14px;background:#ffffff;"
            + "color:#09090d;display:flex;align-items:center;justify-content:center;"
            + "box-shadow:0 0 28px rgba(255,255,255,0.16);}"
            + ".logo svg{width:32px;height:32px;display:block;}"
            + ".brand{font-size:11px;letter-spacing:0.28em;text-transform:uppercase;color:rgba(255,255,255,0.45);"
            + "font-family:ui-monospace,SFMono-Regular,Menlo,monospace;margin-bottom:10px;}"
            + "h1{margin:0 0 8px;font-size:21px;font-weight:800;letter-spacing:-0.02em;color:#ffffff;}"
            + "p{margin:0 0 6px;font-size:13px;line-height:1.5;color:rgba(255,255,255,0.62);}"
            + ".sub{margin:0 0 22px;font-size:12px;line-height:1.45;color:rgba(255,255,255,0.42);}"
            + ".btn{width:100%;height:46px;border:0;border-radius:14px;background:#ffffff;color:#09090d;"
            + "font-size:13px;font-weight:700;letter-spacing:0.04em;cursor:pointer;"
            + "display:inline-flex;align-items:center;justify-content:center;gap:8px;}"
            + ".btn:active{transform:scale(0.97);opacity:0.9;}"
            + ".btn:disabled{opacity:0.65;}"
            + ".status{margin-top:14px;font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;"
            + "color:rgba(255,255,255,0.42);min-height:16px;}"
            + "</style></head><body>"
            + "<div class='wrap'>"
            + "<div class='logo' aria-hidden='true'>"
            + "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512' fill='currentColor'>"
            + "<rect x='116' y='100' width='76' height='312'/>"
            + "<rect x='192' y='100' width='96' height='14'/>"
            + "<rect x='192' y='121' width='132' height='14'/>"
            + "<rect x='192' y='142' width='168' height='14'/>"
            + "<rect x='192' y='163' width='204' height='14'/>"
            + "<rect x='192' y='217' width='96' height='14'/>"
            + "<rect x='192' y='238' width='132' height='14'/>"
            + "<rect x='192' y='259' width='168' height='14'/>"
            + "<rect x='192' y='280' width='204' height='14'/>"
            + "<rect x='192' y='335' width='96' height='14'/>"
            + "<rect x='192' y='356' width='132' height='14'/>"
            + "<rect x='192' y='377' width='168' height='14'/>"
            + "<rect x='192' y='398' width='204' height='14'/>"
            + "</svg></div>"
            + "<div class='brand'>ECHOLITH</div>"
            + "<h1 id='t'>Нет соединения / No Connection</h1>"
            + "<p id='d1'>Проверьте интернет или мобильную сеть.</p>"
            + "<p class='sub' id='d2'>Check your Wi-Fi or mobile data. ECHOLITH will reconnect automatically once online.</p>"
            + "<button class='btn' id='retryBtn' type='button'>Повторить / Retry</button>"
            + "<div class='status' id='st'></div>"
            + "</div>"
            + "<script>"
            + "(function(){"
            + "var lang=(navigator.language||'').toLowerCase();"
            + "var isRu=lang.indexOf('ru')===0;"
            + "var isUk=lang.indexOf('uk')===0;"
            + "var t=document.getElementById('t');"
            + "var d1=document.getElementById('d1');"
            + "var d2=document.getElementById('d2');"
            + "var btn=document.getElementById('retryBtn');"
            + "var st=document.getElementById('st');"
            + "if(isUk){"
            + "t.textContent='Немає з\u2019єднання';"
            + "d1.textContent='Перевірте інтернет або мобільну мережу.';"
            + "d2.textContent='No Connection · ECHOLITH підключиться автоматично, коли мережа повернеться.';"
            + "btn.textContent='Повторити';"
            + "}else if(isRu){"
            + "t.textContent='Нет соединения';"
            + "d1.textContent='Проверьте интернет или мобильную сеть.';"
            + "d2.textContent='No Connection · ECHOLITH подключится автоматически, когда связь вернётся.';"
            + "btn.textContent='Повторить';"
            + "}else{"
            + "t.textContent='No Connection';"
            + "d1.textContent='Check your Wi-Fi or mobile network.';"
            + "d2.textContent='Нет соединения · ECHOLITH will reconnect automatically when back online.';"
            + "btn.textContent='Retry';"
            + "}"
            + "var busy=false;"
            + "function doRetry(){"
            + "if(busy)return;"
            + "busy=true;"
            + "btn.disabled=true;"
            + "st.textContent=isUk?'Підключення...':(isRu?'Подключение...':'Reconnecting...');"
            + "try{"
            + "if(window.MonolithAndroidShell&&typeof window.MonolithAndroidShell.retryLoad==='function'){"
            + "window.MonolithAndroidShell.retryLoad();"
            + "return;"
            + "}"
            + "}catch(e){}"
            + "window.location.replace('" + safeUrl + "');"
            + "}"
            + "btn.addEventListener('click',doRetry);"
            + "window.addEventListener('online',function(){setTimeout(doRetry,500);});"
            + "})();"
            + "</script></body></html>";
    }

    private void showBrandedOfflineScreen(WebView view) {
        if (view == null) return;
        isShowingOfflineErrorPage = true;
        if (offlineBackCallback != null) {
            offlineBackCallback.setEnabled(true);
        }
        dismissNativeSplashScreen();
        String html = buildOfflineFallbackHtml(resolveTargetServerUrl());
        view.post(() -> {
            try {
                view.stopLoading();
                view.loadDataWithBaseURL(
                    OFFLINE_FALLBACK_BASE_URL,
                    html,
                    "text/html",
                    "UTF-8",
                    null
                );
            } catch (Throwable ignored) {}
        });
    }

    private void registerNetworkAutoRetryCallback() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return;
        try {
            ConnectivityManager cm =
                (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return;
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    if (!isShowingOfflineErrorPage) return;
                    mainHandler.postDelayed(() -> {
                        if (isShowingOfflineErrorPage && isNetworkAvailable()) {
                            retryLoadFromNative();
                        }
                    }, 600L);
                }
            };
            NetworkRequest req = new NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build();
            cm.registerNetworkCallback(req, networkCallback);
        } catch (Throwable ignored) {
            networkCallback = null;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Configure ServiceWorker offline cache mode BEFORE BridgeActivity triggers initial remote load
        int initialCacheMode = isNetworkAvailable()
            ? WebSettings.LOAD_DEFAULT
            : WebSettings.LOAD_CACHE_ELSE_NETWORK;
        applyServiceWorkerCacheMode(initialCacheMode);

        registerPlugin(MonolithUpdaterPlugin.class);
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(EdgeLockPlugin.class);
        super.onCreate(savedInstanceState);

        requestNotificationPermissionIfNeeded();
        // AudioKeepAliveService starts lazily ONLY when real playback begins (zero idle battery/pill overhead)

        try {
            if (this.bridge != null && this.bridge.getWebView() != null) {
                WebView webView = this.bridge.getWebView();
                webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
                WebSettings settings = webView.getSettings();
                settings.setMediaPlaybackRequiresUserGesture(false);
                settings.setDomStorageEnabled(true);
                settings.setJavaScriptEnabled(true);
                settings.setCacheMode(initialCacheMode);
                webView.addJavascriptInterface(
                    new MonolithAndroidMediaBridge(),
                    "MonolithAndroidMedia"
                );
                webView.addJavascriptInterface(
                    new MonolithAndroidShellBridge(),
                    "MonolithAndroidShell"
                );

                // Intercept main-frame load errors: retry from cache once, then render branded Neo-Noir offline screen
                this.bridge.setWebViewClient(new BridgeWebViewClient(this.bridge) {
                    @Override
                    public void onReceivedError(
                        WebView view,
                        WebResourceRequest request,
                        WebResourceError error
                    ) {
                        if (request == null || !request.isForMainFrame()) {
                            super.onReceivedError(view, request, error);
                            return;
                        }

                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && error != null) {
                            if (error.getErrorCode() == WebViewClient.ERROR_UNSUPPORTED_SCHEME) {
                                super.onReceivedError(view, request, error);
                                return;
                            }
                        }

                        String failingUrl = request.getUrl() != null ? request.getUrl().toString() : "";
                        if (failingUrl.startsWith(OFFLINE_FALLBACK_BASE_URL) || "about:blank".equals(failingUrl)) {
                            return;
                        }

                        if (!offlineCacheRetryAttempted) {
                            offlineCacheRetryAttempted = true;
                            try {
                                applyServiceWorkerCacheMode(WebSettings.LOAD_CACHE_ELSE_NETWORK);
                                view.getSettings().setCacheMode(WebSettings.LOAD_CACHE_ELSE_NETWORK);
                                String targetUrl = failingUrl.startsWith("http")
                                    ? failingUrl
                                    : resolveTargetServerUrl();
                                view.post(() -> {
                                    try {
                                        view.stopLoading();
                                        view.loadUrl(targetUrl);
                                    } catch (Throwable ignored2) {}
                                });
                                return;
                            } catch (Throwable ignored) {}
                        }

                        showBrandedOfflineScreen(view);
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        super.onPageFinished(view, url);
                        if (url != null
                            && (url.startsWith("https://") || url.startsWith("http://"))
                            && !url.startsWith(OFFLINE_FALLBACK_BASE_URL)) {
                            isShowingOfflineErrorPage = false;
                            offlineCacheRetryAttempted = false;
                            if (offlineBackCallback != null) {
                                offlineBackCallback.setEnabled(false);
                            }
                        }
                    }
                });

                if (initialCacheMode == WebSettings.LOAD_CACHE_ELSE_NETWORK) {
                    // Ensure initial load honors LOAD_CACHE_ELSE_NETWORK if started before WebSettings took effect
                    webView.post(() -> {
                        try {
                            applyWebViewOfflineCacheMode();
                            String curUrl = webView.getUrl();
                            if (curUrl == null || curUrl.isEmpty() || "about:blank".equals(curUrl)) {
                                String serverUrl = bridge != null ? bridge.getServerUrl() : null;
                                if (serverUrl != null && !serverUrl.isEmpty()) {
                                    webView.loadUrl(serverUrl);
                                }
                            }
                        } catch (Throwable ignored2) {}
                    });
                }
            }
        } catch (Throwable ignored) {}

        AudioKeepAliveService.setMediaCommandListener((action, positionSec) -> runOnUiThread(() -> {
            try {
                WebView webView = bridge != null ? bridge.getWebView() : null;
                if (webView == null) return;
                String safeAction = action != null
                    ? action.replaceAll("[^a-zA-Z0-9_-]", "")
                    : "";
                String posExpr = positionSec >= 0
                    ? String.format(Locale.US, "%.3f", positionSec)
                    : "null";
                String js = "window.dispatchEvent(new CustomEvent('monolith-native-media', { detail: { action: '"
                    + safeAction
                    + "', position: "
                    + posExpr
                    + " } }))";
                webView.evaluateJavascript(js, null);
            } catch (Throwable ignored) {}
        }));

        // Only intercept Back natively when the offline fallback HTML screen is displayed;
        // during normal operation @capacitor/app handles Back via the JS priority stack in page.tsx.
        this.offlineBackCallback = new OnBackPressedCallback(false) {
            @Override
            public void handleOnBackPressed() {
                moveTaskToBack(true);
            }
        };
        getOnBackPressedDispatcher().addCallback(this, this.offlineBackCallback);

        registerNetworkAutoRetryCallback();

        // Native safety valve: never allow launchAutoHide:false SplashScreen to hang forever on stalled networks
        mainHandler.postDelayed(this::dismissNativeSplashScreen, 4500L);
    }

    @Override
    public void onResume() {
        super.onResume();
        if (isShowingOfflineErrorPage && isNetworkAvailable()) {
            retryLoadFromNative();
            return;
        }
        applyWebViewOfflineCacheMode();
    }

    @Override
    public void onDestroy() {
        AudioKeepAliveService.setMediaCommandListener(null);
        if (isFinishing() && AudioKeepAliveService.isServiceRunning()) {
            try {
                stopService(new Intent(this, AudioKeepAliveService.class));
            } catch (Throwable ignored) {}
        }
        mainHandler.removeCallbacksAndMessages(null);
        if (networkCallback != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try {
                ConnectivityManager cm =
                    (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    cm.unregisterNetworkCallback(networkCallback);
                }
            } catch (Throwable ignored) {}
            networkCallback = null;
        }
        super.onDestroy();
    }
}
`;
}

function buildMonolithUpdaterPluginJava(packageName) {
  return `package ${packageName};

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "MonolithUpdater")
public class MonolithUpdaterPlugin extends Plugin {
    private static final String[] ALLOWED_PREFIXES = new String[] {
        "https://github.com/FeriKO-tech/echolith-releases/releases/download/",
        "https://github.com/FeriKO-tech/monolith-releases/releases/download/"
    };

    private static boolean isTrustedReleaseUrl(String url) {
        if (url == null) return false;
        for (String prefix : ALLOWED_PREFIXES) {
            if (url.startsWith(prefix)) {
                return true;
            }
        }
        return false;
    }
    private static final int MAX_REDIRECTS = 6;
    private static final ExecutorService DOWNLOAD_EXECUTOR =
        Executors.newSingleThreadExecutor();
    private static final AtomicBoolean isDownloading = new AtomicBoolean(false);

    private void emitProgress(int percent) {
        JSObject data = new JSObject();
        data.put("percent", Math.max(0, Math.min(100, percent)));
        notifyListeners("downloadProgress", data);
    }

    @PluginMethod
    @SuppressWarnings("deprecation")
    public void getAppVersion(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageManager pm = ctx.getPackageManager();
            String pkgName = ctx.getPackageName();
            PackageInfo info = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                ? pm.getPackageInfo(pkgName, PackageManager.PackageInfoFlags.of(0))
                : pm.getPackageInfo(pkgName, 0);
            String versionName = info.versionName != null ? info.versionName : "1.0.0";
            long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? info.getLongVersionCode()
                : (long) info.versionCode;
            JSObject result = new JSObject();
            result.put("versionName", versionName);
            result.put("versionCode", versionCode);
            call.resolve(result);
        } catch (Throwable err) {
            call.reject("Failed to read app version: " + err.getMessage());
        }
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        String rawUrl = call.getString("url");
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("Missing APK download URL");
            return;
        }

        final String trimmedUrl = rawUrl.trim();
        if (!isTrustedReleaseUrl(trimmedUrl)
            || !trimmedUrl.toLowerCase(Locale.US).endsWith(".apk")) {
            call.reject("Blocked: update URL is outside the trusted ECHOLITH release host");
            return;
        }

        final Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && !ctx.getPackageManager().canRequestPackageInstalls()) {
            Intent settingsIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + ctx.getPackageName())
            );
            settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(settingsIntent);

            JSObject result = new JSObject();
            result.put("status", "permission_required");
            call.resolve(result);
            return;
        }

        if (!isDownloading.compareAndSet(false, true)) {
            call.reject("An APK update download is already in progress");
            return;
        }

        try {
        DOWNLOAD_EXECUTOR.execute(() -> {
            HttpURLConnection connection = null;
            File cacheDir = ctx.getCacheDir();
            File apkFile = new File(cacheDir, "monolith-update.apk");
            File tmpFile = new File(cacheDir, "monolith-update.apk.part");

            try {
                if (tmpFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }

                emitProgress(0);

                String currentUrl = trimmedUrl;
                for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
                    URL target = new URL(currentUrl);
                    if (!"https".equalsIgnoreCase(target.getProtocol())) {
                        throw new IOException("Blocked non-HTTPS redirect");
                    }

                    connection = (HttpURLConnection) target.openConnection();
                    connection.setInstanceFollowRedirects(false);
                    connection.setConnectTimeout(15000);
                    connection.setReadTimeout(30000);
                    connection.setRequestProperty("User-Agent", "ECHOLITH-Android-Updater/2.0");
                    connection.connect();

                    int status = connection.getResponseCode();
                    if (status == HttpURLConnection.HTTP_MOVED_PERM
                        || status == HttpURLConnection.HTTP_MOVED_TEMP
                        || status == HttpURLConnection.HTTP_SEE_OTHER
                        || status == 307
                        || status == 308) {
                        String location = connection.getHeaderField("Location");
                        connection.disconnect();
                        connection = null;
                        if (location == null || location.trim().isEmpty()) {
                            throw new IOException("Redirect response missing Location header");
                        }
                        currentUrl = new URL(target, location.trim()).toString();
                        continue;
                    }

                    if (status < 200 || status >= 300) {
                        throw new IOException("Update server returned HTTP " + status);
                    }
                    break;
                }

                if (connection == null) {
                    throw new IOException("Too many redirects while downloading APK");
                }

                long totalBytes = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                    ? connection.getContentLengthLong()
                    : connection.getContentLength();

                try (InputStream in = new BufferedInputStream(connection.getInputStream());
                     FileOutputStream out = new FileOutputStream(tmpFile)) {
                    byte[] buffer = new byte[16384];
                    long downloaded = 0L;
                    int lastPercent = 0;
                    long lastEmitMs = System.currentTimeMillis();
                    int read;

                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        downloaded += read;

                        int percent = totalBytes > 0
                            ? (int) Math.min(100L, (downloaded * 100L) / totalBytes)
                            : 0;
                        long now = System.currentTimeMillis();
                        if (percent != lastPercent || (now - lastEmitMs) >= 200L) {
                            lastPercent = percent;
                            lastEmitMs = now;
                            emitProgress(percent);
                        }
                    }
                    out.flush();
                }

                if (apkFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    apkFile.delete();
                }
                if (!tmpFile.renameTo(apkFile)) {
                    throw new IOException("Failed to finalize downloaded APK");
                }

                emitProgress(100);

                Uri apkUri = FileProvider.getUriForFile(
                    ctx,
                    ctx.getPackageName() + ".fileprovider",
                    apkFile
                );
                Intent installIntent = new Intent(Intent.ACTION_VIEW);
                installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                installIntent.setFlags(
                    Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK
                );
                ctx.startActivity(installIntent);

                JSObject result = new JSObject();
                result.put("status", "installer_launched");
                call.resolve(result);
            } catch (Throwable err) {
                if (tmpFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }
                String msg = err.getMessage() != null
                    ? err.getMessage()
                    : err.getClass().getSimpleName();
                call.reject("APK update failed: " + msg);
            } finally {
                if (connection != null) {
                    try {
                        connection.disconnect();
                    } catch (Throwable ignored) {}
                }
                isDownloading.set(false);
            }
        });
        } catch (Throwable submitErr) {
            isDownloading.set(false);
            call.reject("Failed to schedule APK download: " + submitErr.getMessage());
        }
    }
}
`;
}

function buildAppUpdaterPluginJava(packageName) {
  return `package ${packageName};

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {
    private static final String[] ALLOWED_PREFIXES = new String[] {
        "https://github.com/FeriKO-tech/echolith-releases/releases/download/",
        "https://github.com/FeriKO-tech/monolith-releases/releases/download/"
    };

    private static boolean isTrustedReleaseUrl(String url) {
        if (url == null) return false;
        for (String prefix : ALLOWED_PREFIXES) {
            if (url.startsWith(prefix)) {
                return true;
            }
        }
        return false;
    }
    private static final String APK_FILE_NAME = "echolith-update.apk";
    private static final int MAX_REDIRECTS = 6;
    private static final ExecutorService DOWNLOAD_EXECUTOR =
        Executors.newSingleThreadExecutor();
    private static final AtomicBoolean isDownloading = new AtomicBoolean(false);

    private void emitProgress(int percent, long downloadedBytes, long totalBytes) {
        JSObject data = new JSObject();
        data.put("percent", Math.max(0, Math.min(100, percent)));
        data.put("downloadedBytes", Math.max(0L, downloadedBytes));
        data.put("totalBytes", Math.max(0L, totalBytes));
        notifyListeners("downloadProgress", data);
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String rawUrl = call.getString("url");
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("Missing APK download URL");
            return;
        }

        final String trimmedUrl = rawUrl.trim();
        if (!isTrustedReleaseUrl(trimmedUrl)
            || !trimmedUrl.toLowerCase(Locale.US).endsWith(".apk")) {
            call.reject("Blocked: update URL is outside the trusted ECHOLITH release host");
            return;
        }

        if (!isDownloading.compareAndSet(false, true)) {
            call.reject("An APK update download is already in progress");
            return;
        }

        final Context ctx = getContext().getApplicationContext();

        try {
            DOWNLOAD_EXECUTOR.execute(() -> {
                HttpURLConnection connection = null;
                File cacheDir = ctx.getCacheDir();
                File apkFile = new File(cacheDir, APK_FILE_NAME);
                File tmpFile = new File(cacheDir, APK_FILE_NAME + ".part");

                try {
                    if (tmpFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        tmpFile.delete();
                    }

                    emitProgress(0, 0L, 0L);

                    String currentUrl = trimmedUrl;
                    for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
                        URL target = new URL(currentUrl);
                        if (!"https".equalsIgnoreCase(target.getProtocol())) {
                            throw new IOException("Blocked non-HTTPS redirect");
                        }

                        connection = (HttpURLConnection) target.openConnection();
                        connection.setInstanceFollowRedirects(false);
                        connection.setConnectTimeout(15000);
                        connection.setReadTimeout(30000);
                        connection.setRequestProperty("User-Agent", "ECHOLITH-Android-Updater/3.1");
                        connection.setRequestProperty("Accept", "application/octet-stream");
                        connection.connect();

                        int status = connection.getResponseCode();
                        if (status == HttpURLConnection.HTTP_MOVED_PERM
                            || status == HttpURLConnection.HTTP_MOVED_TEMP
                            || status == HttpURLConnection.HTTP_SEE_OTHER
                            || status == 307
                            || status == 308) {
                            String location = connection.getHeaderField("Location");
                            connection.disconnect();
                            connection = null;
                            if (location == null || location.trim().isEmpty()) {
                                throw new IOException("Redirect response missing Location header");
                            }
                            currentUrl = new URL(target, location.trim()).toString();
                            continue;
                        }

                        if (status < 200 || status >= 300) {
                            throw new IOException("Update server returned HTTP " + status);
                        }
                        break;
                    }

                    if (connection == null) {
                        throw new IOException("Too many redirects while downloading APK");
                    }

                    long rawLength = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                        ? connection.getContentLengthLong()
                        : connection.getContentLength();
                    long totalBytes = Math.max(0L, rawLength);

                    long downloaded = 0L;
                    try (InputStream in = new BufferedInputStream(connection.getInputStream());
                         FileOutputStream out = new FileOutputStream(tmpFile)) {
                        byte[] buffer = new byte[16384];
                        int lastPercent = 0;
                        long lastEmitMs = System.currentTimeMillis();
                        int read;

                        emitProgress(0, 0L, totalBytes);

                        while ((read = in.read(buffer)) != -1) {
                            out.write(buffer, 0, read);
                            downloaded += read;

                            int percent = totalBytes > 0
                                ? (int) Math.min(100L, (downloaded * 100L) / totalBytes)
                                : 0;
                            long now = System.currentTimeMillis();
                            if (percent != lastPercent || (now - lastEmitMs) >= 180L) {
                                lastPercent = percent;
                                lastEmitMs = now;
                                emitProgress(percent, downloaded, totalBytes);
                            }
                        }
                        out.flush();
                    }

                    if (apkFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        apkFile.delete();
                    }
                    if (!tmpFile.renameTo(apkFile)) {
                        throw new IOException("Failed to finalize downloaded APK");
                    }

                    emitProgress(100, downloaded, Math.max(totalBytes, downloaded));

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                        && !ctx.getPackageManager().canRequestPackageInstalls()) {
                        Intent settingsIntent = new Intent(
                            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + ctx.getPackageName())
                        );
                        settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        ctx.startActivity(settingsIntent);

                        JSObject result = new JSObject();
                        result.put("needsPermission", true);
                        result.put("status", "permission_required");
                        call.resolve(result);
                        return;
                    }

                    Uri apkUri = FileProvider.getUriForFile(
                        ctx,
                        ctx.getPackageName() + ".fileprovider",
                        apkFile
                    );
                    Intent installIntent = new Intent(Intent.ACTION_VIEW);
                    installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                    installIntent.setFlags(
                        Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK
                    );
                    ctx.startActivity(installIntent);

                    JSObject result = new JSObject();
                    result.put("needsPermission", false);
                    result.put("status", "installer_launched");
                    call.resolve(result);
                } catch (Throwable err) {
                    if (tmpFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        tmpFile.delete();
                    }
                    String msg = err.getMessage() != null
                        ? err.getMessage()
                        : err.getClass().getSimpleName();
                    call.reject("APK update failed: " + msg);
                } finally {
                    if (connection != null) {
                        try {
                            connection.disconnect();
                        } catch (Throwable ignored) {}
                    }
                    isDownloading.set(false);
                }
            });
        } catch (Throwable submitErr) {
            isDownloading.set(false);
            call.reject("Failed to schedule APK download: " + submitErr.getMessage());
        }
    }
}
`;
}

function buildEdgeLockPluginJava(packageName) {
  return `package ${packageName};

import android.app.Activity;
import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Build;
import android.os.PowerManager;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "EdgeLock")
public class EdgeLockPlugin extends Plugin {
    private static final String PROXIMITY_LOCK_TAG = "ECHOLITH::EdgeProximityWakeLock";

    private final Object lock = new Object();
    private SensorManager sensorManager;
    private Sensor proximitySensor;
    private SensorEventListener proximityListener;
    private PowerManager.WakeLock proximityWakeLock;

    private volatile boolean edgeActive = false;
    private volatile boolean showWhenLockedActive = false;
    private volatile boolean proximityNear = false;
    private boolean hasSavedCutoutMode = false;
    private int savedCutoutMode = 0;

    @PluginMethod
    public void setLockscreenMode(PluginCall call) {
        final boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        final boolean showWhenLocked =
            enabled && Boolean.TRUE.equals(call.getBoolean("showWhenLocked", enabled));

        edgeActive = enabled;
        showWhenLockedActive = showWhenLocked;

        final Activity activity = getActivity();
        if (activity == null) {
            if (!enabled) {
                proximityNear = false;
                disableProximityGuard();
            }
            call.resolve();
            return;
        }

        activity.runOnUiThread(() -> {
            try {
                applyWindowFlags(activity, enabled, showWhenLocked);
                if (enabled) {
                    enableProximityGuard(activity.getApplicationContext());
                } else {
                    proximityNear = false;
                    disableProximityGuard();
                }
            } catch (Throwable ignored) {
                if (!enabled) {
                    proximityNear = false;
                    disableProximityGuard();
                }
            }
            call.resolve();
        });
    }

    @SuppressWarnings("deprecation")
    private void applyWindowFlags(Activity activity, boolean enabled, boolean showWhenLocked) {
        Window window = activity.getWindow();
        if (window == null) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            activity.setShowWhenLocked(showWhenLocked);
            activity.setTurnScreenOn(false);
        } else {
            if (showWhenLocked) {
                window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED);
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED);
            }
        }

        if (enabled) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams attrs = window.getAttributes();
            if (attrs != null) {
                if (enabled) {
                    if (!hasSavedCutoutMode) {
                        savedCutoutMode = attrs.layoutInDisplayCutoutMode;
                        hasSavedCutoutMode = true;
                    }
                    attrs.layoutInDisplayCutoutMode =
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                    window.setAttributes(attrs);
                } else if (hasSavedCutoutMode) {
                    attrs.layoutInDisplayCutoutMode = savedCutoutMode;
                    hasSavedCutoutMode = false;
                    window.setAttributes(attrs);
                }
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                if (enabled) {
                    controller.hide(
                        WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars()
                    );
                    controller.setSystemBarsBehavior(
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    );
                } else {
                    controller.show(
                        WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars()
                    );
                }
            }
        } else {
            View decorView = window.getDecorView();
            if (decorView != null) {
                if (enabled) {
                    decorView.setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                    );
                } else {
                    decorView.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
                }
            }
        }
    }

    private void enableProximityGuard(Context appContext) {
        if (appContext == null) return;
        synchronized (lock) {
            try {
                if (proximityWakeLock == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    PowerManager pm = (PowerManager) appContext.getSystemService(Context.POWER_SERVICE);
                    if (pm != null && pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
                        proximityWakeLock = pm.newWakeLock(
                            PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK,
                            PROXIMITY_LOCK_TAG
                        );
                        proximityWakeLock.setReferenceCounted(false);
                    }
                }
                if (proximityWakeLock == null) {
                    return;
                }
                if (sensorManager == null) {
                    sensorManager = (SensorManager) appContext.getSystemService(Context.SENSOR_SERVICE);
                }
                if (sensorManager == null) {
                    return;
                }
                if (proximitySensor == null) {
                    proximitySensor = sensorManager.getDefaultSensor(Sensor.TYPE_PROXIMITY);
                }
                if (proximitySensor == null) {
                    return;
                }
                if (proximityListener == null) {
                    final float maxRange = proximitySensor.getMaximumRange();
                    proximityListener = new SensorEventListener() {
                        @Override
                        public void onSensorChanged(SensorEvent event) {
                            if (event == null || event.values == null || event.values.length == 0) {
                                return;
                            }
                            float distance = event.values[0];
                            boolean isNear = distance < maxRange && distance < 5.0f;
                            proximityNear = isNear;
                            if (isNear && edgeActive) {
                                acquireProximityWakeLock();
                            } else {
                                releaseProximityWakeLock(true);
                            }
                        }

                        @Override
                        public void onAccuracyChanged(Sensor sensor, int accuracy) {
                            // No-op
                        }
                    };
                    sensorManager.registerListener(
                        proximityListener,
                        proximitySensor,
                        SensorManager.SENSOR_DELAY_NORMAL
                    );
                }
            } catch (Throwable ignored) {}
        }
    }

    private void acquireProximityWakeLock() {
        synchronized (lock) {
            try {
                if (proximityWakeLock != null && !proximityWakeLock.isHeld()) {
                    proximityWakeLock.acquire();
                }
            } catch (Throwable ignored) {}
        }
    }

    private void releaseProximityWakeLock(boolean waitForNoProximity) {
        synchronized (lock) {
            try {
                if (proximityWakeLock != null && proximityWakeLock.isHeld()) {
                    if (waitForNoProximity && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                        proximityWakeLock.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY);
                    } else {
                        proximityWakeLock.release();
                    }
                }
            } catch (Throwable ignored) {}
        }
    }

    private void disableProximityGuard() {
        synchronized (lock) {
            if (sensorManager != null && proximityListener != null) {
                try {
                    sensorManager.unregisterListener(proximityListener);
                } catch (Throwable ignored) {}
            }
            proximityListener = null;
            releaseProximityWakeLock(false);
        }
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (!edgeActive) return;
        final Activity activity = getActivity();
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            try {
                if (edgeActive) {
                    applyWindowFlags(activity, true, showWhenLockedActive);
                    enableProximityGuard(activity.getApplicationContext());
                }
            } catch (Throwable ignored) {}
        });
    }

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        // Release sensor only when backgrounded outside lockscreen mode and not actively covered in a pocket
        if (edgeActive && !showWhenLockedActive && !proximityNear) {
            disableProximityGuard();
        }
    }

    @Override
    protected void handleOnDestroy() {
        edgeActive = false;
        showWhenLockedActive = false;
        proximityNear = false;
        disableProximityGuard();
        super.handleOnDestroy();
    }
}
`;
}

function patchAndroidManifest(manifestPath, packageName) {
  let xml = fs.readFileSync(manifestPath, 'utf8');

  const requiredPermissions = [
    'android.permission.INTERNET',
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.WAKE_LOCK',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.REQUEST_INSTALL_PACKAGES',
    'android.permission.RECORD_AUDIO',
    'android.permission.MODIFY_AUDIO_SETTINGS',
  ];

  const missingPermissions = requiredPermissions.filter(
    (perm) => !xml.includes(`android:name="${perm}"`)
  );

  if (missingPermissions.length > 0) {
    const permTags = missingPermissions
      .map((perm) => `    <uses-permission android:name="${perm}" />`)
      .join('\n');
    if (xml.includes('</manifest>')) {
      xml = xml.replace('</manifest>', `${permTags}\n</manifest>`);
    }
  }

  // Android 11+ (API 30+) package visibility query required for SpeechRecognizer.isRecognitionAvailable()
  if (!xml.includes('android.speech.RecognitionService')) {
    const recognitionIntentTag =
      `        <intent>\n` +
      `            <action android:name="android.speech.RecognitionService" />\n` +
      `        </intent>`;
    if (xml.includes('</queries>')) {
      xml = xml.replace('</queries>', `${recognitionIntentTag}\n    </queries>`);
    } else if (xml.includes('</manifest>')) {
      const queriesBlock = `    <queries>\n${recognitionIntentTag}\n    </queries>`;
      xml = xml.replace('</manifest>', `${queriesBlock}\n</manifest>`);
    }
  }

  const serviceClassName = `${packageName}.AudioKeepAliveService`;
  if (!xml.includes(serviceClassName) && !xml.includes('.AudioKeepAliveService')) {
    const serviceTag =
      `        <service\n` +
      `            android:name="${serviceClassName}"\n` +
      `            android:foregroundServiceType="mediaPlayback"\n` +
      `            android:stopWithTask="true"\n` +
      `            android:exported="false" />`;
    if (xml.includes('</application>')) {
      xml = xml.replace('</application>', `\n${serviceTag}\n    </application>`);
    }
  } else if (!xml.includes('android:stopWithTask')) {
    xml = xml.replace(
      /(<service\b[^>]*AudioKeepAliveService[^>]*?)(\/?>)/,
      '$1\n            android:stopWithTask="true" $2'
    );
  }

  const hasFileProvider = /<provider\b[^>]*android:name=["']androidx\.core\.content\.FileProvider["'][^>]*>/i.test(
    xml
  );
  if (!hasFileProvider && xml.includes('</application>')) {
    const providerTag =
      `        <provider\n` +
      `            android:name="androidx.core.content.FileProvider"\n` +
      `            android:authorities="\${applicationId}.fileprovider"\n` +
      `            android:exported="false"\n` +
      `            android:grantUriPermissions="true">\n` +
      `            <meta-data\n` +
      `                android:name="android.support.FILE_PROVIDER_PATHS"\n` +
      `                android:resource="@xml/file_paths" />\n` +
      `        </provider>`;
    xml = xml.replace('</application>', `\n${providerTag}\n    </application>`);
  }

  fs.writeFileSync(manifestPath, xml, 'utf8');
}

function ensureAndroidFilePathsXml(resDir) {
  const xmlDir = path.join(resDir, 'xml');
  fs.mkdirSync(xmlDir, { recursive: true });
  const filePathsXmlPath = path.join(xmlDir, 'file_paths.xml');

  const requiredEntries = [
    {
      name: 'my_cache_images',
      tag: 'cache-path',
      line: '    <cache-path name="my_cache_images" path="." />',
    },
    {
      name: 'apk_cache',
      tag: 'cache-path',
      line: '    <cache-path name="apk_cache" path="." />',
    },
    {
      name: 'my_files',
      tag: 'files-path',
      line: '    <files-path name="my_files" path="." />',
    },
  ];

  let xml = fs.existsSync(filePathsXmlPath)
    ? fs.readFileSync(filePathsXmlPath, 'utf8')
    : `<?xml version="1.0" encoding="utf-8"?>\n<paths xmlns:android="http://schemas.android.com/apk/res/android">\n</paths>\n`;

  const missingLines = requiredEntries
    .filter((entry) => !new RegExp(`<${entry.tag}\\b[^>]*name=["']${entry.name}["']`, 'i').test(xml))
    .map((entry) => entry.line);

  if (missingLines.length > 0) {
    if (xml.includes('</paths>')) {
      xml = xml.replace('</paths>', `${missingLines.join('\n')}\n</paths>`);
    } else {
      xml =
        `<?xml version="1.0" encoding="utf-8"?>\n` +
        `<paths xmlns:android="http://schemas.android.com/apk/res/android">\n` +
        `${requiredEntries.map((e) => e.line).join('\n')}\n` +
        `</paths>\n`;
    }
    fs.writeFileSync(filePathsXmlPath, xml, 'utf8');
  } else if (!fs.existsSync(filePathsXmlPath)) {
    fs.writeFileSync(filePathsXmlPath, xml, 'utf8');
  }
}

function hasMipmapResource(resDir, baseName) {
  if (!fs.existsSync(resDir)) return false;
  const entries = fs.readdirSync(resDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!entry.name.startsWith('mipmap-') || entry.name === 'mipmap-anydpi-v26') {
      continue;
    }
    const dirPath = path.join(resDir, entry.name);
    const files = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const file of files) {
      if (!file.isFile()) continue;
      if (path.parse(file.name).name === baseName) return true;
    }
  }
  return false;
}

function fixAndroidLauncherIcons(resDirOverride) {
  const resDir =
    resDirOverride || path.join(rootDir, 'android', 'app', 'src', 'main', 'res');
  if (!fs.existsSync(resDir)) {
    throw new Error(`Android res directory does not exist at ${resDir}`);
  }

  const valuesDir = path.join(resDir, 'values');
  fs.mkdirSync(valuesDir, { recursive: true });

  // Prevent duplicate color/ic_launcher_background definitions across other values/*.xml files
  for (const fileName of fs.readdirSync(valuesDir)) {
    if (!fileName.endsWith('.xml') || fileName === 'ic_launcher_background.xml') continue;
    const otherXmlPath = path.join(valuesDir, fileName);
    const otherXml = fs.readFileSync(otherXmlPath, 'utf8');
    const deduped = otherXml.replace(
      /^[ \t]*<color\s+name=["']ic_launcher_background["'][^>]*>[\s\S]*?<\/color>[ \t]*\r?\n?/gm,
      ''
    );
    if (deduped !== otherXml) {
      fs.writeFileSync(otherXmlPath, deduped, 'utf8');
    }
  }

  const bgColorXmlPath = path.join(valuesDir, 'ic_launcher_background.xml');
  const bgColorXml =
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<resources>\n` +
    `    <color name="ic_launcher_background">#09090d</color>\n` +
    `</resources>\n`;
  fs.writeFileSync(bgColorXmlPath, bgColorXml, 'utf8');

  const srcIcon = path.join(rootDir, 'public', 'icons', 'icon-512.png');
  const hasBgMipmap = hasMipmapResource(resDir, 'ic_launcher_background');
  const hasFgMipmap = hasMipmapResource(resDir, 'ic_launcher_foreground');
  const hasMonochromeMipmap = hasMipmapResource(resDir, 'ic_launcher_monochrome');

  if (fs.existsSync(srcIcon)) {
    const xxxhdpiDir = path.join(resDir, 'mipmap-xxxhdpi');
    const copyIfMissingMipmap = (baseName, destName) => {
      if (hasMipmapResource(resDir, baseName)) return;
      fs.mkdirSync(xxxhdpiDir, { recursive: true });
      fs.copyFileSync(srcIcon, path.join(xxxhdpiDir, destName));
    };

    if (!hasFgMipmap) {
      copyIfMissingMipmap('ic_launcher_foreground', 'ic_launcher_foreground.png');
    }
    copyIfMissingMipmap('ic_launcher', 'ic_launcher.png');
    copyIfMissingMipmap('ic_launcher_round', 'ic_launcher_round.png');
  }

  const anydpiDir = path.join(resDir, 'mipmap-anydpi-v26');
  for (const xmlName of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
    const xmlPath = path.join(anydpiDir, xmlName);
    if (!fs.existsSync(xmlPath)) continue;

    let xml = fs.readFileSync(xmlPath, 'utf8');
    let changed = false;

    if (!hasBgMipmap && xml.includes('@mipmap/ic_launcher_background')) {
      xml = xml.replace(/@mipmap\/ic_launcher_background/g, '@color/ic_launcher_background');
      changed = true;
    }

    if (!hasMonochromeMipmap && xml.includes('@mipmap/ic_launcher_monochrome')) {
      xml = xml.replace(
        /[ \t]*<monochrome\b[^>]*@mipmap\/ic_launcher_monochrome[^>]*\/>[ \t]*\r?\n?/g,
        ''
      );
      changed = true;
    }

    if (changed) {
      fs.writeFileSync(xmlPath, xml, 'utf8');
    }
  }

  console.log(
    `[configure-mobile] Android launcher icons validated (mipmapBg=${hasBgMipmap}, mipmapFg=${hasFgMipmap}).`
  );
}

function populateAndroidFallbackIcons(resDir) {
  const srcIcon = path.join(rootDir, 'public', 'icons', 'icon-512.png');
  if (!fs.existsSync(srcIcon) || !fs.existsSync(resDir)) return;

  const mipmapDirs = [
    'mipmap-mdpi',
    'mipmap-hdpi',
    'mipmap-xhdpi',
    'mipmap-xxhdpi',
    'mipmap-xxxhdpi',
  ];
  for (const bucket of mipmapDirs) {
    const bucketDir = path.join(resDir, bucket);
    if (!fs.existsSync(bucketDir)) continue;
    for (const fileName of ['ic_launcher.png', 'ic_launcher_round.png']) {
      const destFile = path.join(bucketDir, fileName);
      if (fs.existsSync(destFile)) {
        fs.copyFileSync(srcIcon, destFile);
      }
    }
  }
}

function configureAndroid() {
  const androidDir = path.join(rootDir, 'android');
  if (!fs.existsSync(androidDir)) {
    throw new Error('android/ directory does not exist. Run "npx cap add android" first.');
  }

  const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing AndroidManifest.xml at ${manifestPath}`);
  }

  const javaRoot = path.join(androidDir, 'app', 'src', 'main', 'java');
  let mainActivityPath = findFileRecursive(javaRoot, 'MainActivity.java');
  let packageName = 'app.monolith.audio';

  if (mainActivityPath) {
    const currentMain = fs.readFileSync(mainActivityPath, 'utf8');
    const pkgMatch = currentMain.match(/^\s*package\s+([a-zA-Z0-9_.]+)\s*;/m);
    if (pkgMatch?.[1]) {
      packageName = pkgMatch[1];
    }
  } else {
    mainActivityPath = path.join(javaRoot, 'app', 'monolith', 'audio', 'MainActivity.java');
    fs.mkdirSync(path.dirname(mainActivityPath), { recursive: true });
  }

  const servicePath = path.join(path.dirname(mainActivityPath), 'AudioKeepAliveService.java');
  const updaterPluginPath = path.join(path.dirname(mainActivityPath), 'MonolithUpdaterPlugin.java');
  const appUpdaterPluginPath = path.join(path.dirname(mainActivityPath), 'AppUpdaterPlugin.java');
  const edgeLockPluginPath = path.join(path.dirname(mainActivityPath), 'EdgeLockPlugin.java');
  fs.writeFileSync(servicePath, buildAudioKeepAliveServiceJava(packageName), 'utf8');
  fs.writeFileSync(updaterPluginPath, buildMonolithUpdaterPluginJava(packageName), 'utf8');
  fs.writeFileSync(appUpdaterPluginPath, buildAppUpdaterPluginJava(packageName), 'utf8');
  fs.writeFileSync(edgeLockPluginPath, buildEdgeLockPluginJava(packageName), 'utf8');
  fs.writeFileSync(mainActivityPath, buildMainActivityJava(packageName), 'utf8');

  patchAndroidManifest(manifestPath, packageName);
  const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
  ensureAndroidFilePathsXml(resDir);
  populateAndroidFallbackIcons(resDir);
  fixAndroidLauncherIcons(resDir);

  console.log(`[configure-mobile] Android configured cleanly (${packageName}).`);
}

function upsertPlistBoolKey(plist, key, boolVal) {
  const literal = boolVal ? '<true/>' : '<false/>';
  const keyPattern = new RegExp(
    `(<key>${key}<\\/key>\\s*)(?:<true\\s*\\/>|<false\\s*\\/>)`
  );
  if (keyPattern.test(plist)) {
    return plist.replace(keyPattern, `$1${literal}`);
  }
  return plist.replace(
    /<\/dict>\s*<\/plist>\s*$/,
    `\t<key>${key}</key>\n\t${literal}\n</dict>\n</plist>\n`
  );
}

function upsertPlistStringKey(plist, key, val) {
  const keyPattern = new RegExp(`(<key>${key}<\\/key>\\s*<string>)[^<]*(<\\/string>)`);
  if (keyPattern.test(plist)) {
    return plist.replace(keyPattern, `$1${val}$2`);
  }
  return plist.replace(
    /<\/dict>\s*<\/plist>\s*$/,
    `\t<key>${key}</key>\n\t<string>${val}</string>\n</dict>\n</plist>\n`
  );
}

function ensurePlistBackgroundAudio(plist) {
  const bgBlockRe = /<key>UIBackgroundModes<\/key>\s*<array>([\s\S]*?)<\/array>/;
  const match = plist.match(bgBlockRe);
  if (match) {
    if (match[1].includes('<string>audio</string>')) {
      return plist;
    }
    return plist.replace(
      bgBlockRe,
      `<key>UIBackgroundModes</key>\n\t<array>${match[1]}\n\t\t<string>audio</string>\n\t</array>`
    );
  }
  return plist.replace(
    /<\/dict>\s*<\/plist>\s*$/,
    `\t<key>UIBackgroundModes</key>\n\t<array>\n\t\t<string>audio</string>\n\t</array>\n</dict>\n</plist>\n`
  );
}

function patchIosInfoPlist(plistPath) {
  let plist = fs.readFileSync(plistPath, 'utf8');
  plist = ensurePlistBackgroundAudio(plist);
  plist = upsertPlistBoolKey(plist, 'UIViewControllerBasedStatusBarAppearance', true);
  plist = upsertPlistStringKey(plist, 'UIStatusBarStyle', 'UIStatusBarStyleLightContent');
  plist = upsertPlistBoolKey(plist, 'LSSupportsOpeningDocumentsInPlace', true);
  plist = upsertPlistBoolKey(plist, 'UIFileSharingEnabled', true);
  plist = upsertPlistStringKey(
    plist,
    'NSMicrophoneUsageDescription',
    'ECHOLITH uses your microphone for voice search and music recognition.'
  );
  plist = upsertPlistStringKey(
    plist,
    'NSSpeechRecognitionUsageDescription',
    'ECHOLITH uses speech recognition to search songs and lyrics by voice.'
  );
  if (plist.includes('<key>CFBundleDisplayName</key>') && plist.includes('<string>My App</string>')) {
    plist = upsertPlistStringKey(plist, 'CFBundleDisplayName', 'ECHOLITH');
  }
  fs.writeFileSync(plistPath, plist, 'utf8');
}

function patchIosAppDelegate(delegatePath) {
  let swift = fs.readFileSync(delegatePath, 'utf8');

  if (!swift.includes('import AVFoundation')) {
    swift = swift.replace(/import\s+Capacitor\b/, 'import Capacitor\nimport AVFoundation');
  }

  if (!swift.includes('AVAudioSession.sharedInstance()')) {
    const audioSetup =
      `\n        do {\n` +
      `            let audioSession = AVAudioSession.sharedInstance()\n` +
      `            try audioSession.setCategory(.playback, mode: .default, options: [])\n` +
      `            try audioSession.setActive(true)\n` +
      `        } catch {\n` +
      `            print("MONOLITH AVAudioSession error: \\(error)")\n` +
      `        }\n`;

    const didFinishRe =
      /(func\s+application\([^)]*didFinishLaunchingWithOptions[^)]*\)\s*->\s*Bool\s*\{[\s\S]*?)(return\s+true)/;
    if (didFinishRe.test(swift)) {
      swift = swift.replace(didFinishRe, `$1${audioSetup}        $2`);
    }
  }

  fs.writeFileSync(delegatePath, swift, 'utf8');
}

function configureIOS() {
  const iosDir = path.join(rootDir, 'ios');
  if (!fs.existsSync(iosDir)) {
    throw new Error('ios/ directory does not exist. Run "npx cap add ios" first.');
  }

  const plistPath = path.join(iosDir, 'App', 'App', 'Info.plist');
  const delegatePath = path.join(iosDir, 'App', 'App', 'AppDelegate.swift');

  if (!fs.existsSync(plistPath)) {
    throw new Error(`Missing iOS Info.plist at ${plistPath}`);
  }
  if (!fs.existsSync(delegatePath)) {
    throw new Error(`Missing iOS AppDelegate.swift at ${delegatePath}`);
  }

  patchIosInfoPlist(plistPath);
  patchIosAppDelegate(delegatePath);

  console.log('[configure-mobile] iOS configured cleanly (UIBackgroundModes audio + AVAudioSession).');
}

function main() {
  const target = (process.argv[2] || 'all').trim().toLowerCase();
  if (target === 'android') {
    configureAndroid();
    return;
  }
  if (target === 'android-icons') {
    fixAndroidLauncherIcons();
    return;
  }
  if (target === 'ios') {
    configureIOS();
    return;
  }
  if (target === 'all') {
    if (fs.existsSync(path.join(rootDir, 'android'))) {
      configureAndroid();
    }
    if (fs.existsSync(path.join(rootDir, 'ios'))) {
      configureIOS();
    }
    return;
  }
  throw new Error(`Unknown target "${target}". Expected android, android-icons, ios, or all.`);
}

main();
