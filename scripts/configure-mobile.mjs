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
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

public class AudioKeepAliveService extends Service {

    private static final String CHANNEL_ID = "monolith_playback";
    private static final int NOTIFICATION_ID = 1001;
    private PowerManager.WakeLock wakeLock;

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        acquireWakeLock();
        startForegroundCompat();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForegroundCompat();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        releaseWakeLock();
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void startForegroundCompat() {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags =
            PendingIntent.FLAG_UPDATE_CURRENT |
            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent pendingIntent = PendingIntent.getActivity(this, 0, launchIntent, piFlags);

        int iconRes = getApplicationInfo().icon != 0
            ? getApplicationInfo().icon
            : android.R.drawable.ic_media_play;

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("MONOLITH")
            .setContentText("Audio Engine Active")
            .setSmallIcon(iconRes)
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager =
                (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) return;
            NotificationChannel existing = manager.getNotificationChannel(CHANNEL_ID);
            if (existing != null) return;
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "MONOLITH Audio Playback",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Keeps MONOLITH audio playback active in the background");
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
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire();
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

import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        try {
            Intent serviceIntent = new Intent(this, AudioKeepAliveService.class);
            ContextCompat.startForegroundService(this, serviceIntent);
        } catch (Throwable ignored) {}

        try {
            if (this.bridge != null && this.bridge.getWebView() != null) {
                WebView webView = this.bridge.getWebView();
                webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
                WebSettings settings = webView.getSettings();
                settings.setMediaPlaybackRequiresUserGesture(false);
                settings.setDomStorageEnabled(true);
                settings.setJavaScriptEnabled(true);
            }
        } catch (Throwable ignored) {}

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = bridge != null ? bridge.getWebView() : null;
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                } else {
                    moveTaskToBack(true);
                }
            }
        });
    }
}
`;
}

function patchAndroidManifest(manifestPath, packageName) {
  let xml = fs.readFileSync(manifestPath, 'utf8');

  const requiredPermissions = [
    'android.permission.INTERNET',
    'android.permission.WAKE_LOCK',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
    'android.permission.POST_NOTIFICATIONS',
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

  const serviceClassName = `${packageName}.AudioKeepAliveService`;
  if (!xml.includes(serviceClassName) && !xml.includes('.AudioKeepAliveService')) {
    const serviceTag =
      `        <service\n` +
      `            android:name="${serviceClassName}"\n` +
      `            android:foregroundServiceType="mediaPlayback"\n` +
      `            android:exported="false" />`;
    if (xml.includes('</application>')) {
      xml = xml.replace('</application>', `\n${serviceTag}\n    </application>`);
    }
  }

  fs.writeFileSync(manifestPath, xml, 'utf8');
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
  fs.writeFileSync(servicePath, buildAudioKeepAliveServiceJava(packageName), 'utf8');
  fs.writeFileSync(mainActivityPath, buildMainActivityJava(packageName), 'utf8');

  patchAndroidManifest(manifestPath, packageName);
  const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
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
  if (plist.includes('<key>CFBundleDisplayName</key>') && plist.includes('<string>My App</string>')) {
    plist = upsertPlistStringKey(plist, 'CFBundleDisplayName', 'MONOLITH');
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
