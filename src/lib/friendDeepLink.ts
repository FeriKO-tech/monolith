// ECHOLITH: SSR-safe Friend Code Deep-Link Helpers

export const PENDING_FRIEND_CODE_STORAGE_KEY = 'monolith_pending_friend_code';
export const DEFAULT_FRIEND_BASE_URL = 'https://echolith.web.app';
const FRIEND_CODE_RE = /^MNL-[A-Z0-9]{4,10}$/;

/**
 * Validates and normalizes a friend code such as "MNL-72ZLBN".
 * Accepts an optional full query string or raw parameter value.
 */
export function parseFriendCodeParam(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;

  let candidate = trimmed;
  if (trimmed.includes('?') || trimmed.includes('&') || trimmed.toLowerCase().startsWith('friend=')) {
    const queryPart = trimmed.startsWith('?')
      ? trimmed.slice(1)
      : trimmed.includes('?')
      ? trimmed.slice(trimmed.indexOf('?') + 1).split('#')[0]
      : trimmed;
    const params = new URLSearchParams(queryPart);
    const extracted = params.get('friend');
    if (!extracted) return null;
    candidate = extracted.trim();
  }

  const upper = candidate.toUpperCase();
  return FRIEND_CODE_RE.test(upper) ? upper : null;
}

/**
 * Builds the canonical shareable deep-link URL for a friend code.
 */
export function buildFriendShareUrl(code: string, origin?: string): string {
  const normalized = parseFriendCodeParam(code);
  if (!normalized) return '';
  const base =
    (origin && /^https?:\/\//i.test(origin.trim()) ? origin.trim() : '') ||
    (typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin)
      ? window.location.origin
      : DEFAULT_FRIEND_BASE_URL);
  return `${base.replace(/\/+$/, '')}/?friend=${encodeURIComponent(normalized)}`;
}

/**
 * Removes only the "friend" query parameter while keeping all other params and hash intact.
 */
export function buildUrlWithoutFriendParam(
  pathname: string,
  search: string,
  hash: string
): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  params.delete('friend');
  const nextQuery = params.toString();
  return `${pathname}${nextQuery ? `?${nextQuery}` : ''}${hash || ''}`;
}
