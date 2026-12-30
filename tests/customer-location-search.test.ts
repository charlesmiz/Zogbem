import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { BRAND_CONFIG } from '../src/config/brand';
import type {
  CustomerActiveServiceZone,
  CustomerDestinationOption,
  CustomerRideDraft,
} from '../src/components/customer/types';
import { findActiveZoneForPickup } from '../src/lib/marketplace/customer-coverage';
import {
  applyDestinationPlaceSelection,
  applyManualDestinationPin,
  applyManualPickupPin,
  applyPickupPlaceSelection,
  buildGeoapifyAutocompleteUrl,
  composePrivatePickupNote,
  fetchGeoapifyPlaces,
  formatGeoapifyProximityBias,
  hasConfirmedDestination,
  isValidWgs84Coordinates,
  normalizeGeoapifyResults,
  searchLocalVerifiedLandmarks,
  shouldQueryExternalPlaces,
  type CustomerPlaceSuggestion,
} from '../src/lib/marketplace/place-search';
import { GET as searchPlacesGET } from '../src/app/api/customer/places/search/route';

const ROOT = process.cwd();

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function makeEmptyDraft(overrides?: Partial<CustomerRideDraft>): CustomerRideDraft {
  return {
    pickupCoords: null,
    pickupLandmarkId: null,
    pickupPlaceName: '',
    pickupNote: '',
    pickupConfirmed: false,
    destination: null,
    destinationCoords: null,
    destinationZoneId: null,
    destinationLabel: '',
    destinationNote: '',
    guidance: null,
    routePreview: null,
    proposedFareNgn: '',
    ...overrides,
  };
}

// Synthetic test fixture zone (not hardcoded app coordinates)
const TEST_ACTIVE_ZONES: CustomerActiveServiceZone[] = [
  {
    id: 'zone-tanke',
    name: 'Tanke Service Zone',
    code: 'tanke',
    pilotAreaCode: 'ilorin',
    boundaryGeoJson: {
      type: 'Polygon',
      coordinates: [
        [
          [4.60, 8.46],
          [4.65, 8.46],
          [4.65, 8.50],
          [4.60, 8.50],
          [4.60, 8.46],
        ],
      ],
    },
    centroid: { latitude: 8.48, longitude: 4.625 },
  },
];

const TEST_VERIFIED_DESTINATIONS: CustomerDestinationOption[] = [
  {
    id: 'lm-unilorin-gate',
    name: 'UNILORIN Main Gate',
    zoneId: 'zone-tanke',
    zoneName: 'Tanke Service Zone',
    addressNote: 'University Road entrance',
    latitude: 8.4795,
    longitude: 4.6345,
  },
  {
    id: 'lm-tipper-garage',
    name: 'Tipper Garage',
    zoneId: 'zone-tanke',
    zoneName: 'Tanke Service Zone',
    addressNote: 'Tanke junction bus stop',
    latitude: 8.4865,
    longitude: 4.6145,
  },
  {
    id: 'lm-sanrab',
    name: 'Sanrab Filling Station',
    zoneId: 'zone-tanke',
    zoneName: 'Tanke Service Zone',
    addressNote: 'Along Tanke Road',
    latitude: 8.482,
    longitude: 4.622,
  },
  {
    id: 'lm-oke-odo',
    name: 'Oke-Odo Market',
    zoneId: 'zone-tanke',
    zoneName: 'Tanke Service Zone',
    addressNote: 'Tanke Oke-Odo stalls',
    latitude: 8.481,
    longitude: 4.629,
  },
];

test('1. Local verified landmarks are matched first by name, service zone, and address note', () => {
  // Match by landmark name
  const byName = searchLocalVerifiedLandmarks('unilorin', TEST_VERIFIED_DESTINATIONS);
  assert.equal(byName.length, 1);
  assert.equal(byName[0].source, 'verified_landmark');
  assert.equal(byName[0].landmarkId, 'lm-unilorin-gate');
  assert.equal(byName[0].name, 'UNILORIN Main Gate');

  // Match by address note
  const byAddress = searchLocalVerifiedLandmarks('junction bus stop', TEST_VERIFIED_DESTINATIONS);
  assert.equal(byAddress.length, 1);
  assert.equal(byAddress[0].landmarkId, 'lm-tipper-garage');

  // Match by service-zone name (returns 4 verified landmarks -> local results sufficient, no external call needed)
  const byZone = searchLocalVerifiedLandmarks('Tanke Service Zone', TEST_VERIFIED_DESTINATIONS);
  assert.equal(byZone.length, 4);
  assert.equal(shouldQueryExternalPlaces('Tanke Service Zone', byZone), false);

  // When fewer than 4 local matches exist and query >= 3 chars, external fallback is allowed
  assert.equal(shouldQueryExternalPlaces('Challenge', []), true);
  // Fewer than 3 chars must never trigger external search
  assert.equal(shouldQueryExternalPlaces('Ch', []), false);
});

test('2. Geoapify proxy URL and route normalize results with Nigeria filter, Ilorin [lng,lat] bias, and max 6 results', async () => {
  const [expectedLat, expectedLng] = BRAND_CONFIG.pilotArea.defaultMapViewport.center;
  assert.equal(
    formatGeoapifyProximityBias(),
    `proximity:${expectedLng},${expectedLat}`
  );

  const builtUrl = new URL(
    buildGeoapifyAutocompleteUrl('Fate Roundabout', 'test-secret-key')
  );
  assert.equal(builtUrl.origin, 'https://api.geoapify.com');
  assert.equal(builtUrl.pathname, '/v1/geocode/autocomplete');
  assert.equal(builtUrl.searchParams.get('filter'), 'countrycode:ng');
  assert.equal(
    builtUrl.searchParams.get('bias'),
    `proximity:${expectedLng},${expectedLat}`
  );
  assert.equal(builtUrl.searchParams.get('limit'), '6');
  assert.equal(builtUrl.searchParams.get('text'), 'Fate Roundabout');
  assert.equal(builtUrl.searchParams.get('apiKey'), 'test-secret-key');

  // Test proxy route handler with mocked global fetch returning 8 results -> capped at 6
  const originalKey = process.env.GEOAPIFY_API_KEY;
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';

  process.env.GEOAPIFY_API_KEY = 'server-only-geoapify-test-key';
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    capturedUrl = typeof input === 'string' ? input : input.toString();
    const results = Array.from({ length: 8 }, (_, idx) => ({
      place_id: `place-${idx + 1}`,
      name: `Ilorin Place ${idx + 1}`,
      address_line1: `Ilorin Place ${idx + 1}`,
      address_line2: 'Ilorin, Kwara, Nigeria',
      formatted: `Ilorin Place ${idx + 1}, Ilorin, Kwara, Nigeria`,
      lat: 8.49 + idx * 0.002,
      lon: 4.54 + idx * 0.002,
    }));
    return new Response(JSON.stringify({ results }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const req = new NextRequest(
      'http://localhost:3000/api/customer/places/search?q=Fate+Road'
    );
    const res = await searchPlacesGET(req);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.externalConfigured, true);
    assert.equal(body.results.length, 6);
    assert.equal(body.results[0].source, 'geoapify');
    assert.equal(body.results[0].name, 'Ilorin Place 1');
    assert.equal(body.results[0].landmarkId, null);

    // Confirm upstream URL received Nigeria filter + Ilorin [lng,lat] proximity bias
    const upstream = new URL(capturedUrl);
    assert.equal(upstream.searchParams.get('filter'), 'countrycode:ng');
    assert.equal(
      upstream.searchParams.get('bias'),
      `proximity:${expectedLng},${expectedLat}`
    );
    // Ensure key is never echoed in JSON response
    assert.equal(JSON.stringify(body).includes('server-only-geoapify-test-key'), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) {
      delete process.env.GEOAPIFY_API_KEY;
    } else {
      process.env.GEOAPIFY_API_KEY = originalKey;
    }
  }
});

test('3. Missing GEOAPIFY_API_KEY returns safe empty external results while local search still works', async () => {
  const originalKey = process.env.GEOAPIFY_API_KEY;
  delete process.env.GEOAPIFY_API_KEY;

  try {
    const req = new NextRequest(
      'http://localhost:3000/api/customer/places/search?q=Challenge+Ilorin'
    );
    const res = await searchPlacesGET(req);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.results, []);
    assert.equal(body.externalConfigured, false);

    // Local verified landmarks still work independently
    const localHits = searchLocalVerifiedLandmarks('Tipper', TEST_VERIFIED_DESTINATIONS);
    assert.equal(localHits.length, 1);
    assert.equal(localHits[0].name, 'Tipper Garage');
  } finally {
    if (originalKey !== undefined) {
      process.env.GEOAPIFY_API_KEY = originalKey;
    }
  }
});

test('4. Invalid coordinates and provider failures are rejected safely without leaking secrets', async () => {
  assert.equal(isValidWgs84Coordinates(8.4966, 4.5421), true);
  assert.equal(isValidWgs84Coordinates(95, 4.5421), false);
  assert.equal(isValidWgs84Coordinates(8.4966, -181), false);
  assert.equal(isValidWgs84Coordinates(Number.NaN, 4.5421), false);
  assert.equal(isValidWgs84Coordinates('8.49', '4.54'), false);

  const normalized = normalizeGeoapifyResults({
    results: [
      { name: 'Bad Lat', lat: 120, lon: 4.54, formatted: 'Bad Lat' },
      { name: 'Missing Lon', lat: 8.49, formatted: 'Missing Lon' },
      { name: 'NaN Coords', lat: 'not-a-number', lon: 4.54 },
      {
        place_id: 'good-1',
        name: 'Challenge Bookshop',
        address_line2: 'Challenge, Ilorin, Kwara',
        formatted: 'Challenge Bookshop, Challenge, Ilorin, Kwara',
        lat: 8.4799,
        lon: 4.5488,
      },
    ],
  });
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].name, 'Challenge Bookshop');

  // Upstream HTTP 500 error returns safe degraded empty result
  const errResult = await fetchGeoapifyPlaces('Challenge', {
    apiKey: 'secret-key-do-not-leak',
    fetchImpl: (async () =>
      new Response('Upstream stack trace with secret-key-do-not-leak', {
        status: 502,
      })) as typeof fetch,
  });
  assert.equal(errResult.ok, false);
  assert.equal(errResult.degraded, true);
  assert.deepEqual(errResult.results, []);
  assert.equal(JSON.stringify(errResult).includes('secret-key-do-not-leak'), false);

  // Timeout / network exception returns safe degraded empty result
  const timeoutResult = await fetchGeoapifyPlaces('Challenge', {
    apiKey: 'secret-key-do-not-leak',
    timeoutMs: 25,
    fetchImpl: (async (_url, init) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('Request aborted'));
        });
      });
    }) as typeof fetch,
  });
  assert.equal(timeoutResult.ok, false);
  assert.equal(timeoutResult.degraded, true);
  assert.deepEqual(timeoutResult.results, []);
});

test('5. Selecting a pickup result updates coordinates/place name, keeps verified landmark ID, and clears landmark ID for external results', () => {
  const initial = makeEmptyDraft({ pickupNote: 'Opposite blue gate' });

  // Verified landmark selection
  const localPlace = searchLocalVerifiedLandmarks('UNILORIN', TEST_VERIFIED_DESTINATIONS)[0];
  const afterLocal = applyPickupPlaceSelection(initial, localPlace, TEST_VERIFIED_DESTINATIONS);
  assert.deepEqual(afterLocal.pickupCoords, [8.4795, 4.6345]);
  assert.equal(afterLocal.pickupLandmarkId, 'lm-unilorin-gate');
  assert.equal(afterLocal.pickupPlaceName, 'UNILORIN Main Gate');
  assert.equal(afterLocal.pickupNote, 'Opposite blue gate');

  // External search result selection clears pickupLandmarkId while preserving coordinates & place name
  const externalPlace: CustomerPlaceSuggestion = {
    id: 'geoapify:ext-1',
    source: 'geoapify',
    name: 'Tanke Bubu Junction',
    subtitle: 'Tanke, Ilorin, Kwara',
    formattedAddress: 'Tanke Bubu Junction, Tanke, Ilorin, Kwara',
    latitude: 8.485,
    longitude: 4.62,
    landmarkId: null,
    zoneId: null,
    zoneName: null,
  };
  const afterExternal = applyPickupPlaceSelection(
    afterLocal,
    externalPlace,
    TEST_VERIFIED_DESTINATIONS
  );
  assert.deepEqual(afterExternal.pickupCoords, [8.485, 4.62]);
  assert.equal(afterExternal.pickupLandmarkId, null);
  assert.equal(afterExternal.pickupPlaceName, 'Tanke Bubu Junction');
  assert.equal(afterExternal.pickupNote, 'Opposite blue gate');
});

test('6. Selecting a pickup result outside an active service zone is still caught by active-zone polygon validation', () => {
  // Inside active zone passes polygon validation
  const insidePickup: CustomerPlaceSuggestion = {
    id: 'geoapify:inside-1',
    source: 'geoapify',
    name: 'Tanke Road Junction',
    subtitle: 'Tanke, Ilorin, Kwara',
    formattedAddress: 'Tanke Road Junction, Ilorin, Kwara',
    latitude: 8.482,
    longitude: 4.622,
    landmarkId: null,
    zoneId: null,
    zoneName: null,
  };
  const insideDraft = applyPickupPlaceSelection(
    makeEmptyDraft(),
    insidePickup,
    TEST_VERIFIED_DESTINATIONS
  );
  assert.equal(
    findActiveZoneForPickup(insideDraft.pickupCoords, TEST_ACTIVE_ZONES)?.id,
    'zone-tanke'
  );

  // Outside active zone fails polygon validation
  const outsidePickup: CustomerPlaceSuggestion = {
    id: 'geoapify:outside-1',
    source: 'geoapify',
    name: 'Taiwo Road',
    subtitle: 'Taiwo, Ilorin, Kwara',
    formattedAddress: 'Taiwo Road, Ilorin, Kwara',
    latitude: 8.491,
    longitude: 4.552,
    landmarkId: null,
    zoneId: null,
    zoneName: null,
  };
  const next = applyPickupPlaceSelection(
    makeEmptyDraft(),
    outsidePickup,
    TEST_VERIFIED_DESTINATIONS
  );
  assert.deepEqual(next.pickupCoords, [8.491, 4.552]);
  assert.equal(next.pickupLandmarkId, null);
  assert.equal(findActiveZoneForPickup(next.pickupCoords, TEST_ACTIVE_ZONES), null);
});

test('7. Selecting a destination result outside an active service zone is allowed', () => {
  const outsideDestination: CustomerPlaceSuggestion = {
    id: 'geoapify:challenge-1',
    source: 'geoapify',
    name: 'Challenge Junction',
    subtitle: 'Challenge, Ilorin, Kwara',
    formattedAddress: 'Challenge Junction, Challenge, Ilorin, Kwara',
    latitude: 8.4799,
    longitude: 4.5488,
    landmarkId: null,
    zoneId: null,
    zoneName: null,
  };
  const next = applyDestinationPlaceSelection(
    makeEmptyDraft(),
    outsideDestination,
    TEST_VERIFIED_DESTINATIONS,
    TEST_ACTIVE_ZONES
  );
  assert.deepEqual(next.destinationCoords, [8.4799, 4.5488]);
  assert.equal(next.destination, null);
  assert.equal(next.destinationZoneId, null);
  assert.equal(next.destinationLabel, 'Challenge Junction, Challenge, Ilorin, Kwara');
  assert.equal(hasConfirmedDestination(next), true);
});

test('8. Typing into destination search without selecting a result does not confirm a destination', () => {
  // Even if destinationLabel had text somehow, without destination/coords/zoneId it is NOT confirmed
  const draftWithTypedOnly = makeEmptyDraft({
    destinationLabel: 'Fate Roundabout',
  });
  assert.equal(hasConfirmedDestination(draftWithTypedOnly), false);

  // Confirming via map pin, zone, or verified landmark makes hasConfirmedDestination true
  assert.equal(
    hasConfirmedDestination(makeEmptyDraft({ destinationCoords: [8.495, 4.56] })),
    true
  );
  assert.equal(
    hasConfirmedDestination(makeEmptyDraft({ destinationZoneId: 'zone-tanke' })),
    true
  );
  assert.equal(
    hasConfirmedDestination(
      makeEmptyDraft({ destination: TEST_VERIFIED_DESTINATIONS[0] })
    ),
    true
  );

  // Verify CustomerDiscoveryFlow uses hasConfirmedDestination and disables Continue when unconfirmed
  const discoverySource = readSource('src/components/customer/CustomerDiscoveryFlow.tsx');
  assert.match(discoverySource, /const hasDestination = hasConfirmedDestination\(draft\)/);
  assert.match(discoverySource, /disabled=\{!hasDestination\}/);

  // Verify CustomerLocationSearch only calls onSelectPlace inside handleSelect, never inside input onChange
  const searchSource = readSource('src/components/customer/CustomerLocationSearch.tsx');
  assert.match(searchSource, /onChange=\{\(event\) => \{\s*setQuery\(event\.target\.value\);/);
});

test('9. Manual map pin adjustment or GPS clears stale search-selected place labels', () => {
  const withPickupSearch = makeEmptyDraft({
    pickupCoords: [8.4795, 4.6345],
    pickupLandmarkId: 'lm-unilorin-gate',
    pickupPlaceName: 'UNILORIN Main Gate',
    pickupNote: 'Wait by the pharmacy',
  });
  const afterManualPickup = applyManualPickupPin(withPickupSearch, [8.4833, 4.6211]);
  assert.deepEqual(afterManualPickup.pickupCoords, [8.4833, 4.6211]);
  assert.equal(afterManualPickup.pickupLandmarkId, null);
  assert.equal(afterManualPickup.pickupPlaceName, '');
  // User's own pickup instructions note is preserved
  assert.equal(afterManualPickup.pickupNote, 'Wait by the pharmacy');

  const withDestSearch = makeEmptyDraft({
    destination: TEST_VERIFIED_DESTINATIONS[0],
    destinationCoords: [8.4795, 4.6345],
    destinationZoneId: 'zone-tanke',
    destinationLabel: 'UNILORIN Main Gate',
    destinationNote: 'Second gate beside security post',
  });
  const afterManualDest = applyManualDestinationPin(
    withDestSearch,
    [8.5011, 4.5522],
    TEST_ACTIVE_ZONES
  );
  assert.deepEqual(afterManualDest.destinationCoords, [8.5011, 4.5522]);
  assert.equal(afterManualDest.destination, null);
  assert.equal(afterManualDest.destinationLabel, '');
  assert.equal(afterManualDest.destinationZoneId, null);
  // Separate destination instructions remain intact
  assert.equal(afterManualDest.destinationNote, 'Second gate beside security post');
});

test('10. Separate optional pickup and destination notes are preserved and submitted through existing privacy-safe fields', () => {
  assert.equal(
    composePrivatePickupNote('UNILORIN Main Gate', 'Beside the pharmacy'),
    'UNILORIN Main Gate — Beside the pharmacy'
  );
  assert.equal(composePrivatePickupNote('UNILORIN Main Gate', ''), 'UNILORIN Main Gate');
  assert.equal(composePrivatePickupNote('', 'Beside the pharmacy'), 'Beside the pharmacy');
  assert.equal(
    composePrivatePickupNote('UNILORIN Main Gate', 'unilorin main gate'),
    'UNILORIN Main Gate'
  );
  assert.equal(composePrivatePickupNote('', ''), undefined);

  const shellSource = readSource('src/components/shells/CustomerShell.tsx');
  assert.match(
    shellSource,
    /pickupNote: composePrivatePickupNote\(\s*nextDraft\.pickupPlaceName,\s*nextDraft\.pickupNote\s*\)/
  );
  assert.match(
    shellSource,
    /dropoffNote: nextDraft\.destinationNote\?\.trim\(\) \|\| undefined/
  );

  const discoverySource = readSource('src/components/customer/CustomerDiscoveryFlow.tsx');
  assert.match(discoverySource, /id="customer-pickup-note"/);
  assert.match(discoverySource, /id="customer-destination-note"/);
});

test('11. GEOAPIFY_API_KEY is strictly server-side, documented in .env.example, and Geoapify attribution is visible', () => {
  const envExample = readSource('.env.example');
  assert.match(envExample, /^GEOAPIFY_API_KEY=/m);

  // Ensure no NEXT_PUBLIC_GEOAPIFY or GEOAPIFY_API_KEY reference exists in client components
  const clientFiles = [
    'src/components/customer/CustomerLocationSearch.tsx',
    'src/components/customer/CustomerDiscoveryFlow.tsx',
    'src/components/shells/CustomerShell.tsx',
    'src/components/map/PilotMapCanvas.tsx',
    'src/components/map/PilotMapShell.tsx',
  ];
  for (const relPath of clientFiles) {
    const content = readSource(relPath);
    assert.equal(
      /GEOAPIFY_API_KEY|api\.geoapify\.com/.test(content),
      false,
      `${relPath} must never reference GEOAPIFY_API_KEY or call api.geoapify.com directly`
    );
  }

  // Ensure attribution link is rendered in CustomerLocationSearch
  const searchComponent = readSource('src/components/customer/CustomerLocationSearch.tsx');
  assert.match(searchComponent, /Powered by Geoapify/);
  assert.match(searchComponent, /GEOAPIFY_ATTRIBUTION_URL/);
  assert.match(searchComponent, /AbortController/);
  assert.match(searchComponent, /requestSeqRef/);

  // Ensure route handler uses server env only and skips middleware cookie refresh
  const routeSource = readSource('src/app/api/customer/places/search/route.ts');
  assert.match(routeSource, /process\.env\.GEOAPIFY_API_KEY/);
  const middlewareSource = readSource('src/middleware.ts');
  assert.match(middlewareSource, /\/api\/customer\/places\/search/);
});
