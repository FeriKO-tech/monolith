// ECHOLITH — Compact In-Memory Production Metrics (Fixed-Size Ring Buffers < 1 MB RAM + Prometheus Text)

export const RING_BUFFER_MAX_SAMPLES = 200;

export type StreamResolveProvider = 'youtube' | 'soundcloud';
export type YtResolverSourceLabel = 'daemon' | 'innertube' | 'sc_fallback' | 'failed';
export type SttProviderLabel = 'cloudflare' | 'groq' | 'python';

export interface LatencySummary {
  count: number;
  sampleSize: number;
  sumMs: number;
  avgMs: number;
  minMs: number;
  maxMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
}

export interface MetricsSnapshot {
  uptimeSec: number;
  memory: {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
  };
  latency: {
    stream_resolve_ms: Record<StreamResolveProvider, LatencySummary>;
    stream_ttfb_ms: LatencySummary;
    stt_transcribe_ms: LatencySummary;
  };
  counters: {
    head_chunk_cache_hits: number;
    head_chunk_cache_misses: number;
    yt_resolver_source: Record<YtResolverSourceLabel, number>;
    sc_hls_segments_proxied: number;
    sc_hls_segment_errors: number;
    stt_provider_used: Record<SttProviderLabel, number>;
    http_errors_5xx: number;
  };
}

/**
 * Fixed-capacity circular buffer backed by Float64Array (~1.6 KB at 200 samples).
 * O(1) push, zero ongoing heap allocation, bounded memory ceiling.
 */
export class NumericRingBuffer {
  readonly capacity: number;
  private readonly data: Float64Array;
  private cursor = 0;
  private filled = 0;
  private totalCount = 0;
  private totalSum = 0;

  constructor(capacity = RING_BUFFER_MAX_SAMPLES) {
    this.capacity = Math.max(1, Math.floor(capacity));
    this.data = new Float64Array(this.capacity);
  }

  push(value: number): void {
    if (!Number.isFinite(value) || value < 0) return;
    this.data[this.cursor] = value;
    this.cursor = (this.cursor + 1) % this.capacity;
    if (this.filled < this.capacity) {
      this.filled += 1;
    }
    this.totalCount += 1;
    this.totalSum += value;
  }

  getSampleCount(): number {
    return this.filled;
  }

  getTotalCount(): number {
    return this.totalCount;
  }

  getSummary(): LatencySummary {
    if (this.filled === 0) {
      return {
        count: this.totalCount,
        sampleSize: 0,
        sumMs: 0,
        avgMs: 0,
        minMs: 0,
        maxMs: 0,
        p50Ms: 0,
        p95Ms: 0,
        p99Ms: 0,
      };
    }

    const sorted = Array.from(this.data.subarray(0, this.filled)).sort((a, b) => a - b);
    const quantile = (q: number): number => {
      if (sorted.length === 1) return sorted[0];
      const rank = Math.ceil(q * sorted.length) - 1;
      const idx = Math.max(0, Math.min(sorted.length - 1, rank));
      return sorted[idx];
    };

    const round1 = (n: number) => Math.round(n * 10) / 10;
    const avg = this.totalCount > 0 ? this.totalSum / this.totalCount : 0;

    return {
      count: this.totalCount,
      sampleSize: this.filled,
      sumMs: round1(this.totalSum),
      avgMs: round1(avg),
      minMs: round1(sorted[0]),
      maxMs: round1(sorted[sorted.length - 1]),
      p50Ms: round1(quantile(0.5)),
      p95Ms: round1(quantile(0.95)),
      p99Ms: round1(quantile(0.99)),
    };
  }
}

interface MetricsRegistryState {
  startedAt: number;
  streamResolveYoutube: NumericRingBuffer;
  streamResolveSoundcloud: NumericRingBuffer;
  streamTtfb: NumericRingBuffer;
  sttTranscribe: NumericRingBuffer;
  headChunkCacheHits: number;
  headChunkCacheMisses: number;
  ytResolverSource: Record<YtResolverSourceLabel, number>;
  scHlsSegmentsProxied: number;
  scHlsSegmentErrors: number;
  sttProviderUsed: Record<SttProviderLabel, number>;
  httpErrors5xx: number;
}

const globalMetrics = globalThis as typeof globalThis & {
  __monolithMetrics?: MetricsRegistryState;
};

function createEmptyRegistry(): MetricsRegistryState {
  return {
    startedAt: Date.now(),
    streamResolveYoutube: new NumericRingBuffer(RING_BUFFER_MAX_SAMPLES),
    streamResolveSoundcloud: new NumericRingBuffer(RING_BUFFER_MAX_SAMPLES),
    streamTtfb: new NumericRingBuffer(RING_BUFFER_MAX_SAMPLES),
    sttTranscribe: new NumericRingBuffer(RING_BUFFER_MAX_SAMPLES),
    headChunkCacheHits: 0,
    headChunkCacheMisses: 0,
    ytResolverSource: {
      daemon: 0,
      innertube: 0,
      sc_fallback: 0,
      failed: 0,
    },
    scHlsSegmentsProxied: 0,
    scHlsSegmentErrors: 0,
    sttProviderUsed: {
      cloudflare: 0,
      groq: 0,
      python: 0,
    },
    httpErrors5xx: 0,
  };
}

function getRegistry(): MetricsRegistryState {
  if (!globalMetrics.__monolithMetrics) {
    globalMetrics.__monolithMetrics = createEmptyRegistry();
  }
  return globalMetrics.__monolithMetrics;
}

export function resetMetricsForTests(): void {
  globalMetrics.__monolithMetrics = createEmptyRegistry();
}

export function observeStreamResolveMs(provider: StreamResolveProvider, durationMs: number): void {
  const reg = getRegistry();
  if (provider === 'youtube') {
    reg.streamResolveYoutube.push(durationMs);
  } else {
    reg.streamResolveSoundcloud.push(durationMs);
  }
}

export function observeStreamTtfbMs(durationMs: number): void {
  getRegistry().streamTtfb.push(durationMs);
}

export function observeSttTranscribeMs(durationMs: number): void {
  getRegistry().sttTranscribe.push(durationMs);
}

export function recordHeadChunkCacheHit(): void {
  getRegistry().headChunkCacheHits += 1;
}

export function recordHeadChunkCacheMiss(): void {
  getRegistry().headChunkCacheMisses += 1;
}

export function recordYtResolverSource(source: YtResolverSourceLabel): void {
  getRegistry().ytResolverSource[source] += 1;
}

export function recordScHlsSegmentProxied(): void {
  getRegistry().scHlsSegmentsProxied += 1;
}

export function recordScHlsSegmentError(): void {
  getRegistry().scHlsSegmentErrors += 1;
}

export function recordSttProviderUsed(provider: SttProviderLabel): void {
  getRegistry().sttProviderUsed[provider] += 1;
}

export function recordHttpError5xx(): void {
  getRegistry().httpErrors5xx += 1;
}

export function getMetricsSnapshot(): MetricsSnapshot {
  const reg = getRegistry();
  const mem = process.memoryUsage();
  const uptimeSec = Math.max(0, Math.round((Date.now() - reg.startedAt) / 1000));

  return {
    uptimeSec,
    memory: {
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      heapTotalBytes: mem.heapTotal,
    },
    latency: {
      stream_resolve_ms: {
        youtube: reg.streamResolveYoutube.getSummary(),
        soundcloud: reg.streamResolveSoundcloud.getSummary(),
      },
      stream_ttfb_ms: reg.streamTtfb.getSummary(),
      stt_transcribe_ms: reg.sttTranscribe.getSummary(),
    },
    counters: {
      head_chunk_cache_hits: reg.headChunkCacheHits,
      head_chunk_cache_misses: reg.headChunkCacheMisses,
      yt_resolver_source: { ...reg.ytResolverSource },
      sc_hls_segments_proxied: reg.scHlsSegmentsProxied,
      sc_hls_segment_errors: reg.scHlsSegmentErrors,
      stt_provider_used: { ...reg.sttProviderUsed },
      http_errors_5xx: reg.httpErrors5xx,
    },
  };
}

function appendLatencySummaryLines(
  lines: string[],
  metricName: string,
  help: string,
  series: Array<{ labels?: Record<string, string>; summary: LatencySummary }>
): void {
  lines.push(`# HELP ${metricName} ${help}`);
  lines.push(`# TYPE ${metricName} summary`);

  const fmtLabels = (extra?: Record<string, string>, quantile?: string): string => {
    const pairs: string[] = [];
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        pairs.push(`${k}="${v}"`);
      }
    }
    if (quantile !== undefined) {
      pairs.push(`quantile="${quantile}"`);
    }
    return pairs.length > 0 ? `{${pairs.join(',')}}` : '';
  };

  for (const item of series) {
    const { labels, summary } = item;
    lines.push(`${metricName}${fmtLabels(labels, '0.5')} ${summary.p50Ms}`);
    lines.push(`${metricName}${fmtLabels(labels, '0.95')} ${summary.p95Ms}`);
    lines.push(`${metricName}${fmtLabels(labels, '0.99')} ${summary.p99Ms}`);
    lines.push(`${metricName}_sum${fmtLabels(labels)} ${summary.sumMs}`);
    lines.push(`${metricName}_count${fmtLabels(labels)} ${summary.count}`);
  }
}

/**
 * Renders metrics in Prometheus text exposition format (version 0.0.4).
 */
export function renderPrometheusMetrics(): string {
  const snap = getMetricsSnapshot();
  const lines: string[] = [];

  lines.push('# HELP process_resident_memory_bytes Resident memory size in bytes.');
  lines.push('# TYPE process_resident_memory_bytes gauge');
  lines.push(`process_resident_memory_bytes ${snap.memory.rssBytes}`);

  lines.push('# HELP nodejs_heap_used_bytes Process heap space used in bytes.');
  lines.push('# TYPE nodejs_heap_used_bytes gauge');
  lines.push(`nodejs_heap_used_bytes ${snap.memory.heapUsedBytes}`);

  lines.push('# HELP nodejs_heap_total_bytes Process heap space total in bytes.');
  lines.push('# TYPE nodejs_heap_total_bytes gauge');
  lines.push(`nodejs_heap_total_bytes ${snap.memory.heapTotalBytes}`);

  lines.push('# HELP process_uptime_seconds Process uptime in seconds.');
  lines.push('# TYPE process_uptime_seconds gauge');
  lines.push(`process_uptime_seconds ${snap.uptimeSec}`);

  appendLatencySummaryLines(
    lines,
    'echolith_stream_resolve_ms',
    'Audio stream upstream resolution latency in milliseconds (ring buffer p50/p95/p99).',
    [
      { labels: { provider: 'youtube' }, summary: snap.latency.stream_resolve_ms.youtube },
      { labels: { provider: 'soundcloud' }, summary: snap.latency.stream_resolve_ms.soundcloud },
    ]
  );

  appendLatencySummaryLines(
    lines,
    'echolith_stream_ttfb_ms',
    'Audio stream proxy time-to-first-byte latency in milliseconds.',
    [{ summary: snap.latency.stream_ttfb_ms }]
  );

  appendLatencySummaryLines(
    lines,
    'echolith_stt_transcribe_ms',
    'Speech-to-text transcription latency in milliseconds.',
    [{ summary: snap.latency.stt_transcribe_ms }]
  );

  lines.push('# HELP echolith_head_chunk_cache_hits_total YouTube 512KB head-chunk RAM cache hits.');
  lines.push('# TYPE echolith_head_chunk_cache_hits_total counter');
  lines.push(`echolith_head_chunk_cache_hits_total ${snap.counters.head_chunk_cache_hits}`);

  lines.push('# HELP echolith_head_chunk_cache_misses_total YouTube 512KB head-chunk RAM cache misses.');
  lines.push('# TYPE echolith_head_chunk_cache_misses_total counter');
  lines.push(`echolith_head_chunk_cache_misses_total ${snap.counters.head_chunk_cache_misses}`);

  lines.push('# HELP echolith_yt_resolver_source_total YouTube stream resolution outcomes by source.');
  lines.push('# TYPE echolith_yt_resolver_source_total counter');
  for (const [source, count] of Object.entries(snap.counters.yt_resolver_source)) {
    lines.push(`echolith_yt_resolver_source_total{source="${source}"} ${count}`);
  }

  lines.push('# HELP echolith_sc_hls_segments_proxied_total SoundCloud HLS segments proxied cleanly.');
  lines.push('# TYPE echolith_sc_hls_segments_proxied_total counter');
  lines.push(`echolith_sc_hls_segments_proxied_total ${snap.counters.sc_hls_segments_proxied}`);

  lines.push('# HELP echolith_sc_hls_segment_errors_total SoundCloud HLS segment proxy failures.');
  lines.push('# TYPE echolith_sc_hls_segment_errors_total counter');
  lines.push(`echolith_sc_hls_segment_errors_total ${snap.counters.sc_hls_segment_errors}`);

  lines.push('# HELP echolith_stt_provider_used_total Speech-to-text completions by provider.');
  lines.push('# TYPE echolith_stt_provider_used_total counter');
  for (const [provider, count] of Object.entries(snap.counters.stt_provider_used)) {
    lines.push(`echolith_stt_provider_used_total{provider="${provider}"} ${count}`);
  }

  lines.push('# HELP echolith_http_errors_5xx_total Total HTTP 5xx server error responses.');
  lines.push('# TYPE echolith_http_errors_5xx_total counter');
  lines.push(`echolith_http_errors_5xx_total ${snap.counters.http_errors_5xx}`);

  return `${lines.join('\n')}\n`;
}
