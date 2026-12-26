import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { checkEmailAccess } from '@/lib/accessStore';
import { getSupporterTierForEmail } from '@/lib/supportStore';
import { extractBearerToken, verifyFirebaseIdToken } from '@/lib/security/firebaseIdToken';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'access-check', RATE_LIMITS.accessCheck);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const code = searchParams.get('code')?.trim() || '';
  const token = extractBearerToken(req);

  // Authenticated callers get verified email-scoped access, superAdmin, and supporterTier.
  // Anonymous callers never receive email-specific whitelist or admin status (prevents enumeration).
  let verifiedEmail = '';
  if (token) {
    const verification = await verifyFirebaseIdToken(token);
    if (!verification.ok) {
      return corsJson(
        { error: verification.error },
        { status: verification.status, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }
    verifiedEmail = verification.claims.email;
  }

  const result = await checkEmailAccess(verifiedEmail, code || undefined);
  const supporterTier = verifiedEmail ? await getSupporterTierForEmail(verifiedEmail) : 'none';

  return corsJson(
    {
      allowed: verifiedEmail ? result.allowed : result.openAccess,
      openAccess: result.openAccess,
      superAdmin: verifiedEmail ? result.superAdmin : false,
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
