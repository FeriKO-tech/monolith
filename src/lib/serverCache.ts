// MONOLITH — In-Memory Multi-Bucket LRU Cache with In-Flight Request Coalescing
import crypto from 'node:crypto';

export type CacheBucketName = 'search' | 'suggest' | 'recommend' | 'entity';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface BucketState {
  map: Map<string, CacheEntry<unknown>>;
  inflight: Map<string, Promise<unknown>>;
  hits: number;
  misses: number;
  coalesced: number;
}

interface ServerCacheStore {
  buckets: Record<CacheBucketName, BucketState>;
}

export const CACHE_CONFIGS: Record<CacheBucketName, { ttlMs: number; maxEntries: number }> = {
  search: { ttlMs: 15 * 60_000, maxEntries: 300 },
  suggest: { ttlMs: 30 * 60_000, maxEntries: 500 },
  recommend: { ttlMs: 20 * 60_000, maxEntries: 200 },
  entity: { ttlMs: 30 * 60_000, maxEntries: 150 },
};

const globalCacheStore = globalThis as typeof globalThis & {
  __monolithServerCache?: ServerCacheStore;
};

function createEmptyBucket(): BucketState {
  return {
    map: new Map(),
    inflight: new Map(),
    hits: 0,
    misses: 0,
    coalesced: 0,
  };
}

function getCacheStore(): ServerCacheStore {
  if (!globalCacheStore.__monolithServerCache) {
    globalCacheStore.__monolithServerCache = {
      buckets: {
        search: createEmptyBucket(),
        suggest: createEmptyBucket(),
        recommend: createEmptyBucket(),
        entity: createEmptyBucket(),
      },
    };
  }
  return globalCacheStore.__monolithServerCache;
}

export function hashCacheKey(payload: unknown): string {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return crypto.createHash('sha1').update(serialized, 'utf8').digest('hex');
}

function setLruEntry<T>(
  map: Map<string, CacheEntry<unknown>>,
  key: string,
  value: T,
  ttlMs: number,
  maxEntries: number
): void {
  if (map.has(key)) {
    map.delete(key);
  }
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
  map.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

export function getCachedEntry<T>(bucketName: CacheBucketName, key: string): T | null {
  const bucket = getCacheStore().buckets[bucketName];
  const cached = bucket.map.get(key);
  if (!cached) return null;
  if (Date.now() >= cached.expiresAt) {
    bucket.map.delete(key);
    return null;
  }
  bucket.map.delete(key);
  bucket.map.set(key, cached);
  bucket.hits += 1;
  return cached.value as T;
}

export function setCachedEntry<T>(
  bucketName: CacheBucketName,
  key: string,
  value: T,
  ttlMs?: number
): void {
  const bucket = getCacheStore().buckets[bucketName];
  const cfg = CACHE_CONFIGS[bucketName];
  setLruEntry(bucket.map, key, value, ttlMs ?? cfg.ttlMs, cfg.maxEntries);
}

/**
 * Resolve a value using bounded LRU caching and in-flight Promise coalescing.
 * Simultaneous callers for the same bucket + key share a single upstream execution.
 */
export async function getCachedOrCoalesce<T>(
  bucketName: CacheBucketName,
  key: string,
  fetcher: () => Promise<T>,
  options?: {
    bypassCache?: boolean;
    shouldCache?: (value: T) => boolean;
    ttlMs?: number;
    maxEntries?: number;
  }
): Promise<{ data: T; cacheStatus: 'HIT' | 'COALESCED' | 'MISS' }> {
  const store = getCacheStore();
  const bucket = store.buckets[bucketName];
  const cfg = CACHE_CONFIGS[bucketName];
  const ttlMs = options?.ttlMs ?? cfg.ttlMs;
  const maxEntries = options?.maxEntries ?? cfg.maxEntries;
  const shouldCache = options?.shouldCache ?? ((val: T) => val !== null && val !== undefined);

  if (!options?.bypassCache) {
    const cached = bucket.map.get(key);
    if (cached) {
      if (Date.now() < cached.expiresAt) {
        // Refresh insertion order for true LRU eviction
        bucket.map.delete(key);
        bucket.map.set(key, cached);
        bucket.hits += 1;
        return { data: cached.value as T, cacheStatus: 'HIT' };
      }
      bucket.map.delete(key);
    }

    const existingPromise = bucket.inflight.get(key) as Promise<T> | undefined;
    if (existingPromise) {
      bucket.hits += 1;
      bucket.coalesced += 1;
      const data = await existingPromise;
      return { data, cacheStatus: 'COALESCED' };
    }
  }

  bucket.misses += 1;

  const job = (async (): Promise<T> => {
    const result = await fetcher();
    if (shouldCache(result)) {
      setLruEntry(bucket.map, key, result, ttlMs, maxEntries);
    }
    return result;
  })();

  bucket.inflight.set(key, job);
  try {
    const data = await job;
    return { data, cacheStatus: 'MISS' };
  } finally {
    if (bucket.inflight.get(key) === job) {
      bucket.inflight.delete(key);
    }
  }
}

export function getServerCacheStats(): {
  hits: number;
  misses: number;
  coalesced: number;
  entries: number;
  buckets: Record<
    CacheBucketName,
    { hits: number; misses: number; coalesced: number; entries: number; maxEntries: number }
  >;
} {
  const store = getCacheStore();
  const now = Date.now();
  let totalHits = 0;
  let totalMisses = 0;
  let totalCoalesced = 0;
  let totalEntries = 0;

  const bucketsSummary = {} as Record<
    CacheBucketName,
    { hits: number; misses: number; coalesced: number; entries: number; maxEntries: number }
  >;

  (Object.keys(store.buckets) as CacheBucketName[]).forEach((name) => {
    const b = store.buckets[name];
    // Prune expired items during inspection
    for (const [k, entry] of b.map.entries()) {
      if (now >= entry.expiresAt) {
        b.map.delete(k);
      }
    }
    totalHits += b.hits;
    totalMisses += b.misses;
    totalCoalesced += b.coalesced;
    totalEntries += b.map.size;
    bucketsSummary[name] = {
      hits: b.hits,
      misses: b.misses,
      coalesced: b.coalesced,
      entries: b.map.size,
      maxEntries: CACHE_CONFIGS[name].maxEntries,
    };
  });

  return {
    hits: totalHits,
    misses: totalMisses,
    coalesced: totalCoalesced,
    entries: totalEntries,
    buckets: bucketsSummary,
  };
}
