import type { MetadataRoute } from 'next';
import { BRAND_CONFIG } from '@/config/brand';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: `${BRAND_CONFIG.name} — ${BRAND_CONFIG.shortTagline}`,
    short_name: BRAND_CONFIG.name,
    description:
      'Ilorin hyperlocal motorcycle (okada) ride-request marketplace for customers and approved riders.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait-primary',
    background_color: BRAND_CONFIG.tokens.background,
    theme_color: BRAND_CONFIG.tokens.primaryNavy,
    categories: ['travel', 'transportation', 'navigation'],
    icons: [
      {
        src: '/pwa-192x192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/pwa-512x512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/pwa-maskable-512x512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
    shortcuts: [
      {
        name: 'Request a Ride',
        short_name: 'Ride',
        description: 'Open the GBEMIDEBE customer ride portal',
        url: '/ride',
        icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'Rider Portal',
        short_name: 'Rider',
        description: 'Open the GBEMIDEBE approved rider portal',
        url: '/rider',
        icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
      },
    ],
  };
}
