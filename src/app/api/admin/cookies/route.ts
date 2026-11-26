import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { verifyAdminRequest } from '@/lib/adminAuth';
import { getRecommendCacheSize } from '@/lib/yt-recommend';
import {
  addCookiePoolSlot,
  deleteCookiePoolSlot,
  getCookiePoolSlots,
  getCookiePoolSummary,
  resetCookiePoolSlot,
  validateNetscapeCookies,
} from '@/lib/cookiePool';
import {
  getCookiesFilePath,
  getResolverTelemetry,
  invalidateInnertubeSlot,
  resetInnertubeAndStreamCache,
} from '@/lib/yt-stream-resolver';

const MAX_COOKIES_BYTES = 2 * 1024 * 1024; // 2 MB

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const denied = verifyAdminRequest(req, 'admin-cookies');
  if (denied) return denied;

  return corsJson(
    {
      ok: true,
      poolSlots: getCookiePoolSlots(),
      summary: getCookiePoolSummary(),
      ...getResolverTelemetry(getRecommendCacheSize()),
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

  const payload = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const action = typeof payload.action === 'string' ? payload.action : 'updateLegacy';

  if (action === 'addSlot') {
    const label = typeof payload.label === 'string' ? payload.label : '';
    const cookiesText = typeof payload.cookiesText === 'string' ? payload.cookiesText : '';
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

    try {
      const slot = addCookiePoolSlot(label, cookiesText);
      resetInnertubeAndStreamCache();
      return corsJson(
        {
          ok: true,
          slot,
          poolSlots: getCookiePoolSlots(),
          summary: getCookiePoolSummary(),
          ...getResolverTelemetry(getRecommendCacheSize()),
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    } catch (err) {
      return corsJson(
        { error: err instanceof Error ? err.message : 'Failed adding cookie slot.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }
  }

  if (action === 'resetSlot') {
    const id = typeof payload.id === 'string' ? payload.id.trim() : '';
    const slot = id ? resetCookiePoolSlot(id) : null;
    if (!slot) {
      return corsJson(
        { error: 'Cookie slot not found.' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }
    invalidateInnertubeSlot(id);
    return corsJson(
      {
        ok: true,
        slot,
        poolSlots: getCookiePoolSlots(),
        summary: getCookiePoolSummary(),
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  if (action === 'deleteSlot') {
    const id = typeof payload.id === 'string' ? payload.id.trim() : '';
    const deleted = id ? deleteCookiePoolSlot(id) : false;
    if (!deleted) {
      return corsJson(
        { error: 'Cookie slot not found.' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }
    invalidateInnertubeSlot(id);
    return corsJson(
      {
        ok: true,
        poolSlots: getCookiePoolSlots(),
        summary: getCookiePoolSummary(),
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  // Legacy hot-swap /app/cookies.txt flow
  const cookiesText = typeof payload.cookiesText === 'string' ? payload.cookiesText : '';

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
      poolSlots: getCookiePoolSlots(),
      summary: getCookiePoolSummary(),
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
