import { createServerClient } from '@supabase/ssr';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { cookies, headers } from 'next/headers';
import {
  CUSTOMER_AUTH_COOKIE_NAME,
  getCanonicalAppOrigin,
  getPublicSupabaseEnv,
} from '@/config/env';
import {
  type AuthCookieScope,
  buildClearedCookieOptions,
  getMatchingScopeAuthCookieNames,
  isCookieDeletion,
} from '@/lib/auth/stale-session';

export { CUSTOMER_AUTH_COOKIE_NAME };

async function resolveRequestIsHttps(): Promise<boolean> {
  const headerStore = await headers();
  const forwardedProto = headerStore.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const originHeader = headerStore.get('origin') ?? '';
  const canonicalOrigin = getCanonicalAppOrigin();
  return (
    forwardedProto === 'https' ||
    originHeader.startsWith('https://') ||
    (canonicalOrigin.ok && canonicalOrigin.origin.startsWith('https://'))
  );
}

async function buildSupabaseServerClient(
  cookieName?: string
): Promise<SupabaseClient | null> {
  const env = getPublicSupabaseEnv();
  if (!env.isConfigured) {
    return null;
  }

  const [cookieStore, isHttps] = await Promise.all([
    cookies(),
    resolveRequestIsHttps(),
  ]);

  return createServerClient(env.url, env.anonKey, {
    cookieOptions: cookieName ? { name: cookieName } : undefined,
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            if (isCookieDeletion(value, options)) {
              cookieStore.set(
                name,
                '',
                buildClearedCookieOptions(
                  isHttps,
                  options as Record<string, unknown> | undefined
                )
              );
              return;
            }
            cookieStore.set(
              name,
              value,
              isHttps
                ? {
                    ...options,
                    sameSite: 'none',
                    secure: true,
                  }
                : options
            );
          });
        } catch {
          // Called from a Server Component where setting cookies is disallowed;
          // Next.js middleware refreshes and purges stale session cookies instead.
        }
      },
    },
  });
}

/**
 * Stateless public Supabase client using ONLY the public anon key with zero
 * cookie persistence or token refresh. Ideal for public RLS-protected reads
 * (active service zones, verified landmarks, indicative fare guidance) so stale
 * user cookies never trigger unnecessary auth refresh attempts.
 */
export function createSupabasePublicServerClient(): SupabaseClient | null {
  const env = getPublicSupabaseEnv();
  if (!env.isConfigured) {
    return null;
  }

  return createClient(env.url, env.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * Clears stale or revoked auth-token cookies for the given scope inside a Route
 * Handler or Server Action. Safely no-ops when called from a Server Component
 * (where middleware handles cookie deletion on the response).
 */
export async function clearStaleServerAuthCookies(
  scope: AuthCookieScope
): Promise<void> {
  try {
    const [cookieStore, isHttps] = await Promise.all([
      cookies(),
      resolveRequestIsHttps(),
    ]);
    const matchingNames = getMatchingScopeAuthCookieNames(
      cookieStore.getAll(),
      scope
    );
    if (matchingNames.length === 0) {
      return;
    }
    const clearedOptions = buildClearedCookieOptions(isHttps);
    matchingNames.forEach((name) => {
      cookieStore.set(name, '', clearedOptions);
    });
  } catch {
    // Disallowed inside Server Components; middleware clears stale cookies instead.
  }
}

/**
 * Server-side Supabase client bound to the incoming request's default auth cookies
 * (used by Admin and Rider sessions). Uses the public anon key so all queries run
 * under the authenticated user's RLS context.
 */
export async function createSupabaseServerClient(): Promise<SupabaseClient | null> {
  return buildSupabaseServerClient();
}

/**
 * Server-side Supabase client bound exclusively to the isolated customer session
 * cookie (`sb-zogbem-customer-auth-token`), keeping customer guest sessions
 * independent from Admin and Rider sessions open in the same browser.
 */
export async function createSupabaseCustomerServerClient(): Promise<SupabaseClient | null> {
  return buildSupabaseServerClient(CUSTOMER_AUTH_COOKIE_NAME);
}
