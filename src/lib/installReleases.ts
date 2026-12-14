'use client';

export const RELEASES_API_URL =
  'https://api.github.com/repos/FeriKO-tech/echolith-releases/releases/latest';
export const RELEASES_LATEST_URL =
  'https://github.com/FeriKO-tech/echolith-releases/releases/latest';

export const ALTSTORE_SOURCE_URL =
  'https://raw.githubusercontent.com/FeriKO-tech/echolith-releases/main/altstore-source.json';
export const SIDESTORE_ADD_URL = `sidestore://source?url=${ALTSTORE_SOURCE_URL}`;
export const ALTSTORE_ADD_URL = `altstore://source?url=${ALTSTORE_SOURCE_URL}`;

interface GithubReleaseAsset {
  name?: string;
  browser_download_url?: string;
}

interface GithubLatestRelease {
  tag_name?: string;
  assets?: GithubReleaseAsset[];
}

export interface ReleaseDownloadLinks {
  tag: string | null;
  windowsUrl: string;
  androidUrl: string;
  iosUrl: string;
}

export const FALLBACK_DOWNLOAD_LINKS: ReleaseDownloadLinks = {
  tag: null,
  windowsUrl: RELEASES_LATEST_URL,
  androidUrl: RELEASES_LATEST_URL,
  iosUrl: RELEASES_LATEST_URL,
};

let cachedReleaseLinks: ReleaseDownloadLinks | null = null;
let inflightReleaseRequest: Promise<ReleaseDownloadLinks | null> | null = null;

function isSafeHttpsUrl(raw?: string): raw is string {
  if (!raw || typeof raw !== 'string') return false;
  try {
    return new URL(raw).protocol === 'https:';
  } catch {
    return false;
  }
}

function findAssetDownloadUrl(
  assets: GithubReleaseAsset[],
  extension: '.exe' | '.apk' | '.ipa'
): string {
  const match = assets.find((asset) => {
    const name = (asset?.name || '').toLowerCase();
    return name.endsWith(extension) && isSafeHttpsUrl(asset?.browser_download_url);
  });
  return match?.browser_download_url || RELEASES_LATEST_URL;
}

export function getCachedReleaseLinks(): ReleaseDownloadLinks | null {
  return cachedReleaseLinks;
}

export async function fetchLatestReleaseLinks(): Promise<ReleaseDownloadLinks | null> {
  if (cachedReleaseLinks) return cachedReleaseLinks;
  if (inflightReleaseRequest) return inflightReleaseRequest;

  inflightReleaseRequest = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch(RELEASES_API_URL, {
        method: 'GET',
        headers: { Accept: 'application/vnd.github+json' },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as GithubLatestRelease | null;
      const assets = Array.isArray(data?.assets) ? data.assets : [];
      const tag =
        typeof data?.tag_name === 'string' && data.tag_name.trim()
          ? data.tag_name.trim()
          : null;

      const resolved: ReleaseDownloadLinks = {
        tag,
        windowsUrl: findAssetDownloadUrl(assets, '.exe'),
        androidUrl: findAssetDownloadUrl(assets, '.apk'),
        iosUrl: findAssetDownloadUrl(assets, '.ipa'),
      };
      cachedReleaseLinks = resolved;
      return resolved;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      inflightReleaseRequest = null;
    }
  })();

  return inflightReleaseRequest;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback for restrictive iOS WKWebView contexts
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}
