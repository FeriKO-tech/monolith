import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const arg = (process.argv[2] || '').trim();
const isOffline = arg === '--offline';
const tunnelUrl = isOffline ? '' : arg.replace(/\/+$/, '');

const urlFilePath = path.join(__dirname, 'tunnel-url.txt');
const serviceAccountPath = path.join(__dirname, 'service-account.json');

// Strict quick-tunnel validation: must have hyphenated subdomain, strictly block service URLs
const REAL_TUNNEL_REGEX = /^https:\/\/(?!(?:api|www|update)\.)[a-z0-9]+-[a-z0-9-]+\.trycloudflare\.com$/i;
const BLOCKED_URLS = new Set([
  'https://api.trycloudflare.com',
  'https://www.trycloudflare.com',
  'https://update.trycloudflare.com',
]);

if (!isOffline) {
  if (
    !tunnelUrl ||
    BLOCKED_URLS.has(tunnelUrl.toLowerCase()) ||
    !REAL_TUNNEL_REGEX.test(tunnelUrl)
  ) {
    console.error(
      `[MONOLITH TUNNEL ERROR] Refusing invalid or service tunnel URL: "${tunnelUrl}". Expected https://<word-word-...>.trycloudflare.com`
    );
    process.exit(1);
  }
}

try {
  if (isOffline) {
    fs.writeFileSync(urlFilePath, 'OFFLINE\n', 'utf8');
    console.log('[MONOLITH TUNNEL] Saved OFFLINE status to launcher/tunnel-url.txt');
  } else {
    fs.writeFileSync(urlFilePath, `${tunnelUrl}\n`, 'utf8');
    console.log(`[MONOLITH TUNNEL] Saved URL to launcher/tunnel-url.txt: ${tunnelUrl}`);
  }
} catch (err) {
  console.warn('[MONOLITH TUNNEL] Failed to write tunnel-url.txt:', err.message);
}

async function publishToFirestore() {
  if (!fs.existsSync(serviceAccountPath)) {
    console.log(
      '[MONOLITH TUNNEL] Tip: launcher/service-account.json not found. To auto-publish your tunnel URL to Firestore system/streamNode, place a Firebase Admin service account JSON at launcher/service-account.json.'
    );
    return;
  }

  try {
    const { initializeApp, cert, getApps } = await import('firebase-admin/app');
    const { getFirestore } = await import('firebase-admin/firestore');

    const serviceAccount = JSON.parse(fs.readFileSync(serviceAccountPath, 'utf8'));
    const app =
      getApps().length > 0
        ? getApps()[0]
        : initializeApp({
            credential: cert(serviceAccount),
          });

    const db = getFirestore(app);
    await db
      .collection('system')
      .doc('streamNode')
      .set(
        {
          url: isOffline ? '' : tunnelUrl,
          status: isOffline ? 'offline' : 'online',
          updatedAt: Date.now(),
        },
        { merge: true }
      );

    console.log(
      `[MONOLITH TUNNEL] Published system/streamNode -> status=${isOffline ? 'offline' : 'online'}${
        tunnelUrl ? ` url=${tunnelUrl}` : ''
      }`
    );
  } catch (err) {
    console.error('[MONOLITH TUNNEL] Failed to publish to Firestore:', err?.message || err);
  }
}

publishToFirestore();
