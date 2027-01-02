'use client';

import { useState } from 'react';
import { CheckCircle2, Download, Share, Smartphone, X } from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { usePWAInstall } from '@/lib/pwa/usePWAInstall';

interface PWAInstallButtonProps {
  /** 'compact' for top headers/bars, 'card' for profile & onboarding surfaces */
  variant?: 'compact' | 'card';
  /** Context label e.g. 'Customer App' or 'Rider App' */
  audienceLabel?: string;
}

export function PWAInstallButton({
  variant = 'card',
  audienceLabel,
}: PWAInstallButtonProps) {
  const {
    canPromptInstall,
    isInstalled,
    isIos,
    isInstallSupported,
    triggerInstall,
  } = usePWAInstall();
  const [showInstructions, setShowInstructions] = useState(false);

  const handleInstallClick = async () => {
    const result = await triggerInstall();
    if (result === 'ios-guide' || result === 'unavailable') {
      setShowInstructions(true);
    }
  };

  if (variant === 'compact') {
    if (isInstalled || !isInstallSupported) {
      return null;
    }

    return (
      <>
        <button
          type="button"
          onClick={() => void handleInstallClick()}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-xs font-semibold text-brand-navy transition-colors hover:border-brand-amber hover:text-brand-orange-deep"
          aria-label={`Install ${BRAND_CONFIG.name} app`}
        >
          <Download className="h-3.5 w-3.5 text-brand-amber" aria-hidden="true" />
          <span className="hidden sm:inline">Install App</span>
        </button>

        {showInstructions && (
          <InstallGuidanceModal
            isIos={isIos}
            audienceLabel={audienceLabel}
            onClose={() => setShowInstructions(false)}
          />
        )}
      </>
    );
  }

  return (
    <div className="rounded-xl border border-hairline bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <Smartphone
              className="h-4 w-4 shrink-0 text-brand-amber"
              aria-hidden="true"
            />
            <h3 className="text-sm font-bold text-brand-navy">
              Install {BRAND_CONFIG.name}
              {audienceLabel ? ` (${audienceLabel})` : ''}
            </h3>
          </div>
          {isInstalled ? (
            <p className="flex items-center gap-1.5 text-xs text-status-success">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                Installed as a home-screen app. Launch directly for faster
                access and reliable background notifications.
              </span>
            </p>
          ) : (
            <p className="text-xs leading-relaxed text-ink-muted">
              Add {BRAND_CONFIG.name} to your phone&apos;s home screen for
              full-screen launch, faster loading, and better background
              notification support on Android and iPhone.
            </p>
          )}
        </div>

        {!isInstalled && (
          <button
            type="button"
            onClick={() => void handleInstallClick()}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg bg-brand-navy px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-brand-navy-light"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {canPromptInstall
                ? 'Install App'
                : isIos
                  ? 'iPhone Install Steps'
                  : 'How to Install'}
            </span>
          </button>
        )}
      </div>

      {showInstructions && !isInstalled && (
        <div className="mt-3 rounded-lg border border-brand-amber/30 bg-brand-cream/70 p-3 text-xs text-brand-navy">
          <div className="flex items-start justify-between gap-2">
            <p className="font-semibold">
              {isIos
                ? 'Install on iPhone / iPad (Safari 16.4+)'
                : 'Install from your browser menu'}
            </p>
            <button
              type="button"
              onClick={() => setShowInstructions(false)}
              className="rounded p-0.5 text-ink-muted hover:text-brand-navy"
              aria-label="Close install instructions"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {isIos ? (
            <ol className="mt-2 list-decimal space-y-1 pl-4 leading-relaxed text-ink-muted">
              <li>
                Open this page in <strong>Safari</strong>.
              </li>
              <li>
                Tap the{' '}
                <span className="inline-flex items-center gap-0.5 font-semibold text-brand-navy">
                  <Share className="h-3 w-3" aria-hidden="true" /> Share
                </span>{' '}
                button at the bottom of Safari.
              </li>
              <li>
                Scroll down and tap <strong>Add to Home Screen</strong>, then{' '}
                <strong>Add</strong>.
              </li>
              <li>
                Open {BRAND_CONFIG.name} from the new home-screen icon to enable
                Web Push notifications on iOS.
              </li>
            </ol>
          ) : (
            <ol className="mt-2 list-decimal space-y-1 pl-4 leading-relaxed text-ink-muted">
              <li>
                Open your browser menu (<strong>⋮</strong> in Chrome, Edge, or
                Samsung Internet).
              </li>
              <li>
                Tap <strong>Install app</strong> or{' '}
                <strong>Add to Home screen</strong>.
              </li>
              <li>
                Confirm the prompt so {BRAND_CONFIG.name} launches like a native
                app.
              </li>
            </ol>
          )}
        </div>
      )}
    </div>
  );
}

function InstallGuidanceModal({
  isIos,
  audienceLabel,
  onClose,
}: {
  isIos: boolean;
  audienceLabel?: string;
  onClose: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Install ${BRAND_CONFIG.name}`}
      className="fixed inset-0 z-50 flex items-end justify-center bg-brand-navy/50 p-4 backdrop-blur-xs sm:items-center"
    >
      <div className="w-full max-w-md rounded-2xl border border-hairline bg-surface p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-bold tracking-wider text-brand-amber uppercase">
              Home Screen Install
            </p>
            <h2 className="mt-0.5 text-base font-bold text-brand-navy">
              Install {BRAND_CONFIG.name}
              {audienceLabel ? ` — ${audienceLabel}` : ''}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-ink-muted hover:bg-canvas hover:text-brand-navy"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {isIos ? (
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-ink-muted">
            <li>
              Make sure you are viewing this page in <strong>Safari</strong>.
            </li>
            <li>
              Tap the <strong>Share</strong> icon at the bottom of the screen.
            </li>
            <li>
              Tap <strong>Add to Home Screen</strong>, then tap{' '}
              <strong>Add</strong>.
            </li>
            <li>
              Launch {BRAND_CONFIG.name} from your Home Screen (required on iOS
              for Web Push notifications).
            </li>
          </ol>
        ) : (
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-ink-muted">
            <li>
              Open your browser&apos;s menu button (<strong>⋮</strong>).
            </li>
            <li>
              Choose <strong>Install app</strong> or{' '}
              <strong>Add to Home screen</strong>.
            </li>
            <li>Tap Install to pin {BRAND_CONFIG.name} to your phone.</li>
          </ol>
        )}

        <button
          type="button"
          onClick={onClose}
          className="mt-5 inline-flex min-h-[42px] w-full items-center justify-center rounded-xl bg-brand-navy px-4 py-2 text-sm font-semibold text-white hover:bg-brand-navy-light"
        >
          Got it
        </button>
      </div>
    </div>
  );
}
