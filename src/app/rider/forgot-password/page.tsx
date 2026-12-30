import type { Metadata } from 'next';
import { BRAND_CONFIG } from '@/config/brand';
import { getCanonicalAppOrigin, getPublicSupabaseEnv } from '@/config/env';
import { RiderForgotPasswordForm } from '@/components/rider/RiderForgotPasswordForm';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: `Forgot Password — ${BRAND_CONFIG.name} Rider Portal`,
  description:
    'Request a password reset email for your GBEMIDEBE okada rider account in Ilorin.',
};

export default function RiderForgotPasswordPage() {
  const publicEnv = getPublicSupabaseEnv();
  const originValidation = getCanonicalAppOrigin();

  return (
    <RiderForgotPasswordForm
      dbConfigured={publicEnv.isConfigured}
      configuredAppOrigin={originValidation.ok ? originValidation.origin : null}
    />
  );
}
