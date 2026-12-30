'use client';

import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CUSTOMER_AUTH_COOKIE_NAME, getPublicSupabaseEnv } from '@/config/env';
import {
  type AuthCookieScope,
  isAuthTokenCookieForScope,
} from '@/lib/auth/stale-session';

export { CUSTOMER_AUTH_COOKIE_NAME };

let browserClient: SupabaseClient | null = null;
let customerBrowserClient: SupabaseClient | null = null;

/**
 * Removes stale auth-token cookies for a specific portal scope from
 * `document.cookie` so the browser client stops retrying a revoked/missing
 * refresh token. Never touches PKCE `-code-verifier` cookies or other scopes.
 */
export function clearBrowserAuthCookies(scope: AuthCookieScope): void {
  if (typeof document === 'undefined' || !document.cookie) {
    return;
  }

  const isHttps =
    typeof window !== 'undefined' && window.location.protocol === 'https:';
  const suffix = isHttps
    ? '; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=None; Secure'
    : '; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax';

  const parts = document.cookie.split(';');
  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    const rawName = (eqIndex >= 0 ? part.slice(0, eqIndex) : part).trim();
    if (!rawName || !isAuthTokenCookieForScope(rawName, scope)) {
      continue;
    }
    document.cookie = `${rawName}=${suffix}`;
  }
}

/**
 * Browser-safe Supabase client using ONLY NEXT_PUBLIC_SUPABASE_URL and
 * NEXT_PUBLIC_SUPABASE_ANON_KEY. Protected by PostgreSQL Row Level Security.
 *
 * Uses `isSingleton: false` so @supabase/ssr's internal single cached client
 * never collides with the isolated customer browser client.
 */
export function getSupabaseBrowserClient(): SupabaseClient | null {
  const env = getPublicSupabaseEnv();
  if (!env.isConfigured) {
    return null;
  }

  if (!browserClient) {
    const isHttps =
      typeof window !== 'undefined' && window.location.protocol === 'https:';
    browserClient = createBrowserClient(env.url, env.anonKey, {
      isSingleton: false,
      cookieOptions: isHttps
        ? {
            sameSite: 'none',
            secure: true,
          }
        : undefined,
    });
  }
  return browserClient;
}

/**
 * Browser-safe Supabase client bound to the isolated customer session cookie
 * (`sb-zogbem-customer-auth-token`) so customer Realtime subscriptions never
 * collide with Admin or Rider sessions in the same browser.
 */
export function getSupabaseCustomerBrowserClient(): SupabaseClient | null {
  const env = getPublicSupabaseEnv();
  if (!env.isConfigured) {
    return null;
  }

  if (!customerBrowserClient) {
    const isHttps =
      typeof window !== 'undefined' && window.location.protocol === 'https:';
    customerBrowserClient = createBrowserClient(env.url, env.anonKey, {
      isSingleton: false,
      cookieOptions: isHttps
        ? {
            name: CUSTOMER_AUTH_COOKIE_NAME,
            sameSite: 'none',
            secure: true,
          }
        : {
            name: CUSTOMER_AUTH_COOKIE_NAME,
          },
    });
  }
  return customerBrowserClient;
}
