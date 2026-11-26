import fs from 'fs';
import path from 'path';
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

function moveDirSafe(src, dest) {
  if (fs.existsSync(dest)) {
    fs.rmSync(dest, { recursive: true, force: true });
  }
  try {
    fs.renameSync(src, dest);
  } catch (err) {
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

    console.log('[BUILD-STATIC] Building static Firebase bundle (STATIC_EXPORT=1)...');
    execSync('npx next build', {
      cwd: rootDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        STATIC_EXPORT: '1',
      },
    });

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
