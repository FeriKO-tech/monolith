import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/lib/logger';

describe('logger', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    vi.restoreAllMocks();
    (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('suppresses debug/info outside development unless echolith_debug=1 is set', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    logger.debug('hidden-debug');
    logger.info('hidden-info');
    logger.warn('visible-warn');
    logger.error('visible-error');

    expect(debugSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith('visible-warn');
    expect(errorSpy).toHaveBeenCalledWith('visible-error');
  });

  it('emits debug/info when localStorage.echolith_debug is "1" in production', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (key: string) => (key === 'echolith_debug' ? '1' : null),
      },
    };
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    logger.debug('enabled-debug', { ok: true });
    logger.info('enabled-info');

    expect(debugSpy).toHaveBeenCalledWith('enabled-debug', { ok: true });
    expect(infoSpy).toHaveBeenCalledWith('enabled-info');
  });

  it('emits debug/info in development mode', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

    logger.debug('dev-debug');
    expect(debugSpy).toHaveBeenCalledWith('dev-debug');
  });
});
