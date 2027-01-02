import type { Metadata, Viewport } from 'next';
import { Archivo, Inter } from 'next/font/google';
import type { ReactNode } from 'react';
import { BRAND_CONFIG } from '@/config/brand';
import { PwaBootstrap } from '@/components/pwa/PwaBootstrap';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  variable: '--font-inter',
  display: 'swap',
});

const archivo = Archivo({
  subsets: ['latin'],
  weight: ['700', '800', '900'],
  variable: '--font-archivo',
  display: 'swap',
});

export const metadata: Metadata = {
  title: `${BRAND_CONFIG.name} — ${BRAND_CONFIG.shortTagline}`,
  description:
    'Ilorin hyperlocal okada ride-request marketplace — Phase 1 foundation for customers, riders, and administrators.',
  applicationName: BRAND_CONFIG.name,
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: BRAND_CONFIG.name,
  },
  formatDetection: {
    telephone: false,
  },
  icons: {
    icon: [
      { url: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
      { url: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
      { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      { url: '/favicon.ico', sizes: 'any' },
    ],
    shortcut: ['/favicon.ico'],
    apple: [
      { url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
    ],
  },
  openGraph: {
    title: `${BRAND_CONFIG.name} — ${BRAND_CONFIG.shortTagline}`,
    description:
      'Ilorin hyperlocal okada ride-request marketplace — Phase 1 foundation for customers, riders, and administrators.',
    type: 'website',
    images: [{ url: '/images/og.png', width: 1200, height: 630 }],
  },
  twitter: {
    card: 'summary_large_image',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: BRAND_CONFIG.tokens.primaryNavy,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${inter.variable} ${archivo.variable}`}
    >
      <body
        suppressHydrationWarning
        className="min-h-screen bg-canvas text-ink font-sans antialiased selection:bg-brand-amber/25 selection:text-brand-navy"
      >
        {children}
        <PwaBootstrap />
      </body>
    </html>
  );
}
