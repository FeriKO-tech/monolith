// ECHOLITH - Mobile Native Shell Configuration CLI (Android & iOS Capacitor)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ensureDir,
  findFileRecursive,
  readTextFile,
  writeTextFileIdempotent,
} from './mobile/fsUtils.mjs';
import {
  buildAppUpdaterPluginJava,
  buildAudioKeepAliveServiceJava,
  buildEdgeLockPluginJava,
  buildMainActivityJava,
  buildMonolithUpdaterPluginJava,
} from './mobile/androidJava.mjs';
import {
  ensureAndroidFilePathsXml,
  fixAndroidLauncherIcons,
  patchAndroidManifest,
  populateAndroidFallbackIcons,
} from './mobile/androidManifest.mjs';
import { configureIOS } from './mobile/iosProject.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultRootDir = path.resolve(__dirname, '..');

export function configureAndroid(rootDir = defaultRootDir) {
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
    const currentMain = readTextFile(mainActivityPath);
    const pkgMatch = currentMain.match(/^\s*package\s+([a-zA-Z0-9_.]+)\s*;/m);
    if (pkgMatch?.[1]) {
      packageName = pkgMatch[1];
    }
  } else {
    mainActivityPath = path.join(javaRoot, 'app', 'monolith', 'audio', 'MainActivity.java');
    ensureDir(path.dirname(mainActivityPath));
  }

  const pkgDir = path.dirname(mainActivityPath);
  writeTextFileIdempotent(
    path.join(pkgDir, 'AudioKeepAliveService.java'),
    buildAudioKeepAliveServiceJava(packageName)
  );
  writeTextFileIdempotent(
    path.join(pkgDir, 'MonolithUpdaterPlugin.java'),
    buildMonolithUpdaterPluginJava(packageName)
  );
  writeTextFileIdempotent(
    path.join(pkgDir, 'AppUpdaterPlugin.java'),
    buildAppUpdaterPluginJava(packageName)
  );
  writeTextFileIdempotent(
    path.join(pkgDir, 'EdgeLockPlugin.java'),
    buildEdgeLockPluginJava(packageName)
  );
  writeTextFileIdempotent(mainActivityPath, buildMainActivityJava(packageName));

  patchAndroidManifest(manifestPath, packageName);
  const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
  ensureAndroidFilePathsXml(resDir);
  populateAndroidFallbackIcons(rootDir, resDir);
  fixAndroidLauncherIcons(rootDir, resDir);

  console.log(`[configure-mobile] Android configured cleanly (${packageName}).`);
}

export function runConfigureMobile(targetArg = 'all', rootDir = defaultRootDir) {
  const target = (targetArg || 'all').trim().toLowerCase();
  if (target === 'android') {
    configureAndroid(rootDir);
    return;
  }
  if (target === 'android-icons') {
    fixAndroidLauncherIcons(rootDir);
    return;
  }
  if (target === 'ios') {
    configureIOS(rootDir);
    return;
  }
  if (target === 'all') {
    if (fs.existsSync(path.join(rootDir, 'android'))) {
      configureAndroid(rootDir);
    }
    if (fs.existsSync(path.join(rootDir, 'ios'))) {
      configureIOS(rootDir);
    }
    return;
  }
  throw new Error(`Unknown target "${target}". Expected android, android-icons, ios, or all.`);
}

const isDirectCliInvocation =
  typeof process.argv[1] === 'string' &&
  (process.platform === 'win32'
    ? path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase()
    : path.resolve(process.argv[1]) === __filename);

if (isDirectCliInvocation) {
  runConfigureMobile(process.argv[2] || 'all', defaultRootDir);
}
