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

function decodeBase64UrlToUtf8(input: string): string | null {
  try {
    const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
    const padLength = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLength);
    if (typeof atob === 'function') {
      return atob(padded);
    }
    return null;
  } catch {
    return null;
  }
}

function reconstructScopeCookieValue(
  cookies: ReadonlyArray<{ name: string; value?: string }>,
  scope: AuthCookieScope
): string | null {
  const matching = cookies.filter(
    (c) =>
      isAuthTokenCookieForScope(c.name, scope) &&
      typeof c.value === 'string' &&
      c.value.trim().length > 0
  );
  if (matching.length === 0) {
    return null;
  }

  const unchunked = matching.find((c) => !/\.\d+$/.test(c.name));
  if (unchunked && typeof unchunked.value === 'string') {
    return unchunked.value;
  }

  // Group chunked cookies by base name (e.g. `sb-ref-auth-token.0`, `.1`)
  const groups = new Map<string, Array<{ index: number; value: string }>>();
  for (const c of matching) {
    const match = c.name.match(/^(.*)\.(\d+)$/);
    if (!match || typeof c.value !== 'string') continue;
    const base = match[1];
    const index = Number.parseInt(match[2], 10);
    const list = groups.get(base) ?? [];
    list.push({ index, value: c.value });
    groups.set(base, list);
  }

  for (const chunks of groups.values()) {
    chunks.sort((a, b) => a.index - b.index);
    // Require contiguous chunk indices starting at 0
    if (chunks.every((chunk, idx) => chunk.index === idx)) {
      return chunks.map((chunk) => chunk.value).join('');
    }
  }

  return null;
}

/**
 * Checks locally (without any network call) whether the auth cookie for `scope`
 * contains a structurally valid Supabase session JSON whose access token still
 * has more than `minRemainingSeconds` before expiry.
 *
 * SECURITY NOTE: This is NEVER used for authorization — every Server Component
 * and API route still authoritatively verifies the session with
 * `supabase.auth.getUser()`. It is used strictly in Next.js middleware to avoid
 * paying a duplicate `getUser()` network round-trip on requests whose access
 * token does not yet need refreshing.
 */
export function hasFreshScopeAccessToken(
  cookies: ReadonlyArray<{ name: string; value?: string }>,
  scope: AuthCookieScope,
  minRemainingSeconds = 120,
  nowMs = Date.now()
): boolean {
  const raw = reconstructScopeCookieValue(cookies, scope);
  if (!raw) {
    return false;
  }

  let jsonText: string | null = null;
  if (raw.startsWith('base64-')) {
    jsonText = decodeBase64UrlToUtf8(raw.slice('base64-'.length));
  } else if (raw.startsWith('{') || raw.startsWith('%7B')) {
    try {
      jsonText = raw.startsWith('%7B') ? decodeURIComponent(raw) : raw;
    } catch {
      jsonText = null;
    }
  } else {
    jsonText = decodeBase64UrlToUtf8(raw);
  }

  if (!jsonText) {
    return false;
  }

  let parsed: { access_token?: unknown; expires_at?: unknown } | null = null;
  try {
    parsed = JSON.parse(jsonText) as {
      access_token?: unknown;
      expires_at?: unknown;
    };
  } catch {
    return false;
  }

  if (!parsed || typeof parsed.access_token !== 'string') {
    return false;
  }

  const jwtParts = parsed.access_token.split('.');
  if (jwtParts.length !== 3) {
    return false;
  }

  let expSeconds: number | null =
    typeof parsed.expires_at === 'number' && Number.isFinite(parsed.expires_at)
      ? parsed.expires_at
      : null;

  if (expSeconds === null) {
    const payloadStr = decodeBase64UrlToUtf8(jwtParts[1]);
    if (!payloadStr) {
      return false;
    }
    try {
      const payload = JSON.parse(payloadStr) as { exp?: unknown };
      if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
        expSeconds = payload.exp;
      }
    } catch {
      return false;
    }
  }

  if (expSeconds === null) {
    return false;
  }

  const nowSeconds = Math.floor(nowMs / 1000);
  return expSeconds - nowSeconds > minRemainingSeconds;
}

