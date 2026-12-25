import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const shutdownMock = vi.hoisted(() => ({
  draining: false,
}));

vi.mock('@/lib/observability/shutdown', () => ({
  isServerShuttingDown: () => shutdownMock.draining,
}));
vi.mock('@/lib/telegramBackup', () => ({
  ensureBackupSchedulerStarted: vi.fn(),
}));
vi.mock('@/lib/yt-stream-resolver', () => ({
  warmLayer2ResolverOnce: vi.fn(() => Promise.resolve()),
}));
vi.mock('@/lib/ytdlp', () => ({
  warmYtDlpDaemonOnce: vi.fn(() => Promise.resolve()),
}));
vi.mock('@/lib/ytProxy', () => ({
  isYtProxyEnabled: () => false,
}));
vi.mock('@/lib/soundcloud', () => ({
  warmSoundCloudClientIdOnce: vi.fn(() => Promise.resolve()),
}));

type NextRouteHandler = (req: NextRequest) => Promise<Response>;

async function importHealthGetHandler(): Promise<NextRouteHandler> {
  const fullPath = path.resolve(process.cwd(), 'src', 'app', 'api', 'health', 'route.ts');
  const mod = (await import(pathToFileURL(fullPath).href)) as Record<string, unknown>;
  const handler = mod.GET;
  if (typeof handler !== 'function') {
    throw new Error(`Expected GET export in ${fullPath}`);
  }
  return handler as NextRouteHandler;
}

describe('GET /api/health', () => {
  const prevVersion = process.env.NEXT_PUBLIC_APP_VERSION;
  const prevCommit = process.env.NEXT_PUBLIC_COMMIT_SHA;

  afterEach(() => {
    shutdownMock.draining = false;
    if (prevVersion === undefined) delete process.env.NEXT_PUBLIC_APP_VERSION;
    else process.env.NEXT_PUBLIC_APP_VERSION = prevVersion;
    if (prevCommit === undefined) delete process.env.NEXT_PUBLIC_COMMIT_SHA;
    else process.env.NEXT_PUBLIC_COMMIT_SHA = prevCommit;
  });

  it('returns version, short commit, service metadata, and providerBreakers with 200 OK', async () => {
    process.env.NEXT_PUBLIC_APP_VERSION = 'v3.8.1';
    process.env.NEXT_PUBLIC_COMMIT_SHA = 'ABCDEF1234567890';

    const GET = await importHealthGetHandler();
    const req = new NextRequest('http://localhost:3000/api/health', {
      headers: { 'x-monolith-client-ip': '198.51.100.41' },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.service).toBe('monolith-node');
    expect(body.version).toBe('3.8.1');
    expect(body.commit).toBe('abcdef1');
    expect(typeof body.ts).toBe('number');
    expect(typeof body.providerBreakers).toBe('object');
  });

  it('includes version and commit on 503 draining responses with safe fallback', async () => {
    shutdownMock.draining = true;
    process.env.NEXT_PUBLIC_APP_VERSION = '3.8.1';
    delete process.env.NEXT_PUBLIC_COMMIT_SHA;

    const GET = await importHealthGetHandler();
    const req = new NextRequest('http://localhost:3000/api/health', {
      headers: { 'x-monolith-client-ip': '198.51.100.42' },
    });
    const res = await GET(req);
    expect(res.status).toBe(503);

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(body.status).toBe('draining');
    expect(body.version).toBe('3.8.1');
    expect(typeof body.commit).toBe('string');
    expect((body.commit as string).length).toBeGreaterThan(0);
  });
});
