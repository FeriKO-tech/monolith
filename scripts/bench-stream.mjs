#!/usr/bin/env node
// ECHOLITH - Reproducible Stream Latency, iOS Range Sequence & Security Guard Benchmark CLI
import { performance } from 'node:perf_hooks';

const IOS_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

const IOS_RANGE_STEPS = [
  'bytes=0-1',
  'bytes=0-65535',
  'bytes=147456-212991',
  'bytes=311296-376831',
];

function parseArgs(argv) {
  const args = {
    baseUrl: (process.env.BENCH_BASE_URL || 'https://monolith-node.duckdns.org').replace(/\/+$/, ''),
    videoId: process.env.BENCH_VIDEO_ID || 'fJ9rUzIMcZQ',
    origin: process.env.BENCH_ORIGIN || 'https://echolith.web.app',
    timeoutMs: 25_000,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur === '-h' || cur === '--help') {
      args.help = true;
    } else if (cur === '--base-url' && argv[i + 1]) {
      args.baseUrl = argv[++i].replace(/\/+$/, '');
    } else if (cur.startsWith('--base-url=')) {
      args.baseUrl = cur.slice('--base-url='.length).replace(/\/+$/, '');
    } else if (cur === '--video-id' && argv[i + 1]) {
      args.videoId = argv[++i].trim();
    } else if (cur.startsWith('--video-id=')) {
      args.videoId = cur.slice('--video-id='.length).trim();
    } else if (cur === '--origin' && argv[i + 1]) {
      args.origin = argv[++i].trim();
    } else if (cur.startsWith('--origin=')) {
      args.origin = cur.slice('--origin='.length).trim();
    } else if (cur === '--timeout-ms' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(parsed) && parsed >= 1000) args.timeoutMs = parsed;
    }
  }
  return args;
}

function printHelp() {
  console.log(`Usage: node scripts/bench-stream.mjs [options]

Options:
  --base-url <url>     Stream node base URL (default: https://monolith-node.duckdns.org)
  --video-id <id>      YouTube 11-char video ID to probe (default: fJ9rUzIMcZQ)
  --origin <url>       Origin header sent with requests (default: https://echolith.web.app)
  --timeout-ms <ms>    Per-request timeout in milliseconds (default: 25000)
  -h, --help           Show this help message
`);
}

async function timedFetch(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = performance.now();
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    const headersMs = performance.now() - start;
    let firstByteMs = headersMs;
    let bytesRead = 0;

    if (res.body) {
      const reader = res.body.getReader();
      let gotFirst = false;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!gotFirst && value && value.byteLength > 0) {
          firstByteMs = performance.now() - start;
          gotFirst = true;
        }
        if (value) bytesRead += value.byteLength;
      }
    }
    const totalMs = performance.now() - start;
    return {
      ok: true,
      status: res.status,
      ttfbMs: Math.round(firstByteMs),
      totalMs: Math.round(totalMs),
      bytesRead,
      contentRange: res.headers.get('content-range') || '',
      contentLength: res.headers.get('content-length') || '',
      contentType: (res.headers.get('content-type') || '').split(';')[0].trim(),
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      ttfbMs: Math.round(performance.now() - start),
      totalMs: Math.round(performance.now() - start),
      bytesRead: 0,
      contentRange: '',
      contentLength: '',
      contentType: '',
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseTotalFromContentRange(header) {
  const m = (header || '').match(/\/(\d+)$/);
  return m ? m[1] : null;
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  console.log(`ECHOLITH Stream Benchmark`);
  console.log(`Target: ${opts.baseUrl} | Video: ${opts.videoId} | Origin: ${opts.origin}`);
  console.log(`Timestamp: ${new Date().toISOString()}\n`);

  // 1. /api/health latency (cold + warm)
  const healthUrl = `${opts.baseUrl}/api/health`;
  const healthCold = await timedFetch(
    healthUrl,
    { headers: { Origin: opts.origin } },
    opts.timeoutMs
  );
  const healthWarm = await timedFetch(
    healthUrl,
    { headers: { Origin: opts.origin } },
    opts.timeoutMs
  );

  // 2. iOS 4-step Range sequence (Cold pass vs Warm pass)
  const streamHighUrl = `${opts.baseUrl}/api/music/stream?provider=youtube&id=${encodeURIComponent(
    opts.videoId
  )}&quality=high&compat=ios`;
  const iosHeaders = (range) => ({
    Origin: opts.origin,
    'User-Agent': IOS_SAFARI_UA,
    Range: range,
  });

  const coldSteps = [];
  for (const range of IOS_RANGE_STEPS) {
    coldSteps.push({
      range,
      res: await timedFetch(streamHighUrl, { headers: iosHeaders(range) }, opts.timeoutMs),
    });
  }

  const warmSteps = [];
  for (const range of IOS_RANGE_STEPS) {
    warmSteps.push({
      range,
      res: await timedFetch(streamHighUrl, { headers: iosHeaders(range) }, opts.timeoutMs),
    });
  }

  // 3. Shared iOS cache verification (quality=high -> quality=low)
  const streamLowUrl = `${opts.baseUrl}/api/music/stream?provider=youtube&id=${encodeURIComponent(
    opts.videoId
  )}&quality=low&compat=ios`;
  const sharedHigh = await timedFetch(
    streamHighUrl,
    { headers: iosHeaders('bytes=0-65535') },
    opts.timeoutMs
  );
  const sharedLow = await timedFetch(
    streamLowUrl,
    { headers: iosHeaders('bytes=0-65535') },
    opts.timeoutMs
  );
  const highTotal = parseTotalFromContentRange(sharedHigh.contentRange);
  const lowTotal = parseTotalFromContentRange(sharedLow.contentRange);
  const sharedCacheMatch =
    sharedHigh.status === 206 &&
    sharedLow.status === 206 &&
    Boolean(highTotal) &&
    highTotal === lowTotal;

  // 4. sc-hls SSRF guard check (untrusted host must return HTTP 403)
  const ssrfUrl = `${opts.baseUrl}/api/music/sc-hls?mode=seg&ct=mp4&exp=1999999999&sig=0000000000000000&u=${encodeURIComponent(
    'https://evil.example.com/seg.m4s'
  )}`;
  const ssrfRes = await timedFetch(
    ssrfUrl,
    { headers: { Origin: opts.origin } },
    opts.timeoutMs
  );
  const ssrfBlocked = ssrfRes.status === 403;

  // Print clean Markdown summary table
  const rows = [
    [
      '/api/health (cold / warm)',
      `${healthCold.status} / ${healthWarm.status}`,
      `${healthCold.ttfbMs} ms`,
      `${healthWarm.ttfbMs} ms`,
      healthCold.status === 200 && healthWarm.status === 200 ? 'PASS' : 'FAIL',
    ],
    ...IOS_RANGE_STEPS.map((range, idx) => {
      const c = coldSteps[idx].res;
      const w = warmSteps[idx].res;
      const ok = c.status === 206 && w.status === 206;
      return [
        `iOS Range ${range}`,
        `${c.status} / ${w.status}`,
        `${c.ttfbMs} ms`,
        `${w.ttfbMs} ms`,
        ok ? 'PASS' : 'FAIL',
      ];
    }),
    [
      'Shared :ios-mp4 cache (high -> low)',
      `${sharedHigh.status} / ${sharedLow.status}`,
      `${sharedHigh.ttfbMs} ms`,
      `${sharedLow.ttfbMs} ms`,
      sharedCacheMatch ? `PASS (clen=${highTotal})` : `FAIL (${highTotal || '?'} vs ${lowTotal || '?'})`,
    ],
    [
      'sc-hls SSRF guard (evil.example.com)',
      `${ssrfRes.status}`,
      `${ssrfRes.ttfbMs} ms`,
      '-',
      ssrfBlocked ? 'PASS (403 blocked)' : `FAIL (HTTP ${ssrfRes.status})`,
    ],
  ];

  console.log('| Check | HTTP Status | Cold TTFB | Warm TTFB | Result |');
  console.log('| --- | --- | ---: | ---: | --- |');
  for (const r of rows) {
    console.log(`| ${r[0]} | ${r[1]} | ${r[2]} | ${r[3]} | ${r[4]} |`);
  }

  const allPassed = rows.every((r) => r[4].startsWith('PASS'));
  process.exit(allPassed ? 0 : 1);
}

run().catch((err) => {
  console.error('[BENCH ERROR]', err);
  process.exit(1);
});
