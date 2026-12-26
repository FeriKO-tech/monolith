// MONOLITH — Client Access Whitelist & Invite Redemption Helpers
'use client';

import {
  awaitStreamNodeResolution,
  isLocalOrigin,
  resolveApiUrl,
} from './streamNode';
import { isNativeApp } from './platform';
import { SupporterTier, normalizeSupporterTier } from './supportTypes';

const PENDING_INVITE_KEY = 'monolith_pending_invite_code';

export function stripInviteQueryParamFromUrl(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('invite')) return;
    url.searchParams.delete('invite');
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(window.history.state, '', nextUrl);
  } catch {}
}

export function getPendingInviteCode(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const urlInvite = new URLSearchParams(window.location.search).get('invite')?.trim();
    if (urlInvite) {
      const upper = urlInvite.toUpperCase();
      sessionStorage.setItem(PENDING_INVITE_KEY, upper);
      localStorage.setItem(PENDING_INVITE_KEY, upper);
      return upper;
    }
    const val = (
      sessionStorage.getItem(PENDING_INVITE_KEY) ||
      localStorage.getItem(PENDING_INVITE_KEY) ||
      ''
    )
      .trim()
      .toUpperCase();
    return val || null;
  } catch {
    return null;
  }
}

export function setPendingInviteCode(code: string | null): void {
  if (typeof window === 'undefined') return;
  const clean = (code || '').trim().toUpperCase();
  try {
    if (clean) {
      sessionStorage.setItem(PENDING_INVITE_KEY, clean);
      localStorage.setItem(PENDING_INVITE_KEY, clean);
    } else {
      sessionStorage.removeItem(PENDING_INVITE_KEY);
      localStorage.removeItem(PENDING_INVITE_KEY);
    }
  } catch {}
  stripInviteQueryParamFromUrl();
}

export function buildInviteShareUrl(code: string): string {
  const clean = code.trim().toUpperCase();
  if (typeof window === 'undefined') {
    return `https://echolith.web.app/?invite=${encodeURIComponent(clean)}`;
  }
  const origin =
    isLocalOrigin() || isNativeApp()
      ? 'https://echolith.web.app'
      : window.location.origin;
  return `${origin}/?invite=${encodeURIComponent(clean)}`;
}

export interface NodeAccessCheckResult {
  reachable: boolean;
  allowed: boolean;
  openAccess: boolean;
  superAdmin?: boolean;
  supporterTier?: SupporterTier;
  inviteValid?: boolean;
  inviteReason?: string;
}

export interface NodeAccessCheckOptions {
  idToken?: string | null;
  anonymousOnly?: boolean;
}

async function resolveCurrentFirebaseIdToken(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  try {
    const { auth } = await import('./firebase');
    const currentUser = auth?.currentUser;
    if (!currentUser) return null;
    const token = await currentUser.getIdToken();
    return token || null;
  } catch {
    return null;
  }
}

export async function checkEmailAccessWithNode(
  email: string,
  inviteCode?: string | null,
  options?: NodeAccessCheckOptions
): Promise<NodeAccessCheckResult> {
  const node = await awaitStreamNodeResolution(4500);
  const canCallNode = isLocalOrigin() || (node.status === 'online' && Boolean(node.activeUrl));

  if (!canCallNode) {
    return {
      reachable: false,
      allowed: false,
      openAccess: false,
    };
  }

  try {
    const qs = new URLSearchParams();
    if (inviteCode && inviteCode.trim()) {
      qs.set('code', inviteCode.trim().toUpperCase());
    }
    const headers: Record<string, string> = {};
    if (!options?.anonymousOnly) {
      const token = options?.idToken ?? (email ? await resolveCurrentFirebaseIdToken() : null);
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }
    const querySuffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await fetch(resolveApiUrl(`/api/access/check${querySuffix}`), {
      method: 'GET',
      cache: 'no-store',
      headers,
    });
    if (!res.ok) {
      return {
        reachable: false,
        allowed: false,
        openAccess: false,
      };
    }
    const data = await res.json();
    return {
      reachable: true,
      allowed: Boolean(data?.allowed),
      openAccess: Boolean(data?.openAccess),
      superAdmin: Boolean(data?.superAdmin),
      supporterTier: normalizeSupporterTier(data?.supporterTier),
      ...(data?.inviteValid !== undefined ? { inviteValid: Boolean(data.inviteValid) } : {}),
      ...(typeof data?.inviteReason === 'string' ? { inviteReason: data.inviteReason } : {}),
    };
  } catch {
    return {
      reachable: false,
      allowed: false,
      openAccess: false,
    };
  }
}

export async function redeemInviteWithNode(
  code: string,
  email: string,
  idToken?: string | null
): Promise<{ ok: boolean; error?: string; status?: number }> {
  const cleanCode = code.trim().toUpperCase();
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanCode || !cleanEmail) {
    return { ok: false, error: 'Invite code and email are required.' };
  }

  const node = await awaitStreamNodeResolution(4500);
  const canCallNode = isLocalOrigin() || (node.status === 'online' && Boolean(node.activeUrl));
  if (!canCallNode) {
    return {
      ok: false,
      error: 'Stream Node is offline. Connect your node to redeem invite links.',
    };
  }

  const resolvedToken = idToken ?? (await resolveCurrentFirebaseIdToken());
  if (!resolvedToken) {
    return {
      ok: false,
      status: 401,
      error: 'Authentication token is required to redeem an invite.',
    };
  }

  try {
    const res = await fetch(resolveApiUrl('/api/access/redeem'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resolvedToken}`,
      },
      body: JSON.stringify({
        code: cleanCode,
        email: cleanEmail,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        status: res.status,
        error: data?.error || `Failed to redeem invite (${res.status})`,
      };
    }
    return { ok: true, status: 200 };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error redeeming invite.',
    };
  }
}
