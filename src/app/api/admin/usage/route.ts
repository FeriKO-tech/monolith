import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { verifyAdminRequest } from '@/lib/adminAuth';
import { getAdminUsageReport, UsagePeriod } from '@/lib/usageStore';

function parseUsagePeriod(raw: string | null): UsagePeriod {
  if (raw === 'today' || raw === '7d' || raw === 'all') {
    return raw;
  }
  return 'all';
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const denied = verifyAdminRequest(req, 'admin-usage');
  if (denied) return denied;

  const period = parseUsagePeriod(req.nextUrl.searchParams.get('period'));

  try {
    const report = await getAdminUsageReport(period);
    return corsJson(
      {
        ok: true,
        ...report,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to load usage report.';
    return corsJson(
      { error: message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }
}
