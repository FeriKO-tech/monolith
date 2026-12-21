// ECHOLITH - Android Manifest, FileProvider Paths & Adaptive Launcher Icon Patching
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, readTextFile, writeTextFileIdempotent } from './fsUtils.mjs';

export const REQUIRED_ANDROID_PERMISSIONS = [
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

export function applyAndroidManifestPatches(initialXml, packageName) {
  let xml = initialXml;

  const missingPermissions = REQUIRED_ANDROID_PERMISSIONS.filter(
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

  const hasFileProvider =
    /<provider\b[^>]*android:name=["']androidx\.core\.content\.FileProvider["'][^>]*>/i.test(xml);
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

  return xml;
}

export function patchAndroidManifest(manifestPath, packageName) {
  const xml = readTextFile(manifestPath);
  const patched = applyAndroidManifestPatches(xml, packageName);
  writeTextFileIdempotent(manifestPath, patched);
  return patched;
}

export function ensureAndroidFilePathsXml(resDir) {
  const xmlDir = path.join(resDir, 'xml');
  ensureDir(xmlDir);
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
    ? readTextFile(filePathsXmlPath)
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
    writeTextFileIdempotent(filePathsXmlPath, xml);
  } else if (!fs.existsSync(filePathsXmlPath)) {
    writeTextFileIdempotent(filePathsXmlPath, xml);
  }
}

export function hasMipmapResource(resDir, baseName) {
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

export function fixAndroidLauncherIcons(rootDir, resDirOverride) {
  const resDir =
    resDirOverride || path.join(rootDir, 'android', 'app', 'src', 'main', 'res');
  if (!fs.existsSync(resDir)) {
    throw new Error(`Android res directory does not exist at ${resDir}`);
  }

  const valuesDir = path.join(resDir, 'values');
  ensureDir(valuesDir);

  // Prevent duplicate color/ic_launcher_background definitions across other values/*.xml files
  for (const fileName of fs.readdirSync(valuesDir)) {
    if (!fileName.endsWith('.xml') || fileName === 'ic_launcher_background.xml') continue;
    const otherXmlPath = path.join(valuesDir, fileName);
    const otherXml = readTextFile(otherXmlPath);
    const deduped = otherXml.replace(
      /^[ \t]*<color\s+name=["']ic_launcher_background["'][^>]*>[\s\S]*?<\/color>[ \t]*\r?\n?/gm,
      ''
    );
    if (deduped !== otherXml) {
      writeTextFileIdempotent(otherXmlPath, deduped);
    }
  }

  const bgColorXmlPath = path.join(valuesDir, 'ic_launcher_background.xml');
  const bgColorXml =
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<resources>\n` +
    `    <color name="ic_launcher_background">#09090d</color>\n` +
    `</resources>\n`;
  writeTextFileIdempotent(bgColorXmlPath, bgColorXml);

  const srcIcon = path.join(rootDir, 'public', 'icons', 'icon-512.png');
  const hasBgMipmap = hasMipmapResource(resDir, 'ic_launcher_background');
  const hasFgMipmap = hasMipmapResource(resDir, 'ic_launcher_foreground');
  const hasMonochromeMipmap = hasMipmapResource(resDir, 'ic_launcher_monochrome');

  if (fs.existsSync(srcIcon)) {
    const xxxhdpiDir = path.join(resDir, 'mipmap-xxxhdpi');
    const copyIfMissingMipmap = (baseName, destName) => {
      if (hasMipmapResource(resDir, baseName)) return;
      ensureDir(xxxhdpiDir);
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

    let xml = readTextFile(xmlPath);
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
      writeTextFileIdempotent(xmlPath, xml);
    }
  }

  console.log(
    `[configure-mobile] Android launcher icons validated (mipmapBg=${hasBgMipmap}, mipmapFg=${hasFgMipmap}).`
  );
}

export function populateAndroidFallbackIcons(rootDir, resDir) {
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
