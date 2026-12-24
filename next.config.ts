import type { NextConfig } from "next";
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getCspReportOnlyHeaderEntry } from "./src/lib/security/csp";

const isStaticExport = process.env.STATIC_EXPORT === '1';

function readPackageJsonVersion(): string {
  try {
    const pkgPath = path.join(process.cwd(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    if (typeof pkg.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim().replace(/^v/i, '');
    }
  } catch {
    // Ignore unreadable package.json
  }
  return '3.7.0';
}

function resolveAppVersion(): string {
  try {
    const rawTag = execSync('git describe --tags --abbrev=0 --match "v*"', {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    })
      .toString('utf8')
      .trim()
      .replace(/^v/i, '');
    if (rawTag) return rawTag;
  } catch {
    // No .git directory, git binary, or matching tags (e.g., Docker build)
  }

  const envVer = (process.env.NEXT_PUBLIC_APP_VERSION || '').trim().replace(/^v/i, '');
  if (envVer) return envVer;

  return readPackageJsonVersion();
}

const resolvedAppVersion = resolveAppVersion();

const nextConfig: NextConfig = {
  poweredByHeader: false,
  env: {
    NEXT_PUBLIC_APP_VERSION: resolvedAppVersion,
  },
  ...(isStaticExport
    ? {
        output: 'export',
        trailingSlash: true,
        images: {
          unoptimized: true,
        },
      }
    : {
        output: 'standalone',
        compress: false,
        cacheComponents: true,
        partialPrefetching: true,
        serverExternalPackages: [
          'youtubei.js',
          'undici',
          '@huggingface/transformers',
          'onnxruntime-node',
          'sharp',
        ],
        async headers() {
          return [
            {
              source: '/:path*',
              headers: [getCspReportOnlyHeaderEntry()],
            },
          ];
        },
      }),
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
