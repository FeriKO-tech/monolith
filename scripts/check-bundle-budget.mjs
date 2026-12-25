#!/usr/bin/env node
// ECHOLITH - Static Bundle Size Budget & Lazy-Dependency Boundary Guard
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'out');
const indexHtmlPath = path.join(outDir, 'index.html');

// Measured baseline after lazy Firebase + lazy locales + deferred lyrics + framer-motion removal (1,449,900 B raw / 421,800 B gzip / 249,300 B largest) + headroom
const MAX_TOTAL_INITIAL_JS_BYTES = 1_580_000;
const MAX_TOTAL_INITIAL_JS_GZIP_BYTES = 465_000;
const MAX_LARGEST_CHUNK_BYTES = 290_000;

const FORBIDDEN_INITIAL_TOKENS = [
  '@huggingface/transformers',
  'onnxruntime-web',
  'node:sqlite',
  'DatabaseSync',
  'MotionConfig',
  'LayoutGroup',
];

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function collectInitialScriptPaths(html) {
  const urls = new Set();
  const scriptSrcRe = /<script\b[^>]*\bsrc="([^"]+)"/gi;
  const preloadScriptRe =
    /<link\b[^>]*\brel="(?:preload|modulepreload)"[^>]*\bas="script"[^>]*\bhref="([^"]+)"/gi;

  let m;
  while ((m = scriptSrcRe.exec(html)) !== null) {
    if (m[1]) urls.add(m[1]);
  }
  while ((m = preloadScriptRe.exec(html)) !== null) {
    if (m[1]) urls.add(m[1]);
  }
  return Array.from(urls);
}

function main() {
  if (!fs.existsSync(indexHtmlPath)) {
    console.error('[BUNDLE BUDGET] Missing out/index.html. Run `npm run build:static` first.');
    process.exit(1);
  }

  const html = fs.readFileSync(indexHtmlPath, 'utf8');
  const scriptUrls = collectInitialScriptPaths(html);
  if (scriptUrls.length === 0) {
    console.error('[BUNDLE BUDGET] No initial <script> tags found in out/index.html.');
    process.exit(1);
  }

  const chunks = [];
  const violations = [];
  const forbiddenHits = [];

  for (const rawUrl of scriptUrls) {
    const cleanRel = rawUrl.split('?')[0].replace(/^\/+/, '');
    if (!cleanRel || cleanRel.startsWith('http://') || cleanRel.startsWith('https://')) {
      continue;
    }
    const absPath = path.join(outDir, cleanRel);
    if (!fs.existsSync(absPath)) {
      violations.push(`Referenced initial script missing on disk: ${cleanRel}`);
      continue;
    }

    const buf = fs.readFileSync(absPath);
    const gzipBytes = zlib.gzipSync(buf, { level: 9 }).byteLength;
    chunks.push({
      file: cleanRel,
      bytes: buf.byteLength,
      gzipBytes,
    });

    const text = buf.toString('utf8');
    for (const token of FORBIDDEN_INITIAL_TOKENS) {
      if (text.includes(token)) {
        forbiddenHits.push({ file: cleanRel, token });
      }
    }
  }

  chunks.sort((a, b) => b.bytes - a.bytes);

  const totalBytes = chunks.reduce((sum, c) => sum + c.bytes, 0);
  const totalGzipBytes = chunks.reduce((sum, c) => sum + c.gzipBytes, 0);
  const largest = chunks[0] || { file: '-', bytes: 0, gzipBytes: 0 };

  if (totalBytes > MAX_TOTAL_INITIAL_JS_BYTES) {
    violations.push(
      `Total initial JS ${formatKb(totalBytes)} (${totalBytes} B) exceeds budget ${formatKb(
        MAX_TOTAL_INITIAL_JS_BYTES
      )} (${MAX_TOTAL_INITIAL_JS_BYTES} B)`
    );
  }

  if (totalGzipBytes > MAX_TOTAL_INITIAL_JS_GZIP_BYTES) {
    violations.push(
      `Total initial JS gzip ${formatKb(totalGzipBytes)} (${totalGzipBytes} B) exceeds budget ${formatKb(
        MAX_TOTAL_INITIAL_JS_GZIP_BYTES
      )} (${MAX_TOTAL_INITIAL_JS_GZIP_BYTES} B)`
    );
  }

  if (largest.bytes > MAX_LARGEST_CHUNK_BYTES) {
    violations.push(
      `Largest initial chunk ${largest.file} is ${formatKb(largest.bytes)} (${largest.bytes} B), exceeding budget ${formatKb(
        MAX_LARGEST_CHUNK_BYTES
      )} (${MAX_LARGEST_CHUNK_BYTES} B)`
    );
  }

  for (const hit of forbiddenHits) {
    violations.push(`Forbidden token "${hit.token}" found in initial chunk ${hit.file}`);
  }

  console.log('\nECHOLITH Initial JS Bundle Budget Report (out/index.html)');
  console.log('------------------------------------------------------------------------');
  console.log('| Metric                  | Actual            | Budget            | Status |');
  console.log('| ----------------------- | ----------------- | ----------------- | ------ |');
  console.log(
    `| Initial script count    | ${String(chunks.length).padEnd(17)} | ${'n/a'.padEnd(17)} | INFO   |`
  );
  console.log(
    `| Total initial JS (raw)  | ${formatKb(totalBytes).padEnd(17)} | ${formatKb(
      MAX_TOTAL_INITIAL_JS_BYTES
    ).padEnd(17)} | ${totalBytes <= MAX_TOTAL_INITIAL_JS_BYTES ? 'PASS  ' : 'FAIL  '} |`
  );
  console.log(
    `| Total initial JS (gzip) | ${formatKb(totalGzipBytes).padEnd(17)} | ${formatKb(
      MAX_TOTAL_INITIAL_JS_GZIP_BYTES
    ).padEnd(17)} | ${totalGzipBytes <= MAX_TOTAL_INITIAL_JS_GZIP_BYTES ? 'PASS  ' : 'FAIL  '} |`
  );
  console.log(
    `| Largest chunk (raw)     | ${formatKb(largest.bytes).padEnd(17)} | ${formatKb(
      MAX_LARGEST_CHUNK_BYTES
    ).padEnd(17)} | ${largest.bytes <= MAX_LARGEST_CHUNK_BYTES ? 'PASS  ' : 'FAIL  '} |`
  );
  console.log(
    `| Forbidden lazy/srv deps | ${String(forbiddenHits.length).padEnd(17)} | ${'0'.padEnd(17)} | ${
      forbiddenHits.length === 0 ? 'PASS  ' : 'FAIL  '
    } |`
  );
  console.log('------------------------------------------------------------------------');
  console.log('Top 5 initial chunks:');
  for (const c of chunks.slice(0, 5)) {
    console.log(`  ${formatKb(c.bytes).padStart(9)} raw (${formatKb(c.gzipBytes).padStart(8)} gzip)  ${c.file}`);
  }

  if (violations.length > 0) {
    console.error('\n[BUNDLE BUDGET] FAILED:');
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log('\n[BUNDLE BUDGET] PASS');
}

main();
