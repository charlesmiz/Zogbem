'use client';

import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  MailCheck,
  ShieldCheck,
} from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { BrandWordmark } from '@/components/ui/BrandWordmark';
import { Button } from '@/components/ui/Button';
import { FormField } from '@/components/ui/FormField';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { StatusIndicator } from '@/components/ui/StatusIndicator';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  RIDER_SIGN_IN_PATH,
  requestRiderPasswordResetWithClient,
} from '@/lib/auth/rider-password-recovery';

interface RiderForgotPasswordFormProps {
  dbConfigured: boolean;
  configuredAppOrigin: string | null;
}

export function RiderForgotPasswordForm({
  dbConfigured,
  configuredAppOrigin,
}: RiderForgotPasswordFormProps) {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorTone, setErrorTone] = useState<'warning' | 'danger'>('danger');
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submittingRef.current) return;

    submittingRef.current = true;
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const supabase = getSupabaseBrowserClient();
      const result = await requestRiderPasswordResetWithClient(supabase, email, {
        rawAppUrl: configuredAppOrigin ?? undefined,
      });

      if (!result.ok) {
        setErrorTone(
          result.code === 'service_unavailable' ||
            result.code === 'invalid_origin' ||
            result.code === 'rate_limited'
            ? 'warning'
            : 'danger'
        );
        setErrorMessage(result.error);
        return;
      }

      setSuccessMessage(result.message);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-canvas pb-12">
      {/* Rider Portal Header: NEVER links to /admin */}
      <header className="sticky top-0 z-30 border-b border-hairline bg-surface/95 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-6 px-4 sm:h-16 sm:px-6 lg:px-8">
          <BrandWordmark href={RIDER_SIGN_IN_PATH} />

          <nav
            aria-label="Rider portal navigation"
            className="hidden items-center gap-6 text-sm font-medium text-ink-muted md:flex"
          >
            <span className="shrink-0 whitespace-nowrap font-semibold text-brand-navy">
              Rider Portal
            </span>
            <Link
              href="/"
              className="shrink-0 whitespace-nowrap border-b-2 border-transparent py-1 transition-colors hover:text-brand-navy focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand-amber"
            >
              Customer App
            </Link>
          </nav>

          <div className="shrink-0">
            <Link
              href={RIDER_SIGN_IN_PATH}
              className="inline-flex min-h-[38px] items-center justify-center rounded-lg border border-hairline bg-surface px-3.5 py-2 text-xs font-semibold text-brand-navy transition-colors hover:bg-canvas focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
            >
              Rider Sign In
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-5 sm:px-6 sm:py-7 lg:px-8">
        <div className="mx-auto max-w-5xl">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-stretch">
            <section className="relative flex flex-col justify-between overflow-hidden zog-pattern zog-hero-shadow rounded-[2rem] bg-brand-teal-deep p-6 pt-9 text-white sm:p-8 sm:pt-11 lg:col-span-5">
              <div className="zog-kente absolute inset-x-0 top-0" aria-hidden="true" />
              <div>
                <p className="text-[11px] font-semibold tracking-wider text-brand-amber uppercase">
                  {BRAND_CONFIG.pilotArea.city} Rider Portal · Account Recovery
                </p>
                <h1 className="mt-2.5 text-2xl font-black tracking-tight text-balance sm:text-3xl">
                  Reset your GBEMIDEBE rider password.
                </h1>
                <p className="mt-3 text-sm leading-relaxed text-white/80">
                  Enter the email address linked to your rider account. We will send a one-time recovery link so you can choose a new password securely.
                </p>
              </div>

              <div className="mt-6 space-y-3 border-t border-white/15 pt-5 text-xs text-white/80">
                <div className="flex items-start gap-2.5">
                  <MailCheck
                    className="mt-0.5 h-4 w-4 shrink-0 text-brand-amber"
                    aria-hidden="true"
                  />
                  <span>
                    <strong className="font-semibold text-white">
                      Signed up with Google?
                    </strong>{' '}
                    You can continue signing in directly with Google on the Rider Portal—no password reset is needed unless you want to sign in with email and password.
                  </span>
                </div>
                <div className="flex items-start gap-2.5">
                  <ShieldCheck
                    className="mt-0.5 h-4 w-4 shrink-0 text-brand-amber"
                    aria-hidden="true"
                  />
                  <span>
                    Resetting your password never changes your verification status, motorcycle application, or administrator approval.
                  </span>
                </div>
              </div>
            </section>

            <div className="relative z-10 -mt-12 px-2 sm:px-4 lg:col-span-7 lg:mt-0 lg:px-0">
              <SurfaceCard
                kicker="Forgot Password"
                title="Request a password reset link"
                description="For your privacy, we show the same confirmation message whether or not an account exists for the email you enter."
                className="zog-auth-card h-full p-5 sm:p-8"
              >
                {!dbConfigured && (
                  <div className="mb-4">
                    <StatusIndicator
                      tone="warning"
                      label="Supabase Auth not configured"
                      detail="Configure Supabase connection variables in your environment to request a password reset."
                    />
                  </div>
                )}

                {!configuredAppOrigin && dbConfigured && (
                  <div className="mb-4">
                    <StatusIndicator
                      tone="warning"
                      label="Application origin not configured"
                      detail="NEXT_PUBLIC_APP_URL must be configured before password recovery links can be issued."
                    />
                  </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4" noValidate>
                  <FormField
                    id="rider-recovery-email"
                    label="Rider email address"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="rider@example.com"
                    helperText="Use the email address associated with your GBEMIDEBE rider account."
                    disabled={submitting || !dbConfigured}
                  />

                  {errorMessage && (
                    <NoticeBanner
                      tone={errorTone}
                      title={
                        errorTone === 'warning'
                          ? 'Unable to send reset link'
                          : 'Check your email address'
                      }
                    >
                      {errorMessage}
                    </NoticeBanner>
                  )}

                  {successMessage && (
                    <NoticeBanner tone="success" title="Check your inbox">
                      <div className="space-y-2">
                        <p className="inline-flex items-start gap-2">
                          <CheckCircle2
                            className="mt-0.5 h-4 w-4 shrink-0"
                            aria-hidden="true"
                          />
                          <span>{successMessage}</span>
                        </p>
                        <p className="text-xs opacity-90">
                          Open the link in your email on this browser to choose a new password. Check your spam or promotions folder if it does not arrive within a few minutes.
                        </p>
                      </div>
                    </NoticeBanner>
                  )}

                  <Button
                    type="submit"
                    variant="accent"
                    size="lg"
                    fullWidth
                    disabled={submitting || !dbConfigured || !configuredAppOrigin}
                  >
                    <span>
                      {submitting
                        ? 'Sending reset link...'
                        : successMessage
                          ? 'Send another reset link'
                          : 'Send password reset link'}
                    </span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </form>

                <div className="mt-6 border-t border-hairline pt-4">
                  <Link
                    href={RIDER_SIGN_IN_PATH}
                    className="inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold text-brand-navy underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
                  >
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                    <span>Return to Rider Sign In</span>
                  </Link>
                </div>
              </SurfaceCard>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
