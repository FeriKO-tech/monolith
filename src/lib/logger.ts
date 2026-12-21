const DEBUG_STORAGE_KEY = 'echolith_debug';

function isDebugEnabled(): boolean {
  if (typeof process !== 'undefined' && process.env?.NODE_ENV === 'development') {
    return true;
  }
  if (typeof window !== 'undefined') {
    try {
      return window.localStorage.getItem(DEBUG_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }
  return false;
}

export const logger = {
  debug(...args: unknown[]): void {
    if (isDebugEnabled()) {
      console.debug(...args);
    }
  },
  info(...args: unknown[]): void {
    if (isDebugEnabled()) {
      console.info(...args);
    }
  },
  warn(...args: unknown[]): void {
    console.warn(...args);
  },
  error(...args: unknown[]): void {
    console.error(...args);
  },
};

export default logger;
