import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildCspReportOnlyHeader,
  CSP_REPORT_ONLY_DIRECTIVES,
  CSP_REPORT_ONLY_HEADER_NAME,
  CSP_REPORT_URI,
  getCspReportOnlyHeaderEntry,
} from '@/lib/security/csp';
import {
  getCspReportSummary,
  parseCspReportPayload,
  recordCspViolations,
  resetCspReportStore,
  sanitizeCspUri,
} from '@/lib/security/cspReports';

interface FirebaseHostingHeader {
  key: string;
  value: string;
}

interface FirebaseHostingHeaderRule {
  source: string;
  headers: FirebaseHostingHeader[];
}

interface FirebaseHostingSite {
  site?: string;
  headers?: FirebaseHostingHeaderRule[];
}

interface FirebaseJsonConfig {
  hosting?: FirebaseHostingSite | FirebaseHostingSite[];
}

describe('Content-Security-Policy-Report-Only policy and config synchronization', () => {
  it('enforces baseline hardening directives without wildcards or unsafe-eval in script-src', () => {
    const header = buildCspReportOnlyHeader();
    const entry = getCspReportOnlyHeaderEntry();

    expect(entry.key).toBe('Content-Security-Policy-Report-Only');
    expect(entry.value).toBe(header);

    expect(CSP_REPORT_ONLY_DIRECTIVES['default-src']).toContain("'self'");
    expect(CSP_REPORT_ONLY_DIRECTIVES['object-src']).toEqual(["'none'"]);
    expect(CSP_REPORT_ONLY_DIRECTIVES['base-uri']).toEqual(["'self'"]);
    expect(CSP_REPORT_ONLY_DIRECTIVES['form-action']).toEqual(["'self'"]);
    expect(CSP_REPORT_ONLY_DIRECTIVES['frame-ancestors']).toEqual(["'self'"]);

    const scriptTokens = CSP_REPORT_ONLY_DIRECTIVES['script-src'];
    expect(scriptTokens).not.toContain('*');
    expect(scriptTokens).not.toContain("'unsafe-eval'");
    expect(scriptTokens).toContain("'wasm-unsafe-eval'");

    expect(header).toContain("default-src 'self'");
    expect(header).toContain("object-src 'none'");
    expect(header).toContain("base-uri 'self'");
    expect(header).toContain(`report-uri ${CSP_REPORT_URI}`);
    expect(header).not.toContain("'unsafe-eval'");
  });

  it('sanitizes CSP violation reports by stripping query strings/tokens and bounding aggregated map entries', () => {
    resetCspReportStore();
    expect(sanitizeCspUri('https://cdn.example.com/script.js?token=secret#frag')).toBe(
      'https://cdn.example.com/script.js'
    );
    expect(sanitizeCspUri('inline')).toBe('inline');
    expect(sanitizeCspUri('blob:https://echolith.web.app/uuid')).toBe('blob');

    const legacy = parseCspReportPayload({
      'csp-report': {
        'violated-directive': 'script-src-elem',
        'blocked-uri': 'https://evil.example/x.js?api_key=123',
        'document-uri': 'https://echolith.web.app/?invite=SECRET',
        'source-file': 'https://echolith.web.app/app.js?v=1',
      },
    });
    expect(legacy).toEqual([
      {
        violatedDirective: 'script-src-elem',
        blockedUri: 'https://evil.example/x.js',
        documentUri: 'https://echolith.web.app/',
        sourceFile: 'https://echolith.web.app/app.js',
      },
    ]);

    const reportingApi = parseCspReportPayload([
      {
        type: 'csp-violation',
        body: {
          effectiveDirective: 'img-src',
          blockedURL: 'https://unknown.cdn/cover.jpg?sig=abc',
          documentURL: 'https://echolith.web.app/playlists?collab=1',
        },
      },
    ]);
    recordCspViolations([...legacy, ...legacy, ...reportingApi], 1_700_000_000_000);

    const summary = getCspReportSummary();
    expect(summary.totalReceived).toBe(3);
    expect(summary.uniqueRules).toBe(2);
    expect(summary.topViolations[0].count).toBe(2);
    expect(summary.topViolations[0].blockedUri).toBe('https://evil.example/x.js');
    resetCspReportStore();
  });

  it('keeps firebase.json hosting headers strictly in sync with buildCspReportOnlyHeader()', () => {
    const firebaseJsonPath = path.resolve(process.cwd(), 'firebase.json');
    const parsed = JSON.parse(fs.readFileSync(firebaseJsonPath, 'utf8')) as FirebaseJsonConfig;
    const sites = Array.isArray(parsed.hosting)
      ? parsed.hosting
      : parsed.hosting
      ? [parsed.hosting]
      : [];

    expect(sites.length).toBeGreaterThanOrEqual(2);
    const expectedValue = buildCspReportOnlyHeader();

    for (const site of sites) {
      const catchAllRule = (site.headers || []).find((rule) => rule.source === '/**');
      expect(catchAllRule, `missing /** headers rule on site ${site.site ?? '(default)'}`).toBeDefined();
      const cspHeader = catchAllRule?.headers.find(
        (h) => h.key === CSP_REPORT_ONLY_HEADER_NAME
      );
      expect(
        cspHeader,
        `missing ${CSP_REPORT_ONLY_HEADER_NAME} on site ${site.site ?? '(default)'}`
      ).toBeDefined();
      expect(cspHeader?.value).toBe(expectedValue);
    }
  });

  it('wires the exact same CSP-Report-Only header in next.config.ts server mode and omits headers on STATIC_EXPORT=1', async () => {
    const prevStatic = process.env.STATIC_EXPORT;
    try {
      vi.resetModules();
      delete process.env.STATIC_EXPORT;
      const serverConfigMod = await import('../../next.config');
      const serverConfig = serverConfigMod.default;
      expect(typeof serverConfig.headers).toBe('function');
      const headerEntries = await serverConfig.headers!();
      const catchAll = headerEntries.find((r) => r.source === '/:path*');
      const cspHeader = catchAll?.headers.find((h) => h.key === CSP_REPORT_ONLY_HEADER_NAME);
      expect(cspHeader?.value).toBe(buildCspReportOnlyHeader());

      vi.resetModules();
      process.env.STATIC_EXPORT = '1';
      const staticConfigMod = await import('../../next.config');
      const staticConfig = staticConfigMod.default;
      expect(staticConfig.output).toBe('export');
      expect(staticConfig.headers).toBeUndefined();
    } finally {
      if (prevStatic === undefined) {
        delete process.env.STATIC_EXPORT;
      } else {
        process.env.STATIC_EXPORT = prevStatic;
      }
    }
  });
});
