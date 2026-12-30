import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { BRAND_CONFIG } from '@/config/brand';
import { getPublicSupabaseEnv } from '@/config/env';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import {
  evaluateRiderRecoverySession,
  RIDER_RECOVERY_COOKIE_NAME,
} from '@/lib/auth/rider-password-recovery';
import { RiderResetPasswordForm } from '@/components/rider/RiderResetPasswordForm';
import type { AppRole } from '@/types/database';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: `Reset Password — ${BRAND_CONFIG.name} Rider Portal`,
  description:
    'Set a new password for your GBEMIDEBE okada rider account after verifying your recovery email link.',
};

const ALLOWED_CALLBACK_ERRORS = new Set([
  'verification_cancelled',
  'missing_code',
  'service_unavailable',
  'exchange_failed',
]);

function readSingleQueryParam(
  value: string | string[] | undefined
): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return null;
}

export default async function RiderResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [resolvedParams, cookieStore, supabase] = await Promise.all([
    searchParams,
    cookies(),
    createSupabaseServerClient(),
  ]);

  const publicEnv = getPublicSupabaseEnv();
  const rawAuthError = readSingleQueryParam(resolvedParams.auth_error);
  const authCallbackError =
    rawAuthError && ALLOWED_CALLBACK_ERRORS.has(rawAuthError)
      ? rawAuthError
      : null;

  const hasRecoveryCookie =
    cookieStore.get(RIDER_RECOVERY_COOKIE_NAME)?.value === '1';

  let hasAuthenticatedUser = false;
  let isAnonymous = false;
  let profileRole: AppRole | null = null;
  let isGoogleOnlyAccount = false;

  if (publicEnv.isConfigured && supabase && !authCallbackError) {
    const { data, error } = await supabase.auth.getUser();
    const user = !error ? data.user : null;

    if (user) {
      hasAuthenticatedUser = true;
      isAnonymous = Boolean(user.is_anonymous);

      const providers = Array.isArray(user.app_metadata?.providers)
        ? (user.app_metadata.providers as unknown[]).filter(
            (p): p is string => typeof p === 'string'
          )
        : typeof user.app_metadata?.provider === 'string'
          ? [user.app_metadata.provider]
          : [];
      isGoogleOnlyAccount =
        providers.includes('google') && !providers.includes('email');

      if (!isAnonymous) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('role')
          .eq('id', user.id)
          .maybeSingle<{ role: AppRole }>();
        profileRole = profile?.role ?? null;
      }
    }
  }

  const initialSessionState = evaluateRiderRecoverySession({
    dbConfigured: publicEnv.isConfigured,
    authCallbackError,
    hasRecoveryCookie,
    hasAuthenticatedUser,
    isAnonymous,
    profileRole,
    isGoogleOnlyAccount,
  });

  return <RiderResetPasswordForm initialSessionState={initialSessionState} />;
}
