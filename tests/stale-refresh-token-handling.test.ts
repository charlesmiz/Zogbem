import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CUSTOMER_AUTH_COOKIE_NAME } from '@/config/env';
import {
  buildClearedCookieOptions,
  getMatchingScopeAuthCookieNames,
  hasFreshScopeAccessToken,
  isCookieDeletion,
  isCustomerAuthTokenCookieName,
  isDefaultSupabaseAuthTokenCookieName,
  isInvalidRefreshTokenError,
} from '@/lib/auth/stale-session';
import {
  ensureAnonymousCustomerSessionWithClient,
  getVerifiedCustomerSessionWithClient,
  type CustomerAuthSupabaseLike,
} from '@/lib/auth/customer-session';

test('isInvalidRefreshTokenError detects Supabase invalid/missing refresh token errors without false positives', () => {
  assert.equal(
    isInvalidRefreshTokenError({
      name: 'AuthApiError',
      message: 'Invalid Refresh Token: Refresh Token Not Found',
      code: 'refresh_token_not_found',
      status: 400,
      __isAuthError: true,
    }),
    true
  );

  assert.equal(
    isInvalidRefreshTokenError({
      code: 'refresh_token_already_used',
      message: 'Invalid Refresh Token: Already Used',
    }),
    true
  );

  assert.equal(
    isInvalidRefreshTokenError({
      code: 'session_expired',
      message: 'Session expired',
    }),
    true
  );

  assert.equal(
    isInvalidRefreshTokenError({
      message: 'Invalid Refresh Token: Refresh Token Not Found',
    }),
    true
  );

  // Non-refresh errors must not be treated as invalid refresh tokens
  assert.equal(
    isInvalidRefreshTokenError({
      code: 'invalid_credentials',
      message: 'Invalid login credentials',
    }),
    false
  );
  assert.equal(
    isInvalidRefreshTokenError({
      name: 'AuthRetryableFetchError',
      message: 'fetch failed',
      status: 0,
    }),
    false
  );
  assert.equal(isInvalidRefreshTokenError(null), false);
  assert.equal(isInvalidRefreshTokenError(undefined), false);
});

test('Scoped auth-token cookie matchers isolate customer vs default scopes and preserve PKCE code-verifier cookies', () => {
  const cookies = [
    { name: CUSTOMER_AUTH_COOKIE_NAME, value: 'base64-abc' },
    { name: `${CUSTOMER_AUTH_COOKIE_NAME}.0`, value: 'chunk0' },
    { name: `${CUSTOMER_AUTH_COOKIE_NAME}.1`, value: 'chunk1' },
    { name: `${CUSTOMER_AUTH_COOKIE_NAME}-code-verifier`, value: 'pkce1' },
    { name: 'sb-abcdef123456-auth-token', value: 'base64-def' },
    { name: 'sb-abcdef123456-auth-token.0', value: 'chunk0' },
    { name: 'sb-abcdef123456-auth-token-code-verifier', value: 'pkce2' },
    {
      name: 'sb-abcdef123456-auth-token-flow-abc12345678-code-verifier',
      value: 'pkce3',
    },
    { name: 'sb-empty-auth-token', value: '' },
    { name: 'zogbem_rider_recovery_flow', value: '1' },
  ];

  assert.equal(isCustomerAuthTokenCookieName(CUSTOMER_AUTH_COOKIE_NAME), true);
  assert.equal(
    isCustomerAuthTokenCookieName(`${CUSTOMER_AUTH_COOKIE_NAME}.0`),
    true
  );
  assert.equal(
    isCustomerAuthTokenCookieName(`${CUSTOMER_AUTH_COOKIE_NAME}-code-verifier`),
    false
  );

  assert.equal(
    isDefaultSupabaseAuthTokenCookieName('sb-abcdef123456-auth-token'),
    true
  );
  assert.equal(
    isDefaultSupabaseAuthTokenCookieName('sb-abcdef123456-auth-token.0'),
    true
  );
  assert.equal(
    isDefaultSupabaseAuthTokenCookieName(CUSTOMER_AUTH_COOKIE_NAME),
    false
  );
  assert.equal(
    isDefaultSupabaseAuthTokenCookieName(
      'sb-abcdef123456-auth-token-code-verifier'
    ),
    false
  );

  assert.deepEqual(getMatchingScopeAuthCookieNames(cookies, 'customer'), [
    CUSTOMER_AUTH_COOKIE_NAME,
    `${CUSTOMER_AUTH_COOKIE_NAME}.0`,
    `${CUSTOMER_AUTH_COOKIE_NAME}.1`,
  ]);

  assert.deepEqual(
    getMatchingScopeAuthCookieNames(cookies, 'default', { nonEmptyOnly: true }),
    ['sb-abcdef123456-auth-token', 'sb-abcdef123456-auth-token.0']
  );

  assert.deepEqual(getMatchingScopeAuthCookieNames(cookies, 'default'), [
    'sb-abcdef123456-auth-token',
    'sb-abcdef123456-auth-token.0',
    'sb-empty-auth-token',
  ]);
});

test('Cookie deletion helpers produce HTTPS-safe SameSite=None; Secure clear options', () => {
  assert.equal(isCookieDeletion('', undefined), true);
  assert.equal(isCookieDeletion('abc', { maxAge: 0 }), true);
  assert.equal(isCookieDeletion('abc', { maxAge: 3600 }), false);

  const httpsCleared = buildClearedCookieOptions(true);
  assert.equal(httpsCleared.path, '/');
  assert.equal(httpsCleared.maxAge, 0);
  assert.equal(httpsCleared.sameSite, 'none');
  assert.equal(httpsCleared.secure, true);

  const httpCleared = buildClearedCookieOptions(false);
  assert.equal(httpCleared.path, '/');
  assert.equal(httpCleared.maxAge, 0);
  assert.equal(httpCleared.sameSite, undefined);
  assert.equal(httpCleared.secure, undefined);
});

test('Customer session recovery clears stale refresh tokens locally and provisions a fresh anonymous session', async () => {
  let localSignOutCalls = 0;
  let anonymousSignInCalls = 0;

  const mockClient: CustomerAuthSupabaseLike = {
    auth: {
      async getUser() {
        return {
          data: { user: null },
          error: {
            code: 'refresh_token_not_found',
            message: 'Invalid Refresh Token: Refresh Token Not Found',
            status: 400,
          },
        };
      },
      async signInAnonymously() {
        anonymousSignInCalls += 1;
        return {
          data: {
            user: {
              id: 'anon-user-fresh',
              is_anonymous: true,
            },
          },
          error: null,
        };
      },
      async signOut(options) {
        if (options?.scope === 'local') {
          localSignOutCalls += 1;
        }
        return { error: null };
      },
    },
    async rpc() {
      return {
        data: [
          {
            customer_id: 'cust-fresh-1',
            profile_id: 'anon-user-fresh',
            role: 'customer',
            display_name: null,
            contact_phone: null,
            phone_verified: false,
            is_guest: true,
            customer_status: 'active',
          },
        ],
        error: null,
      };
    },
    from() {
      return {
        select() {
          return {
            eq() {
              return {
                async maybeSingle() {
                  return { data: null, error: null };
                },
              };
            },
          };
        },
      };
    },
  };

  const verifiedResult = await getVerifiedCustomerSessionWithClient(mockClient);
  assert.equal(verifiedResult.session, null);
  assert.equal(verifiedResult.staleSessionCleared, true);
  assert.equal(localSignOutCalls, 1);

  const ensuredResult = await ensureAnonymousCustomerSessionWithClient(mockClient);
  assert.equal(localSignOutCalls, 2);
  assert.equal(anonymousSignInCalls, 1);
  assert.equal(ensuredResult.session?.customerId, 'cust-fresh-1');
  assert.equal(ensuredResult.session?.isAnonymous, true);
  assert.equal(ensuredResult.reused, false);
});

test('Structural invariants: middleware purges stale tokens, browser clients disable shared singleton, and public routes use stateless client', () => {
  const root = process.cwd();
  const middlewareSource = fs.readFileSync(
    path.join(root, 'src/middleware.ts'),
    'utf8'
  );
  const browserClientSource = fs.readFileSync(
    path.join(root, 'src/lib/supabase/client.ts'),
    'utf8'
  );
  const catalogRouteSource = fs.readFileSync(
    path.join(root, 'src/app/api/customer/catalog/route.ts'),
    'utf8'
  );
  const pilotAreasRouteSource = fs.readFileSync(
    path.join(root, 'src/app/api/pilot-areas/route.ts'),
    'utf8'
  );
  const fareGuidanceRouteSource = fs.readFileSync(
    path.join(root, 'src/app/api/customer/fare-guidance/route.ts'),
    'utf8'
  );

  assert.match(middlewareSource, /isInvalidRefreshTokenError/);
  assert.match(middlewareSource, /purgeScopeCookies/);
  assert.match(middlewareSource, /request\.cookies\.delete/);

  const isSingletonFalseMatches = browserClientSource.match(
    /^\s*isSingleton:\s*false,/gm
  );
  assert.equal(
    isSingletonFalseMatches?.length,
    2,
    'Both default and customer browser clients must disable @supabase/ssr shared singleton caching'
  );

  assert.match(catalogRouteSource, /createSupabasePublicServerClient/);
  assert.match(pilotAreasRouteSource, /createSupabasePublicServerClient/);
  assert.match(fareGuidanceRouteSource, /createSupabasePublicServerClient/);
});

test('hasFreshScopeAccessToken detects fresh single and chunked cookies while failing closed on expiring, malformed, or wrong-scope cookies', () => {
  const nowMs = 1_750_000_000_000;
  const nowSec = Math.floor(nowMs / 1000);

  const makeJwt = (expSec: number) => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'u1', exp: expSec })).toString('base64url');
    return `${header}.${payload}.sig`;
  };

  const makeSessionCookie = (expSec: number) =>
    `base64-${Buffer.from(
      JSON.stringify({ access_token: makeJwt(expSec), expires_at: expSec })
    ).toString('base64url')}`;

  // Fresh single cookie (15 min left)
  const freshVal = makeSessionCookie(nowSec + 900);
  assert.equal(
    hasFreshScopeAccessToken([{ name: 'sb-demo-auth-token', value: freshVal }], 'default', 120, nowMs),
    true
  );
  // Wrong scope must fail closed
  assert.equal(
    hasFreshScopeAccessToken([{ name: 'sb-demo-auth-token', value: freshVal }], 'customer', 120, nowMs),
    false
  );

  // Fresh chunked cookie (.0 + .1)
  const mid = Math.floor(freshVal.length / 2);
  assert.equal(
    hasFreshScopeAccessToken(
      [
        { name: `${CUSTOMER_AUTH_COOKIE_NAME}.1`, value: freshVal.slice(mid) },
        { name: `${CUSTOMER_AUTH_COOKIE_NAME}.0`, value: freshVal.slice(0, mid) },
      ],
      'customer',
      120,
      nowMs
    ),
    true
  );

  // Expiring soon (60s left <= 120s buffer) must trigger refresh
  const expiringVal = makeSessionCookie(nowSec + 60);
  assert.equal(
    hasFreshScopeAccessToken([{ name: 'sb-demo-auth-token', value: expiringVal }], 'default', 120, nowMs),
    false
  );

  // Malformed cookie must fail closed
  assert.equal(
    hasFreshScopeAccessToken([{ name: 'sb-demo-auth-token', value: 'not-valid-base64' }], 'default', 120, nowMs),
    false
  );
});

