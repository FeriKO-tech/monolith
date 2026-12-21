// ECHOLITH - iOS Info.plist & AppDelegate.swift Background Audio / Speech Permissions Patcher
import fs from 'node:fs';
import path from 'node:path';
import { readTextFile, writeTextFileIdempotent } from './fsUtils.mjs';

export function upsertPlistBoolKey(plist, key, boolVal) {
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

export function upsertPlistStringKey(plist, key, val) {
  const keyPattern = new RegExp(`(<key>${key}<\\/key>\\s*<string>)[^<]*(<\\/string>)`);
  if (keyPattern.test(plist)) {
    return plist.replace(keyPattern, `$1${val}$2`);
  }
  return plist.replace(
    /<\/dict>\s*<\/plist>\s*$/,
    `\t<key>${key}</key>\n\t<string>${val}</string>\n</dict>\n</plist>\n`
  );
}

export function ensurePlistBackgroundAudio(plist) {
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

export function applyIosInfoPlistPatches(initialPlist) {
  let plist = initialPlist;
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
  if (
    plist.includes('<key>CFBundleDisplayName</key>') &&
    plist.includes('<string>My App</string>')
  ) {
    plist = upsertPlistStringKey(plist, 'CFBundleDisplayName', 'ECHOLITH');
  }
  return plist;
}

export function patchIosInfoPlist(plistPath) {
  const plist = readTextFile(plistPath);
  const patched = applyIosInfoPlistPatches(plist);
  writeTextFileIdempotent(plistPath, patched);
  return patched;
}

export function applyIosAppDelegatePatches(initialSwift) {
  let swift = initialSwift;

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

  return swift;
}

export function patchIosAppDelegate(delegatePath) {
  const swift = readTextFile(delegatePath);
  const patched = applyIosAppDelegatePatches(swift);
  writeTextFileIdempotent(delegatePath, patched);
  return patched;
}

export function configureIOS(rootDir) {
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

  console.log(
    '[configure-mobile] iOS configured cleanly (UIBackgroundModes audio + AVAudioSession).'
  );
}
