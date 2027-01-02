'use client';

import Image from 'next/image';
import Link from 'next/link';
import { RefreshCw, WifiOff } from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';

export default function OfflinePage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-canvas px-4 py-12 text-ink">
      <div className="w-full max-w-md rounded-2xl border border-hairline bg-surface p-6 text-center shadow-sm sm:p-8">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-navy shadow-sm">
          <Image
            src="/images/logo.png"
            alt={`${BRAND_CONFIG.name} logo`}
            width={48}
            height={48}
            className="h-12 w-12 rounded-xl object-contain"
            priority
          />
        </div>

        <div className="mt-5 inline-flex items-center gap-2 rounded-full border border-status-warning-border bg-status-warning-soft px-3 py-1 text-xs font-semibold text-status-warning">
          <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
          <span>You&apos;re offline</span>
        </div>

        <h1 className="mt-4 font-display text-2xl font-extrabold tracking-tight text-brand-navy">
          No internet connection
        </h1>

        <p className="mt-2.5 text-sm leading-relaxed text-ink-muted">
          {BRAND_CONFIG.name} needs an active internet connection for live okada
          matching, fare negotiation, and GPS updates. Reconnect to mobile data
          or Wi-Fi and try again.
        </p>

        <div className="mt-6 flex flex-col gap-2.5">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-brand-amber px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-amber-hover"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>Try reconnecting</span>
          </button>

          <div className="flex items-center justify-center gap-4 pt-2 text-xs font-medium text-ink-muted">
            <Link href="/ride" className="hover:text-brand-navy hover:underline">
              Customer Portal
            </Link>
            <span aria-hidden="true">·</span>
            <Link href="/rider" className="hover:text-brand-navy hover:underline">
              Rider Portal
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
