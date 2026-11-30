import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { checkEmailAccess } from '@/lib/accessStore';
import { ensureUserInUsageStore } from '@/lib/usageStore';
import { getSupporterTierForEmail } from '@/lib/supportStore';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'access-check', RATE_LIMITS.accessCheck);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const email = searchParams.get('email')?.trim() || '';
  const code = searchParams.get('code')?.trim() || '';

  const result = await checkEmailAccess(email, code || undefined);
  const supporterTier = email ? await getSupporterTierForEmail(email) : 'none';

  if (result.allowed && email) {
    try {
      await ensureUserInUsageStore(email);
    } catch (err) {
      console.warn('[ACCESS CHECK] Failed to ensure user in usage store:', err);
    }
  }

  return corsJson(
    {
      allowed: result.allowed,
      openAccess: result.openAccess,
      superAdmin: result.superAdmin,
      supporterTier,
      ...(result.inviteValid !== undefined ? { inviteValid: result.inviteValid } : {}),
      ...(result.inviteReason ? { inviteReason: result.inviteReason } : {}),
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
