import { beforeEach, describe, expect, it } from 'vitest';
import {
  getMetricsSnapshot,
  NumericRingBuffer,
  observeStreamResolveMs,
  observeStreamTtfbMs,
  observeSttTranscribeMs,
  recordHeadChunkCacheHit,
  recordHeadChunkCacheMiss,
  recordHttpError5xx,
  recordScHlsSegmentError,
  recordScHlsSegmentProxied,
  recordSttProviderUsed,
  recordYtResolverSource,
  renderPrometheusMetrics,
  resetMetricsForTests,
  RING_BUFFER_MAX_SAMPLES,
} from '@/lib/observability/metrics';

describe('observability/metrics', () => {
  beforeEach(() => {
    resetMetricsForTests();
  });

  describe('NumericRingBuffer', () => {
    it('computes accurate p50, p95, p99 percentiles and summary statistics', () => {
      const buf = new NumericRingBuffer(200);
      for (let i = 1; i <= 100; i++) {
        buf.push(i);
      }

      const summary = buf.getSummary();
      expect(summary.count).toBe(100);
      expect(summary.sampleSize).toBe(100);
      expect(summary.minMs).toBe(1);
      expect(summary.maxMs).toBe(100);
      expect(summary.p50Ms).toBe(50);
      expect(summary.p95Ms).toBe(95);
      expect(summary.p99Ms).toBe(99);
      expect(summary.avgMs).toBe(50.5);
    });

    it('caps retained samples at RING_BUFFER_MAX_SAMPLES (200) and evicts oldest values', () => {
      const buf = new NumericRingBuffer(RING_BUFFER_MAX_SAMPLES);

      // Push 200 very slow samples (1000ms), then overwrite all 200 with fast samples (10..209ms)
      for (let i = 0; i < 200; i++) {
        buf.push(1000);
      }
      for (let i = 10; i < 210; i++) {
        buf.push(i);
      }

      expect(buf.getSampleCount()).toBe(200);
      expect(buf.getTotalCount()).toBe(400);

      const summary = buf.getSummary();
      expect(summary.sampleSize).toBe(200);
      expect(summary.count).toBe(400);
      expect(summary.minMs).toBe(10);
      expect(summary.maxMs).toBe(209);
      expect(summary.p50Ms).toBe(109);
      expect(summary.p95Ms).toBe(199);
      expect(summary.p99Ms).toBe(207);
    });

    it('ignores negative and non-finite inputs and returns zeroes when empty', () => {
      const buf = new NumericRingBuffer(10);
      buf.push(-5);
      buf.push(Number.NaN);
      buf.push(Number.POSITIVE_INFINITY);

      expect(buf.getSummary()).toEqual({
        count: 0,
        sampleSize: 0,
        sumMs: 0,
        avgMs: 0,
        minMs: 0,
        maxMs: 0,
        p50Ms: 0,
        p95Ms: 0,
        p99Ms: 0,
      });
    });
  });

  describe('counters, snapshots, and Prometheus 0.0.4 exposition format', () => {
    it('tracks counters and latency histograms and renders valid Prometheus text format', () => {
      observeStreamResolveMs('youtube', 120);
      observeStreamResolveMs('youtube', 240);
      observeStreamResolveMs('youtube', 800);
      observeStreamResolveMs('soundcloud', 95);
      observeStreamTtfbMs(140);
      observeSttTranscribeMs(410);

      recordHeadChunkCacheHit();
      recordHeadChunkCacheHit();
      recordHeadChunkCacheMiss();

      recordYtResolverSource('daemon');
      recordYtResolverSource('innertube');
      recordYtResolverSource('sc_fallback');
      recordYtResolverSource('failed');

      recordScHlsSegmentProxied();
      recordScHlsSegmentProxied();
      recordScHlsSegmentError();

      recordSttProviderUsed('cloudflare');
      recordSttProviderUsed('groq');
      recordSttProviderUsed('python');

      recordHttpError5xx();

      const snap = getMetricsSnapshot();
      expect(snap.counters.head_chunk_cache_hits).toBe(2);
      expect(snap.counters.head_chunk_cache_misses).toBe(1);
      expect(snap.counters.yt_resolver_source).toEqual({
        daemon: 1,
        innertube: 1,
        sc_fallback: 1,
        failed: 1,
      });
      expect(snap.counters.sc_hls_segments_proxied).toBe(2);
      expect(snap.counters.sc_hls_segment_errors).toBe(1);
      expect(snap.counters.stt_provider_used).toEqual({
        cloudflare: 1,
        groq: 1,
        python: 1,
      });
      expect(snap.counters.http_errors_5xx).toBe(1);
      expect(snap.latency.stream_resolve_ms.youtube.count).toBe(3);
      expect(snap.latency.stream_resolve_ms.youtube.p50Ms).toBe(240);

      const promText = renderPrometheusMetrics();
      expect(promText.endsWith('\n')).toBe(true);

      const lines = promText.trim().split('\n');
      const sampleLineRe =
        /^[a-zA-Z_:][a-zA-Z0-9_:]*(\{[a-zA-Z_][a-zA-Z0-9_]*="[^"]*"(,[a-zA-Z_][a-zA-Z0-9_]*="[^"]*")*\})?\s+-?\d+(\.\d+)?$/;

      for (const line of lines) {
        if (line.startsWith('# HELP ') || line.startsWith('# TYPE ')) continue;
        expect(line).toMatch(sampleLineRe);
      }

      expect(promText).toContain('# TYPE process_resident_memory_bytes gauge');
      expect(promText).toContain('nodejs_heap_used_bytes ');
      expect(promText).toContain('process_uptime_seconds ');
      expect(promText).toContain('echolith_stream_resolve_ms{provider="youtube",quantile="0.5"} 240');
      expect(promText).toContain('echolith_stream_resolve_ms{provider="soundcloud",quantile="0.95"} 95');
      expect(promText).toContain('echolith_head_chunk_cache_hits_total 2');
      expect(promText).toContain('echolith_head_chunk_cache_misses_total 1');
      expect(promText).toContain('echolith_yt_resolver_source_total{source="daemon"} 1');
      expect(promText).toContain('echolith_sc_hls_segments_proxied_total 2');
      expect(promText).toContain('echolith_sc_hls_segment_errors_total 1');
      expect(promText).toContain('echolith_stt_provider_used_total{provider="groq"} 1');
      expect(promText).toContain('echolith_http_errors_5xx_total 1');
    });
  });
});
