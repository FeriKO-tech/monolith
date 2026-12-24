// ECHOLITH - Bounded In-Memory CSP Violation Report Sanitizer & Aggregator
// Strips URL queries, fragments, and credentials so tokens/PII are never stored or logged.

export const MAX_CSP_REPORT_BODY_BYTES = 8 * 1024; // 8 KB hard cap
const MAX_CSP_AGGREGATE_KEYS = 200;
const MAX_FIELD_LEN = 160;

export interface SanitizedCspViolation {
  violatedDirective: string;
  blockedUri: string;
  documentUri: string;
  sourceFile?: string;
}

export interface CspViolationAggregateEntry {
  violatedDirective: string;
  blockedUri: string;
  count: number;
  lastSeenAt: number;
  sampleDocumentUri: string;
  sampleSourceFile?: string;
}

interface CspReportGlobalStore {
  entries: Map<string, CspViolationAggregateEntry>;
  totalReceived: number;
}

const globalCspStore = globalThis as typeof globalThis & {
  __monolithCspReports?: CspReportGlobalStore;
};

function getCspStore(): CspReportGlobalStore {
  if (!globalCspStore.__monolithCspReports) {
    globalCspStore.__monolithCspReports = {
      entries: new Map(),
      totalReceived: 0,
    };
  }
  return globalCspStore.__monolithCspReports;
}

export function sanitizeCspDirective(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .slice(0, 64);
}

/**
 * Normalizes a URI field from a CSP report by stripping query strings, hash fragments,
 * and embedded credentials while preserving special CSP tokens like "inline", "eval", "blob", "data".
 */
export function sanitizeCspUri(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const lower = trimmed.toLowerCase();
  if (
    lower === 'inline' ||
    lower === 'eval' ||
    lower === 'self' ||
    lower === 'data' ||
    lower === 'blob' ||
    lower === 'about' ||
    lower === 'filesystem' ||
    lower === 'wasm-eval'
  ) {
    return lower;
  }

  if (lower.startsWith('data:') || lower.startsWith('blob:') || lower.startsWith('about:')) {
    return lower.split(':')[0];
  }

  try {
    const parsed = new URL(trimmed);
    const cleanPath = parsed.pathname.slice(0, 80);
    return `${parsed.protocol}//${parsed.host}${cleanPath}`.slice(0, MAX_FIELD_LEN);
  } catch {
    // Strip any query/hash even for malformed or relative values
    return trimmed.split(/[?#]/)[0].slice(0, MAX_FIELD_LEN);
  }
}

function readStringField(obj: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return val;
    }
  }
  return '';
}

function extractSingleViolation(raw: unknown): SanitizedCspViolation | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;

  // Standard report-uri envelope: { "csp-report": { ... } }
  const nestedCsp =
    record['csp-report'] && typeof record['csp-report'] === 'object'
      ? (record['csp-report'] as Record<string, unknown>)
      : null;

  // Reporting API envelope: { type: "csp-violation", body: { ... } }
  const nestedBody =
    record.body && typeof record.body === 'object'
      ? (record.body as Record<string, unknown>)
      : null;

  const target = nestedCsp ?? nestedBody ?? record;

  const violatedDirective = sanitizeCspDirective(
    readStringField(target, [
      'effective-directive',
      'effectiveDirective',
      'violated-directive',
      'violatedDirective',
    ])
  );
  const blockedUri = sanitizeCspUri(
    readStringField(target, ['blocked-uri', 'blockedURL', 'blockedUri'])
  );
  const documentUri = sanitizeCspUri(
    readStringField(target, ['document-uri', 'documentURL', 'documentUri'])
  );
  const sourceFile = sanitizeCspUri(
    readStringField(target, ['source-file', 'sourceFile'])
  );

  if (!violatedDirective && !blockedUri) return null;

  return {
    violatedDirective: violatedDirective || 'unknown',
    blockedUri: blockedUri || 'unknown',
    documentUri: documentUri || 'unknown',
    ...(sourceFile ? { sourceFile } : {}),
  };
}

export function parseCspReportPayload(payload: unknown): SanitizedCspViolation[] {
  if (Array.isArray(payload)) {
    const out: SanitizedCspViolation[] = [];
    for (const item of payload.slice(0, 20)) {
      const parsed = extractSingleViolation(item);
      if (parsed) out.push(parsed);
    }
    return out;
  }
  const single = extractSingleViolation(payload);
  return single ? [single] : [];
}

export function recordCspViolations(
  violations: SanitizedCspViolation[],
  now = Date.now()
): number {
  if (violations.length === 0) return 0;
  const store = getCspStore();

  for (const v of violations) {
    const key = `${v.violatedDirective}|${v.blockedUri}`;
    const existing = store.entries.get(key);
    if (existing) {
      store.entries.delete(key);
      existing.count += 1;
      existing.lastSeenAt = now;
      existing.sampleDocumentUri = v.documentUri;
      if (v.sourceFile) existing.sampleSourceFile = v.sourceFile;
      store.entries.set(key, existing);
    } else {
      while (store.entries.size >= MAX_CSP_AGGREGATE_KEYS) {
        const oldestKey = store.entries.keys().next().value;
        if (oldestKey === undefined) break;
        store.entries.delete(oldestKey);
      }
      store.entries.set(key, {
        violatedDirective: v.violatedDirective,
        blockedUri: v.blockedUri,
        count: 1,
        lastSeenAt: now,
        sampleDocumentUri: v.documentUri,
        ...(v.sourceFile ? { sampleSourceFile: v.sourceFile } : {}),
      });
    }
    store.totalReceived += 1;
  }

  return violations.length;
}

export function getCspReportSummary(): {
  totalReceived: number;
  uniqueRules: number;
  topViolations: CspViolationAggregateEntry[];
} {
  const store = getCspStore();
  const topViolations = Array.from(store.entries.values())
    .sort((a, b) => b.count - a.count || b.lastSeenAt - a.lastSeenAt)
    .slice(0, 20);
  return {
    totalReceived: store.totalReceived,
    uniqueRules: store.entries.size,
    topViolations,
  };
}

export function resetCspReportStore(): void {
  const store = getCspStore();
  store.entries.clear();
  store.totalReceived = 0;
}
