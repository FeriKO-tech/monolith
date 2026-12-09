// MONOLITH — Live Lyrics Line-by-Line Translation Proxy (LRU Cached)
import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonWithLimit,
  REQUEST_BODY_LIMITS,
} from '@/lib/requestGuard';

type TargetLang = 'ru' | 'uk' | 'en';

interface CachedTranslation {
  translatedLines: string[];
  detectedLang?: string;
}

interface CachedTranslationEntry {
  payload: CachedTranslation;
  expiresAt: number;
}

const MAX_LINES = 180;
const MAX_TOTAL_CHARS = 12_000;
const MAX_CACHE_ENTRIES = 200;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const BATCH_CHAR_LIMIT = 2800;
const ALLOWED_LANGS = new Set<TargetLang>(['ru', 'uk', 'en']);

const globalTrCache = globalThis as typeof globalThis & {
  __monolithLyricsTranslateCache?: Map<string, CachedTranslationEntry>;
};

function getCache(): Map<string, CachedTranslationEntry> {
  if (!globalTrCache.__monolithLyricsTranslateCache) {
    globalTrCache.__monolithLyricsTranslateCache = new Map();
  }
  return globalTrCache.__monolithLyricsTranslateCache;
}

function cacheGet(key: string): CachedTranslation | undefined {
  const cache = getCache();
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (typeof hit.expiresAt !== 'number' || hit.expiresAt <= Date.now()) {
    cache.delete(key);
    return undefined;
  }
  // Refresh LRU order
  cache.delete(key);
  cache.set(key, hit);
  return hit.payload;
}

function cacheSet(key: string, value: CachedTranslation): void {
  const cache = getCache();
  if (cache.has(key)) cache.delete(key);
  cache.set(key, {
    payload: value,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (!oldest) break;
    cache.delete(oldest);
  }
}

async function translateBatch(
  batch: string[],
  targetLang: TargetLang
): Promise<{ lines: string[]; detectedLang?: string }> {
  const sanitized = batch.map((l) => l.replace(/[\r\n]+/g, ' ').trim());
  const joined = sanitized.join('\n');

  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
    targetLang
  )}&dt=t`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'User-Agent': 'Mozilla/5.0',
      },
      body: new URLSearchParams({ q: joined }).toString(),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Translate upstream HTTP ${res.status}`);
    }

    const data = (await res.json()) as unknown[];
    const segments = Array.isArray(data?.[0]) ? (data[0] as unknown[]) : [];
    const combined = segments
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('');

    const detectedLang =
      typeof data?.[2] === 'string' && data[2].trim() ? data[2].trim().toLowerCase() : undefined;

    const splitLines = combined.split(/\r?\n/);

    // Ensure strict 1-to-1 alignment with input batch length
    const aligned: string[] = [];
    for (let i = 0; i < batch.length; i++) {
      aligned.push((splitLines[i] ?? '').trim());
    }

    return { lines: aligned, detectedLang };
  } finally {
    clearTimeout(timeout);
  }
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const blocked = guardApiRequest(req, 'lyricsTranslate', RATE_LIMITS.lyricsTranslate);
  if (blocked) return blocked;

  let body: { lines?: unknown; targetLang?: unknown; trackKey?: unknown };
  try {
    body = await readJsonWithLimit<{ lines?: unknown; targetLang?: unknown; trackKey?: unknown }>(
      req,
      REQUEST_BODY_LIMITS.lyricsTranslate
    );
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return corsJson({ error: 'Invalid JSON body' }, { status: 400 }, req);
  }

  const rawLang = typeof body?.targetLang === 'string' ? body.targetLang.trim().toLowerCase() : '';
  if (!ALLOWED_LANGS.has(rawLang as TargetLang)) {
    return corsJson({ error: 'Unsupported targetLang (expected ru, uk, or en)' }, { status: 400 }, req);
  }
  const targetLang = rawLang as TargetLang;

  if (!Array.isArray(body?.lines)) {
    return corsJson({ error: 'lines must be an array of strings' }, { status: 400 }, req);
  }

  const lines = body.lines
    .slice(0, MAX_LINES)
    .map((item) => (typeof item === 'string' ? item : ''));

  const totalChars = lines.reduce((sum, l) => sum + l.length, 0);
  if (totalChars > MAX_TOTAL_CHARS) {
    return corsJson({ error: 'Lyrics payload exceeds 12,000 characters limit' }, { status: 400 }, req);
  }

  const trackKey =
    typeof body?.trackKey === 'string' && body.trackKey.trim()
      ? body.trackKey.trim().slice(0, 120)
      : '';
  const linesSha1 = crypto
    .createHash('sha1')
    .update(lines.join('\n'))
    .digest('hex')
    .slice(0, 16);
  const cacheKey = `${trackKey || 'anon'}:${targetLang}:${lines.length}:${linesSha1}`;

  if (cacheKey) {
    const cached = cacheGet(cacheKey);
    if (cached && cached.translatedLines.length === lines.length) {
      return corsJson(cached, { status: 200 }, req);
    }
  }

  // Only translate non-empty, non-symbol lines while preserving exact 1-to-1 indices
  const translatedLines = new Array<string>(lines.length).fill('');
  const nonEmptyIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed && trimmed !== '♪' && trimmed !== '♫' && trimmed !== '...') {
      nonEmptyIndices.push(i);
    }
  }

  if (nonEmptyIndices.length === 0) {
    return corsJson({ translatedLines, detectedLang: targetLang }, { status: 200 }, req);
  }

  // Split into character-bounded batches
  const batches: number[][] = [];
  let currentBatch: number[] = [];
  let currentChars = 0;

  for (const idx of nonEmptyIndices) {
    const len = lines[idx].length + 2;
    if (currentBatch.length > 0 && currentChars + len > BATCH_CHAR_LIMIT) {
      batches.push(currentBatch);
      currentBatch = [];
      currentChars = 0;
    }
    currentBatch.push(idx);
    currentChars += len;
  }
  if (currentBatch.length > 0) batches.push(currentBatch);

  let detectedLang: string | undefined;

  try {
    for (const batchIndices of batches) {
      const batchTexts = batchIndices.map((i) => lines[i]);
      const result = await translateBatch(batchTexts, targetLang);
      if (!detectedLang && result.detectedLang) {
        detectedLang = result.detectedLang;
      }
      for (let j = 0; j < batchIndices.length; j++) {
        translatedLines[batchIndices[j]] = result.lines[j] || '';
      }
    }
  } catch (err) {
    return corsJson(
      {
        error: err instanceof Error ? err.message : 'Translation service unavailable',
      },
      { status: 502 },
      req
    );
  }

  const payload: CachedTranslation = {
    translatedLines,
    ...(detectedLang ? { detectedLang } : {}),
  };

  if (cacheKey) {
    cacheSet(cacheKey, payload);
  }

  return corsJson(payload, { status: 200 }, req);
}
