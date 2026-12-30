'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  ShieldCheck,
} from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { BrandWordmark } from '@/components/ui/BrandWordmark';
import { Button } from '@/components/ui/Button';
import { FormField } from '@/components/ui/FormField';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  RIDER_FORGOT_PASSWORD_PATH,
  RIDER_PASSWORD_MAX_LENGTH,
  RIDER_PASSWORD_MIN_LENGTH,
  RIDER_SIGN_IN_PATH,
  updateRiderPasswordWithClient,
  type RiderRecoverySessionState,
} from '@/lib/auth/rider-password-recovery';

interface RiderResetPasswordFormProps {
  initialSessionState: RiderRecoverySessionState;
}

export function RiderResetPasswordForm({
  initialSessionState,
}: RiderResetPasswordFormProps) {
  const [sessionState, setSessionState] =
    useState<RiderRecoverySessionState>(initialSessionState);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorTone, setErrorTone] = useState<'warning' | 'danger'>('danger');
  const [sessionExpiredError, setSessionExpiredError] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Support Supabase client-side PASSWORD_RECOVERY auth events if triggered on load
  useEffect(() => {
    if (sessionState.status === 'ready') return;
    if (
      sessionState.reason === 'non_rider_account' ||
      sessionState.reason === 'service_unavailable'
    ) {
      return;
    }

    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setSessionState({ status: 'ready', isGoogleOnlyHint: false });
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [sessionState]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submittingRef.current) return;

    submittingRef.current = true;
    setSubmitting(true);
    setErrorMessage(null);
    setSessionExpiredError(false);

    try {
      const supabase = getSupabaseBrowserClient();
      const result = await updateRiderPasswordWithClient(
        supabase,
        newPassword,
        confirmPassword
      );

      if (!result.ok) {
        setErrorTone(
          result.code === 'service_unavailable' ||
            result.code === 'session_expired'
            ? 'warning'
            : 'danger'
        );
        setSessionExpiredError(result.code === 'session_expired');
        setErrorMessage(result.error);
        return;
      }

      // Clear recovery session so the rider signs in cleanly with their new password.
      if (supabase) {
        await supabase.auth.signOut().catch(() => undefined);
      }
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-Requested-With': 'ZOGBEM' },
      }).catch(() => undefined);

      setNewPassword('');
      setConfirmPassword('');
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
                  {BRAND_CONFIG.pilotArea.city} Rider Portal · Password Update
                </p>
                <h1 className="mt-2.5 text-2xl font-black tracking-tight text-balance sm:text-3xl">
                  Choose a new rider password.
                </h1>
                <p className="mt-3 text-sm leading-relaxed text-white/80">
                  Use a strong password of at least {RIDER_PASSWORD_MIN_LENGTH} characters that you do not reuse on other services.
                </p>
              </div>

              <div className="mt-6 space-y-3 border-t border-white/15 pt-5 text-xs text-white/80">
                <div className="flex items-start gap-2.5">
                  <KeyRound
                    className="mt-0.5 h-4 w-4 shrink-0 text-brand-amber"
                    aria-hidden="true"
                  />
                  <span>
                    After saving your new password, you will sign in fresh on the Rider Portal.
                  </span>
                </div>
                <div className="flex items-start gap-2.5">
                  <ShieldCheck
                    className="mt-0.5 h-4 w-4 shrink-0 text-brand-amber"
                    aria-hidden="true"
                  />
                  <span>
                    Your rider verification, motorcycle details, and administrator approval status remain unchanged.
                  </span>
                </div>
              </div>
            </section>

            <div className="relative z-10 -mt-12 px-2 sm:px-4 lg:col-span-7 lg:mt-0 lg:px-0">
              <SurfaceCard
                kicker="Reset Password"
                title={
                  successMessage
                    ? 'Password updated'
                    : sessionState.status === 'ready'
                      ? 'Set your new password'
                      : 'Password reset link unavailable'
                }
                description={
                  successMessage
                    ? 'You can now sign in to the GBEMIDEBE Rider Portal with your new password.'
                    : sessionState.status === 'ready'
                      ? `Enter and confirm a new password (${RIDER_PASSWORD_MIN_LENGTH}–${RIDER_PASSWORD_MAX_LENGTH} characters).`
                      : 'A verified, unexpired password recovery session is required before updating your password.'
                }
                className="zog-auth-card h-full p-5 sm:p-8"
              >
                {successMessage ? (
                  <div className="space-y-5">
                    <NoticeBanner tone="success" title="Password saved">
                      <span className="inline-flex items-start gap-2">
                        <CheckCircle2
                          className="mt-0.5 h-4 w-4 shrink-0"
                          aria-hidden="true"
                        />
                        <span>{successMessage}</span>
                      </span>
                    </NoticeBanner>

                    <Link
                      href={RIDER_SIGN_IN_PATH}
                      className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-brand-amber px-5 py-3 text-sm font-semibold text-brand-navy transition-colors hover:bg-brand-amber-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
                    >
                      <span>Sign in to Rider Portal</span>
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Link>
                  </div>
                ) : sessionState.status === 'invalid' ? (
                  <div className="space-y-5">
                    <NoticeBanner
                      tone={
                        sessionState.reason === 'non_rider_account'
                          ? 'danger'
                          : 'warning'
                      }
                      title={
                        sessionState.reason === 'non_rider_account'
                          ? 'Rider accounts only'
                          : 'Recovery session invalid or expired'
                      }
                    >
                      {sessionState.message}
                    </NoticeBanner>

                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                      <Link
                        href={RIDER_FORGOT_PASSWORD_PATH}
                        className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-lg bg-brand-amber px-5 py-3 text-sm font-semibold text-brand-navy transition-colors hover:bg-brand-amber-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
                      >
                        <span>Request a new reset link</span>
                        <ArrowRight className="h-4 w-4" aria-hidden="true" />
                      </Link>
                      <Link
                        href={RIDER_SIGN_IN_PATH}
                        className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-hairline bg-surface px-5 py-3 text-sm font-semibold text-brand-navy transition-colors hover:bg-canvas focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
                      >
                        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                        <span>Back to Rider Sign In</span>
                      </Link>
                    </div>

                    <p className="text-xs leading-relaxed text-ink-muted">
                      Signed up with Google? You can return to the Rider Portal and continue with Google Sign-In without resetting a password.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {sessionState.isGoogleOnlyHint && (
                      <NoticeBanner tone="info" title="Google Sign-In account detected">
                        You currently sign in with Google and can continue using Google Sign-In without setting a password. You may still set a password below if you also want to sign in with email and password.
                      </NoticeBanner>
                    )}

                    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
                      <FormField
                        id="rider-new-password"
                        label="New password"
                        type={showNewPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        required
                        minLength={RIDER_PASSWORD_MIN_LENGTH}
                        maxLength={RIDER_PASSWORD_MAX_LENGTH}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder={`Minimum ${RIDER_PASSWORD_MIN_LENGTH} characters`}
                        helperText={`Must be between ${RIDER_PASSWORD_MIN_LENGTH} and ${RIDER_PASSWORD_MAX_LENGTH} characters.`}
                        disabled={submitting}
                        rightSlot={
                          <button
                            type="button"
                            onClick={() => setShowNewPassword((prev) => !prev)}
                            aria-label={
                              showNewPassword
                                ? 'Hide new password'
                                : 'Show new password'
                            }
                            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg text-ink-muted hover:bg-canvas hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
                          >
                            {showNewPassword ? (
                              <EyeOff className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <Eye className="h-4 w-4" aria-hidden="true" />
                            )}
                          </button>
                        }
                      />

                      <FormField
                        id="rider-confirm-password"
                        label="Confirm new password"
                        type={showConfirmPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        required
                        minLength={RIDER_PASSWORD_MIN_LENGTH}
                        maxLength={RIDER_PASSWORD_MAX_LENGTH}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="Re-enter your new password"
                        disabled={submitting}
                        rightSlot={
                          <button
                            type="button"
                            onClick={() =>
                              setShowConfirmPassword((prev) => !prev)
                            }
                            aria-label={
                              showConfirmPassword
                                ? 'Hide confirm password'
                                : 'Show confirm password'
                            }
                            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg text-ink-muted hover:bg-canvas hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
                          >
                            {showConfirmPassword ? (
                              <EyeOff className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <Eye className="h-4 w-4" aria-hidden="true" />
                            )}
                          </button>
                        }
                      />

                      {errorMessage && (
                        <NoticeBanner
                          tone={errorTone}
                          title={
                            sessionExpiredError
                              ? 'Reset link expired'
                              : 'Could not update password'
                          }
                        >
                          <div className="space-y-2">
                            <p>{errorMessage}</p>
                            {sessionExpiredError && (
                              <Link
                                href={RIDER_FORGOT_PASSWORD_PATH}
                                className="inline-flex font-semibold text-brand-navy underline underline-offset-4"
                              >
                                Request a new password reset link
                              </Link>
                            )}
                          </div>
                        </NoticeBanner>
                      )}

                      <Button
                        type="submit"
                        variant="accent"
                        size="lg"
                        fullWidth
                        disabled={submitting}
                      >
                        <span>
                          {submitting
                            ? 'Updating password...'
                            : 'Save new password'}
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
                        <span>Cancel and return to Rider Sign In</span>
                      </Link>
                    </div>
                  </div>
                )}
              </SurfaceCard>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
