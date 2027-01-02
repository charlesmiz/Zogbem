import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import {
  CUSTOMER_AUTH_COOKIE_NAME,
  getCanonicalAppOrigin,
  getPublicSupabaseEnv,
} from '@/config/env';
import {
  type AuthCookieScope,
  buildClearedCookieOptions,
  getMatchingScopeAuthCookieNames,
  hasFreshScopeAccessToken,
  isCookieDeletion,
  isInvalidRefreshTokenError,
} from '@/lib/auth/stale-session';

interface PendingCookieMutation {
  name: string;
  value: string;
  options?: Record<string, unknown>;
}

function applySecurityHeaders(response: NextResponse): void {
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  applySecurityHeaders(response);

  const env = getPublicSupabaseEnv();
  if (!env.isConfigured) {
    return response;
  }

  const pathname = request.nextUrl.pathname;
  if (
    pathname === '/' ||
    pathname === '/about' ||
    pathname === '/privacy' ||
    pathname === '/terms' ||
    pathname === '/welcome' ||
    pathname === '/offline' ||
    pathname === '/sw.js' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/api/auth/login' ||
    pathname === '/api/auth/logout' ||
    pathname === '/api/customer/session' ||
    pathname === '/api/customer/catalog' ||
    pathname === '/api/customer/fare-guidance' ||
    pathname === '/api/customer/places/search' ||
    pathname === '/api/pilot-areas'
  ) {
    return response;
  }

  const allCookies = request.cookies.getAll();
  const hasCustomerCookie =
    getMatchingScopeAuthCookieNames(allCookies, 'customer', {
      nonEmptyOnly: true,
    }).length > 0;
  const hasDefaultSupabaseCookie =
    getMatchingScopeAuthCookieNames(allCookies, 'default', {
      nonEmptyOnly: true,
    }).length > 0;

  if (!hasCustomerCookie && !hasDefaultSupabaseCookie) {
    return response;
  }

  const forwardedProto = request.headers
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim();
  const canonicalOrigin = getCanonicalAppOrigin();
  const isHttps =
    forwardedProto === 'https' ||
    request.nextUrl.protocol === 'https:' ||
    (canonicalOrigin.ok && canonicalOrigin.origin.startsWith('https://'));

  const pendingResponseCookies = new Map<string, PendingCookieMutation>();

  const rebuildResponseWithPendingCookies = () => {
    response = NextResponse.next({
      request,
    });
    applySecurityHeaders(response);

    const mutations = Array.from(pendingResponseCookies.values());
    const totalCookieBytes = mutations.reduce(
      (sum, c) => sum + c.name.length + c.value.length + 64,
      0
    );

    // Always emit cookie deletions even if other cookies are large, and apply
    // normal session cookie writes within the safe header size budget.
    mutations.forEach(({ name, value, options }) => {
      if (isCookieDeletion(value, options) || totalCookieBytes <= 3072) {
        response.cookies.set(
          name,
          value,
          options as Parameters<typeof response.cookies.set>[2]
        );
      }
    });
  };

  const purgeScopeCookies = (scope: AuthCookieScope) => {
    const matchingNames = getMatchingScopeAuthCookieNames(
      request.cookies.getAll(),
      scope
    );
    if (matchingNames.length === 0) {
      return;
    }
    const clearedOptions = buildClearedCookieOptions(isHttps);
    matchingNames.forEach((name) => {
      request.cookies.delete(name);
      pendingResponseCookies.set(name, {
        name,
        value: '',
        options: clearedOptions,
      });
    });
    rebuildResponseWithPendingCookies();
  };

  const refreshCookieScope = async (scope: AuthCookieScope) => {
    // Skip redundant Supabase Auth network round-trip when the access token
    // still has plenty of lifetime left; route/page server guards still call
    // `supabase.auth.getUser()` authoritatively on every protected request.
    if (hasFreshScopeAccessToken(allCookies, scope)) {
      return;
    }

    const cookieName =
      scope === 'customer' ? CUSTOMER_AUTH_COOKIE_NAME : undefined;

    const supabase = createServerClient(env.url, env.anonKey, {
      cookieOptions: cookieName ? { name: cookieName } : undefined,
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => {
            if (isCookieDeletion(value, options)) {
              request.cookies.delete(name);
              pendingResponseCookies.set(name, {
                name,
                value: '',
                options: buildClearedCookieOptions(
                  isHttps,
                  options as Record<string, unknown> | undefined
                ),
              });
            } else {
              request.cookies.set(name, value);
              pendingResponseCookies.set(name, {
                name,
                value,
                options: isHttps
                  ? {
                      ...options,
                      sameSite: 'none',
                      secure: true,
                    }
                  : (options as Record<string, unknown> | undefined),
              });
            }
          });
          rebuildResponseWithPendingCookies();
        },
      },
    });

    try {
      const { error } = await supabase.auth.getUser();
      if (isInvalidRefreshTokenError(error)) {
        purgeScopeCookies(scope);
      }
    } catch (error) {
      if (isInvalidRefreshTokenError(error)) {
        purgeScopeCookies(scope);
      }
      // Allow request to proceed; route-level auth guards enforce session validity authoritatively.
    }
  };

  if (pathname.startsWith('/api/customer/') || pathname === '/ride') {
    if (hasCustomerCookie) {
      await refreshCookieScope('customer');
    }
  } else if (
    pathname.startsWith('/api/rides/') ||
    pathname.startsWith('/api/push/')
  ) {
    const portalHeader = request.headers
      .get('x-zogbem-portal')
      ?.trim()
      .toLowerCase();
    if (portalHeader === 'customer') {
      if (hasCustomerCookie) {
        await refreshCookieScope('customer');
      }
    } else if (portalHeader === 'rider' || portalHeader === 'admin') {
      if (hasDefaultSupabaseCookie) {
        await refreshCookieScope('default');
      }
    } else {
      if (hasCustomerCookie) {
        await refreshCookieScope('customer');
      }
      if (hasDefaultSupabaseCookie) {
        await refreshCookieScope('default');
      }
    }
  } else if (hasDefaultSupabaseCookie) {
    await refreshCookieScope('default');
  }

  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|sw\\.js|manifest\\.webmanifest|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
