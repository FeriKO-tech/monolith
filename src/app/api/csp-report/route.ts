import { NextRequest, NextResponse } from 'next/server';
import { corsOptionsResponse, getCorsHeaders } from '@/lib/cors';
import { checkRateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import {
  MAX_CSP_REPORT_BODY_BYTES,
  parseCspReportPayload,
  recordCspViolations,
} from '@/lib/security/cspReports';

const ACCEPTED_CONTENT_TYPES = [
  'application/csp-report',
  'application/reports+json',
  'application/json',
];

function isAcceptedContentType(raw: string | null): boolean {
  if (!raw) return false;
  const mediaType = raw.split(';')[0].trim().toLowerCase();
  return ACCEPTED_CONTENT_TYPES.includes(mediaType);
}

async function readBodyWithinLimit(req: NextRequest, maxBytes: number): Promise<string | null> {
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }

  if (!req.body) {
    return '';
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const limited = checkRateLimit(req, 'csp-report', RATE_LIMITS.cspReport);
  if (limited) return limited;

  const baseHeaders = {
    ...getCorsHeaders(req),
    'Cache-Control': 'no-store',
  };

  if (!isAcceptedContentType(req.headers.get('content-type'))) {
    return new NextResponse(null, { status: 415, headers: baseHeaders });
  }

  const rawBody = await readBodyWithinLimit(req, MAX_CSP_REPORT_BODY_BYTES);
  if (rawBody === null) {
    return new NextResponse(null, { status: 413, headers: baseHeaders });
  }

  if (rawBody.trim()) {
    try {
      const parsed: unknown = JSON.parse(rawBody);
      const violations = parseCspReportPayload(parsed);
      recordCspViolations(violations);
    } catch {
      // Ignore malformed report payloads gracefully without error noise
    }
  }

  return new NextResponse(null, { status: 204, headers: baseHeaders });
}
