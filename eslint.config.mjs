import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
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
