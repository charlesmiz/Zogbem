import { CUSTOMER_AUTH_COOKIE_NAME } from '@/config/env';

export type AuthCookieScope = 'default' | 'customer';

const INVALID_REFRESH_TOKEN_CODES = new Set([
  'refresh_token_not_found',
  'refresh_token_already_used',
  'invalid_refresh_token',
  'session_expired',
]);

const INVALID_REFRESH_TOKEN_MESSAGE_RE =
  /invalid refresh token|refresh token not found|refresh token already used|already used refresh token/i;

const DEFAULT_SUPABASE_AUTH_TOKEN_COOKIE_RE =
  /^sb-[a-z0-9-]+-auth-token(?:\.\d+)?$/i;

/**
 * Returns true when an error returned/thrown by Supabase Auth indicates that
 * the stored refresh token is missing, revoked, expired, or already rotated.
 * These cookies must be cleared so subsequent requests do not loop on
 * `AuthApiError: Invalid Refresh Token: Refresh Token Not Found`.
 */
export function isInvalidRefreshTokenError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const candidate = error as {
    code?: unknown;
    message?: unknown;
    error_description?: unknown;
    name?: unknown;
    __isAuthError?: unknown;
  };

  if (typeof candidate.code === 'string') {
    const normalizedCode = candidate.code.trim().toLowerCase();
    if (INVALID_REFRESH_TOKEN_CODES.has(normalizedCode)) {
      return true;
    }
  }

  const messageText = [
    typeof candidate.message === 'string' ? candidate.message : '',
    typeof candidate.error_description === 'string'
      ? candidate.error_description
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  return INVALID_REFRESH_TOKEN_MESSAGE_RE.test(messageText);
}

/**
 * Matches ONLY the isolated customer session auth-token cookie and its numeric
 * chunks (e.g. `sb-zogbem-customer-auth-token`, `.0`, `.1`), never PKCE
 * `-code-verifier` cookies or unrelated cookies.
 */
export function isCustomerAuthTokenCookieName(name: string): boolean {
  if (name === CUSTOMER_AUTH_COOKIE_NAME) {
    return true;
  }
  if (!name.startsWith(`${CUSTOMER_AUTH_COOKIE_NAME}.`)) {
    return false;
  }
  const suffix = name.slice(CUSTOMER_AUTH_COOKIE_NAME.length + 1);
  return /^\d+$/.test(suffix);
}

/**
 * Matches ONLY the default Supabase SSR session auth-token cookie and its
 * numeric chunks (e.g. `sb-<ref>-auth-token`, `.0`, `.1`), excluding the
 * isolated customer cookie namespace and PKCE `-code-verifier` cookies.
 */
export function isDefaultSupabaseAuthTokenCookieName(name: string): boolean {
  if (isCustomerAuthTokenCookieName(name)) {
    return false;
  }
  if (name.includes('-code-verifier')) {
    return false;
  }
  return DEFAULT_SUPABASE_AUTH_TOKEN_COOKIE_RE.test(name);
}

export function isAuthTokenCookieForScope(
  name: string,
  scope: AuthCookieScope
): boolean {
  return scope === 'customer'
    ? isCustomerAuthTokenCookieName(name)
    : isDefaultSupabaseAuthTokenCookieName(name);
}

export function getMatchingScopeAuthCookieNames(
  cookies: ReadonlyArray<{ name: string; value?: string }>,
  scope: AuthCookieScope,
  options?: { nonEmptyOnly?: boolean }
): string[] {
  const nonEmptyOnly = options?.nonEmptyOnly ?? false;
  return cookies
    .filter((cookie) => {
      if (!isAuthTokenCookieForScope(cookie.name, scope)) {
        return false;
      }
      if (nonEmptyOnly && (!cookie.value || cookie.value.trim().length === 0)) {
        return false;
      }
      return true;
    })
    .map((cookie) => cookie.name);
}

export function isCookieDeletion(
  value: string,
  options?: { maxAge?: number; expires?: Date | number }
): boolean {
  if (value === '') {
    return true;
  }
  if (typeof options?.maxAge === 'number' && options.maxAge <= 0) {
    return true;
  }
  if (options?.expires instanceof Date && options.expires.getTime() <= 0) {
    return true;
  }
  return false;
}

export function buildClearedCookieOptions(
  isHttps: boolean,
  existingOptions?: Record<string, unknown>
): Record<string, unknown> {
  const basePath =
    typeof existingOptions?.path === 'string' && existingOptions.path.length > 0
      ? existingOptions.path
      : '/';

  return {
    ...existingOptions,
    path: basePath,
    maxAge: 0,
    expires: new Date(0),
    ...(isHttps
      ? {
          sameSite: 'none' as const,
          secure: true,
        }
      : {}),
  };
}
