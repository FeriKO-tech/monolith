// ECHOLITH — Coordinated SIGTERM / SIGINT Graceful Shutdown (Draining + yt-dlp Daemon + SQLite WAL Checkpoint)
import { closeDatabase } from '../db/sqlite';
import { shutdownYtDlpDaemon } from '../ytdlp';
import { serverLog } from './serverLogger';

interface ShutdownGlobalState {
  shuttingDown: boolean;
  handlersRegistered: boolean;
  inFlightPromise: Promise<void> | null;
}

const globalShutdown = globalThis as typeof globalThis & {
  __monolithShutdownState?: ShutdownGlobalState;
};

function getShutdownState(): ShutdownGlobalState {
  if (!globalShutdown.__monolithShutdownState) {
    globalShutdown.__monolithShutdownState = {
      shuttingDown: false,
      handlersRegistered: false,
      inFlightPromise: null,
    };
  }
  return globalShutdown.__monolithShutdownState;
}

export function isServerShuttingDown(): boolean {
  return getShutdownState().shuttingDown;
}

export function resetShutdownStateForTests(): void {
  globalShutdown.__monolithShutdownState = {
    shuttingDown: false,
    handlersRegistered: false,
    inFlightPromise: null,
  };
}

export async function performGracefulShutdown(
  signal: 'SIGTERM' | 'SIGINT',
  options?: { exitProcess?: boolean; daemonTimeoutMs?: number }
): Promise<void> {
  const state = getShutdownState();
  if (state.inFlightPromise) {
    return state.inFlightPromise;
  }

  state.shuttingDown = true;
  const startedAt = Date.now();

  state.inFlightPromise = (async () => {
    let daemonOutcome: { hadDaemon: boolean; killedBy: 'none' | 'sigterm' | 'sigkill' } = {
      hadDaemon: false,
      killedBy: 'none',
    };
    let dbClosed = false;

    try {
      daemonOutcome = await shutdownYtDlpDaemon(options?.daemonTimeoutMs ?? 1500);
    } catch (err) {
      serverLog.warn({
        event: 'shutdown_daemon_error',
        meta: { signal, error: err instanceof Error ? err.message : String(err) },
      });
    }

    try {
      closeDatabase();
      dbClosed = true;
    } catch (err) {
      serverLog.warn({
        event: 'shutdown_db_error',
        meta: { signal, error: err instanceof Error ? err.message : String(err) },
      });
    }

    serverLog.info({
      event: 'shutdown_complete',
      durationMs: Date.now() - startedAt,
      meta: {
        signal,
        hadDaemon: daemonOutcome.hadDaemon,
        daemonKilledBy: daemonOutcome.killedBy,
        dbClosed,
      },
    });

    if (options?.exitProcess !== false && typeof process !== 'undefined' && typeof process.exit === 'function') {
      process.exit(0);
    }
  })();

  return state.inFlightPromise;
}

/**
 * Registers process SIGTERM / SIGINT graceful shutdown handlers strictly once per Node.js process.
 */
export function registerGracefulShutdownHandlers(): void {
  if (typeof process === 'undefined' || typeof process.once !== 'function') {
    return;
  }
  const state = getShutdownState();
  if (state.handlersRegistered) {
    return;
  }
  state.handlersRegistered = true;

  process.once('SIGTERM', () => {
    void performGracefulShutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void performGracefulShutdown('SIGINT');
  });
}
