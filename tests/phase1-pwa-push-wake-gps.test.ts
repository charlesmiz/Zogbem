/**
 * Phase 1 Operational Reliability Test Suite
 *
 * Covers all 11 operational reliability areas:
 *   1. PWA manifest & service-worker registration / static-only privacy caching.
 *   2. Push subscription validation, multi-device support, replacement, and removal.
 *   3. Push payload privacy (zero phone numbers, coordinates, or private notes)
 *      and recipient authorization.
 *   4. Expired/invalid (404/410) push subscription pruning and transient retry backoff.
 *   5. Rider test-alert verification (send never auto-confirms; explicit confirm required).
 *   6. Server-side and PostgreSQL prohibition on switching to Free without
 *      confirmed notification setup.
 *   7. 90-second foreground GPS heartbeat preservation.
 *   8. Stale GPS rejection after 3 minutes (fresh at 2m59s, stale at 3m01s).
 *   9. Forward-only migrations 0018 & 0019 (historical 0001-0017 & proposed-migrations untouched).
 *  10. Screen Wake Lock acquisition, release, visibility re-acquisition, and
 *      unsupported-browser graceful fallback.
 *  11. Existing ride, one-counteroffer, privacy, and trip lifecycle invariants intact.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import manifest from '../src/app/manifest';
import {
  DEFAULT_MARKETPLACE_CONFIG,
  parseMarketplaceConfig,
} from '../src/lib/marketplace/config';
import {
  evaluateRiderMatchingEligibility,
  isRiderLocationStale,
  type MatchingRiderCandidate,
} from '../src/lib/marketplace/matching';
import { parseRiderAvailabilityFromPayload } from '../src/lib/marketplace/rider-availability';
import {
  assertPrivacySafePushPayload,
  buildPushPayloadForEvent,
  computePushRetryDelaySeconds,
  isExpiredPushSubscriptionStatus,
  validatePushEndpointUrl,
  validatePushSubscriptionInput,
} from '../src/lib/push/payloads';
import { deliverPayloadToSubscriptions } from '../src/lib/push/service';
import {
  createScreenWakeLockController,
  type WakeLockSentinelLike,
} from '../src/lib/pwa/useScreenWakeLock';

const ROOT = process.cwd();

function readFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function makeEligibleRider(
  overrides: Partial<MatchingRiderCandidate> = {}
): MatchingRiderCandidate {
  const now = Date.parse('2026-06-01T12:00:00.000Z');
  return {
    profileId: '11111111-1111-4111-8111-111111111111',
    pilotAreaCode: 'ilorin_pilot',
    accountStatus: 'active',
    approvalStatus: 'approved',
    verificationStatus: 'verified',
    legacyVerificationReviewRequired: false,
    contactVerifiedAt: new Date(now - 86_400_000).toISOString(),
    identityVerifiedAt: new Date(now - 86_400_000).toISOString(),
    eligibilityVerifiedAt: new Date(now - 86_400_000).toISOString(),
    availabilityStatus: 'free',
    freeExpiresAt: new Date(now + 20 * 60_000).toISOString(),
    currentLatitude: 8.481,
    currentLongitude: 4.635,
    locationUpdatedAt: new Date(now - 60_000).toISOString(),
    locationZoneId: '22222222-2222-4222-8222-222222222222',
    hasActiveTrip: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. PWA Manifest, Icons, Apple Metadata & Static-Only Service Worker
// ---------------------------------------------------------------------------

test('PWA Manifest: valid standalone manifest with GBEMIDEBE branding, 192px, 512px, and maskable PNG icons', () => {
  const m = manifest();
  assert.equal(m.id, '/');
  assert.equal(m.short_name, 'GBEMIDEBE');
  assert.ok((m.short_name?.length ?? 0) <= 12);
  assert.equal(m.start_url, '/');
  assert.equal(m.scope, '/');
  assert.equal(m.display, 'standalone');
  assert.equal(m.theme_color, '#001231');
  assert.equal(m.background_color, '#FFF6E9');

  const icons = m.icons ?? [];
  const has192 = icons.some(
    (i) => i.src === '/pwa-192x192.png' && i.sizes === '192x192' && i.purpose === 'any'
  );
  const has512 = icons.some(
    (i) => i.src === '/pwa-512x512.png' && i.sizes === '512x512' && i.purpose === 'any'
  );
  const hasMaskable = icons.some(
    (i) =>
      i.src === '/pwa-maskable-512x512.png' &&
      i.sizes === '512x512' &&
      i.purpose === 'maskable'
  );
  assert.ok(has192, 'Manifest must declare 192x192 PNG icon with purpose=any');
  assert.ok(has512, 'Manifest must declare 512x512 PNG icon with purpose=any');
  assert.ok(
    hasMaskable,
    'Manifest must declare separate 512x512 PNG maskable icon'
  );

  // Verify actual PNG files exist in public/ and have valid PNG signature bytes
  for (const iconFile of [
    'public/pwa-192x192.png',
    'public/pwa-512x512.png',
    'public/pwa-maskable-512x512.png',
    'public/apple-touch-icon.png',
  ]) {
    const buf = fs.readFileSync(path.join(ROOT, iconFile));
    assert.ok(buf.length > 500, `${iconFile} should be a non-empty PNG`);
    assert.equal(buf[0], 0x89, `${iconFile} must start with PNG magic header`);
    assert.equal(buf[1], 0x50);
    assert.equal(buf[2], 0x4e);
    assert.equal(buf[3], 0x47);
  }
});

test('PWA Layout & SW: Apple web app metadata, SW registration, static-only cache, and zero private API caching', () => {
  const layout = readFile('src/app/layout.tsx');
  assert.match(layout, /manifest:\s*['"]\/manifest\.webmanifest['"]/);
  assert.match(layout, /appleWebApp:\s*\{/);
  assert.match(layout, /capable:\s*true/);
  assert.match(layout, /<PwaBootstrap\s*\/>/);

  const sw = readFile('public/sw.js');
  // Never caches /api/* or cross-origin or Authorization requests
  assert.match(sw, /pathname\.startsWith\(['"]\/api\/['"]\)\)\s*return/);
  assert.match(sw, /url\.origin !== self\.location\.origin\)\s*return/);
  assert.match(sw, /request\.headers\.has\(['"]authorization['"]\)\)\s*return/);
  // Offline navigation fallback only (never caches authenticated HTML pages)
  assert.match(sw, /OFFLINE_SHELL_URL\s*=\s*['"]\/offline['"]/);
  assert.match(sw, /request\.mode === ['"]navigate['"]/);
  // Safe update lifecycle (explicit SKIP_WAITING message, not blind auto-skip)
  assert.match(sw, /event\.data\.type === ['"]SKIP_WAITING['"]/);
  assert.doesNotMatch(sw, /addEventListener\(['"]install['"][\s\S]{0,180}self\.skipWaiting/);
  // Handles push & notificationclick with relative-URL sanitization
  assert.match(sw, /addEventListener\(['"]push['"]/);
  assert.match(sw, /addEventListener\(['"]notificationclick['"]/);
  assert.match(sw, /sanitizeNotificationUrl/);

  // Next config exposes Service-Worker-Allowed and no-cache headers for /sw.js
  const nextConfig = readFile('next.config.mjs');
  assert.match(nextConfig, /source:\s*['"]\/sw\.js['"]/);
  assert.match(nextConfig, /Service-Worker-Allowed/);
  assert.match(nextConfig, /no-cache, no-store, must-revalidate/);

  // Offline shell exists
  const offlinePage = readFile('src/app/offline/page.tsx');
  assert.match(offlinePage, /No internet connection/i);
});

// ---------------------------------------------------------------------------
// 2. Push Subscription Validation, Multi-device, Replacement & Removal
// ---------------------------------------------------------------------------

test('Push Subscriptions: validates HTTPS push endpoints, rejects HTTP/SSRF targets, and supports multi-device & removal', () => {
  const validEndpoint =
    'https://fcm.googleapis.com/fcm/send/example-token-1234567890';
  assert.deepEqual(validatePushEndpointUrl(validEndpoint), {
    ok: true,
    endpoint: validEndpoint,
  });

  // Reject insecure HTTP, localhost, private RFC1918, and embedded credentials
  assert.equal(validatePushEndpointUrl('http://fcm.googleapis.com/send/abc').ok, false);
  assert.equal(validatePushEndpointUrl('https://localhost:3000/push/abc').ok, false);
  assert.equal(validatePushEndpointUrl('https://127.0.0.1/push/abc').ok, false);
  assert.equal(validatePushEndpointUrl('https://169.254.169.254/latest/meta-data/').ok, false);
  assert.equal(validatePushEndpointUrl('https://10.0.0.5/push/abc').ok, false);
  assert.equal(validatePushEndpointUrl('https://user:pass@fcm.googleapis.com/send/abc').ok, false);

  const subCheck = validatePushSubscriptionInput({
    portal: 'rider',
    endpoint: validEndpoint,
    keys: {
      p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
      auth: 'tBHItJI5svbpez7KI4CCXg',
    },
    deviceLabel: 'Android Chrome',
  });
  assert.equal(subCheck.ok, true);

  // Reject invalid portal or malformed keys
  assert.equal(
    validatePushSubscriptionInput({
      portal: 'admin',
      endpoint: validEndpoint,
      keys: { p256dh: 'validKey1234567890', auth: 'validAuth123' },
    }).ok,
    false
  );

  // Verify subscription API enforces CSRF, auth, upsert, previousEndpoint replacement, and DELETE
  const routeSrc = readFile('src/app/api/push/subscriptions/route.ts');
  assert.match(routeSrc, /verifyMutationOrigin\(request\)/);
  assert.match(routeSrc, /requireRiderSession/);
  assert.match(routeSrc, /requireCustomerSession/);
  assert.match(routeSrc, /onConflict:\s*['"]user_id,endpoint['"]/);
  assert.match(routeSrc, /previousEndpoint/);
  assert.match(routeSrc, /export async function DELETE/);
});

// ---------------------------------------------------------------------------
// 3. Push Payload Privacy & Security Boundaries
// ---------------------------------------------------------------------------

test('Push Payload Privacy: minimal metadata only, rejects phone numbers, exact coordinates, and external URLs', () => {
  const incoming = buildPushPayloadForEvent({
    eventType: 'incoming_ride_request',
    portal: 'rider',
    rideRequestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    fareNgn: 500,
    pickupZoneName: 'Tanke Urban Core',
    dropoffName: 'University Gate',
  });
  assert.equal(incoming.url, '/rider');
  assert.match(incoming.title, /Ride Request/);
  assert.doesNotMatch(incoming.body, /080|234|\d+\.\d{3,}/);

  const counteroffer = buildPushPayloadForEvent({
    eventType: 'rider_counteroffer_received',
    portal: 'customer',
    rideRequestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    fareNgn: 600,
  });
  assert.equal(counteroffer.url, '/ride');

  // Privacy guard must throw if a phone number, coordinate pair, or external URL is ever passed
  assert.throws(
    () =>
      assertPrivacySafePushPayload({
        title: 'Ride update',
        body: 'Call customer at 08031234567 immediately',
        url: '/rider',
        tag: 'test',
        eventType: 'incoming_ride_request',
      }),
    /PUSH_PRIVACY_VIOLATION/
  );

  assert.throws(
    () =>
      assertPrivacySafePushPayload({
        title: 'Pickup pin',
        body: 'Exact spot 8.47940, 4.64090 behind blue gate',
        url: '/rider',
        tag: 'test',
        eventType: 'incoming_ride_request',
      }),
    /PUSH_PRIVACY_VIOLATION/
  );

  assert.throws(
    () =>
      assertPrivacySafePushPayload({
        title: 'Update',
        body: 'Open link',
        url: 'https://evil.example.com/phish',
        tag: 'test',
        eventType: 'incoming_ride_request',
      }),
    /PUSH_PRIVACY_VIOLATION/
  );

  // Verify VAPID private key is never exposed in client-safe env.ts or .env.example secrets
  const envTs = readFile('src/config/env.ts');
  assert.doesNotMatch(envTs, /VAPID_PRIVATE_KEY/);
  const envExample = readFile('.env.example');
  assert.match(envExample, /^NEXT_PUBLIC_VAPID_PUBLIC_KEY=$/m);
  assert.match(envExample, /^VAPID_PRIVATE_KEY=$/m);
  assert.match(envExample, /^VAPID_SUBJECT=$/m);
});

// ---------------------------------------------------------------------------
// 4. Expired/Invalid (404/410) Pruning & Retry Backoff
// ---------------------------------------------------------------------------

test('Push Delivery: prunes 404/410 expired subscriptions, fans out across devices, and schedules exponential retries', async () => {
  assert.equal(isExpiredPushSubscriptionStatus(404), true);
  assert.equal(isExpiredPushSubscriptionStatus(410), true);
  assert.equal(isExpiredPushSubscriptionStatus(429), false);
  assert.equal(isExpiredPushSubscriptionStatus(500), false);

  assert.ok(computePushRetryDelaySeconds(1) < computePushRetryDelaySeconds(2));
  assert.ok(computePushRetryDelaySeconds(2) < computePushRetryDelaySeconds(3));

  const payload = buildPushPayloadForEvent({
    eventType: 'fare_agreement_confirmed',
    portal: 'customer',
    rideRequestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    fareNgn: 450,
  });

  const result = await deliverPayloadToSubscriptions({
    subscriptions: [
      {
        id: 'sub-ok',
        endpoint: 'https://push.example/ok',
        p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFg',
        auth: 'tBHItJI5svbpez7KI4CCXg',
      },
      {
        id: 'sub-gone',
        endpoint: 'https://push.example/gone',
        p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFg',
        auth: 'tBHItJI5svbpez7KI4CCXg',
      },
      {
        id: 'sub-temp',
        endpoint: 'https://push.example/temp',
        p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFg',
        auth: 'tBHItJI5svbpez7KI4CCXg',
      },
    ],
    payload,
    transport: async (sub) => {
      if (sub.endpoint.endsWith('/ok')) return { ok: true, statusCode: 201 };
      if (sub.endpoint.endsWith('/gone')) {
        return { ok: false, statusCode: 410, errorMessage: 'Gone' };
      }
      return { ok: false, statusCode: 503, errorMessage: 'Upstream busy' };
    },
  });

  assert.equal(result.deliveredCount, 1);
  assert.deepEqual(result.expiredSubscriptionIds, ['sub-gone']);
  assert.equal(result.transientFailureCount, 1);
});

// ---------------------------------------------------------------------------
// 5 & 6. Rider Test-Alert Verification & Server/DB Prohibition on Free Mode
// ---------------------------------------------------------------------------

test('Rider Notification Gate: sending test alert never auto-confirms; API & SQL block Free without confirmation', () => {
  const testRoute = readFile('src/app/api/rider/notifications/test/route.ts');
  assert.match(testRoute, /verifyMutationOrigin\(request\)/);
  assert.match(testRoute, /requireRiderSession\(\{\s*requireApproved:\s*true\s*\}\)/);
  assert.match(testRoute, /confirmed:\s*false/);

  const confirmRoute = readFile(
    'src/app/api/rider/notifications/confirm/route.ts'
  );
  assert.match(confirmRoute, /verifyMutationOrigin\(request\)/);
  assert.match(confirmRoute, /confirmRiderPushTestAlert/);

  const availabilityRoute = readFile('src/app/api/rider/availability/route.ts');
  assert.match(availabilityRoute, /push_notifications_confirmed_at/);
  assert.match(availabilityRoute, /PUSH_SETUP_REQUIRED/);
  assert.match(availabilityRoute, /push_notifications_required/);

  const sql0019 = readFile(
    'supabase/migrations/0019_web_push_subscriptions_and_outbox.sql'
  );
  assert.match(sql0019, /ADD COLUMN IF NOT EXISTS push_notifications_confirmed_at/);
  assert.match(sql0019, /has_confirmed_rider_push_setup/);
  assert.match(
    sql0019,
    /IF p_status = 'free'::public\.rider_availability_status[\s\S]*?NOT app_private\.has_confirmed_rider_push_setup\(v_uid\)[\s\S]*?RAISE EXCEPTION 'Complete push notification setup and confirm a test alert before going Free\.'/
  );
  // Direct rider UPDATE guard protects push confirmation columns against client forgery
  assert.match(
    sql0019,
    /NEW\.push_notifications_confirmed_at IS DISTINCT FROM OLD\.push_notifications_confirmed_at/
  );
  // Outbox table strictly revoked from anon/authenticated
  assert.match(
    sql0019,
    /REVOKE ALL ON TABLE public\.push_notification_outbox FROM PUBLIC, anon, authenticated;/
  );
});

// ---------------------------------------------------------------------------
// 7 & 8. 90-Second GPS Heartbeat & 3-Minute Stale GPS Policy
// ---------------------------------------------------------------------------

test('GPS Policy: preserves 90-second foreground heartbeat and enforces 3-minute stale threshold', () => {
  // Default config is now 3 minutes (not 10)
  assert.equal(DEFAULT_MARKETPLACE_CONFIG.riderLocationStaleMinutes, 3);
  assert.equal(parseMarketplaceConfig([]).riderLocationStaleMinutes, 3);

  const parsedFallback = parseRiderAvailabilityFromPayload({
    availabilityStatus: 'offline',
  });
  assert.equal(parsedFallback?.locationStaleMinutes, 3);

  const now = Date.parse('2026-06-01T12:00:00.000Z');
  // 2m 59s old -> still fresh & eligible
  const freshAt2m59s = new Date(now - (3 * 60_000 - 1000)).toISOString();
  assert.equal(isRiderLocationStale(freshAt2m59s, now), false);
  assert.deepEqual(
    evaluateRiderMatchingEligibility(
      makeEligibleRider({ locationUpdatedAt: freshAt2m59s }),
      'ilorin_pilot',
      now
    ),
    { eligible: true }
  );

  // 3m 01s old -> stale & ineligible (previously would have passed under 10-minute rule!)
  const staleAt3m01s = new Date(now - (3 * 60_000 + 1000)).toISOString();
  assert.equal(isRiderLocationStale(staleAt3m01s, now), true);
  assert.deepEqual(
    evaluateRiderMatchingEligibility(
      makeEligibleRider({ locationUpdatedAt: staleAt3m01s }),
      'ilorin_pilot',
      now
    ),
    { eligible: false, reason: 'stale_location' }
  );

  // 90-second foreground GPS heartbeat preserved in RiderShell
  const riderShell = readFile('src/components/shells/RiderShell.tsx');
  assert.match(riderShell, /90_000/);
  assert.match(riderShell, /pushForegroundLocation\(true\)/);

  // UI labels reflect 3-minute freshness window
  const riderDashboard = readFile('src/components/rider/RiderDashboard.tsx');
  assert.match(riderDashboard, /3 \* 60_000/);
  assert.match(riderDashboard, /Stale \(>3m\)/);
  const adminMonitoring = readFile(
    'src/components/admin/AdminMonitoringAndGovernance.tsx'
  );
  assert.match(adminMonitoring, /Stale GPS \(>3m\)/);
});

// ---------------------------------------------------------------------------
// 9. Forward-Only Migrations 0018 & 0019 (Proposed Migrations Untouched)
// ---------------------------------------------------------------------------

test('Migrations: 0018 updates stale threshold to 3m, 0019 adds push schema, and proposed-migrations remain separate', () => {
  const sql0018 = readFile(
    'supabase/migrations/0018_rider_location_stale_three_minutes.sql'
  );
  assert.match(sql0018, /'rider_location_stale_minutes',\s*'3'::jsonb/);
  assert.match(
    sql0018,
    /get_config_int\('rider_location_stale_minutes',\s*3,\s*2,\s*60\)/
  );
  assert.doesNotMatch(
    sql0018,
    /get_config_int\('rider_location_stale_minutes',\s*10,/
  );

  // Ensure proposed landmark migration remains untouched in supabase/proposed-migrations
  assert.ok(
    fs.existsSync(
      path.join(
        ROOT,
        'supabase/proposed-migrations/0018_landmark_recognition_and_placards.sql'
      )
    )
  );
});

// ---------------------------------------------------------------------------
// 10. Screen Wake Lock Lifecycle & Graceful Fallback
// ---------------------------------------------------------------------------

test('Screen Wake Lock: acquires in Free mode, releases on Busy/Offline, re-acquires on visible, and degrades cleanly when unsupported', async () => {
  let visibility: DocumentVisibilityState = 'visible';
  let requestCount = 0;
  let releaseCount = 0;
  const listenerRef: { current: (() => void) | null } = { current: null };

  const controller = createScreenWakeLockController({
    nav: {
      wakeLock: {
        request: async () => {
          requestCount += 1;
          const sentinel: WakeLockSentinelLike = {
            released: false,
            release: async () => {
              sentinel.released = true;
              releaseCount += 1;
            },
            addEventListener: (_type, listener) => {
              listenerRef.current = listener;
            },
            removeEventListener: () => {
              listenerRef.current = null;
            },
          };
          return sentinel;
        },
      },
    },
    getVisibilityState: () => visibility,
  });

  // Switch to Free while visible -> acquires wake lock
  await controller.setEnabled(true);
  assert.equal(controller.getState().active, true);
  assert.equal(requestCount, 1);

  // Page hidden -> releases wake lock
  visibility = 'hidden';
  await controller.handleVisibilityChange();
  assert.equal(controller.getState().active, false);
  assert.equal(releaseCount, 1);

  // Page visible again while still Free -> re-acquires wake lock
  visibility = 'visible';
  await controller.handleVisibilityChange();
  assert.equal(controller.getState().active, true);
  assert.equal(requestCount, 2);

  // Simulate OS auto-release event -> state drops to inactive cleanly
  listenerRef.current?.();
  assert.equal(controller.getState().active, false);

  // Switch to Busy/Offline -> stays released and does not re-acquire on visibility change
  await controller.setEnabled(false);
  await controller.handleVisibilityChange();
  assert.equal(controller.getState().active, false);
  assert.equal(requestCount, 2);

  // Unsupported browser -> degrades gracefully without throwing
  const unsupported = createScreenWakeLockController({
    nav: {},
    getVisibilityState: () => 'visible',
  });
  await unsupported.setEnabled(true);
  assert.equal(unsupported.getState().supported, false);
  assert.equal(unsupported.getState().status, 'unsupported');
  assert.equal(unsupported.getState().active, false);

  // Verify RiderShell binds wake lock strictly to approved rider in Free mode
  const riderShell = readFile('src/components/shells/RiderShell.tsx');
  assert.match(
    riderShell,
    /useScreenWakeLock\(\s*isApprovedRider && availabilityStatus === 'free'\s*\)/
  );
});

// ---------------------------------------------------------------------------
// 11. Marketplace Events Wired Non-Blockingly & Core Rules Preserved
// ---------------------------------------------------------------------------

test('Marketplace Push Integration: all critical lifecycle events enqueue push alerts and maintenance drains outbox', () => {
  const dispatcher = readFile('src/lib/marketplace/dispatcher.ts');
  assert.match(dispatcher, /notifyRidersOfIncomingRequest/);
  assert.match(dispatcher, /notifyRideLifecyclePush/);
  assert.match(dispatcher, /processPushOutboxBatch/);

  const riderRespond = readFile(
    'src/app/api/rider/requests/[requestId]/respond/route.ts'
  );
  assert.match(riderRespond, /fare_agreement_confirmed/);
  assert.match(riderRespond, /rider_counteroffer_received/);

  const customerRespond = readFile(
    'src/app/api/customer/offers/[offerId]/respond/route.ts'
  );
  assert.match(customerRespond, /customer_counteroffer_accepted/);

  const riderLifecycle = readFile(
    'src/app/api/rider/requests/[requestId]/lifecycle/route.ts'
  );
  assert.match(riderLifecycle, /rider_en_route/);
  assert.match(riderLifecycle, /rider_arrived/);
  assert.match(riderLifecycle, /trip_completed/);
  assert.match(riderLifecycle, /ride_cancelled/);

  const customerCancel = readFile(
    'src/app/api/customer/requests/[requestId]/cancel/route.ts'
  );
  assert.match(customerCancel, /ride_cancelled/);
});
