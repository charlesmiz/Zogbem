import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildCombinedJourneyEstimate,
  decodeEncodedPolyline,
  evaluateRiderDispatchLocationSnapshot,
  formatRouteDistanceKm,
  formatRouteDurationMin,
  type RoadRouteSegment,
} from '@/lib/marketplace/routing-types';
import {
  calculateAssignedRideRoutes,
  calculateRoadRoute,
  clearRoadRouteCache,
} from '@/lib/marketplace/routing';
import { hydrateCustomerActiveRide } from '@/lib/marketplace/customer-views';
import type { RideRequestRecord } from '@/types/database';

function straightLineDistanceKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number }
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * sinLon * sinLon;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

const ROOT = process.cwd();

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

/**
 * Helper to encode [lat, lng][] into Google/Valhalla polyline format for deterministic tests.
 */
function encodePolyline(points: Array<[number, number]>, precision = 6): string {
  const factor = 10 ** precision;
  let lastLat = 0;
  let lastLng = 0;
  let output = '';

  const encodeValue = (value: number) => {
    let v = value < 0 ? ~(value << 1) : value << 1;
    while (v >= 0x20) {
      output += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    output += String.fromCharCode(v + 63);
  };

  for (const [lat, lng] of points) {
    const latInt = Math.round(lat * factor);
    const lngInt = Math.round(lng * factor);
    encodeValue(latInt - lastLat);
    encodeValue(lngInt - lastLng);
    lastLat = latInt;
    lastLng = lngInt;
  }

  return output;
}

const ILORIN_PICKUP = { latitude: 8.48512, longitude: 4.62518 };
const ILORIN_DEST = { latitude: 8.50045, longitude: 4.57521 };
const ILORIN_RIDER_SNAPSHOT = { latitude: 8.4789, longitude: 4.6311 };

// 1. Road distance and journey-duration calculation (Valhalla motorcycle primary + polyline decoding)
test('1. calculates road distance, indicative duration, and decoded geometry via Valhalla motorcycle profile', async () => {
  clearRoadRouteCache();
  const roadPoints: Array<[number, number]> = [
    [8.48512, 4.62518],
    [8.4912, 4.6024],
    [8.50045, 4.57521],
  ];
  const encoded = encodePolyline(roadPoints, 6);

  const mockFetch = async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = String(input);
    assert.ok(url.includes('valhalla'), `Expected Valhalla request first, got ${url}`);
    const body = JSON.parse(String(init?.body ?? '{}'));
    assert.equal(body.costing, 'motorcycle');
    assert.equal(body.locations[0].lat, ILORIN_PICKUP.latitude);
    assert.equal(body.locations[0].lon, ILORIN_PICKUP.longitude);
    assert.equal(body.locations[1].lat, ILORIN_DEST.latitude);
    assert.equal(body.locations[1].lon, ILORIN_DEST.longitude);
    return new Response(
      JSON.stringify({
        trip: {
          summary: { length: 8.321, time: 1040.2 },
          legs: [{ shape: encoded }],
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const result = await calculateRoadRoute(ILORIN_PICKUP, ILORIN_DEST, {
    fetchImpl: mockFetch as typeof fetch,
  });

  assert.equal(result.status, 'ok');
  assert.equal(result.provider, 'valhalla');
  assert.equal(result.profile, 'motorcycle');
  assert.equal(result.distanceKm, 8.32);
  assert.equal(result.durationMinutes, 17);
  assert.equal(result.geometry.length, 3);
  assert.ok(Math.abs(result.geometry[0][0] - 8.48512) < 1e-4);
  assert.ok(Math.abs(result.geometry[2][1] - 4.57521) < 1e-4);
  assert.equal(formatRouteDistanceKm(result.distanceKm), '8.3 km');
  assert.equal(formatRouteDurationMin(result.durationMinutes), '~17 min');
});

// 2. Actual pickup and destination coordinates used — never straight-line Haversine distance
test('2. uses actual road-network distance rather than straight-line Haversine distance', async () => {
  clearRoadRouteCache();
  const straightLineKm = straightLineDistanceKm(ILORIN_PICKUP, ILORIN_DEST);

  const mockFetch = async () =>
    new Response(
      JSON.stringify({
        trip: {
          summary: { length: 8.45, time: 960 },
          legs: [
            {
              shape: encodePolyline([
                [ILORIN_PICKUP.latitude, ILORIN_PICKUP.longitude],
                [8.496, 4.601],
                [ILORIN_DEST.latitude, ILORIN_DEST.longitude],
              ]),
            },
          ],
        },
      }),
      { status: 200 }
    );

  const result = await calculateRoadRoute(ILORIN_PICKUP, ILORIN_DEST, {
    fetchImpl: mockFetch as typeof fetch,
  });

  assert.equal(result.status, 'ok');
  assert.ok(
    (result.distanceKm ?? 0) > straightLineKm + 1.5,
    'Road distance must reflect the road network instead of straight-line Haversine'
  );

  // Confirm that when both road providers fail, straight-line distance is NEVER substituted
  clearRoadRouteCache();
  const failingFetch = async () => new Response('down', { status: 503 });
  const unavailable = await calculateRoadRoute(ILORIN_PICKUP, ILORIN_DEST, {
    fetchImpl: failingFetch as typeof fetch,
  });
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.distanceKm, null);
  assert.equal(unavailable.durationMinutes, null);
});

// 3. Route preview before fare estimation (C03 before C04/C05 + POST /api/routing/preview)
test('3. provides road-route preview before fare estimation and keeps it separate from fare guidance', () => {
  const previewApiSource = readProjectFile('src/app/api/routing/preview/route.ts');
  assert.ok(previewApiSource.includes('verifyMutationOrigin'));
  assert.ok(previewApiSource.includes('calculateRoadRoute'));
  assert.ok(previewApiSource.includes('no-store'));
  assert.ok(
    !previewApiSource.includes('directional_route_prices') &&
      !previewApiSource.includes('directional_zone_prices'),
    'Route preview API must remain strictly separate from fare pricing tables'
  );

  const discoverySource = readProjectFile(
    'src/components/customer/CustomerDiscoveryFlow.tsx'
  );
  assert.ok(discoverySource.includes("'/api/routing/preview'"));
  assert.ok(discoverySource.includes('Road Route Preview'));
  assert.ok(discoverySource.includes('routeOverlays={c03RouteOverlays}'));
  assert.ok(discoverySource.includes('Route preview is separate from fare pricing.'));
  assert.ok(discoverySource.includes('Indicative Guidance · Directional NGN'));
});

// 4. No landmark requirement for route calculation
test('4. calculates road routes purely from raw coordinates with zero landmark IDs required', async () => {
  clearRoadRouteCache();
  const mockFetch = async () =>
    new Response(
      JSON.stringify({
        trip: {
          summary: { length: 3.14, time: 420 },
          legs: [
            {
              shape: encodePolyline([
                [8.481, 4.621],
                [8.492, 4.611],
              ]),
            },
          ],
        },
      }),
      { status: 200 }
    );

  const route = await calculateRoadRoute(
    { latitude: 8.481, longitude: 4.621 },
    { latitude: 8.492, longitude: 4.611 },
    { fetchImpl: mockFetch as typeof fetch }
  );
  assert.equal(route.status, 'ok');
  assert.equal(route.distanceKm, 3.14);
  assert.equal(route.durationMinutes, 7);

  // Confirm /api/routing/preview accepts raw pickup/destination coordinates with no landmark fields
  const previewApiSource = readProjectFile('src/app/api/routing/preview/route.ts');
  assert.ok(!previewApiSource.includes('pickupLandmarkId'));
  assert.ok(!previewApiSource.includes('destinationLandmarkId'));
});

// 5. Optional landmark fare references do not change actual journey endpoints
test('5. preserves actual pickup and destination coordinates even when optional landmarks exist', async () => {
  const makeQuery = (result: unknown) => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      in: () => Promise.resolve({ data: result, error: null }),
      order: () => Promise.resolve({ data: result, error: null }),
      maybeSingle: () => Promise.resolve({ data: result, error: null }),
      then: (resolve: (value: unknown) => void) =>
        Promise.resolve({ data: result, error: null, count: 0 }).then(resolve),
    };
    return chain;
  };

  const mockSupabase = {
    from: (table: string) => {
      if (table === 'landmarks') {
        return makeQuery([
          {
            id: 'lm-pickup',
            name: 'Reference Pickup Landmark',
            zone_id: 'zone-1',
            latitude: 8.49999,
            longitude: 4.61111,
          },
          {
            id: 'lm-dropoff',
            name: 'Reference Dropoff Landmark',
            zone_id: 'zone-2',
            latitude: 8.51111, // Deliberately different from actual dropoff_latitude!
            longitude: 4.56666,
          },
        ]);
      }
      if (table === 'zones') {
        return makeQuery([
          { id: 'zone-1', name: 'Akanbi IV' },
          { id: 'zone-2', name: 'Fate' },
        ]);
      }
      if (table === 'ride_offers') return makeQuery([]);
      if (table === 'ride_request_notifications') return makeQuery([]);
      if (table === 'trip_feedback') return makeQuery(null);
      return makeQuery(null);
    },
  };

  const rideRow = {
    id: 'ride-1',
    customer_id: 'cust-1',
    status: 'agreed',
    pickup_zone_id: 'zone-1',
    dropoff_zone_id: 'zone-2',
    pickup_landmark_id: 'lm-pickup',
    dropoff_landmark_id: 'lm-dropoff',
    pickup_latitude: 8.48512,
    pickup_longitude: 4.62518,
    dropoff_latitude: 8.50045,
    dropoff_longitude: 4.57521,
    dropoff_label: 'Custom Destination Gate',
    pickup_note: 'Beside Pharmacy',
    dropoff_note: null,
    customer_proposed_fare_ngn: 700,
    agreed_fare_ngn: 700,
    guidance_min_fare_ngn: 500,
    guidance_recommended_fare_ngn: 650,
    guidance_max_fare_ngn: 800,
    matching_stage: 1,
    current_search_radius_m: 1000,
    matched_rider_id: null,
    arrived_at: null,
    started_at: null,
    completed_at: null,
    cancelled_by_role: null,
    cancellation_reason: null,
    expires_at: null,
    created_at: '2026-06-01T10:00:00.000Z',
    updated_at: '2026-06-01T10:02:00.000Z',
  } as unknown as RideRequestRecord;

  const landmarksById = new Map([
    [
      'lm-pickup',
      {
        id: 'lm-pickup',
        name: 'Reference Pickup Landmark',
        zone_id: 'zone-1',
        latitude: 8.49999,
        longitude: 4.61111,
      },
    ],
    [
      'lm-dropoff',
      {
        id: 'lm-dropoff',
        name: 'Reference Dropoff Landmark',
        zone_id: 'zone-2',
        latitude: 8.51111, // Deliberately different from actual dropoff_latitude!
        longitude: 4.56666,
      },
    ],
  ]);
  const zonesById = new Map([
    ['zone-1', 'Akanbi IV'],
    ['zone-2', 'Fate'],
  ]);

  const hydrated = await hydrateCustomerActiveRide(
    mockSupabase as unknown as Parameters<typeof hydrateCustomerActiveRide>[0],
    rideRow,
    landmarksById as unknown as Parameters<typeof hydrateCustomerActiveRide>[2],
    zonesById,
    false
  );

  // Actual coordinates MUST win over landmark reference coordinates
  assert.equal(hydrated.pickupLatitude, 8.48512);
  assert.equal(hydrated.pickupLongitude, 4.62518);
  assert.equal(hydrated.dropoffLatitude, 8.50045);
  assert.equal(hydrated.dropoffLongitude, 4.57521);

  // Same priority in /api/rides/[requestId]/routes
  const rideRoutesApi = readProjectFile(
    'src/app/api/rides/[requestId]/routes/route.ts'
  );
  assert.ok(rideRoutesApi.includes('ride.pickup_latitude'));
  assert.ok(rideRoutesApi.includes('ride.dropoff_latitude'));
});

// 6 & 7. Rider-to-pickup approach + pickup-to-destination route + combined breakdown
test('6 & 7. calculates dual-segment routes (Segment A approach + Segment B ride) and combined estimate breakdown', async () => {
  clearRoadRouteCache();
  let callCount = 0;

  const mockFetch = async (_input: URL | RequestInfo, init?: RequestInit) => {
    callCount += 1;
    const body = JSON.parse(String(init?.body ?? '{}'));
    const from = body.locations[0];
    const isApproach = Math.abs(from.lat - ILORIN_RIDER_SNAPSHOT.latitude) < 1e-4;

    if (isApproach) {
      return new Response(
        JSON.stringify({
          trip: {
            summary: { length: 1.4, time: 240 }, // 4 min
            legs: [
              {
                shape: encodePolyline([
                  [ILORIN_RIDER_SNAPSHOT.latitude, ILORIN_RIDER_SNAPSHOT.longitude],
                  [ILORIN_PICKUP.latitude, ILORIN_PICKUP.longitude],
                ]),
              },
            ],
          },
        }),
        { status: 200 }
      );
    }

    return new Response(
      JSON.stringify({
        trip: {
          summary: { length: 6.2, time: 720 }, // 12 min
          legs: [
            {
              shape: encodePolyline([
                [ILORIN_PICKUP.latitude, ILORIN_PICKUP.longitude],
                [ILORIN_DEST.latitude, ILORIN_DEST.longitude],
              ]),
            },
          ],
        },
      }),
      { status: 200 }
    );
  };

  const now = new Date('2026-06-01T10:15:00.000Z');
  const snapshot = evaluateRiderDispatchLocationSnapshot({
    latitude: ILORIN_RIDER_SNAPSHOT.latitude,
    longitude: ILORIN_RIDER_SNAPSHOT.longitude,
    locationUpdatedAt: '2026-06-01T10:10:00.000Z',
    assignedAt: '2026-06-01T10:12:00.000Z',
    staleThresholdMinutes: 15,
    now,
  });

  const assignedRoutes = await calculateAssignedRideRoutes({
    riderDispatchLocation: snapshot,
    pickupPoint: ILORIN_PICKUP,
    dropoffPoint: ILORIN_DEST,
    options: { fetchImpl: mockFetch as typeof fetch, nowMs: now.getTime() },
  });

  assert.equal(callCount, 2);
  assert.equal(assignedRoutes.riderDispatchLocation.status, 'available');
  assert.equal(assignedRoutes.approach.status, 'ok');
  assert.equal(assignedRoutes.approach.distanceKm, 1.4);
  assert.equal(assignedRoutes.approach.durationMinutes, 4);

  assert.equal(assignedRoutes.trip.status, 'ok');
  assert.equal(assignedRoutes.trip.distanceKm, 6.2);
  assert.equal(assignedRoutes.trip.durationMinutes, 12);

  assert.ok(assignedRoutes.combined);
  assert.equal(assignedRoutes.combined.totalDistanceKm, 7.6);
  assert.equal(assignedRoutes.combined.approachDurationMinutes, 4);
  assert.equal(assignedRoutes.combined.tripDurationMinutes, 12);
  assert.equal(assignedRoutes.combined.totalDurationMinutes, 16);
});

// 8. Both customer and assigned rider receive consistent route information
test('8. serves identical cached route outputs to both customer and assigned rider via shared endpoint and component', async () => {
  clearRoadRouteCache();
  let upstreamCalls = 0;

  const mockFetch = async () => {
    upstreamCalls += 1;
    return new Response(
      JSON.stringify({
        trip: {
          summary: { length: 4.5, time: 540 },
          legs: [
            {
              shape: encodePolyline([
                [ILORIN_PICKUP.latitude, ILORIN_PICKUP.longitude],
                [ILORIN_DEST.latitude, ILORIN_DEST.longitude],
              ]),
            },
          ],
        },
      }),
      { status: 200 }
    );
  };

  const now = new Date('2026-06-01T10:15:00.000Z');
  const snapshot = evaluateRiderDispatchLocationSnapshot({
    latitude: ILORIN_RIDER_SNAPSHOT.latitude,
    longitude: ILORIN_RIDER_SNAPSHOT.longitude,
    locationUpdatedAt: '2026-06-01T10:11:00.000Z',
    assignedAt: '2026-06-01T10:12:00.000Z',
    staleThresholdMinutes: 15,
    now,
  });

  const params = {
    riderDispatchLocation: snapshot,
    pickupPoint: ILORIN_PICKUP,
    dropoffPoint: ILORIN_DEST,
    options: { fetchImpl: mockFetch as typeof fetch, nowMs: now.getTime() },
  };

  const customerView = await calculateAssignedRideRoutes(params);
  const riderView = await calculateAssignedRideRoutes(params);

  // Second caller hits the shared server cache and gets identical numbers + geometry
  assert.equal(upstreamCalls, 2);
  assert.deepEqual(customerView.approach, riderView.approach);
  assert.deepEqual(customerView.trip, riderView.trip);
  assert.deepEqual(customerView.combined, riderView.combined);

  // Verify UI wiring: both customer (C08-C11) and rider (R08-R11) render JourneyRoutesPanel
  const customerFlow = readProjectFile(
    'src/components/customer/CustomerActiveRideFlow.tsx'
  );
  const riderNeg = readProjectFile(
    'src/components/rider/RiderRequestNegotiation.tsx'
  );
  const riderOps = readProjectFile(
    'src/components/rider/RiderTripOperations.tsx'
  );
  assert.equal((customerFlow.match(/<JourneyRoutesPanel/g) ?? []).length, 4);
  assert.equal((riderNeg.match(/<JourneyRoutesPanel/g) ?? []).length, 1);
  assert.equal((riderOps.match(/<JourneyRoutesPanel/g) ?? []).length, 3);
});

// 9. Missing or stale rider location is handled honestly (never substitutes home address or zone center)
test('9. marks missing or stale rider dispatch location unavailable without fabricating an approach route', async () => {
  clearRoadRouteCache();
  const now = new Date('2026-06-01T10:30:00.000Z');

  // Case A: Missing rider location
  const missing = evaluateRiderDispatchLocationSnapshot({
    latitude: null,
    longitude: null,
    locationUpdatedAt: null,
    assignedAt: '2026-06-01T10:25:00.000Z',
    staleThresholdMinutes: 15,
    now,
  });
  assert.equal(missing.status, 'missing');
  assert.equal(missing.latitude, null);
  assert.equal(missing.longitude, null);
  assert.ok(missing.unavailableReason);

  // Case B: Stale before assignment (older than 15-min staleThresholdMinutes)
  const staleBeforeAssignment = evaluateRiderDispatchLocationSnapshot({
    latitude: ILORIN_RIDER_SNAPSHOT.latitude,
    longitude: ILORIN_RIDER_SNAPSHOT.longitude,
    locationUpdatedAt: '2026-06-01T09:50:00.000Z', // 35 min before 10:25 assignment
    assignedAt: '2026-06-01T10:25:00.000Z',
    staleThresholdMinutes: 15,
    now,
  });
  assert.equal(staleBeforeAssignment.status, 'stale');
  assert.equal(staleBeforeAssignment.latitude, null);
  assert.equal(staleBeforeAssignment.longitude, null);

  // Case C: Too old overall (> 45 min total display window)
  const staleOverall = evaluateRiderDispatchLocationSnapshot({
    latitude: ILORIN_RIDER_SNAPSHOT.latitude,
    longitude: ILORIN_RIDER_SNAPSHOT.longitude,
    locationUpdatedAt: '2026-06-01T09:30:00.000Z', // 60 min before now
    assignedAt: '2026-06-01T09:35:00.000Z',
    staleThresholdMinutes: 15,
    now,
  });
  assert.equal(staleOverall.status, 'stale');

  // Assigned routes with missing rider location still calculates Segment B, keeps approach unavailable & combined null
  const mockFetch = async () =>
    new Response(
      JSON.stringify({
        trip: {
          summary: { length: 5.0, time: 600 },
          legs: [
            {
              shape: encodePolyline([
                [ILORIN_PICKUP.latitude, ILORIN_PICKUP.longitude],
                [ILORIN_DEST.latitude, ILORIN_DEST.longitude],
              ]),
            },
          ],
        },
      }),
      { status: 200 }
    );

  const result = await calculateAssignedRideRoutes({
    riderDispatchLocation: missing,
    pickupPoint: ILORIN_PICKUP,
    dropoffPoint: ILORIN_DEST,
    options: { fetchImpl: mockFetch as typeof fetch, nowMs: now.getTime() },
  });

  assert.equal(result.approach.status, 'unavailable');
  assert.equal(result.approach.distanceKm, null);
  assert.equal(result.approach.durationMinutes, null);
  assert.equal(result.trip.status, 'ok');
  assert.equal(result.combined, null);
});

// 10. Routing-provider errors and timeouts fall back to OSRM, then cleanly return unavailable
test('10. falls back from Valhalla error/timeout to OSRM, and returns honest unavailable when both fail', async () => {
  clearRoadRouteCache();

  // Case A: Valhalla 503 -> OSRM succeeds
  const fallbackFetch = async (input: URL | RequestInfo) => {
    const url = String(input);
    if (url.includes('valhalla')) {
      return new Response('Service Unavailable', { status: 503 });
    }
    assert.ok(url.includes('osrm') || url.includes('/route/v1/driving/'));
    return new Response(
      JSON.stringify({
        code: 'Ok',
        routes: [
          {
            distance: 9200,
            duration: 780,
            geometry: {
              type: 'LineString',
              coordinates: [
                [ILORIN_PICKUP.longitude, ILORIN_PICKUP.latitude],
                [ILORIN_DEST.longitude, ILORIN_DEST.latitude],
              ],
            },
          },
        ],
      }),
      { status: 200 }
    );
  };

  const fallbackResult = await calculateRoadRoute(ILORIN_PICKUP, ILORIN_DEST, {
    fetchImpl: fallbackFetch as typeof fetch,
  });
  assert.equal(fallbackResult.status, 'ok');
  assert.equal(fallbackResult.provider, 'osrm');
  assert.equal(fallbackResult.profile, 'driving');
  assert.equal(fallbackResult.distanceKm, 9.2);
  assert.equal(fallbackResult.durationMinutes, 13);
  assert.equal(fallbackResult.geometry.length, 2);

  // Case B: Both providers abort/timeout -> honest unavailable
  clearRoadRouteCache();
  const timeoutFetch = async () => {
    const err = new Error('The operation was aborted');
    err.name = 'AbortError';
    throw err;
  };

  const unavailable = await calculateRoadRoute(ILORIN_PICKUP, ILORIN_DEST, {
    fetchImpl: timeoutFetch as typeof fetch,
  });
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.distanceKm, null);
  assert.equal(unavailable.durationMinutes, null);
  assert.deepEqual(unavailable.geometry, []);
  assert.ok(unavailable.unavailableReason);
});

// 11. No fabricated distance or ETA when unavailable
test('11. never fabricates distance, duration, or combined totals when any segment fails', () => {
  const okSegment: RoadRouteSegment = {
    status: 'ok',
    provider: 'valhalla',
    profile: 'motorcycle',
    distanceKm: 5.2,
    distanceMeters: 5200,
    durationMinutes: 11,
    durationSeconds: 660,
    geometry: [
      [8.48, 4.62],
      [8.5, 4.58],
    ],
    unavailableReason: null,
  };
  const failedSegment: RoadRouteSegment = {
    status: 'unavailable',
    provider: null,
    profile: null,
    distanceKm: null,
    distanceMeters: null,
    durationMinutes: null,
    durationSeconds: null,
    geometry: [],
    unavailableReason: 'Routing temporarily unavailable.',
  };

  assert.equal(buildCombinedJourneyEstimate(failedSegment, okSegment), null);
  assert.equal(buildCombinedJourneyEstimate(okSegment, failedSegment), null);
  assert.equal(buildCombinedJourneyEstimate(failedSegment, failedSegment), null);
  assert.equal(formatRouteDistanceKm(null), 'Unavailable');
  assert.equal(formatRouteDurationMin(null), 'Unavailable');

  // Polyline decoder gracefully handles empty string
  assert.deepEqual(decodeEncodedPolyline(''), []);
});

// 12. Protection of precise rider-location data & no continuous live tracking
test('12. enforces strict post-agreement participant-only access to rider location and avoids live GPS tracking', () => {
  const routesApi = readProjectFile(
    'src/app/api/rides/[requestId]/routes/route.ts'
  );
  assert.ok(routesApi.includes('requireCustomerSession'));
  assert.ok(routesApi.includes('getServerAuthContext'));
  assert.ok(routesApi.includes('isPostAgreementStatus'));
  assert.ok(routesApi.includes('401'));
  assert.ok(routesApi.includes('403'));
  assert.ok(routesApi.includes('no-store'));

  // Pre-agreement customer stages (C06, C07) MUST NOT render JourneyRoutesPanel
  const customerFlow = readProjectFile(
    'src/components/customer/CustomerActiveRideFlow.tsx'
  );
  const c06Section = customerFlow.slice(
    customerFlow.indexOf("if (stage === 'C06')"),
    customerFlow.indexOf("if (stage === 'C08')")
  );
  assert.ok(
    !c06Section.includes('JourneyRoutesPanel'),
    'Customer pre-agreement stages C06/C07 must never expose rider dispatch location'
  );

  // Pre-agreement rider stages (R05, R06, R07) MUST NOT render JourneyRoutesPanel
  const riderNeg = readProjectFile(
    'src/components/rider/RiderRequestNegotiation.tsx'
  );
  const preAgreementRider = riderNeg.slice(
    riderNeg.indexOf("if (stage === 'R05')"),
    riderNeg.indexOf('// R08 — Confirmed Ride')
  );
  assert.ok(
    !preAgreementRider.includes('JourneyRoutesPanel'),
    'Rider pre-agreement stages R05-R07 must not render post-assignment JourneyRoutesPanel'
  );

  // JourneyRoutesPanel must NOT poll on a timer or track live GPS
  const panelSource = readProjectFile('src/components/map/JourneyRoutesPanel.tsx');
  assert.ok(!panelSource.includes('setInterval'));
  assert.ok(!panelSource.includes('watchPosition'));
  assert.ok(panelSource.includes('Not live tracking'));

  // No routing secret key or service role leak in client files
  for (const relPath of [
    'src/components/customer/CustomerDiscoveryFlow.tsx',
    'src/components/customer/CustomerActiveRideFlow.tsx',
    'src/components/map/JourneyRoutesPanel.tsx',
    'src/components/rider/RiderRequestNegotiation.tsx',
    'src/components/rider/RiderTripOperations.tsx',
  ]) {
    const content = readProjectFile(relPath);
    assert.ok(
      !content.includes('ROUTING_API_KEY'),
      `${relPath} must not reference server-only ROUTING_API_KEY`
    );
    assert.ok(
      !content.includes('SUPABASE_SERVICE_ROLE_KEY'),
      `${relPath} must not reference SUPABASE_SERVICE_ROLE_KEY`
    );
  }
});

// 13. Existing ride-request and negotiation flows remain functional (route never blocks pricing or submission)
test('13. keeps route preview non-blocking and preserves existing Migration 0016 sequence', () => {
  const discoverySource = readProjectFile(
    'src/components/customer/CustomerDiscoveryFlow.tsx'
  );
  // C03 Continue button only depends on !hasDestination (NOT routePreview)
  assert.ok(discoverySource.includes('disabled={!hasDestination}'));
  // C04 Propose your fare button does NOT require draft.routePreview
  const c04ContinueBlock = discoverySource.slice(
    discoverySource.indexOf('<span>Propose your fare</span>') - 250,
    discoverySource.indexOf('<span>Propose your fare</span>')
  );
  assert.ok(
    !c04ContinueBlock.includes('routePreview'),
    'Missing road route preview must never block fare proposal'
  );

  // Verify approved Migration 0016 remains intact and only approved forward migrations follow
  const migrations = fs
    .readdirSync(path.join(ROOT, 'supabase/migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort();
  assert.ok(
    migrations.includes('0016_flexible_destinations_optional_landmarks.sql')
  );
  assert.equal(
    migrations[migrations.length - 1],
    '0017_fix_marketplace_rpc_column_ambiguity.sql'
  );
});
