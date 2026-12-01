// MONOLITH — Node.js Runtime Process Safety Guards (Unhandled Rejection + Exception Monitor)
import { notifyTelegramAlert } from './telegramAlerts';

const ALERT_COOLDOWN_MS = 15 * 60 * 1000;

export function registerNodeRuntimeGuards(): void {
  const g = globalThis as typeof globalThis & {
    __monolithInstrumentationRegistered?: boolean;
  };
  if (g.__monolithInstrumentationRegistered) {
    return;
  }
  g.__monolithInstrumentationRegistered = true;

  process.on('unhandledRejection', (reason: unknown) => {
    const detail =
      reason instanceof Error
        ? `${reason.name}: ${reason.message}`
        : typeof reason === 'string'
        ? reason
        : String(reason);

    console.error('[MONOLITH RUNTIME] Unhandled Promise Rejection:', detail);

    // Ignore benign client-abort rejections
    if (/abort|canceled|cancelled/i.test(detail)) {
      return;
    }

    const rssMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
    const msg =
      `⚠️ MONOLITH Node: Unhandled Promise Rejection\n` +
      `Ошибка: ${detail.slice(0, 260)}\n` +
      `RSS Memory: ${rssMb} MB`;
    void notifyTelegramAlert('runtime_error', msg, ALERT_COOLDOWN_MS);
  });

  process.on('uncaughtExceptionMonitor', (err: Error, origin: string) => {
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    console.error(`[MONOLITH RUNTIME] Uncaught Exception (${origin}):`, detail);

    const rssMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
    const msg =
      `🚨 MONOLITH Node: Uncaught Exception (${origin})\n` +
      `Ошибка: ${detail.slice(0, 260)}\n` +
      `RSS Memory: ${rssMb} MB`;
    void notifyTelegramAlert('runtime_error', msg, ALERT_COOLDOWN_MS);
  });
}
