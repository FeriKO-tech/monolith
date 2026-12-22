// Safe Web ReadableStream controller & continuous byte-range helpers (isomorphic, zero Next deps)

export interface SafeStreamController<T = Uint8Array> {
  enqueue: (chunk: T) => boolean;
  close: () => void;
  error: (err: unknown) => void;
  markClosed: () => void;
  isClosed: () => boolean;
}

/**
 * Wraps a Web ReadableStreamDefaultController so duplicate close/enqueue/error calls
 * after client abort, cancel(), or upstream failure can NEVER throw
 * `TypeError: Invalid state: Controller is already closed`.
 */
export function createSafeStreamController<T = Uint8Array>(
  controller: ReadableStreamDefaultController<T>,
  onCleanup?: () => void
): SafeStreamController<T> {
  let streamClosed = false;
  let cleanedUp = false;

  const runCleanupOnce = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (onCleanup) {
      try {
        onCleanup();
      } catch {
        // Ignore cleanup errors on already-closed streams
      }
    }
  };

  return {
    enqueue(chunk: T): boolean {
      if (streamClosed) return false;
      try {
        controller.enqueue(chunk);
        return true;
      } catch {
        streamClosed = true;
        runCleanupOnce();
        return false;
      }
    },
    close(): void {
      if (streamClosed) {
        runCleanupOnce();
        return;
      }
      streamClosed = true;
      runCleanupOnce();
      try {
        controller.close();
      } catch {
        // Already closed or errored
      }
    },
    error(err: unknown): void {
      if (streamClosed) {
        runCleanupOnce();
        return;
      }
      streamClosed = true;
      runCleanupOnce();
      try {
        controller.error(err);
      } catch {
        // Already closed or errored
      }
    },
    markClosed(): void {
      streamClosed = true;
      runCleanupOnce();
    },
    isClosed(): boolean {
      return streamClosed;
    },
  };
}

export interface NodeReadableLike {
  on(event: 'data', listener: (chunk: Buffer | Uint8Array | string) => void): unknown;
  on(event: 'end' | 'close', listener: () => void): unknown;
  on(event: 'error', listener: (err: unknown) => void): unknown;
  off?(event: 'data', listener: (chunk: Buffer | Uint8Array | string) => void): unknown;
  off?(event: 'end' | 'close', listener: () => void): unknown;
  off?(event: 'error', listener: (err: unknown) => void): unknown;
  removeListener?(event: 'data', listener: (chunk: Buffer | Uint8Array | string) => void): unknown;
  removeListener?(event: 'end' | 'close', listener: () => void): unknown;
  removeListener?(event: 'error', listener: (err: unknown) => void): unknown;
  pause: () => unknown;
  resume: () => unknown;
  destroy: (error?: Error) => unknown;
}

/**
 * Converts a Node.js Readable (e.g. fs.ReadStream) into a Web ReadableStream<Uint8Array>
 * guarded by createSafeStreamController and AbortSignal so abort/cancel races never crash Node.
 */
export function wrapNodeReadStreamSafely(
  nodeStream: NodeReadableLike,
  signal?: AbortSignal
): ReadableStream<Uint8Array> {
  let safe: SafeStreamController<Uint8Array> | null = null;
  let detached = false;
  let onData: ((chunk: Buffer | Uint8Array | string) => void) | null = null;
  let onEnd: (() => void) | null = null;
  let onError: ((err: unknown) => void) | null = null;
  let onClose: (() => void) | null = null;
  let onAbort: (() => void) | null = null;

  const detachData = () => {
    if (!onData) return;
    try {
      if (typeof nodeStream.off === 'function') nodeStream.off('data', onData);
      else if (typeof nodeStream.removeListener === 'function') nodeStream.removeListener('data', onData);
    } catch {}
  };
  const detachVoid = (event: 'end' | 'close', fn: (() => void) | null) => {
    if (!fn) return;
    try {
      if (typeof nodeStream.off === 'function') nodeStream.off(event, fn);
      else if (typeof nodeStream.removeListener === 'function') nodeStream.removeListener(event, fn);
    } catch {}
  };
  const detachError = () => {
    if (!onError) return;
    try {
      if (typeof nodeStream.off === 'function') nodeStream.off('error', onError);
      else if (typeof nodeStream.removeListener === 'function') nodeStream.removeListener('error', onError);
    } catch {}
  };

  const noopErrorAbsorber = () => {};

  const cleanup = () => {
    if (detached) return;
    detached = true;
    // Keep a no-op error listener so late post-destroy fs.ReadStream errors never crash Node
    try {
      nodeStream.on('error', noopErrorAbsorber);
    } catch {}
    detachData();
    detachVoid('end', onEnd);
    detachError();
    detachVoid('close', onClose);
    if (signal && onAbort) {
      try {
        signal.removeEventListener('abort', onAbort);
      } catch {}
    }
    try {
      nodeStream.destroy();
    } catch {}
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      safe = createSafeStreamController(controller, cleanup);

      if (signal?.aborted) {
        safe.close();
        return;
      }

      onData = (chunk: Buffer | Uint8Array | string) => {
        if (!safe || safe.isClosed()) {
          cleanup();
          return;
        }
        const bytes =
          chunk instanceof Uint8Array
            ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
            : new TextEncoder().encode(String(chunk));
        if (bytes.byteLength === 0) return;
        const ok = safe.enqueue(bytes);
        if (!ok) return;
        if (controller.desiredSize !== null && controller.desiredSize <= 0) {
          try {
            nodeStream.pause();
          } catch {}
        }
      };

      onEnd = () => {
        safe?.close();
      };

      onError = (err: unknown) => {
        if (signal?.aborted) {
          safe?.close();
          return;
        }
        safe?.error(err);
      };

      onClose = () => {
        safe?.close();
      };

      onAbort = () => {
        safe?.close();
      };

      nodeStream.on('data', onData);
      nodeStream.on('end', onEnd);
      nodeStream.on('error', onError);
      nodeStream.on('close', onClose);
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    },
    pull() {
      if (!safe || safe.isClosed()) return;
      try {
        nodeStream.resume();
      } catch {}
    },
    cancel() {
      safe?.markClosed();
      cleanup();
    },
  });
}

export interface ContinuousRangeRequest {
  start: number;
  requestedEnd: number | null;
}

/**
 * Detects open-ended Range headers (`bytes=<start>-`) or oversized closed ranges
 * (`end - start + 1 > maxSingleChunkBytes`, e.g. iOS AVFoundation `bytes=147456-3951233`)
 * that should be served as a single continuous 206 stream stitched from 512 KB upstream chunks.
 * Short closed ranges (`bytes=0-1`, `bytes=0-65535`, `bytes=0-524287`) return null so they stay
 * on the exact single-request path.
 */
export function parseContinuousRangeRequest(
  clientRange: string | null | undefined,
  maxSingleChunkBytes: number
): ContinuousRangeRequest | null {
  const trimmed = clientRange?.replace(/[\r\n]+/g, ' ').trim();
  if (!trimmed) return null;

  const openMatch = trimmed.match(/^bytes\s*=\s*(\d+)\s*-\s*$/i);
  if (openMatch) {
    const start = Number.parseInt(openMatch[1], 10);
    if (!Number.isSafeInteger(start) || start < 0) return null;
    return { start, requestedEnd: null };
  }

  const closedMatch = trimmed.match(/^bytes\s*=\s*(\d+)\s*-\s*(\d+)\s*$/i);
  if (closedMatch) {
    const start = Number.parseInt(closedMatch[1], 10);
    const end = Number.parseInt(closedMatch[2], 10);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
      return null;
    }
    if (end - start + 1 > maxSingleChunkBytes) {
      return { start, requestedEnd: end };
    }
  }

  return null;
}
