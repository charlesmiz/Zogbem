import { z } from 'zod';
import { getCanonicalAppOrigin } from '@/config/env';

/**
 * Reuses the existing ZOGBEM rider password policy from `/api/auth/login`
 * (minimum 8 characters, maximum 128 characters).
 */
export const RIDER_PASSWORD_MIN_LENGTH = 8;
export const RIDER_PASSWORD_MAX_LENGTH = 128;

export const RIDER_FORGOT_PASSWORD_PATH = '/rider/forgot-password';
export const RIDER_RESET_PASSWORD_PATH = '/rider/reset-password';
export const RIDER_SIGN_IN_PATH = '/rider';

export const PASSWORD_RECOVERY_FLOW_PARAM = 'flow';
export const PASSWORD_RECOVERY_FLOW_VALUE = 'rider_recovery';
export const RIDER_RECOVERY_COOKIE_NAME = 'zogbem_rider_recovery';

export const GENERIC_RECOVERY_SUCCESS_MESSAGE =
  'If an account exists for this email, a password reset link has been sent.';

const riderEmailSchema = z.string().trim().email();
const riderPasswordSchema = z
  .string()
  .min(RIDER_PASSWORD_MIN_LENGTH)
  .max(RIDER_PASSWORD_MAX_LENGTH);

export interface RiderPasswordResetClientLike {
  auth: {
    resetPasswordForEmail(
      email: string,
      options?: { redirectTo?: string }
    ): Promise<{ error: { message?: string; status?: number; name?: string } | null }>;
  };
}

export interface RiderPasswordUpdateClientLike {
  auth: {
    updateUser(attributes: {
      password: string;
    }): Promise<{
      data?: { user?: unknown | null };
      error: { message?: string; status?: number; name?: string } | null;
    }>;
  };
}

export function validateRiderRecoveryEmail(
  rawEmail: string
): { ok: true; email: string } | { ok: false; error: string } {
  const parsed = riderEmailSchema.safeParse(rawEmail);
  if (!parsed.success) {
    return {
      ok: false,
      error: 'Enter a valid email address to receive password reset instructions.',
    };
  }
  return { ok: true, email: parsed.data.toLowerCase() };
}

export function validateRiderNewPassword(
  password: string,
  confirmPassword: string
): { ok: true } | { ok: false; error: string } {
  const parsed = riderPasswordSchema.safeParse(password);
  if (!parsed.success) {
    if (password.length < RIDER_PASSWORD_MIN_LENGTH) {
      return {
        ok: false,
        error: `New password must be at least ${RIDER_PASSWORD_MIN_LENGTH} characters long.`,
      };
    }
    return {
      ok: false,
      error: `New password must be ${RIDER_PASSWORD_MAX_LENGTH} characters or fewer.`,
    };
  }

  if (password !== confirmPassword) {
    return {
      ok: false,
      error: 'Passwords do not match. Re-enter the same new password in both fields.',
    };
  }

  return { ok: true };
}

/**
 * Builds the canonical PKCE recovery redirect URL routed through `/auth/callback`
 * using ONLY the validated configured application origin (`NEXT_PUBLIC_APP_URL`).
 * Never uses a hard-coded preview URL, internal proxy origin, or query-supplied target.
 */
export function buildRiderPasswordRecoveryRedirectUrl(options?: {
  rawAppUrl?: string | undefined;
  nodeEnv?: string;
}): { ok: true; redirectTo: string } | { ok: false; error: string } {
  const originValidation = getCanonicalAppOrigin(options);
  if (!originValidation.ok) {
    return {
      ok: false,
      error:
        'Password recovery is temporarily unavailable because the application origin is not configured.',
    };
  }

  const callbackUrl = new URL('/auth/callback', originValidation.origin);
  callbackUrl.searchParams.set(
    PASSWORD_RECOVERY_FLOW_PARAM,
    PASSWORD_RECOVERY_FLOW_VALUE
  );
  return { ok: true, redirectTo: callbackUrl.toString() };
}

export type RequestRiderPasswordResetResult =
  | { ok: true; message: string }
  | { ok: false; code: 'invalid_email' | 'invalid_origin' | 'rate_limited' | 'service_unavailable'; error: string };

/**
 * Requests a password reset email through Supabase Auth without disclosing
 * whether the email address is registered.
 */
export async function requestRiderPasswordResetWithClient(
  client: RiderPasswordResetClientLike | null,
  rawEmail: string,
  options?: { rawAppUrl?: string | undefined; nodeEnv?: string }
): Promise<RequestRiderPasswordResetResult> {
  const emailCheck = validateRiderRecoveryEmail(rawEmail);
  if (!emailCheck.ok) {
    return { ok: false, code: 'invalid_email', error: emailCheck.error };
  }

  const redirectCheck = buildRiderPasswordRecoveryRedirectUrl(options);
  if (!redirectCheck.ok) {
    return { ok: false, code: 'invalid_origin', error: redirectCheck.error };
  }

  if (!client) {
    return {
      ok: false,
      code: 'service_unavailable',
      error: 'Authentication service is not configured in this environment.',
    };
  }

  try {
    const { error } = await client.auth.resetPasswordForEmail(emailCheck.email, {
      redirectTo: redirectCheck.redirectTo,
    });

    if (error) {
      if (error.status === 429) {
        return {
          ok: false,
          code: 'rate_limited',
          error:
            'Too many reset requests were sent recently. Please wait a few minutes and try again.',
        };
      }

      const isTransientServiceError =
        error.name === 'AuthRetryableFetchError' ||
        error.status === 0 ||
        (typeof error.status === 'number' && error.status >= 500);

      if (isTransientServiceError) {
        return {
          ok: false,
          code: 'service_unavailable',
          error:
            'Unable to reach the authentication service right now. Please try again shortly.',
        };
      }

      // Non-enumerating fallback: never disclose whether an email address exists or how it registered.
      return {
        ok: true,
        message: GENERIC_RECOVERY_SUCCESS_MESSAGE,
      };
    }

    return {
      ok: true,
      message: GENERIC_RECOVERY_SUCCESS_MESSAGE,
    };
  } catch {
    return {
      ok: false,
      code: 'service_unavailable',
      error:
        'Network error while sending password reset instructions. Please try again.',
    };
  }
}

export type UpdateRiderPasswordResult =
  | { ok: true; message: string }
  | {
      ok: false;
      code: 'invalid_password' | 'session_expired' | 'update_failed' | 'service_unavailable';
      error: string;
    };

/**
 * Updates the authenticated recovery session's password via `supabase.auth.updateUser`.
 * Never logs passwords or credentials and never alters rider profiles or approval status.
 */
export async function updateRiderPasswordWithClient(
  client: RiderPasswordUpdateClientLike | null,
  newPassword: string,
  confirmPassword: string
): Promise<UpdateRiderPasswordResult> {
  const passwordCheck = validateRiderNewPassword(newPassword, confirmPassword);
  if (!passwordCheck.ok) {
    return { ok: false, code: 'invalid_password', error: passwordCheck.error };
  }

  if (!client) {
    return {
      ok: false,
      code: 'service_unavailable',
      error: 'Authentication service is not configured in this environment.',
    };
  }

  try {
    const { error } = await client.auth.updateUser({
      password: newPassword,
    });

    if (error) {
      const normalizedMsg = (error.message ?? '').toLowerCase();
      if (
        error.status === 401 ||
        error.status === 403 ||
        normalizedMsg.includes('session') ||
        normalizedMsg.includes('expired') ||
        normalizedMsg.includes('jwt')
      ) {
        return {
          ok: false,
          code: 'session_expired',
          error:
            'Your password reset session has expired or is no longer valid. Request a fresh reset link to continue.',
        };
      }

      if (normalizedMsg.includes('same') || normalizedMsg.includes('different')) {
        return {
          ok: false,
          code: 'update_failed',
          error: 'Choose a new password that is different from your current password.',
        };
      }

      const isTransientServiceError =
        error.name === 'AuthRetryableFetchError' ||
        error.status === 0 ||
        (typeof error.status === 'number' && error.status >= 500);

      if (isTransientServiceError) {
        return {
          ok: false,
          code: 'service_unavailable',
          error:
            'Unable to reach the authentication service right now. Please try again shortly.',
        };
      }

      return {
        ok: false,
        code: 'update_failed',
        error:
          'Unable to update your password right now. Confirm your password meets the requirements or request a new reset link.',
      };
    }

    return {
      ok: true,
      message:
        'Your rider account password has been updated. Sign in with your new password to continue.',
    };
  } catch {
    return {
      ok: false,
      code: 'service_unavailable',
      error: 'Network error while updating your password. Please try again.',
    };
  }
}

export type RiderRecoverySessionState =
  | { status: 'ready'; isGoogleOnlyHint: boolean }
  | {
      status: 'invalid';
      reason:
        | 'service_unavailable'
        | 'callback_error'
        | 'missing_session'
        | 'non_rider_account';
      message: string;
    };

export function getRecoveryCallbackErrorMessage(code: string | null): string | null {
  switch (code) {
    case 'verification_cancelled':
      return 'Password reset verification was cancelled before completion. Request a fresh reset link to try again.';
    case 'missing_code':
      return 'This password reset link is incomplete or missing a verification code. Request a new reset link below.';
    case 'service_unavailable':
      return 'Authentication service is temporarily unavailable in this environment.';
    case 'exchange_failed':
      return 'This password reset link is invalid, expired, or has already been used. Request a fresh reset link to continue.';
    default:
      return null;
  }
}

/**
 * Pure evaluator confirming whether the current request has a valid rider
 * password recovery session before rendering the password update form.
 */
export function evaluateRiderRecoverySession(input: {
  dbConfigured: boolean;
  authCallbackError: string | null;
  hasRecoveryCookie: boolean;
  hasAuthenticatedUser: boolean;
  isAnonymous: boolean;
  profileRole: 'customer' | 'rider' | 'admin' | null;
  isGoogleOnlyAccount?: boolean;
}): RiderRecoverySessionState {
  if (!input.dbConfigured) {
    return {
      status: 'invalid',
      reason: 'service_unavailable',
      message: 'Authentication service is not configured in this environment.',
    };
  }

  const callbackMessage = getRecoveryCallbackErrorMessage(input.authCallbackError);
  if (callbackMessage) {
    return {
      status: 'invalid',
      reason: 'callback_error',
      message: callbackMessage,
    };
  }

  if (!input.hasRecoveryCookie || !input.hasAuthenticatedUser || input.isAnonymous) {
    return {
      status: 'invalid',
      reason: 'missing_session',
      message:
        'Your password reset link is missing, expired, or has already been used. Request a new password reset email to continue.',
    };
  }

  if (input.profileRole !== null && input.profileRole !== 'rider') {
    return {
      status: 'invalid',
      reason: 'non_rider_account',
      message:
        'This password reset flow is only available for GBEMIDEBE rider accounts.',
    };
  }

  return {
    status: 'ready',
    isGoogleOnlyHint: Boolean(input.isGoogleOnlyAccount),
  };
}
