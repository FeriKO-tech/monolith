import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDatabase } from '@/lib/db/sqlite';

type NextRouteHandler = (req: NextRequest) => Promise<Response>;

async function importApiRoute(
  segments: string[],
  exportName: 'GET' | 'POST'
): Promise<NextRouteHandler> {
  const fullPath = path.resolve(process.cwd(), 'src', 'app', 'api', ...segments);
  const mod = (await import(pathToFileURL(fullPath).href)) as Record<string, unknown>;
  const handler = mod[exportName];
  if (typeof handler !== 'function') {
    throw new Error(`Expected ${exportName} export in ${fullPath}`);
  }
  return handler as NextRouteHandler;
}
import {
  buildCspReportOnlyHeader,
  COOP_HEADER_NAME,
  COOP_HEADER_VALUE,
  CSP_REPORT_ONLY_DIRECTIVES,
  CSP_REPORT_ONLY_HEADER_NAME,
  CSP_REPORT_URI,
  getCoopHeaderEntry,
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

interface FirebaseHostingRewrite {
  source: string;
  destination: string;
}

interface FirebaseHostingSite {
  site?: string;
  headers?: FirebaseHostingHeaderRule[];
  rewrites?: FirebaseHostingRewrite[];
}

interface FirebaseJsonConfig {
  hosting?: FirebaseHostingSite | FirebaseHostingSite[];
}

describe('Content-Security-Policy-Report-Only policy and config synchronization', () => {
  let tmpDir = '';
  const prevDbPath = process.env.MONOLITH_DB_PATH;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'echolith-csp-test-'));
    process.env.MONOLITH_DB_PATH = path.join(tmpDir, 'csp.db');
    closeDatabase();
  });

  afterAll(() => {
    closeDatabase();
    if (prevDbPath === undefined) {
      delete process.env.MONOLITH_DB_PATH;
    } else {
      process.env.MONOLITH_DB_PATH = prevDbPath;
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces baseline hardening directives without wildcards or unsafe-eval in script-src', () => {
    const header = buildCspReportOnlyHeader();
    const entry = getCspReportOnlyHeaderEntry();

    expect(entry.key).toBe('Content-Security-Policy-Report-Only');
    expect(entry.value).toBe(header);
    expect(getCoopHeaderEntry()).toEqual({
      key: COOP_HEADER_NAME,
      value: COOP_HEADER_VALUE,
    });
    expect(CSP_REPORT_ONLY_DIRECTIVES['img-src']).toContain('https:');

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

    // Verify SQLite persistence across database close and reopen (container restart)
    closeDatabase();
    const afterRestart = getCspReportSummary();
    expect(afterRestart.totalReceived).toBe(3);
    expect(afterRestart.uniqueRules).toBe(2);
    expect(afterRestart.topViolations[0].blockedUri).toBe('https://evil.example/x.js');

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

      const coopHeader = catchAllRule?.headers.find((h) => h.key === COOP_HEADER_NAME);
      expect(
        coopHeader,
        `missing ${COOP_HEADER_NAME} on site ${site.site ?? '(default)'}`
      ).toBeDefined();
      expect(coopHeader?.value).toBe(COOP_HEADER_VALUE);

      // Verify static HTML routes (/about, /privacy, /install) have rewrites before ** and no-cache headers
      const rewrites = site.rewrites || [];
      const fallbackIdx = rewrites.findIndex((r) => r.source === '**');
      expect(fallbackIdx, `missing ** rewrite on site ${site.site ?? '(default)'}`).toBeGreaterThan(-1);

      for (const routeName of ['about', 'privacy', 'install']) {
        const expectedDest = `/${routeName}/index.html`;
        for (const src of [`/${routeName}`, `/${routeName}/`]) {
          const idx = rewrites.findIndex((r) => r.source === src && r.destination === expectedDest);
          expect(idx, `missing rewrite ${src} -> ${expectedDest} on ${site.site ?? '(default)'}`).toBeGreaterThan(-1);
          expect(idx, `rewrite ${src} must precede ** on ${site.site ?? '(default)'}`).toBeLessThan(fallbackIdx);
        }

        for (const hdrSrc of [`/${routeName}`, `/${routeName}/`, `/${routeName}/index.html`]) {
          const hdrRule = (site.headers || []).find((r) => r.source === hdrSrc);
          const cc = hdrRule?.headers.find((h) => h.key === 'Cache-Control');
          expect(
            cc?.value,
            `missing no-cache header for ${hdrSrc} on ${site.site ?? '(default)'}`
          ).toBe('no-cache, must-revalidate');
        }
      }
    }
  });

  it('passes through navigation redirects in public/sw.js and isolates static subpage cache fallback', () => {
    const swPath = path.resolve(process.cwd(), 'public', 'sw.js');
    const swSource = fs.readFileSync(swPath, 'utf8');
    expect(swSource).toContain("res.type === 'opaqueredirect'");
    expect(swSource).toContain('isStandaloneStaticRoute');
    expect(swSource).toContain('isRedirectResponse');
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
      const coopHeader = catchAll?.headers.find((h) => h.key === COOP_HEADER_NAME);
      expect(coopHeader?.value).toBe(COOP_HEADER_VALUE);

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

  it('records POST /api/csp-report violations in getCspReportSummary() and exposes them in GET /api/admin/status without leaking secrets', async () => {
    const prevAdminToken = process.env.MONOLITH_ADMIN_TOKEN;
    const testToken = 'csp-status-route-test-token-2026';
    process.env.MONOLITH_ADMIN_TOKEN = testToken;
    resetCspReportStore();

    try {
      const postCspReport = await importApiRoute(['csp-report', 'route.ts'], 'POST');
      const getAdminStatus = await importApiRoute(['admin', 'status', 'route.ts'], 'GET');

      const reportReq = new NextRequest('http://localhost:3000/api/csp-report', {
        method: 'POST',
        headers: {
          'content-type': 'application/csp-report',
          'x-forwarded-for': '198.51.100.42',
        },
        body: JSON.stringify({
          'csp-report': {
            'effective-directive': 'connect-src',
            'blocked-uri': 'https://blocked.example.test/api/v1?secret=super-secret-value#frag',
            'document-uri': 'https://echolith.web.app/?invite=TOPSECRET',
            'source-file': 'https://echolith.web.app/_next/static/chunks/app.js?v=9',
          },
        }),
      });
      const reportRes = await postCspReport(reportReq);
      expect(reportRes.status).toBe(204);

      const summary = getCspReportSummary();
      expect(summary.totalReceived).toBe(1);
      expect(summary.uniqueRules).toBe(1);
      expect(summary.topViolations[0]).toMatchObject({
        violatedDirective: 'connect-src',
        blockedUri: 'https://blocked.example.test/api/v1',
        sampleDocumentUri: 'https://echolith.web.app/',
        count: 1,
      });

      // Unauthorized request is rejected
      const unauthStatusRes = await getAdminStatus(
        new NextRequest('http://localhost:3000/api/admin/status', {
          method: 'GET',
          headers: { 'x-forwarded-for': '198.51.100.43' },
        })
      );
      expect(unauthStatusRes.status).toBe(401);

      // Authorized admin status exposes cspReports summary without secret leakage
      const statusRes = await getAdminStatus(
        new NextRequest('http://localhost:3000/api/admin/status', {
          method: 'GET',
          headers: {
            authorization: `Bearer ${testToken}`,
            'x-forwarded-for': '198.51.100.44',
          },
        })
      );
      expect(statusRes.status).toBe(200);
      const rawJson = await statusRes.text();
      expect(rawJson).not.toContain('super-secret-value');
      expect(rawJson).not.toContain('TOPSECRET');
      expect(rawJson).not.toContain(testToken);

      const body = JSON.parse(rawJson) as {
        ok: boolean;
        cspReports: ReturnType<typeof getCspReportSummary>;
      };
      expect(body.ok).toBe(true);
      expect(body.cspReports).toEqual(summary);
    } finally {
      resetCspReportStore();
      if (prevAdminToken === undefined) {
        delete process.env.MONOLITH_ADMIN_TOKEN;
      } else {
        process.env.MONOLITH_ADMIN_TOKEN = prevAdminToken;
      }
    }
  }, 15_000);
});
