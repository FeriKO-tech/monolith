import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  createSafeStreamController,
  parseContinuousRangeRequest,
  wrapNodeReadStreamSafely,
  type NodeReadableLike,
} from '@/lib/safeReadableStream';

class MockNodeReadable extends EventEmitter implements NodeReadableLike {
  paused = false;
  destroyed = false;

  pause() {
    this.paused = true;
    return this;
  }

  resume() {
    this.paused = false;
    return this;
  }

  destroy() {
    this.destroyed = true;
    return this;
  }
}

describe('safeReadableStream', () => {
  it('guards against duplicate close, post-close enqueue, and post-close error without throwing', () => {
    const onCleanup = vi.fn();
    const holder: { safe: ReturnType<typeof createSafeStreamController<Uint8Array>> | null } = {
      safe: null,
    };

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const safe = createSafeStreamController(controller, onCleanup);
        holder.safe = safe;
        expect(safe.enqueue(new Uint8Array([1, 2, 3]))).toBe(true);
        safe.close();
        // Repeated close / enqueue / error must never throw "Controller is already closed"
        expect(() => safe.close()).not.toThrow();
        expect(safe.enqueue(new Uint8Array([4, 5]))).toBe(false);
        expect(() => safe.error(new Error('late error'))).not.toThrow();
      },
    });

    expect(stream).toBeInstanceOf(ReadableStream);
    expect(holder.safe?.isClosed()).toBe(true);
    expect(onCleanup).toHaveBeenCalledTimes(1);
  });

  it('catches underlying controller enqueue errors and runs cleanup exactly once', () => {
    const onCleanup = vi.fn();
    const throwingController = {
      desiredSize: 0,
      enqueue: vi.fn(() => {
        throw new TypeError('Invalid state: Controller is already closed');
      }),
      close: vi.fn(),
      error: vi.fn(),
    } as unknown as ReadableStreamDefaultController<Uint8Array>;

    const safe = createSafeStreamController(throwingController, onCleanup);
    expect(safe.enqueue(new Uint8Array([9]))).toBe(false);
    expect(safe.isClosed()).toBe(true);
    safe.close();
    expect(onCleanup).toHaveBeenCalledTimes(1);
  });

  it('handles AbortSignal cancellation mid-stream without throwing on late data/end/close/error', async () => {
    const mockNode = new MockNodeReadable();
    const ac = new AbortController();
    const webStream = wrapNodeReadStreamSafely(mockNode, ac.signal);
    const reader = webStream.getReader();

    mockNode.emit('data', Buffer.from([10, 20]));
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(Array.from(first.value || [])).toEqual([10, 20]);

    // Trigger client abort mid-stream
    ac.abort();
    expect(mockNode.destroyed).toBe(true);

    // Late emissions from fs.ReadStream after abort must NEVER throw or crash Node
    expect(() => {
      mockNode.emit('data', Buffer.from([30, 40]));
      mockNode.emit('end');
      mockNode.emit('close');
      mockNode.emit('error', new Error('EBADF after destroy'));
    }).not.toThrow();

    const afterAbort = await reader.read();
    expect(afterAbort.done).toBe(true);
  });

  it('immediately closes and destroys Node stream when AbortSignal is already aborted', async () => {
    const mockNode = new MockNodeReadable();
    const ac = new AbortController();
    ac.abort();

    const webStream = wrapNodeReadStreamSafely(mockNode, ac.signal);
    const reader = webStream.getReader();
    const result = await reader.read();

    expect(result.done).toBe(true);
    expect(mockNode.destroyed).toBe(true);
  });

  it('cleans up safely when reader cancels and ignores late stream events', async () => {
    const mockNode = new MockNodeReadable();
    const webStream = wrapNodeReadStreamSafely(mockNode);
    const reader = webStream.getReader();

    await reader.cancel('user skipped track');
    expect(mockNode.destroyed).toBe(true);

    expect(() => {
      mockNode.emit('data', Buffer.from([1, 2]));
      mockNode.emit('end');
      mockNode.emit('error', new Error('late stream error'));
    }).not.toThrow();
  });

  it('classifies open-ended and oversized continuous byte ranges while skipping short ranges', () => {
    const MAX_CHUNK = 524_288;

    expect(parseContinuousRangeRequest('bytes=0-', MAX_CHUNK)).toEqual({
      start: 0,
      requestedEnd: null,
    });
    expect(parseContinuousRangeRequest('bytes=147456-3951233', MAX_CHUNK)).toEqual({
      start: 147456,
      requestedEnd: 3951233,
    });

    // Short single-chunk requests stay on the direct path
    expect(parseContinuousRangeRequest('bytes=0-1', MAX_CHUNK)).toBeNull();
    expect(parseContinuousRangeRequest('bytes=0-524287', MAX_CHUNK)).toBeNull();
    expect(parseContinuousRangeRequest('bytes=500-100', MAX_CHUNK)).toBeNull();
    expect(parseContinuousRangeRequest(null, MAX_CHUNK)).toBeNull();
  });
});
