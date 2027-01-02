import path from 'node:path';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants.js';

/** @param {string} phase */
export default function nextConfig(phase) {
  const isDevServer = phase === PHASE_DEVELOPMENT_SERVER;

  /** @type {import('next').NextConfig} */
  return {
    distDir: isDevServer ? '.next-dev' : '.next',
    reactStrictMode: true,
    poweredByHeader: false,
    images: {
      unoptimized: true,
    },
    async headers() {
      return [
        {
          source: '/sw.js',
          headers: [
            {
              key: 'Cache-Control',
              value: 'no-cache, no-store, must-revalidate',
            },
            {
              key: 'Service-Worker-Allowed',
              value: '/',
            },
          ],
        },
        {
          source: '/manifest.webmanifest',
          headers: [
            {
              key: 'Cache-Control',
              value: 'no-cache',
            },
          ],
        },
      ];
    },
    webpack: (config, { dev }) => {
      config.resolve.alias = {
        ...(config.resolve.alias ?? {}),
        '@': path.resolve(process.cwd(), 'src'),
      };
      if (dev) {
        config.cache = {
          type: 'memory',
          maxGenerations: 1,
        };
      }
      return config;
    },
  };
}
