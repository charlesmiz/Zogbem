import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  computeActiveZonesBounds,
  computeActiveZonesSignature,
  escapeMapHtml,
  extractServiceZoneLeafletPolygons,
  findActiveZoneForPickup,
  formatActiveCoverageSummary,
  getServiceZoneVisualStyle,
  loadCustomerCoverageCatalogWithClient,
  normalizePublicZoneBoundaryGeoJson,
  type CustomerCoverageSupabaseClient,
} from '@/lib/marketplace/customer-coverage';
import { resolveDirectionalFareGuidance } from '@/lib/marketplace/fares';

const ROOT = process.cwd();

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

const TANKE_POLYGON = {
  type: 'Polygon',
  coordinates: [
    [
      [4.596, 8.474],
      [4.632, 8.474],
      [4.632, 8.506],
      [4.596, 8.506],
      [4.596, 8.474],
    ],
  ],
};

const AKANBI_IV_POLYGON = {
  type: 'Polygon',
  coordinates: [
    [
      [4.615, 8.462],
      [4.642, 8.462],
      [4.642, 8.488],
      [4.615, 8.488],
      [4.615, 8.462],
    ],
  ],
};

const MULTI_POLYGON_WITH_HOLE = {
  type: 'MultiPolygon',
  coordinates: [
    [
      // Outer ring 1
      [
        [4.55, 8.47],
        [4.58, 8.47],
        [4.58, 8.5],
        [4.55, 8.5],
        [4.55, 8.47],
      ],
      // Interior hole
      [
        [4.56, 8.48],
        [4.57, 8.48],
        [4.57, 8.49],
        [4.56, 8.49],
        [4.56, 8.48],
      ],
    ],
    [
      // Outer ring 2
      [
        [4.59, 8.51],
        [4.61, 8.51],
        [4.61, 8.53],
        [4.59, 8.53],
        [4.59, 8.51],
      ],
    ],
  ],
};

interface MockRow {
  [key: string]: unknown;
}

function createMockCoverageClient(seed: {
  zones: MockRow[];
  landmarks?: MockRow[];
  zonesError?: { message: string } | null;
  landmarksError?: { message: string } | null;
}): {
  client: CustomerCoverageSupabaseClient;
  selectedColumnsByTable: Record<string, string[]>;
} {
  const selectedColumnsByTable: Record<string, string[]> = {};

  const client: CustomerCoverageSupabaseClient = {
    from(table: string) {
      let rows =
        table === 'zones'
          ? [...seed.zones]
          : table === 'landmarks'
            ? [...(seed.landmarks ?? [])]
            : [];
      const filters: Array<{ col: string; val: unknown }> = [];

      const builder = {
        select(columns: string) {
          selectedColumnsByTable[table] = columns
            .split(',')
            .map((c) => c.trim())
            .filter(Boolean);
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push({ col, val });
          return builder;
        },
        async order(col: string, options?: { ascending?: boolean }) {
          if (table === 'zones' && seed.zonesError) {
            return { data: null, error: seed.zonesError };
          }
          if (table === 'landmarks' && seed.landmarksError) {
            return { data: null, error: seed.landmarksError };
          }
          const filtered = rows.filter((row) =>
            filters.every((f) => row[f.col] === f.val)
          );
          const dir = options?.ascending === false ? -1 : 1;
          filtered.sort(
            (a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * dir
          );
          return { data: filtered, error: null };
        },
      };

      return builder;
    },
  };

  return { client, selectedColumnsByTable };
}

test('1 & 2. Active Tanke zone appears when active and disappears completely when deactivated', async () => {
  const activeTankeSeed = {
    zones: [
      {
        id: 'zone-tanke',
        pilot_area_code: 'tanke-pilot-1',
        code: 'tanke-core',
        name: 'Tanke Urban Core',
        description: 'Internal admin-only description',
        created_by_admin_id: 'admin-secret-id',
        boundary_geojson: TANKE_POLYGON,
        is_active: true,
      },
    ],
    landmarks: [
      {
        id: 'lm-tanke-junction',
        zone_id: 'zone-tanke',
        name: 'Tanke Junction',
        slug: 'tanke-junction',
        landmark_type: 'junction',
        address_note: 'Main road',
        latitude: 8.485,
        longitude: 4.614,
        is_verified: true,
        is_active: true,
      },
    ],
  };

  const activeMock = createMockCoverageClient(activeTankeSeed);
  const activeRes = await loadCustomerCoverageCatalogWithClient(activeMock.client);
  assert.equal(activeRes.ok, true);
  if (!activeRes.ok) return;

  assert.equal(activeRes.data.zones.length, 1);
  assert.equal(activeRes.data.zones[0].name, 'Tanke Urban Core');
  assert.equal(activeRes.data.destinations.length, 1);

  // Deactivate Tanke -> disappears completely (both zone & landmarks)
  const deactivatedMock = createMockCoverageClient({
    ...activeTankeSeed,
    zones: [{ ...activeTankeSeed.zones[0], is_active: false }],
  });
  const deactivatedRes = await loadCustomerCoverageCatalogWithClient(
    deactivatedMock.client
  );
  assert.equal(deactivatedRes.ok, true);
  if (!deactivatedRes.ok) return;

  assert.equal(deactivatedRes.data.zones.length, 0);
  assert.equal(deactivatedRes.data.pilotAreas.length, 0);
  assert.equal(deactivatedRes.data.destinations.length, 0);
});

test('3 & 4. Active Akanbi IV zone appears with saved boundary_geojson; inactive Akanbi IV is excluded', async () => {
  const akanbiActive = createMockCoverageClient({
    zones: [
      {
        id: 'zone-tanke',
        pilot_area_code: 'tanke-pilot-1',
        code: 'tanke-core',
        name: 'Tanke Urban Core',
        boundary_geojson: TANKE_POLYGON,
        is_active: false,
      },
      {
        id: 'zone-akanbi-iv',
        pilot_area_code: 'tanke-pilot-1',
        code: 'akanbi-iv',
        name: 'Akanbi IV Service Zone',
        boundary_geojson: AKANBI_IV_POLYGON,
        is_active: true,
      },
    ],
    landmarks: [],
  });

  const res = await loadCustomerCoverageCatalogWithClient(akanbiActive.client);
  assert.equal(res.ok, true);
  if (!res.ok) return;

  assert.equal(res.data.zones.length, 1);
  assert.equal(res.data.zones[0].id, 'zone-akanbi-iv');
  assert.equal(res.data.zones[0].name, 'Akanbi IV Service Zone');
  assert.deepEqual(res.data.zones[0].boundaryGeoJson, AKANBI_IV_POLYGON);
  assert.ok(res.data.zones[0].centroid !== null);

  const polygons = extractServiceZoneLeafletPolygons(res.data.zones[0].boundaryGeoJson);
  assert.equal(polygons.length, 1);
  assert.equal(polygons[0].length, 1);
  // GeoJSON [lng, lat] converted to Leaflet [lat, lng]
  assert.deepEqual(polygons[0][0][0], [8.462, 4.615]);
  assert.deepEqual(polygons[0][0][2], [8.488, 4.642]);

  // Deactivating Akanbi IV removes it completely
  const akanbiInactive = createMockCoverageClient({
    zones: [
      {
        id: 'zone-akanbi-iv',
        pilot_area_code: 'tanke-pilot-1',
        code: 'akanbi-iv',
        name: 'Akanbi IV Service Zone',
        boundary_geojson: AKANBI_IV_POLYGON,
        is_active: false,
      },
    ],
    landmarks: [],
  });
  const inactiveRes = await loadCustomerCoverageCatalogWithClient(akanbiInactive.client);
  assert.equal(inactiveRes.ok, true);
  if (!inactiveRes.ok) return;
  assert.equal(inactiveRes.data.zones.length, 0);
});

test('5. Multiple active zones are returned, styled distinctly, and framed together', async () => {
  const mock = createMockCoverageClient({
    zones: [
      {
        id: 'zone-akanbi-iv',
        pilot_area_code: 'ilorin-pilot',
        code: 'akanbi-iv',
        name: 'Akanbi IV Service Zone',
        boundary_geojson: AKANBI_IV_POLYGON,
        is_active: true,
      },
      {
        id: 'zone-tanke',
        pilot_area_code: 'ilorin-pilot',
        code: 'tanke-core',
        name: 'Tanke Urban Core',
        boundary_geojson: TANKE_POLYGON,
        is_active: true,
      },
    ],
    landmarks: [],
  });

  const res = await loadCustomerCoverageCatalogWithClient(mock.client);
  assert.equal(res.ok, true);
  if (!res.ok) return;

  assert.equal(res.data.zones.length, 2);
  assert.equal(
    formatActiveCoverageSummary(res.data.zones),
    'Akanbi IV Service Zone & Tanke Urban Core'
  );

  const style0 = getServiceZoneVisualStyle(0);
  const style1 = getServiceZoneVisualStyle(1);
  assert.notEqual(style0.stroke, style1.stroke);

  const bounds = computeActiveZonesBounds(res.data.zones);
  assert.deepEqual(bounds, [
    [8.462, 4.596],
    [8.506, 4.642],
  ]);

  const sigBefore = computeActiveZonesSignature(res.data.zones);
  const sigAfter = computeActiveZonesSignature([res.data.zones[0]]);
  assert.notEqual(sigBefore, sigAfter);
});

test('6. Polygon, MultiPolygon with interior holes, and malformed geometry handling', () => {
  const multiPolygons = extractServiceZoneLeafletPolygons(MULTI_POLYGON_WITH_HOLE);
  assert.equal(multiPolygons.length, 2);
  // First polygon preserves outer ring + interior hole
  assert.equal(multiPolygons[0].length, 2);
  assert.deepEqual(multiPolygons[0][0][0], [8.47, 4.55]);
  assert.deepEqual(multiPolygons[0][1][0], [8.48, 4.56]);
  // Second polygon has outer ring
  assert.equal(multiPolygons[1].length, 1);
  assert.deepEqual(multiPolygons[1][0][0], [8.51, 4.59]);

  // Malformed geometries safely return empty arrays / null without throwing
  assert.deepEqual(extractServiceZoneLeafletPolygons(null), []);
  assert.deepEqual(extractServiceZoneLeafletPolygons({ type: 'Point', coordinates: [4.6, 8.5] }), []);
  assert.deepEqual(
    extractServiceZoneLeafletPolygons({
      type: 'Polygon',
      coordinates: [[[4.6, 8.5], [4.6, 8.5]]],
    }),
    []
  );
  assert.deepEqual(
    extractServiceZoneLeafletPolygons({
      type: 'Polygon',
      coordinates: [[[999, 8.5], [4.6, 8.5], [4.7, 8.6], [999, 8.5]]],
    }),
    []
  );
  assert.equal(
    normalizePublicZoneBoundaryGeoJson({ type: 'LineString', coordinates: [] }),
    null
  );
});

test('7. Empty active-zone DB result has zero hardcoded Tanke fallback and honest empty coverage state', async () => {
  const emptyMock = createMockCoverageClient({ zones: [], landmarks: [] });
  const res = await loadCustomerCoverageCatalogWithClient(emptyMock.client);
  assert.equal(res.ok, true);
  if (!res.ok) return;

  assert.deepEqual(res.data, {
    pilotAreas: [],
    zones: [],
    destinations: [],
  });
  assert.equal(formatActiveCoverageSummary(res.data.zones), 'No active service zones');
  assert.equal(computeActiveZonesBounds(res.data.zones), null);

  // Verify customer-facing components never hardcode Tanke as an active fallback
  const customerFiles = [
    'src/app/page.tsx',
    'src/app/ride/page.tsx',
    'src/components/shells/CustomerShell.tsx',
    'src/components/customer/CustomerDiscoveryFlow.tsx',
    'src/components/customer/CustomerActiveRideFlow.tsx',
    'src/components/map/PilotMapCanvas.tsx',
    'src/components/map/PilotMapShell.tsx',
    'src/lib/marketplace/customer-coverage.ts',
  ];

  for (const file of customerFiles) {
    const content = readSource(file);
    assert.equal(
      /tanke/i.test(content),
      false,
      `${file} must not hardcode Tanke as a customer service-zone fallback`
    );
  }

  const discoverySource = readSource('src/components/customer/CustomerDiscoveryFlow.tsx');
  assert.match(discoverySource, /No active service coverage right now/);
  assert.match(discoverySource, /No active coverage/);
  assert.match(discoverySource, /Service coverage currently paused/);
});

test('8. Map overlays are non-blocking and existing pickup/discovery interactions remain intact', () => {
  const canvasSource = readSource('src/components/map/PilotMapCanvas.tsx');
  // Zone polygons and zone labels must not intercept clicks/taps meant for pickup pin placement
  assert.match(canvasSource, /interactive:\s*false/);
  assert.match(canvasSource, /pointer-events:none/);
  assert.match(canvasSource, /map\.on\('click', handleMapClick\)/);
  assert.match(canvasSource, /marker\.on\('dragend'/);
  assert.match(canvasSource, /map\.fitBounds\(bounds/);

  const discoverySource = readSource('src/components/customer/CustomerDiscoveryFlow.tsx');
  assert.match(discoverySource, /activeZones=\{activeZones\}/);
  assert.match(discoverySource, /step=\{1\}/);
  assert.match(discoverySource, /step=\{5\}/);
  assert.match(discoverySource, /totalSteps=\{5\}/);
  assert.match(discoverySource, /destinationLandmarkId:/);
});

test('9. Minimal public field exposure, zero service_role, RLS active-only filter, and HTML escaping', async () => {
  const mock = createMockCoverageClient({
    zones: [
      {
        id: 'zone-akanbi-iv',
        pilot_area_code: 'tanke-pilot-1',
        code: 'akanbi-iv',
        name: 'Akanbi IV <script>alert(1)</script>',
        description: 'Private admin note that must never leak',
        created_by_admin_id: 'admin-uuid-123',
        updated_at: '2026-01-01T00:00:00Z',
        boundary_geojson: AKANBI_IV_POLYGON,
        is_active: true,
      },
    ],
    landmarks: [],
  });

  const res = await loadCustomerCoverageCatalogWithClient(mock.client);
  assert.equal(res.ok, true);
  if (!res.ok) return;

  assert.deepEqual(mock.selectedColumnsByTable.zones, [
    'id',
    'pilot_area_code',
    'code',
    'name',
    'boundary_geojson',
    'is_active',
  ]);

  const exposedKeys = Object.keys(res.data.zones[0]).sort();
  assert.deepEqual(exposedKeys, [
    'boundaryGeoJson',
    'centroid',
    'code',
    'id',
    'name',
    'pilotAreaCode',
  ]);

  // Verify zero service-role / admin client imports or keys in customer coverage & catalog routes
  for (const file of [
    'src/app/api/customer/catalog/route.ts',
    'src/app/api/pilot-areas/route.ts',
    'src/app/page.tsx',
    'src/app/ride/page.tsx',
    'src/lib/marketplace/customer-coverage.ts',
  ]) {
    const content = readSource(file);
    assert.equal(
      /createSupabaseAdminClient|@\/lib\/supabase\/admin|SUPABASE_SERVICE_ROLE_KEY/.test(
        content
      ),
      false,
      `${file} must never import or use the Supabase admin / service-role client`
    );
  }

  // Verify HTML escaping protects Leaflet divIcon rendering
  assert.equal(
    escapeMapHtml('Akanbi <script>"&\'</script>'),
    'Akanbi &lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;'
  );
  const canvasSource = readSource('src/components/map/PilotMapCanvas.tsx');
  assert.match(canvasSource, /escapeMapHtml\(label\)/);
  assert.match(canvasSource, /escapeMapHtml\(zoneName\)/);
});

test('10. Freshness, cache invalidation, and no-store guarantees across SSR, API, client, and admin mutations', () => {
  const catalogRoute = readSource('src/app/api/customer/catalog/route.ts');
  assert.match(catalogRoute, /export const dynamic = 'force-dynamic'/);
  assert.match(catalogRoute, /Cache-Control.*no-store/);

  const pilotAreasRoute = readSource('src/app/api/pilot-areas/route.ts');
  assert.match(pilotAreasRoute, /export const dynamic = 'force-dynamic'/);
  assert.match(pilotAreasRoute, /Cache-Control.*no-store/);

  const ridePortalPage = readSource('src/app/ride/page.tsx');
  assert.match(ridePortalPage, /export const dynamic = 'force-dynamic'/);
  assert.match(ridePortalPage, /initialActiveZones=\{initialActiveZones\}/);

  const shellSource = readSource('src/components/shells/CustomerShell.tsx');
  assert.match(shellSource, /fetch\('\/api\/customer\/catalog',\s*\{\s*cache:\s*'no-store'\s*\}\)/);
  assert.match(shellSource, /window\.addEventListener\('focus'/);
  assert.match(shellSource, /document\.addEventListener\('visibilitychange'/);

  const adminZonesRoute = readSource('src/app/api/admin/zones/route.ts');
  const adminZonePatchRoute = readSource('src/app/api/admin/zones/[zoneId]/route.ts');
  const adminLandmarksRoute = readSource('src/app/api/admin/landmarks/route.ts');
  const adminLandmarkPatchRoute = readSource(
    'src/app/api/admin/landmarks/[landmarkId]/route.ts'
  );
  assert.match(adminZonesRoute, /revalidatePath\('\/'\)/);
  assert.match(adminZonePatchRoute, /revalidatePath\('\/'\)/);
  assert.match(adminZonePatchRoute, /revalidatePath\('\/api\/customer\/catalog'\)/);
  assert.match(adminLandmarksRoute, /revalidatePath\('\/api\/customer\/catalog'\)/);
  assert.match(adminLandmarkPatchRoute, /revalidatePath\('\/api\/customer\/catalog'\)/);
});

test('11. Step 02 (C03) validates pickup pin against active zones without hardcoded pilot coverage warning', () => {
  const akanbiZone = {
    id: 'zone-akanbi-iv',
    code: 'akanbi-iv',
    name: 'Akanbi IV Service Zone',
    pilotAreaCode: 'tanke-pilot-1',
    boundaryGeoJson: AKANBI_IV_POLYGON,
    centroid: { latitude: 8.475, longitude: 4.6285 },
  };

  // Pin inside Akanbi IV matches immediately
  const matched = findActiveZoneForPickup([8.475, 4.6285], [akanbiZone]);
  assert.equal(matched?.id, 'zone-akanbi-iv');
  assert.equal(matched?.name, 'Akanbi IV Service Zone');

  // Pin outside Akanbi IV returns null
  const outside = findActiveZoneForPickup([8.52, 4.55], [akanbiZone]);
  assert.equal(outside, null);

  const discoverySource = readSource('src/components/customer/CustomerDiscoveryFlow.tsx');
  assert.equal(/Pilot coverage boundary/.test(discoverySource), false);
  assert.equal(/within the Ilorin pilot service area/.test(discoverySource), false);
  assert.equal(/active Ilorin service zones/.test(discoverySource), false);
  assert.match(discoverySource, /Pickup in \{matchedPickupZone\.name\}/);
  assert.match(discoverySource, /Inside \{matchedPickupZone\.name\}/);
});

test('12. Landmarks are optional: same-zone, map-pinned, custom, and outside-zone destinations are supported end-to-end', () => {
  // 1) Fare guidance helper handles same-zone trips cleanly when zone guidance exists
  const sameZoneGuidance = resolveDirectionalFareGuidance({
    originLandmarkId: null,
    destinationLandmarkId: null,
    originZoneId: 'zone-akanbi-iv',
    destinationZoneId: 'zone-akanbi-iv',
    routePrices: [],
    zonePrices: [
      {
        id: 'zp-same',
        origin_zone_id: 'zone-akanbi-iv',
        destination_zone_id: 'zone-akanbi-iv',
        currency: 'NGN',
        min_fare_ngn: 200,
        recommended_fare_ngn: 300,
        max_fare_ngn: 400,
        is_active: true,
        updated_by_admin_id: 'admin-1',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ],
  });
  assert.ok(sameZoneGuidance);
  assert.equal(sameZoneGuidance.source, 'directional_zone');
  assert.equal(sameZoneGuidance.recommendedFareNgn, 300);

  // 2) Fare guidance helper handles outside-zone destinations (destinationZoneId = null) without throwing
  const outsideZoneGuidance = resolveDirectionalFareGuidance({
    originLandmarkId: null,
    destinationLandmarkId: null,
    originZoneId: 'zone-akanbi-iv',
    destinationZoneId: null,
    routePrices: [],
    zonePrices: [],
  });
  assert.equal(outsideZoneGuidance.source, 'none');
  assert.equal(outsideZoneGuidance.recommendedFareNgn, null);

  // 3) Step 02 (C03) never blocks when 0 verified landmarks exist and supports map pins, same-zone, and outside-zone destinations
  const discoverySource = readSource('src/components/customer/CustomerDiscoveryFlow.tsx');
  assert.equal(/No verified destinations in/.test(discoverySource), false);
  assert.match(discoverySource, /Outside active zones \(allowed\)/);
  assert.match(discoverySource, /Same zone as pickup/);
  assert.match(discoverySource, /Optional verified landmarks/);
  assert.match(discoverySource, /id="customer-destination-label"/);
  assert.match(discoverySource, /pinLabel="Destination"/);
  assert.match(discoverySource, /disabled=\{!hasDestination\}/);

  // 4) Customer API routes accept optional landmarks and outside-zone destinations while keeping pickup zone strict
  const guidanceRoute = readSource('src/app/api/customer/fare-guidance/route.ts');
  assert.match(guidanceRoute, /destinationInsideActiveZone/);
  assert.match(guidanceRoute, /dropoffZone/);

  const requestsRoute = readSource('src/app/api/customer/requests/route.ts');
  assert.match(requestsRoute, /dropoff_landmark_id: destinationLandmarkId/);
  assert.match(requestsRoute, /dropoff_zone_id: dropoffZone\?\.id \?\? null/);
  assert.match(requestsRoute, /dropoff_latitude: finalDropoffLat/);
  assert.match(requestsRoute, /dropoff_label:/);
  assert.match(requestsRoute, /migration_0016_required/);

  // 5) Migration 0016 relaxes NOT NULL on dropoff_landmark_id/dropoff_zone_id, keeps active pickup validation, and LEFT JOINs in rider RPC
  const migration0016 = readSource(
    'supabase/migrations/0016_flexible_destinations_optional_landmarks.sql'
  );
  assert.match(migration0016, /ALTER COLUMN dropoff_landmark_id DROP NOT NULL/);
  assert.match(migration0016, /ALTER COLUMN dropoff_zone_id DROP NOT NULL/);
  assert.match(migration0016, /ADD COLUMN IF NOT EXISTS dropoff_latitude/);
  assert.match(migration0016, /ADD COLUMN IF NOT EXISTS dropoff_label/);
  assert.match(migration0016, /LEFT JOIN public\.zones dz ON dz\.id = rr\.dropoff_zone_id/);
  assert.match(migration0016, /LEFT JOIN public\.landmarks dl ON dl\.id = rr\.dropoff_landmark_id/);
  assert.match(
    migration0016,
    /Pickup coordinates do not fall inside the boundary polygon of the specified active pickup zone/
  );
});

test('11. Rider portal loads and renders the same live database-driven active service-zone map as Customer portal', () => {
  const riderPage = readSource('src/app/rider/page.tsx');
  assert.match(riderPage, /loadCustomerCoverageCatalogWithClient/);
  assert.match(riderPage, /export const revalidate = 0/);
  assert.match(riderPage, /initialActiveZones=\{initialActiveZones\}/);

  const riderShell = readSource('src/components/shells/RiderShell.tsx');
  assert.match(riderShell, /initialActiveZones = \[\]/);
  assert.match(riderShell, /fetch\('\/api\/customer\/catalog', \{ cache: 'no-store' \}\)/);
  assert.match(riderShell, /<RiderDashboard[\s\S]*activeZones=\{activeZones\}/);
  assert.match(riderShell, /<RiderRequestNegotiation[\s\S]*activeZones=\{activeZones\}/);
  assert.match(riderShell, /<RiderTripOperations[\s\S]*activeZones=\{activeZones\}/);

  const riderDashboard = readSource('src/components/rider/RiderDashboard.tsx');
  assert.match(riderDashboard, /activeZones = \[\]/);
  assert.match(riderDashboard, /formatActiveCoverageSummary\(activeZones\)/);
  assert.match(riderDashboard, /getServiceZoneVisualStyle/);
  assert.match(riderDashboard, /activeZones=\{activeZones\}/);
  assert.match(riderDashboard, /fitActiveZones/);
  assert.match(riderDashboard, /No active service coverage right now/);
  assert.doesNotMatch(riderDashboard, /General Ilorin okada pilot viewport/);

  const riderNeg = readSource('src/components/rider/RiderRequestNegotiation.tsx');
  assert.match(riderNeg, /activeZones=\{activeZones\}/);

  const riderOps = readSource('src/components/rider/RiderTripOperations.tsx');
  assert.match(riderOps, /activeZones=\{activeZones\}/);
});

