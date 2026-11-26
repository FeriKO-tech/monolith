import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WINDOWS_YTDLP_CANDIDATES = [
  'C:\\Users\\sasal\\AppData\\Local\\Programs\\Python\\Python313\\Scripts\\yt-dlp.exe',
  'yt-dlp.exe',
  'yt-dlp',
];

/**
 * Resolve a writable cookies path for yt-dlp (copies read-only bind-mounted cookies to /tmp).
 */
export function getWritableCookiesPath(sourceOverride?: string): string | null {
  const cookiesPath = sourceOverride?.trim() || process.env.YTDLP_COOKIES_PATH?.trim();
  if (!cookiesPath) return null;

  try {
    if (
      !fs.existsSync(/*turbopackIgnore: true*/ cookiesPath) ||
      !fs.statSync(/*turbopackIgnore: true*/ cookiesPath).isFile()
    ) {
      return null;
    }

    try {
      fs.accessSync(/*turbopackIgnore: true*/ cookiesPath, fs.constants.W_OK);
      return cookiesPath;
    } catch {
      const tmpCookiesDir = path.join(os.tmpdir(), 'monolith-ytdlp');
      fs.mkdirSync(/*turbopackIgnore: true*/ tmpCookiesDir, { recursive: true, mode: 0o700 });
      const tmpCookiesPath = path.join(tmpCookiesDir, 'cookies.txt');
      const srcStat = fs.statSync(/*turbopackIgnore: true*/ cookiesPath);
      const currentUid = typeof process.geteuid === 'function' ? process.geteuid() : null;
      let needsCopy = true;
      try {
        const dstStat = fs.statSync(/*turbopackIgnore: true*/ tmpCookiesPath);
        const sameOwner = currentUid === null || dstStat.uid === currentUid;
        if (sameOwner && dstStat.size === srcStat.size && dstStat.mtimeMs >= srcStat.mtimeMs) {
          needsCopy = false;
        }
      } catch {
        // Temp cookies file does not exist yet
      }
      if (needsCopy) {
        try {
          fs.unlinkSync(/*turbopackIgnore: true*/ tmpCookiesPath);
        } catch {
          // Ignore if destination does not exist yet
        }
        const content = fs.readFileSync(/*turbopackIgnore: true*/ cookiesPath);
        fs.writeFileSync(/*turbopackIgnore: true*/ tmpCookiesPath, content, { mode: 0o600 });
        fs.chmodSync(/*turbopackIgnore: true*/ tmpCookiesPath, 0o600);
      }
      return tmpCookiesPath;
    }
  } catch {
    return null;
  }
}

/**
 * Resolve the yt-dlp binary path using YTDLP_PATH or platform defaults.
 */
export function getYtDlpPath(): string {
  const configuredPath = process.env.YTDLP_PATH?.trim();
  if (configuredPath) {
    return configuredPath;
  }

  if (process.platform === 'win32') {
    for (const candidate of WINDOWS_YTDLP_CANDIDATES) {
      try {
        if (fs.existsSync(/*turbopackIgnore: true*/ candidate)) {
          return candidate;
        }
      } catch {
        // Try next candidate if path cannot be inspected
      }
    }
  }

  return 'yt-dlp';
}

/**
 * Append PO-token provider and cookies flags to yt-dlp arguments when configured.
 */
export function buildYtDlpArgs(baseArgs: string[]): string[] {
  const prefixArgs: string[] = [];

  const potBaseUrl = process.env.YTDLP_POT_BASE_URL?.trim();
  if (potBaseUrl) {
    prefixArgs.push('--extractor-args', `youtubepot-bgutilhttp:base_url=${potBaseUrl}`);
  }

  const writableCookies = getWritableCookiesPath();
  if (writableCookies) {
    prefixArgs.push('--cookies', writableCookies);
  }

  return [...prefixArgs, ...baseArgs];
}
