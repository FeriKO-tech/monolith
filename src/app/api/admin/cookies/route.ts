import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { verifyAdminRequest } from '@/lib/adminAuth';
import { getRecommendCacheSize } from '@/lib/yt-recommend';
import {
  getCookiesFilePath,
  getResolverTelemetry,
  resetInnertubeAndStreamCache,
} from '@/lib/yt-stream-resolver';

const MAX_COOKIES_BYTES = 2 * 1024 * 1024; // 2 MB

function validateNetscapeCookies(raw: string): { valid: boolean; cookieCount: number } {
  let validYoutubeCount = 0;
  let validTotalCount = 0;

  for (const rawLine of raw.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#HttpOnly_')) {
      line = line.slice('#HttpOnly_'.length);
    } else if (line.startsWith('#')) {
      continue;
    }

    const parts = line.split('\t');
    if (parts.length < 7) continue;

    const domain = (parts[0] || '').trim().toLowerCase();
    const name = (parts[5] || '').trim();
    if (!domain || !name) continue;

    validTotalCount += 1;
    if (domain.includes('youtube.com')) {
      validYoutubeCount += 1;
    }
  }

  return {
    valid: validTotalCount > 0 && validYoutubeCount > 0,
    cookieCount: validYoutubeCount,
  };
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const denied = verifyAdminRequest(req, 'admin-cookies');
  if (denied) return denied;

  const contentLength = Number(req.headers.get('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_COOKIES_BYTES + 4096) {
    return corsJson(
      { error: 'Payload exceeds 2 MB limit.' },
      { status: 413, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  let body: unknown;
  try {
    const rawBody = await req.text();
    if (Buffer.byteLength(rawBody, 'utf8') > MAX_COOKIES_BYTES + 4096) {
      return corsJson(
        { error: 'Payload exceeds 2 MB limit.' },
        { status: 413, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }
    body = JSON.parse(rawBody);
  } catch {
    return corsJson(
      { error: 'Invalid JSON payload.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const cookiesText =
    body && typeof body === 'object' && typeof (body as { cookiesText?: unknown }).cookiesText === 'string'
      ? (body as { cookiesText: string }).cookiesText
      : '';

  if (!cookiesText.trim()) {
    return corsJson(
      { error: 'cookiesText must be a non-empty string.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  if (Buffer.byteLength(cookiesText, 'utf8') > MAX_COOKIES_BYTES) {
    return corsJson(
      { error: 'cookies.txt exceeds 2 MB size limit.' },
      { status: 413, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const { valid, cookieCount } = validateNetscapeCookies(cookiesText);
  if (!valid) {
    return corsJson(
      {
        error:
          'Invalid Netscape cookies format: expected tab-delimited entries containing .youtube.com.',
      },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const targetPath = getCookiesFilePath();
  const normalizedContent = cookiesText.endsWith('\n') ? cookiesText : `${cookiesText}\n`;

  try {
    await fs.mkdir(/*turbopackIgnore: true*/ path.dirname(targetPath), { recursive: true });
    // Overwrite in-place without rename() so Docker single-file bind mounts never hit EBUSY
    await fs.writeFile(/*turbopackIgnore: true*/ targetPath, normalizedContent, 'utf8');
  } catch (err) {
    console.error('[ADMIN COOKIES WRITE ERROR]', err);
    return corsJson(
      {
        error: `Failed to write cookies file: ${
          err instanceof Error ? err.message : 'unknown filesystem error'
        }`,
      },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  resetInnertubeAndStreamCache();
  const telemetry = getResolverTelemetry(getRecommendCacheSize());

  return corsJson(
    {
      ok: true,
      youtubeCookieEntries: cookieCount,
      ...telemetry,
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
      },
    },
    req
  );
}
