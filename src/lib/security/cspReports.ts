// ECHOLITH - Persistent Bounded CSP Violation Report Sanitizer & SQLite Aggregator
// Strips URL queries, fragments, and credentials so tokens/PII are never stored or logged.
import { getDatabase, runInTransaction } from '../db/sqlite';

export const MAX_CSP_REPORT_BODY_BYTES = 8 * 1024; // 8 KB hard cap
export const MAX_CSP_AGGREGATE_KEYS = 200;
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

interface CspReportRow extends Record<string, unknown> {
  violated_directive: string;
  blocked_uri: string;
  count: number;
  last_seen_at: number;
  sample_document_uri: string;
  sample_source_file: string | null;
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

  const db = getDatabase();
  return runInTransaction(
    db,
    () => {
      const upsertStmt = db.prepare(
        `INSERT INTO csp_reports
           (rule_key, violated_directive, blocked_uri, count, last_seen_at, sample_document_uri, sample_source_file)
         VALUES (?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(rule_key) DO UPDATE SET
           count = csp_reports.count + 1,
           last_seen_at = excluded.last_seen_at,
           sample_document_uri = excluded.sample_document_uri,
           sample_source_file = COALESCE(excluded.sample_source_file, csp_reports.sample_source_file)`
      );

      for (const v of violations) {
        const key = `${v.violatedDirective}|${v.blockedUri}`;
        upsertStmt.run(
          key,
          v.violatedDirective,
          v.blockedUri,
          now,
          v.documentUri,
          v.sourceFile ?? null
        );
      }

      db.prepare(
        `INSERT INTO csp_meta (id, total_received)
         VALUES (1, ?)
         ON CONFLICT(id) DO UPDATE SET total_received = csp_meta.total_received + excluded.total_received`
      ).run(violations.length);

      // Cap total unique rows to MAX_CSP_AGGREGATE_KEYS by evicting oldest last_seen_at entries
      const countRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM csp_reports')
        .get<{ cnt?: number | bigint }>();
      const totalUnique = Number(countRow?.cnt ?? 0);
      if (totalUnique > MAX_CSP_AGGREGATE_KEYS) {
        const excess = totalUnique - MAX_CSP_AGGREGATE_KEYS;
        db.prepare(
          `DELETE FROM csp_reports
           WHERE rule_key IN (
             SELECT rule_key FROM csp_reports
             ORDER BY last_seen_at ASC, rowid ASC
             LIMIT ?
           )`
        ).run(excess);
      }

      return violations.length;
    },
    'IMMEDIATE'
  );
}

export function getCspReportSummary(): {
  totalReceived: number;
  uniqueRules: number;
  topViolations: CspViolationAggregateEntry[];
} {
  const db = getDatabase();
  return runInTransaction(
    db,
    () => {
      const metaRow = db
        .prepare('SELECT total_received FROM csp_meta WHERE id = 1')
        .get<{ total_received?: number | bigint }>();
      const uniqueRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM csp_reports')
        .get<{ cnt?: number | bigint }>();
      const topRows = db
        .prepare(
          `SELECT violated_directive, blocked_uri, count, last_seen_at, sample_document_uri, sample_source_file
           FROM csp_reports
           ORDER BY count DESC, last_seen_at DESC
           LIMIT 20`
        )
        .all<CspReportRow>();

      const topViolations: CspViolationAggregateEntry[] = topRows.map((row) => ({
        violatedDirective: String(row.violated_directive),
        blockedUri: String(row.blocked_uri),
        count: Math.max(0, Math.floor(Number(row.count) || 0)),
        lastSeenAt: Number(row.last_seen_at) || 0,
        sampleDocumentUri: String(row.sample_document_uri || ''),
        ...(row.sample_source_file ? { sampleSourceFile: String(row.sample_source_file) } : {}),
      }));

      return {
        totalReceived: Math.max(0, Math.floor(Number(metaRow?.total_received ?? 0))),
        uniqueRules: Math.max(0, Math.floor(Number(uniqueRow?.cnt ?? 0))),
        topViolations,
      };
    },
    'DEFERRED'
  );
}

export function resetCspReportStore(): void {
  const db = getDatabase();
  runInTransaction(
    db,
    () => {
      db.prepare('DELETE FROM csp_reports').run();
      db.prepare('UPDATE csp_meta SET total_received = 0 WHERE id = 1').run();
    },
    'IMMEDIATE'
  );
}
