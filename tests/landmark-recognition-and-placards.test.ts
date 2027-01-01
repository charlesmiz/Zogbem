import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { CustomerDestinationOption } from '@/components/customer/types';
import {
  filterAndRankScalableLandmarks,
  getEffectiveRecognitionRadii,
  getLandmarkPlacardMeta,
  recognizeLandmarksForPoint,
  resolveSelectedRecognitionMatch,
  selectVisibleMapPlacards,
} from '@/lib/marketplace/landmark-recognition';

const CAMPUS_POLYGON: Record<string, unknown> = {
  type: 'Polygon',
  coordinates: [
    [
      [4.668, 8.476],
      [4.678, 8.476],
      [4.678, 8.485],
      [4.668, 8.485],
      [4.668, 8.476],
    ],
  ],
};

function createLandmark(
  overrides: Partial<CustomerDestinationOption> & Pick<CustomerDestinationOption, 'id' | 'name'>
): CustomerDestinationOption {
  return {
    zoneId: 'zone-1',
    zoneName: 'Zone Alpha',
    addressNote: null,
    latitude: 8.48,
    longitude: 4.65,
    ...overrides,
  };
}

describe('Real-world landmark recognition', () => {
  it('recognizes a point inside a landmark GeoJSON boundary as "At [Landmark]"', () => {
    const campus = createLandmark({
      id: 'lm-campus',
      name: 'University Main Campus',
      landmarkType: 'campus',
      latitude: 8.4805,
      longitude: 4.673,
      boundaryGeoJson: CAMPUS_POLYGON,
      nearbyRadiusMeters: 900,
    });

    // Near corner of polygon (>400m from center, but strictly inside polygon!)
    const point: [number, number] = [8.4845, 4.6775];
    const originalPoint: [number, number] = [...point];

    const result = recognizeLandmarksForPoint(point, [campus]);

    assert.equal(result.status, 'at');
    assert.ok(result.primary);
    assert.equal(result.primary.matchKind, 'at');
    assert.equal(result.primary.matchedBy, 'boundary');
    assert.equal(result.primary.displayLabel, 'At University Main Campus');
    // Coordinate immutability invariant
    assert.deepEqual(point, originalPoint);
  });

  it('returns "Near [Landmark]" when outside a boundary polygon but within nearby radius', () => {
    const campus = createLandmark({
      id: 'lm-campus',
      name: 'University Main Campus',
      landmarkType: 'campus',
      latitude: 8.4805,
      longitude: 4.673,
      boundaryGeoJson: CAMPUS_POLYGON,
      nearbyRadiusMeters: 1200,
    });

    // Outside polygon east edge (4.678) by ~250m, within nearbyRadiusMeters of center
    const outsideButNear: [number, number] = [8.4805, 4.6805];
    const result = recognizeLandmarksForPoint(outsideButNear, [campus]);

    assert.equal(result.status, 'near');
    assert.ok(result.primary);
    assert.equal(result.primary.matchKind, 'near');
    assert.equal(result.primary.displayLabel, 'Near University Main Campus');
  });

  it('uses configurable recognition radii when no boundary polygon is defined', () => {
    const junction = createLandmark({
      id: 'lm-junction',
      name: 'Central Roundabout',
      landmarkType: 'junction',
      latitude: 8.496,
      longitude: 4.542,
      recognitionRadiusMeters: 120,
      nearbyRadiusMeters: 420,
    });

    // ~60m north -> At
    const atResult = recognizeLandmarksForPoint([8.49654, 4.542], [junction]);
    assert.equal(atResult.status, 'at');
    assert.equal(atResult.primary?.displayLabel, 'At Central Roundabout');

    // ~240m north -> Near
    const nearResult = recognizeLandmarksForPoint([8.49815, 4.542], [junction]);
    assert.equal(nearResult.status, 'near');
    assert.equal(nearResult.primary?.displayLabel, 'Near Central Roundabout');

    // ~1.5km north -> none (ordinary map-selected location retained)
    const farResult = recognizeLandmarksForPoint([8.51, 4.542], [junction]);
    assert.equal(farResult.status, 'none');
    assert.equal(farResult.primary, null);
    assert.equal(farResult.candidates.length, 0);
  });

  it('returns multiple plausible candidates and lets customer choose or keep ordinary map pin', () => {
    const landmarks: CustomerDestinationOption[] = [
      createLandmark({
        id: 'lm-a',
        name: 'North Market Gate',
        landmarkType: 'market',
        latitude: 8.49,
        longitude: 4.56,
        recognitionRadiusMeters: 150,
        nearbyRadiusMeters: 450,
      }),
      createLandmark({
        id: 'lm-b',
        name: 'Central Motor Park',
        landmarkType: 'transit',
        latitude: 8.491,
        longitude: 4.5604,
        recognitionRadiusMeters: 150,
        nearbyRadiusMeters: 450,
      }),
    ];

    const customerCoords: [number, number] = [8.4905, 4.5602];
    const result = recognizeLandmarksForPoint(customerCoords, landmarks);

    assert.equal(result.isAmbiguous, true);
    assert.equal(result.candidates.length, 2);

    // Auto default picks primary
    const autoMatch = resolveSelectedRecognitionMatch(result, undefined);
    assert.equal(autoMatch?.landmark.id, result.primary?.landmark.id);

    // Customer explicitly switches to second plausible candidate
    const chosenSecond = resolveSelectedRecognitionMatch(
      result,
      result.candidates[1].landmark.id
    );
    assert.equal(chosenSecond?.landmark.id, result.candidates[1].landmark.id);

    // Customer explicitly chooses to keep ordinary map location only (null)
    const keptPinOnly = resolveSelectedRecognitionMatch(result, null);
    assert.equal(keptPinOnly, null);
  });

  it('enforces sensible category radii defaults when explicit radii are omitted', () => {
    const campusRadii = getEffectiveRecognitionRadii({
      name: 'Polytechnic Main Gate',
      landmarkType: 'campus',
    });
    const junctionRadii = getEffectiveRecognitionRadii({
      name: 'Challenge Junction',
      landmarkType: 'junction',
    });

    assert.ok(campusRadii.recognitionRadiusMeters > junctionRadii.recognitionRadiusMeters);
    assert.ok(campusRadii.nearbyRadiusMeters > campusRadii.recognitionRadiusMeters);
  });
});

describe('Scalable landmarks (20+ per zone) & collision-avoidant map placards', () => {
  // Build 40 verified landmarks across 2 service zones (20 per zone)
  const fortyLandmarks: CustomerDestinationOption[] = Array.from({ length: 40 }, (_, i) => {
    const zoneIndex = i < 20 ? 1 : 2;
    const localIdx = i % 20;
    const types = ['campus', 'market', 'junction', 'transit', 'health', 'civic'];
    return createLandmark({
      id: `lm-${zoneIndex}-${localIdx + 1}`,
      name: `Landmark ${zoneIndex}-${localIdx + 1} ${types[localIdx % types.length]}`,
      zoneId: `zone-${zoneIndex}`,
      zoneName: zoneIndex === 1 ? 'Zone North' : 'Zone South',
      landmarkType: types[localIdx % types.length],
      addressNote: `Block ${localIdx + 1}, Avenue ${zoneIndex}`,
      latitude: 8.47 + zoneIndex * 0.015 + (localIdx % 5) * 0.0022,
      longitude: 4.54 + Math.floor(localIdx / 5) * 0.0032,
      popularityRank: localIdx + 1,
    });
  });

  it('paginates, filters by zone/category/search, and ranks nearby for 20+ landmarks per zone', () => {
    const initialPage = filterAndRankScalableLandmarks(fortyLandmarks, {
      zoneId: 'zone-1',
      filterMode: 'popular',
      limit: 6,
    });

    assert.equal(initialPage.totalMatching, 20);
    assert.equal(initialPage.items.length, 6);
    assert.equal(initialPage.hasMore, true);
    assert.equal(initialPage.zoneCounts['zone-1'], 20);
    assert.equal(initialPage.zoneCounts['zone-2'], 20);
    assert.equal(initialPage.items[0].landmark.id, 'lm-1-1');

    const searchResult = filterAndRankScalableLandmarks(fortyLandmarks, {
      query: 'Landmark 2-14',
      limit: 6,
    });
    assert.equal(searchResult.items.length, 1);
    assert.equal(searchResult.items[0].landmark.id, 'lm-2-14');

    const nearbyResult = filterAndRankScalableLandmarks(fortyLandmarks, {
      referenceCoords: [8.5002, 4.5496],
      filterMode: 'nearby',
      limit: 4,
    });
    assert.equal(nearbyResult.items.length, 4);
    assert.ok(nearbyResult.items[0].distanceMeters !== null);
    assert.ok(
      (nearbyResult.items[0].distanceMeters ?? Infinity) <=
        (nearbyResult.items[1].distanceMeters ?? Infinity)
    );
  });

  it('renders unselected landmarks as quiet hoverable dots and reserves full placards for active pickup/destination', () => {
    // Before any pickup or destination is selected, zero full placards should appear
    const beforeSelection = selectVisibleMapPlacards(fortyLandmarks, {
      zoom: 13,
      isMobile: true,
    });
    assert.ok(beforeSelection.length <= 6, 'Mobile overview must stay uncluttered (<= 6)');
    assert.ok(
      beforeSelection.every((p) => p.tier === 'dot' && p.showFullLabel === false),
      'Unselected landmarks must render as quiet dots until hovered or selected'
    );

    // Once a pickup or destination is recognized/selected, only those show full placards
    const withActiveSelection = selectVisibleMapPlacards(fortyLandmarks, {
      zoom: 15,
      isMobile: false,
      recognizedLandmarkIds: ['lm-1-5'],
      selectedLandmarkIds: ['lm-1-12'],
    });

    assert.ok(withActiveSelection.length <= 20, 'Desktop zoomed map must respect cap');
    const fullPlacards = withActiveSelection.filter((p) => p.showFullLabel);
    assert.equal(fullPlacards.length, 2);
    assert.ok(fullPlacards.some((p) => p.id === 'lm-1-5' && p.tier === 'recognized'));
    assert.ok(fullPlacards.some((p) => p.id === 'lm-1-12' && p.tier === 'recognized'));
    assert.ok(
      withActiveSelection
        .filter((p) => p.id !== 'lm-1-5' && p.id !== 'lm-1-12')
        .every((p) => p.tier === 'dot' && p.showFullLabel === false)
    );
  });

  it('generates compact placard identity metadata cleanly', () => {
    const placard = getLandmarkPlacardMeta({
      name: 'University of Ilorin Main Gate Entrance',
      landmarkType: 'campus',
    });
    assert.equal(placard.category, 'campus');
    assert.ok(placard.shortLabel.length <= 24);
    assert.equal(placard.monogram.length, 2);
  });
});

describe('Proposed migration 0018 (review-only, not auto-applied)', () => {
  it('exists under supabase/proposed-migrations with idempotent non-destructive SQL', () => {
    const migrationPath = path.join(
      process.cwd(),
      'supabase/proposed-migrations/0018_landmark_recognition_and_placards.sql'
    );
    assert.ok(fs.existsSync(migrationPath), 'Proposed migration 0018 must exist for review');

    const sql = fs.readFileSync(migrationPath, 'utf8');
    assert.match(sql, /ALTER TABLE public\.landmarks/i);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS boundary_geojson JSONB/i);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS recognition_radius_meters INTEGER/i);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS nearby_radius_meters INTEGER/i);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS popularity_rank INTEGER/i);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS placard_short_label TEXT/i);
    assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i);
    assert.doesNotMatch(sql, /\bTRUNCATE\b/i);
  });
});
