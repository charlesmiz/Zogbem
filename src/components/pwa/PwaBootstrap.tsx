'use client';

import { RefreshCw, WifiOff } from 'lucide-react';
import { useOnlineStatus } from '@/lib/pwa/useOnlineStatus';
import { useServiceWorker } from '@/lib/pwa/useServiceWorker';

/**
 * Global PWA bootstrap mounted in RootLayout:
 *   - Registers `/sw.js` cleanly in the browser.
 *   - Surfaces a non-intrusive offline indicator banner when connectivity drops.
 *   - Surfaces a user-confirmed "Update ready" prompt when a new service worker
 *     version is waiting (never force-reloads mid-ride without explicit action).
 */
export function PwaBootstrap() {
  const isOnline = useOnlineStatus();
  const { updateAvailable, applyUpdate } = useServiceWorker();

  if (isOnline && !updateAvailable) {
    return null;
  }

  return (
    <div
      className="fixed bottom-20 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 flex-col gap-2 md:bottom-5"
      aria-live="polite"
    >
      {!isOnline && (
        <div
          role="status"
          className="flex items-center gap-2.5 rounded-xl border border-status-warning-border bg-brand-navy px-4 py-3 text-xs font-medium text-white shadow-lg"
        >
          <WifiOff
            className="h-4 w-4 shrink-0 text-brand-amber"
            aria-hidden="true"
          />
          <span className="leading-snug">
            You&apos;re offline. Live ride matching, GPS updates, and offers
            will resume once reconnected.
          </span>
        </div>
      )}

      {updateAvailable && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-brand-amber/40 bg-brand-navy px-4 py-3 text-xs text-white shadow-lg"
        >
          <span className="font-medium leading-snug">
            A new version of GBEMIDEBE is ready.
          </span>
          <button
            type="button"
            onClick={applyUpdate}
            className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg bg-brand-amber px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-brand-amber-hover"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Update now</span>
          </button>
        </div>
      )}
    </div>
  );
}
