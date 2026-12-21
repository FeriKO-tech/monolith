import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildAppUpdaterPluginJava,
  buildAudioKeepAliveServiceJava,
  buildEdgeLockPluginJava,
  buildMainActivityJava,
  buildMonolithUpdaterPluginJava,
} from '../../scripts/mobile/androidJava.mjs';
import {
  applyAndroidManifestPatches,
  ensureAndroidFilePathsXml,
  patchAndroidManifest,
} from '../../scripts/mobile/androidManifest.mjs';
import {
  applyIosAppDelegatePatches,
  applyIosInfoPlistPatches,
  patchIosAppDelegate,
  patchIosInfoPlist,
} from '../../scripts/mobile/iosProject.mjs';
import { configureAndroid } from '../../scripts/configure-mobile.mjs';

const BASE_ANDROID_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application
        android:allowBackup="true"
        android:label="@string/app_name">
        <activity
            android:name=".MainActivity"
            android:exported="true" />
    </application>
    <uses-permission android:name="android.permission.INTERNET" />
</manifest>
`;

const BASE_IOS_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleDisplayName</key>
\t<string>My App</string>
</dict>
</plist>
`;

const BASE_IOS_APP_DELEGATE = `import UIKit
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        return true
    }
}
`;

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('scripts/mobile generators and patchers', () => {
  it('generates AudioKeepAliveService with START_NOT_STICKY, 90s auto-shutdown, and safe WakeLock', () => {
    const serviceJava = buildAudioKeepAliveServiceJava('app.monolith.audio');

    expect(serviceJava).toContain('package app.monolith.audio;');
    expect(serviceJava).toContain('return START_NOT_STICKY;');
    expect(serviceJava).not.toMatch(/\bSTART_STICKY\b/);
    expect(serviceJava).toContain('IDLE_PAUSE_SHUTDOWN_MS = 90_000L');
    expect(serviceJava).toContain('WAKELOCK_SAFETY_TIMEOUT_MS');
    expect(serviceJava).toContain('public void onTaskRemoved(Intent rootIntent)');
    expect(serviceJava).toContain('STOP_FOREGROUND_DETACH');
    expect(serviceJava).toContain('STOP_FOREGROUND_REMOVE');
    expect(serviceJava).toContain('ACTION_DISMISS');
    expect(serviceJava).toContain('.setDeleteIntent(dismissPi)');
  });

  it('generates MainActivity and native plugins cleanly with lazy audio service startup', () => {
    const pkg = 'app.monolith.audio';
    const mainJava = buildMainActivityJava(pkg);
    const updaterJava = buildMonolithUpdaterPluginJava(pkg);
    const appUpdaterJava = buildAppUpdaterPluginJava(pkg);
    const edgeLockJava = buildEdgeLockPluginJava(pkg);

    expect(mainJava).toContain(`package ${pkg};`);
    expect(mainJava).toContain('public void stopPlayback()');
    expect(mainJava).toContain('registerPlugin(EdgeLockPlugin.class);');
    expect(mainJava).toContain('if (!AudioKeepAliveService.isServiceRunning())');
    expect(updaterJava).toContain('@CapacitorPlugin(name = "MonolithUpdater")');
    expect(appUpdaterJava).toContain('@CapacitorPlugin(name = "AppUpdater")');
    expect(edgeLockJava).toContain('@CapacitorPlugin(name = "EdgeLock")');
  });

  it('patches AndroidManifest.xml with required permissions, RecognitionService query, stopWithTask, and is idempotent', () => {
    const pkg = 'app.monolith.audio';
    const firstPass = applyAndroidManifestPatches(BASE_ANDROID_MANIFEST, pkg);

    expect(firstPass).toContain('android.permission.RECORD_AUDIO');
    expect(firstPass).toContain('android.permission.MODIFY_AUDIO_SETTINGS');
    expect(firstPass).toContain('android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK');
    expect(firstPass).toContain('<queries>');
    expect(firstPass).toContain('android.speech.RecognitionService');
    expect(firstPass).toContain(`android:name="${pkg}.AudioKeepAliveService"`);
    expect(firstPass).toContain('android:stopWithTask="true"');
    expect(firstPass).toContain('androidx.core.content.FileProvider');

    // Second pass must be 100% identical (no duplicate tags)
    const secondPass = applyAndroidManifestPatches(firstPass, pkg);
    expect(secondPass).toBe(firstPass);

    // Upgrading an older manifest that already declares AudioKeepAliveService without stopWithTask
    const legacyManifest = BASE_ANDROID_MANIFEST.replace(
      '</application>',
      `        <service\n            android:name="${pkg}.AudioKeepAliveService"\n            android:exported="false" />\n    </application>`
    );
    const upgraded = applyAndroidManifestPatches(legacyManifest, pkg);
    expect(upgraded).toContain('android:stopWithTask="true"');
    expect(applyAndroidManifestPatches(upgraded, pkg)).toBe(upgraded);
  });

  it('patches iOS Info.plist and AppDelegate.swift for background audio and mic/speech permissions idempotently', () => {
    const firstPlist = applyIosInfoPlistPatches(BASE_IOS_PLIST);
    expect(firstPlist).toContain('<key>UIBackgroundModes</key>');
    expect(firstPlist).toContain('<string>audio</string>');
    expect(firstPlist).toContain('<key>NSMicrophoneUsageDescription</key>');
    expect(firstPlist).toContain('<key>NSSpeechRecognitionUsageDescription</key>');
    expect(firstPlist).toContain('<string>ECHOLITH</string>');
    expect(applyIosInfoPlistPatches(firstPlist)).toBe(firstPlist);

    const firstSwift = applyIosAppDelegatePatches(BASE_IOS_APP_DELEGATE);
    expect(firstSwift).toContain('import AVFoundation');
    expect(firstSwift).toContain('AVAudioSession.sharedInstance()');
    expect(firstSwift).toContain('.setCategory(.playback');
    expect(applyIosAppDelegatePatches(firstSwift)).toBe(firstSwift);
  });

  it('runs file-based Android and iOS patchers idempotently on disk', () => {
    const root = createTempDir('echolith-mobile-test-');

    // Mock Android project layout
    const androidMain = path.join(root, 'android', 'app', 'src', 'main');
    const manifestPath = path.join(androidMain, 'AndroidManifest.xml');
    const resDir = path.join(androidMain, 'res');
    const javaDir = path.join(androidMain, 'java', 'app', 'monolith', 'audio');
    fs.mkdirSync(resDir, { recursive: true });
    fs.mkdirSync(javaDir, { recursive: true });
    fs.writeFileSync(manifestPath, BASE_ANDROID_MANIFEST, 'utf8');
    fs.writeFileSync(path.join(javaDir, 'MainActivity.java'), 'package app.monolith.audio;\n', 'utf8');

    configureAndroid(root);
    const manifestAfter1 = fs.readFileSync(manifestPath, 'utf8');
    const filePathsAfter1 = fs.readFileSync(path.join(resDir, 'xml', 'file_paths.xml'), 'utf8');
    const serviceAfter1 = fs.readFileSync(path.join(javaDir, 'AudioKeepAliveService.java'), 'utf8');

    // Second run must produce exact identical files
    configureAndroid(root);
    expect(fs.readFileSync(manifestPath, 'utf8')).toBe(manifestAfter1);
    expect(fs.readFileSync(path.join(resDir, 'xml', 'file_paths.xml'), 'utf8')).toBe(
      filePathsAfter1
    );
    expect(fs.readFileSync(path.join(javaDir, 'AudioKeepAliveService.java'), 'utf8')).toBe(
      serviceAfter1
    );

    // Also verify standalone patchers directly
    patchAndroidManifest(manifestPath, 'app.monolith.audio');
    ensureAndroidFilePathsXml(resDir);
    expect(fs.readFileSync(manifestPath, 'utf8')).toBe(manifestAfter1);

    // Mock iOS files
    const iosAppDir = path.join(root, 'ios', 'App', 'App');
    fs.mkdirSync(iosAppDir, { recursive: true });
    const plistPath = path.join(iosAppDir, 'Info.plist');
    const delegatePath = path.join(iosAppDir, 'AppDelegate.swift');
    fs.writeFileSync(plistPath, BASE_IOS_PLIST, 'utf8');
    fs.writeFileSync(delegatePath, BASE_IOS_APP_DELEGATE, 'utf8');

    patchIosInfoPlist(plistPath);
    patchIosAppDelegate(delegatePath);
    const plistAfter1 = fs.readFileSync(plistPath, 'utf8');
    const swiftAfter1 = fs.readFileSync(delegatePath, 'utf8');

    patchIosInfoPlist(plistPath);
    patchIosAppDelegate(delegatePath);
    expect(fs.readFileSync(plistPath, 'utf8')).toBe(plistAfter1);
    expect(fs.readFileSync(delegatePath, 'utf8')).toBe(swiftAfter1);
  });
});
