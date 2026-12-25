// ECHOLITH - Cryptographically Strong Client & Server ID Generator

function fillRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes);
    return bytes;
  }
  throw new Error('Cryptographic random generator is unavailable in this environment.');
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Generates an unpredictable UUID v4 using Web Crypto (crypto.randomUUID / getRandomValues).
 */
export function createSecureUuid(): string {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID();
  }
  const bytes = fillRandomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Generates a prefixed cryptographically random identifier safe for URLs and Firestore doc IDs.
 * When hexBytes is omitted, returns `${prefix}${uuid}`; otherwise `${prefix}${randomHex}`.
 */
export function createSecureId(prefix: string, hexBytes?: number): string {
  if (typeof hexBytes === 'number' && hexBytes > 0) {
    return `${prefix}${bytesToHex(fillRandomBytes(hexBytes))}`;
  }
  return `${prefix}${createSecureUuid()}`;
}
