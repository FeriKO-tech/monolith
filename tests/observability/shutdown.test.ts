import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  closeDatabase: vi.fn(),
  shutdownYtDlpDaemon: vi.fn(async () => ({ hadDaemon: true, killedBy: 'sigterm' as const })),
}));

vi.mock('@/lib/db/sqlite', () => ({
  closeDatabase: mocks.closeDatabase,
}));

vi.mock('@/lib/ytdlp', () => ({
  shutdownYtDlpDaemon: mocks.shutdownYtDlpDaemon,
}));

import {
  isServerShuttingDown,
  performGracefulShutdown,
  registerGracefulShutdownHandlers,
  resetShutdownStateForTests,
} from '@/lib/observability/shutdown';

describe('observability/shutdown - idempotent SIGTERM/SIGINT graceful drain', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetShutdownStateForTests();
  });

  afterEach(() => {
    resetShutdownStateForTests();
  });

  it('shuts down yt-dlp daemon and closes SQLite idempotently across concurrent signals', async () => {
    expect(isServerShuttingDown()).toBe(false);

    await Promise.all([
      performGracefulShutdown('SIGTERM', { exitProcess: false, daemonTimeoutMs: 500 }),
      performGracefulShutdown('SIGINT', { exitProcess: false, daemonTimeoutMs: 500 }),
    ]);

    expect(isServerShuttingDown()).toBe(true);
    expect(mocks.shutdownYtDlpDaemon).toHaveBeenCalledTimes(1);
    expect(mocks.closeDatabase).toHaveBeenCalledTimes(1);
  });

  it('completes cleanly even if daemon shutdown or DB close throws, and registers process handlers once', async () => {
    mocks.shutdownYtDlpDaemon.mockRejectedValueOnce(new Error('daemon error'));
    mocks.closeDatabase.mockImplementationOnce(() => {
      throw new Error('db close error');
    });

    await expect(
      performGracefulShutdown('SIGINT', { exitProcess: false })
    ).resolves.toBeUndefined();
    expect(isServerShuttingDown()).toBe(true);

    resetShutdownStateForTests();
    const onceSpy = vi.spyOn(process, 'once').mockImplementation(() => process);
    registerGracefulShutdownHandlers();
    registerGracefulShutdownHandlers();
    expect(onceSpy).toHaveBeenCalledTimes(2);
    onceSpy.mockRestore();
  });
});
