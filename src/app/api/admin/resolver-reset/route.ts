import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { verifyAdminRequest } from '@/lib/adminAuth';
import { resetAnonymousResolver } from '@/lib/yt-stream-resolver';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const denied = verifyAdminRequest(req, 'admin-resolver-reset');
  if (denied) return denied;

  resetAnonymousResolver();

  return corsJson(
    {
      ok: true,
      resetAt: Date.now(),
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
