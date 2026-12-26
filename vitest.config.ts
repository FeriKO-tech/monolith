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
        lines: 23,
        statements: 22,
        functions: 21,
        branches: 19,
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
        'src/lib/coverUrl.ts': {
          lines: 85,
          statements: 85,
        },
        'src/lib/security/csp.ts': {
          lines: 90,
          statements: 90,
        },
        'src/lib/security/cspReports.ts': {
          lines: 85,
          statements: 80,
        },
        'src/lib/music/circuitBreaker.ts': {
          lines: 85,
          statements: 85,
        },
        'src/lib/validation/apiSchemas.ts': {
          lines: 80,
          statements: 80,
        },
        'src/lib/store/slices/uiSlice.ts': {
          lines: 65,
          statements: 65,
        },
        'src/components/discover/trackTableHelpers.ts': {
          lines: 85,
          statements: 85,
        },
        'src/components/shell/discordPresenceHelpers.ts': {
          lines: 85,
          statements: 85,
        },
        'src/lib/lyricsUtils.ts': {
          lines: 85,
          statements: 80,
        },
        'src/lib/searchEntityRanking.ts': {
          lines: 85,
          statements: 80,
        },
        'src/lib/playlistSync.ts': {
          lines: 85,
          statements: 80,
        },
        'src/lib/spotifyCatalog.ts': {
          lines: 75,
          statements: 70,
        },
        'src/lib/jamEngine.ts': {
          lines: 75,
          statements: 70,
        },
        'src/lib/collabPlaylists.ts': {
          lines: 80,
          statements: 75,
        },
        'src/lib/cloudSync.ts': {
          lines: 65,
          statements: 60,
        },
        'src/lib/streaming/proxyResponse.ts': {
          lines: 65,
          statements: 65,
        },
        'src/lib/streaming/catalogStream.ts': {
          lines: 80,
          statements: 80,
        },
        'src/lib/observability/shutdown.ts': {
          lines: 80,
          statements: 80,
        },
      },
    },
  },
});
