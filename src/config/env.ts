const PLACEHOLDER_MARKERS = [
  'your-project-ref',
  'your-supabase-anon-public-key',
  'your-supabase-service-role-secret-key',
  'replace-with-a-64-char',
  'MY_',
];

export const CUSTOMER_AUTH_COOKIE_NAME = 'sb-zogbem-customer-auth-token';

const LOCAL_DEV_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const DISALLOWED_BIND_HOSTNAMES = new Set(['0.0.0.0', '[::]', '::']);

export function isConfiguredEnvValue(value: string | undefined): value is string {
  if (!value || value.trim().length === 0) {
    return false;
  }
  return !PLACEHOLDER_MARKERS.some((marker) => value.includes(marker));
}

export interface CanonicalAppOriginResult {
  ok: true;
  origin: string;
}

export interface CanonicalAppOriginError {
  ok: false;
  reason:
    | 'missing'
    | 'malformed'
    | 'credentials_not_allowed'
    | 'unexpected_path_or_query'
    | 'disallowed_host'
    | 'https_required';
}

export type CanonicalAppOriginValidation =
  | CanonicalAppOriginResult
  | CanonicalAppOriginError;

/**
 * Validates a configured canonical public application origin (NEXT_PUBLIC_APP_URL).
 * - Rejects empty/placeholder values, whitespace/control chars, backslashes, and malformed URLs.
 * - Rejects embedded credentials, non-root paths, query strings, and hash fragments.
 * - Rejects unspecified/internal bind addresses (0.0.0.0, [::]).
 * - Requires HTTPS outside local development; permits http:// only on loopback hosts
 *   (localhost, 127.0.0.1, [::1]) when NODE_ENV !== 'production'.
 */
export function validateCanonicalAppOrigin(
  rawValue: string | undefined,
  options?: { nodeEnv?: string }
): CanonicalAppOriginValidation {
  if (!isConfiguredEnvValue(rawValue)) {
    return { ok: false, reason: 'missing' };
  }

  const trimmed = rawValue.trim();
  if (/[\s\u0000-\u001f\u007f\\]/.test(trimmed)) {
    return { ok: false, reason: 'malformed' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: 'malformed' };
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'credentials_not_allowed' };
  }

  if (
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== '' ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    return { ok: false, reason: 'unexpected_path_or_query' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || DISALLOWED_BIND_HOSTNAMES.has(hostname)) {
    return { ok: false, reason: 'disallowed_host' };
  }

  const isLocalDevHost = LOCAL_DEV_HOSTNAMES.has(hostname);
  const nodeEnv = options?.nodeEnv ?? process.env.NODE_ENV;
  const isProduction = nodeEnv === 'production';

  if (parsed.protocol === 'https:') {
    if (isProduction && isLocalDevHost) {
      return { ok: false, reason: 'disallowed_host' };
    }
    return { ok: true, origin: parsed.origin };
  }

  if (parsed.protocol === 'http:') {
    if (!isProduction && isLocalDevHost) {
      return { ok: true, origin: parsed.origin };
    }
    return { ok: false, reason: 'https_required' };
  }

  return { ok: false, reason: 'malformed' };
}

const CANONICAL_APP_URL_ENV_KEY = 'NEXT_PUBLIC_APP_URL';

/**
 * Reads a server-side runtime environment variable dynamically so Next.js's
 * Webpack DefinePlugin cannot freeze `NEXT_PUBLIC_*` lookups to a stale or
 * undefined build-time literal inside `force-dynamic` pages and route handlers.
 */
function readServerRuntimeEnv(name: string): string | undefined {
  if (typeof window !== 'undefined') {
    return undefined;
  }
  const runtimeProcess = (
    globalThis as {
      process?: { env?: Record<string, string | undefined> };
    }
  ).process;
  return runtimeProcess?.env?.[name];
}

/**
 * Resolves the configured `NEXT_PUBLIC_APP_URL` value:
 * - On the server (`typeof window === 'undefined'`), reads the live runtime
 *   `process.env['NEXT_PUBLIC_APP_URL']` so runtime-injected or updated preview
 *   and production origins are never frozen to a build-time literal.
 * - In the browser (`typeof window !== 'undefined'`), falls back to Next.js's
 *   standard `process.env.NEXT_PUBLIC_APP_URL` replacement when no
 *   server-validated `configuredAppOrigin` prop was passed.
 */
function readConfiguredAppUrlEnv(): string | undefined {
  if (typeof window === 'undefined') {
    return readServerRuntimeEnv(CANONICAL_APP_URL_ENV_KEY);
  }
  return process.env.NEXT_PUBLIC_APP_URL;
}

/**
 * Resolves and validates the canonical public origin from NEXT_PUBLIC_APP_URL.
 */
export function getCanonicalAppOrigin(options?: {
  rawAppUrl?: string | undefined;
  nodeEnv?: string;
}): CanonicalAppOriginValidation {
  const raw =
    options && 'rawAppUrl' in options
      ? options.rawAppUrl
      : readConfiguredAppUrlEnv();
  return validateCanonicalAppOrigin(raw, { nodeEnv: options?.nodeEnv });
}

export interface PublicSupabaseEnv {
  url: string;
  anonKey: string;
  appUrl: string;
  isConfigured: boolean;
}

/**
 * Public/Edge-safe environment loader. Contains ONLY NEXT_PUBLIC_* values.
 */
export function getPublicSupabaseEnv(): PublicSupabaseEnv {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
  const appUrl = readConfiguredAppUrlEnv() ?? 'http://localhost:3000';

  const isConfigured =
    isConfiguredEnvValue(url) && isConfiguredEnvValue(anonKey);

  return {
    url,
    anonKey,
    appUrl,
    isConfigured,
  };
}

const PUBLIC_VAPID_ENV_KEY = 'NEXT_PUBLIC_VAPID_PUBLIC_KEY';

/**
 * Returns the public Web Push VAPID application server key (safe for browser use).
 * Returns an empty string when not configured.
 */
export function getPublicVapidKey(): string {
  const raw =
    typeof window === 'undefined'
      ? readServerRuntimeEnv(PUBLIC_VAPID_ENV_KEY)
      : process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!isConfiguredEnvValue(raw)) {
    return '';
  }
  return raw.trim();
}
