// MONOLITH — 24/7 Telegram Monitoring Alerts with 30-Minute Per-Event Cooldown

export type TelegramAlertType =
  | 'cookies_degraded'
  | 'high_memory'
  | 'cookie_pool_low'
  | 'bgutil_down'
  | 'admin_bruteforce'
  | 'runtime_error';

interface TelegramAlertState {
  lastSentByType: Record<string, number>;
  degradationTimestamps: number[];
  lastErrorMessage: string | null;
}

const COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes
const COOKIES_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const COOKIES_THRESHOLD = 5;
const HIGH_MEMORY_RSS_MB = 430;
const TELEGRAM_TIMEOUT_MS = 6000;

const globalTelegramStore = globalThis as typeof globalThis & {
  __monolithTelegram?: TelegramAlertState;
};

function getTelegramState(): TelegramAlertState {
  if (!globalTelegramStore.__monolithTelegram) {
    globalTelegramStore.__monolithTelegram = {
      lastSentByType: {},
      degradationTimestamps: [],
      lastErrorMessage: null,
    };
  }
  return globalTelegramStore.__monolithTelegram;
}

function getTelegramConfig(): { botToken: string; chatId: string } | null {
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim() || '';
  if (!botToken || !chatId) return null;
  return { botToken, chatId };
}

export function isTelegramConfigured(): boolean {
  return Boolean(getTelegramConfig());
}

export function getTelegramAlertStatus(): {
  configured: boolean;
  recentDegradationCount10m: number;
  highMemoryThresholdMb: number;
  lastSentByType: Record<string, number>;
} {
  const state = getTelegramState();
  const cutoff = Date.now() - COOKIES_WINDOW_MS;
  state.degradationTimestamps = state.degradationTimestamps.filter((ts) => ts >= cutoff);

  return {
    configured: isTelegramConfigured(),
    recentDegradationCount10m: state.degradationTimestamps.length,
    highMemoryThresholdMb: HIGH_MEMORY_RSS_MB,
    lastSentByType: { ...state.lastSentByType },
  };
}

export async function sendTelegramTextMessage(
  text: string
): Promise<{ ok: boolean; error?: string }> {
  return dispatchTelegramMessage(text);
}

async function dispatchTelegramMessage(
  text: string
): Promise<{ ok: boolean; error?: string }> {
  const cfg = getTelegramConfig();
  if (!cfg) {
    return {
      ok: false,
      error: 'Telegram Alerts are not configured (set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID).',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);

  try {
    const res = await fetch(`https://api.telegram.org/bot${cfg.botToken}/sendMessage`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        chat_id: cfg.chatId,
        text,
        disable_web_page_preview: true,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const payload = await res.json().catch(() => ({}));
      const detail =
        typeof payload?.description === 'string' && payload.description
          ? payload.description
          : `Telegram API HTTP ${res.status}`;
      return { ok: false, error: detail };
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Telegram network request failed',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function maybeSendTelegramAlert(
  type: TelegramAlertType,
  text: string,
  cooldownMs: number = COOLDOWN_MS
): Promise<boolean> {
  if (!isTelegramConfigured()) return false;

  const state = getTelegramState();
  const now = Date.now();
  const lastSent = state.lastSentByType[type] || 0;
  if (now - lastSent < cooldownMs) {
    return false;
  }

  // Claim cooldown slot immediately to avoid duplicate bursts from parallel requests
  state.lastSentByType[type] = now;
  const result = await dispatchTelegramMessage(text);
  if (!result.ok) {
    // Allow retry sooner if Telegram API call failed
    state.lastSentByType[type] = Math.max(0, now - Math.max(0, cooldownMs - 60_000));
    state.lastErrorMessage = result.error || 'Unknown Telegram error';
    console.warn(`[TELEGRAM ALERT] Failed sending "${type}":`, state.lastErrorMessage);
    return false;
  }

  return true;
}

export async function notifyTelegramAlert(
  type: TelegramAlertType,
  text: string,
  cooldownMs?: number
): Promise<boolean> {
  return maybeSendTelegramAlert(type, text, cooldownMs);
}

/**
 * Track Innertube / cookie degradation events over a rolling 10-minute window.
 * Alerts at most once every 30 minutes when count reaches threshold (>= 5).
 */
export function recordYtDegradationEvent(reason?: string): void {
  const state = getTelegramState();
  const now = Date.now();
  const cutoff = now - COOKIES_WINDOW_MS;
  state.degradationTimestamps = state.degradationTimestamps.filter((ts) => ts >= cutoff);
  state.degradationTimestamps.push(now);

  if (!isTelegramConfigured()) return;

  if (state.degradationTimestamps.length >= COOKIES_THRESHOLD) {
    const detail = reason ? `\nПричина: ${reason.slice(0, 140)}` : '';
    const message =
      `⚠️ MONOLITH Node: Innertube cookies failing, пора обновить cookies.txt через Node Admin (Ctrl+Shift+A)` +
      `\nСобытий за 10 мин: ${state.degradationTimestamps.length}${detail}`;
    void maybeSendTelegramAlert('cookies_degraded', message);
  }
}

/**
 * Check RSS memory usage and emit a deduplicated Telegram alert above 750 MB.
 */
export function checkMemoryThresholdAndAlert(): number {
  const rssMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
  if (rssMb > HIGH_MEMORY_RSS_MB && isTelegramConfigured()) {
    const message =
      `🚨 MONOLITH Node: High Memory Alert\n` +
      `RSS Memory: ${rssMb} MB (порог ${HIGH_MEMORY_RSS_MB} MB)\n` +
      `Рекомендуется проверить Node Admin (Ctrl+Shift+A).`;
    void maybeSendTelegramAlert('high_memory', message);
  }
  return rssMb;
}

export function sendCookiePoolLowAlert(
  healthyCount: number,
  totalCount: number,
  reason?: string
): void {
  if (!isTelegramConfigured()) return;

  const urgency = healthyCount === 0 ? '🚨 КРИТИЧНО' : '⚠️ ВНИМАНИЕ';
  const detail = reason ? `\nПоследняя ошибка: ${reason.slice(0, 140)}` : '';
  const message =
    `${urgency} MONOLITH Cookie Pool: живых аккаунтов осталось ${healthyCount}/${totalCount}.\n` +
    `Добавьте или сбросьте слоты cookies через Node Admin (Ctrl+Shift+A).${detail}`;

  void maybeSendTelegramAlert('cookie_pool_low', message);
}

/**
 * Explicit admin test alert bypassing cooldown.
 */
export async function sendTestTelegramAlert(): Promise<{ ok: boolean; error?: string }> {
  const rssMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
  const text =
    `✅ MONOLITH Node: Test Alert\n` +
    `Telegram-мониторинг подключён и работает 24/7.\n` +
    `RSS Memory: ${rssMb} MB • Platform: ${process.platform}`;
  return dispatchTelegramMessage(text);
}
