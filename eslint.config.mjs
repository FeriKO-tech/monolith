import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

// Existing modules > 800 lines are grandfathered here so new files stay modular without forced churn.
const LEGACY_MAX_LINES_EXEMPTIONS = [
  'src/app/api/music/lyrics/route.ts',
  'src/app/api/music/recommend/route.ts',
  'src/app/api/music/search/route.ts',
  'src/app/page.tsx',
  'src/components/commandPalette/CommandPalette.tsx',
  'src/components/discover/TrackTable.tsx',
  'src/components/discover/VoiceSearchModal.tsx',
  'src/components/dsp/DSPPanel.tsx',
  'src/components/jam/JamModal.tsx',
  'src/components/layout/Header.tsx',
  'src/components/layout/Sidebar.tsx',
  'src/components/lyrics/LiveLyrics.tsx',
  'src/components/node/NodeAdminModal.tsx',
  'src/components/onboarding/MonolitikGuideModal.tsx',
  'src/components/onboarding/TasteMigrationModal.tsx',
  'src/components/onboarding/monolitikCatalog.ts',
  'src/components/player/ConnectDevicesPopover.tsx',
  'src/components/player/DockPlayer.tsx',
  'src/components/player/EdgeModeOverlay.tsx',
  'src/components/player/SyncedYouTubeVideo.tsx',
  'src/components/player/TheaterMode.tsx',
  'src/components/queue/QueuePanel.tsx',
  'src/components/share/ShareCardModal.tsx',
  'src/components/social/FriendsModal.tsx',
  'src/components/sonicRadar/MoodMatrix.tsx',
  'src/components/theme/ThemeStudioModal.tsx',
  'src/components/visualizer/AudioVisualizer.tsx',
  'src/lib/audio/dspChain.ts',
  'src/lib/audioEngine.ts',
  'src/lib/cloudSync.ts',
  'src/lib/i18n/en.ts',
  'src/lib/i18n/ru.ts',
  'src/lib/i18n/types.ts',
  'src/lib/i18n/uk.ts',
  'src/lib/jamEngine.ts',
  'src/lib/lyricsProvider.ts',
  'src/lib/lyricsUtils.ts',
  'src/lib/storage.ts',
  'src/lib/store/bindings.ts',
  'src/lib/store/shared.ts',
  'src/lib/store/slices/librarySlice.ts',
  'src/lib/store/slices/playbackSlice.ts',
  'src/lib/store/slices/playlistsSlice.ts',
  'src/lib/store/slices/queueSlice.ts',
  'src/lib/store/slices/socialSlice.ts',
  'src/lib/streamNode.ts',
  'src/lib/streaming/youtubeStream.ts',
  'src/lib/tasteEngine.ts',
  'src/lib/tauriBridge.ts',
  'src/lib/themeEngine.ts',
  'src/lib/trackMetaCache.ts',
  'src/lib/youtube/innertubeStrategy.ts',
  'src/lib/youtube/state.ts',
  'src/lib/yt-recommend.ts',
  'src/lib/ytHeadChunkCache.ts',
  'src/lib/ytdlp.ts',
];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: LEGACY_MAX_LINES_EXEMPTIONS,
    rules: {
      'max-lines': ['error', { max: 800, skipBlankLines: false, skipComments: false }],
    },
  },
  {
    files: ['src/lib/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@/components',
                '@/components/*',
                '@/components/**',
                '../components',
                '../components/**',
                '../../components',
                '../../components/**',
              ],
              message: 'Library layer (src/lib) must not import from UI layer (src/components).',
            },
            {
              group: [
                '@/app',
                '@/app/*',
                '@/app/**',
                '../app',
                '../app/**',
                '../../app',
                '../../app/**',
              ],
              message: 'Library layer (src/lib) must not import from App Router layer (src/app).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/components/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'better-sqlite3',
              message: 'UI components must not import server-only package better-sqlite3.',
            },
            {
              name: 'undici',
              message: 'UI components must not import server-only package undici.',
            },
            {
              name: 'youtubei.js',
              message: 'UI components must not import server-only package youtubei.js.',
            },
            {
              name: 'node:fs',
              message: 'UI components must not import Node built-in node:fs.',
            },
            {
              name: 'fs',
              message: 'UI components must not import Node built-in fs.',
            },
            {
              name: 'node:child_process',
              message: 'UI components must not import Node built-in node:child_process.',
            },
            {
              name: 'child_process',
              message: 'UI components must not import Node built-in child_process.',
            },
          ],
          patterns: [
            {
              group: [
                '@/app/api',
                '@/app/api/*',
                '@/app/api/**',
                '../app/api',
                '../app/api/**',
                '../../app/api',
                '../../app/api/**',
              ],
              message: 'UI components must not import server API routes (src/app/api).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['electron/**/*.js'],
    languageOptions: {
      sourceType: 'commonjs',
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  globalIgnores([
    '.next/**',
    'out/**',
    'build/**',
    'coverage/**',
    'next-env.d.ts',
    'android/**',
    'ios/**',
    'src-tauri/**',
    'electron/dist/**',
    'electron/node_modules/**',
    'discord-bot/node_modules/**',
    'promo/**',
  ]),
]);

export default eslintConfig;
