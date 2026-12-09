import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { getSupportConfigSnapshot, toPublicSupportConfig } from '@/lib/supportStore';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'support-config', RATE_LIMITS.supportConfig);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const email = searchParams.get('email')?.trim() || '';

  const config = await getSupportConfigSnapshot();
  const publicConfig = toPublicSupportConfig(config, email || undefined);

  return corsJson(
    publicConfig,
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
      },
    },
    req
  );
}
