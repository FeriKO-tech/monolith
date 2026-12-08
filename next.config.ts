import type { NextConfig } from "next";

const isStaticExport = process.env.STATIC_EXPORT === '1';

const nextConfig: NextConfig = {
  poweredByHeader: false,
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
        cacheComponents: true,
        partialPrefetching: true,
        serverExternalPackages: ['yt-search', 'cheerio', 'youtubei.js', 'undici'],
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
