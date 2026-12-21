// ECHOLITH — Protected Admin Metrics Endpoint (Prometheus Text 0.0.4 & Compact JSON)
import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/adminAuth';
import { corsJson, corsOptionsResponse, withCors } from '@/lib/cors';
import { getMetricsSnapshot, renderPrometheusMetrics } from '@/lib/observability/metrics';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const denied = verifyAdminRequest(req, 'admin-metrics');
  if (denied) return denied;

  const format = (req.nextUrl.searchParams.get('format') || 'prometheus').trim().toLowerCase();

  if (format === 'json') {
    return corsJson(
      {
        ok: true,
        ...getMetricsSnapshot(),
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

  const body = renderPrometheusMetrics();
  const res = new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
  return withCors(res, req);
}
