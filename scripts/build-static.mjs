import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const apiDir = path.join(rootDir, 'src', 'app', 'api');
const backupDir = path.join(rootDir, '.api-export-backup');
const nextTypesDir = path.join(rootDir, '.next', 'types');
const nextDevTypesDir = path.join(rootDir, '.next', 'dev');
const outDir = path.join(rootDir, 'out');

function resolveBuildAppVersion() {
  try {
    const rawTag = execSync('git describe --tags --abbrev=0 --match "v*"', {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    })
      .toString('utf8')
      .trim()
      .replace(/^v/i, '');
    if (rawTag) return rawTag;
  } catch {
    // Ignore when .git or tags are unavailable
  }

  const fromEnv = (process.env.NEXT_PUBLIC_APP_VERSION || '').trim().replace(/^v/i, '');
  if (fromEnv) return fromEnv;

  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    if (typeof pkg?.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim().replace(/^v/i, '');
    }
  } catch {
    // Ignore unreadable package.json
  }
  return '3.7.0';
}

function resolveSwBuildHash() {
  try {
    const indexHtmlPath = path.join(outDir, 'index.html');
    const swPath = path.join(outDir, 'sw.js');
    if (fs.existsSync(indexHtmlPath)) {
      const html = fs.readFileSync(indexHtmlPath);
      const swBytes = fs.existsSync(swPath) ? fs.readFileSync(swPath) : Buffer.alloc(0);
      if (html.length > 0) {
        return crypto
          .createHash('sha256')
          .update(html)
          .update(swBytes)
          .digest('hex')
          .slice(0, 8);
      }
    }
  } catch {
    // Fallback to git SHA or timestamp below
  }

  try {
    const sha = execSync('git rev-parse --short=8 HEAD', {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    })
      .toString('utf8')
      .trim();
    if (sha) return sha;
  } catch {
    // Ignore when .git is unavailable
  }

  return Date.now().toString(36);
}

function stampOutputServiceWorker(appVersion) {
  const swPath = path.join(outDir, 'sw.js');
  if (!fs.existsSync(swPath)) {
    return;
  }
  const shortHash = resolveSwBuildHash();
  const nextCacheName = `monolith-shell-v${appVersion}-${shortHash}`;
  const raw = fs.readFileSync(swPath, 'utf8');
  const cacheNameRe = /const CACHE_NAME = 'monolith-shell-[^']+';/;
  if (!cacheNameRe.test(raw)) {
    throw new Error('Could not find CACHE_NAME declaration in out/sw.js');
  }
  const patched = raw.replace(cacheNameRe, `const CACHE_NAME = '${nextCacheName}';`);
  fs.writeFileSync(swPath, patched, 'utf8');
  console.log(`[BUILD-STATIC] Stamped out/sw.js CACHE_NAME -> ${nextCacheName}`);
}

function moveDirSafe(src, dest) {
  if (fs.existsSync(dest)) {
    fs.rmSync(dest, { recursive: true, force: true });
  }
  try {
    fs.renameSync(src, dest);
  } catch {
    // Windows fallback if locked by antivirus/indexing temporarily
    fs.cpSync(src, dest, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

async function run() {
  let movedApi = false;

  // Recover if an earlier aborted run left backupDir behind
  if (!fs.existsSync(apiDir) && fs.existsSync(backupDir)) {
    console.log('[BUILD-STATIC] Recovering API folder from backup...');
    moveDirSafe(backupDir, apiDir);
  }

  try {
    if (fs.existsSync(apiDir)) {
      console.log('[BUILD-STATIC] Temporarily isolating src/app/api -> .api-export-backup...');
      moveDirSafe(apiDir, backupDir);
      movedApi = true;
    }

    // Clear stale typed routes and previous export folder
    if (fs.existsSync(nextTypesDir)) {
      fs.rmSync(nextTypesDir, { recursive: true, force: true });
    }
    if (fs.existsSync(nextDevTypesDir)) {
      fs.rmSync(nextDevTypesDir, { recursive: true, force: true });
    }
    if (fs.existsSync(outDir)) {
      fs.rmSync(outDir, { recursive: true, force: true });
    }

    const appVersion = resolveBuildAppVersion();
    console.log(`[BUILD-STATIC] Building static Firebase bundle (STATIC_EXPORT=1, version=v${appVersion})...`);
    execSync('npx next build', {
      cwd: rootDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        STATIC_EXPORT: '1',
        NEXT_PUBLIC_APP_VERSION: appVersion,
      },
    });

    stampOutputServiceWorker(appVersion);
    console.log('[BUILD-STATIC] Static bundle generated cleanly in out/');
  } finally {
    if (movedApi && fs.existsSync(backupDir)) {
      console.log('[BUILD-STATIC] Restoring src/app/api from .api-export-backup...');
      moveDirSafe(backupDir, apiDir);
    }
  }
}

run().catch((err) => {
  console.error('[BUILD-STATIC ERROR]', err);
  process.exit(1);
});
