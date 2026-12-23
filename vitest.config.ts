import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(rootDir, 'src'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    exclude: ['**/node_modules/**', 'tests/security/firestoreRules.test.ts'],
    clearMocks: true,
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['**/*.d.ts', '**/tests/**'],
      reporter: ['text', 'json-summary'],
      thresholds: {
        lines: 12,
        statements: 12,
        functions: 11,
        branches: 10,
        'src/lib/mp4IosFix.ts': {
          lines: 80,
          statements: 80,
        },
        'src/lib/rateLimit.ts': {
          lines: 80,
          statements: 80,
        },
        'src/lib/adminAuth.ts': {
          lines: 80,
          statements: 80,
        },
        'src/lib/tasteEngine.ts': {
          lines: 80,
          statements: 80,
        },
      },
    },
  },
});
