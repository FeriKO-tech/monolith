import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Agent } from 'undici';
import { fetchWithUndiciDispatcher } from '@/lib/undiciFetch';

describe('fetchWithUndiciDispatcher', () => {
  let server: http.Server;
  let baseUrl: string;
  let agent: Agent;

  beforeAll(async () => {
    agent = new Agent({ connect: { family: 4, timeout: 2_000 } });
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        if (req.url === '/range') {
          res.writeHead(206, {
            'Content-Type': 'audio/mp4',
            'Content-Range': 'bytes 0-3/16',
            'X-Echo-Range': String(req.headers.range ?? ''),
          });
          res.end(Buffer.from([1, 2, 3, 4]));
          return;
        }
        const body = Buffer.concat(chunks).toString('utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            method: req.method,
            customHeader: req.headers['x-test-client'] ?? null,
            body,
          })
        );
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await agent.close();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('streams GET responses with undici Agent, global Headers, and AbortSignal', async () => {
    const controller = new AbortController();
    const headers = new Headers({ Range: 'bytes=0-3' });

    const res = await fetchWithUndiciDispatcher(
      `${baseUrl}/range`,
      { method: 'GET', headers, signal: controller.signal },
      agent
    );

    expect(res.status).toBe(206);
    expect(res.headers.get('x-echo-range')).toBe('bytes=0-3');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4]);
  });

  it('forwards Request instances with method, headers, and POST body', async () => {
    const req = new Request(`${baseUrl}/echo`, {
      method: 'POST',
      headers: { 'X-Test-Client': 'innertube-compat', 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId: 'Cp1xYcVZhoY' }),
    });

    const res = await fetchWithUndiciDispatcher(req, undefined, agent);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      method: string;
      customHeader: string | null;
      body: string;
    };
    expect(data.method).toBe('POST');
    expect(data.customHeader).toBe('innertube-compat');
    expect(data.body).toBe('{"videoId":"Cp1xYcVZhoY"}');
  });
});