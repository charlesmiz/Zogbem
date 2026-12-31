import {
  computeGeoJsonCentroid,
  isPointInGeoJsonPolygon,
  isValidCoordinatePair,
} from '@/lib/marketplace/geo';
import type { CustomerDestinationOption } from '@/components/customer/types';
import type { LandmarkRecord, ZoneRecord } from '@/types/database';

/**
 * Minimal public-safe representation of an active ZOGBEM service zone
 * (`public.zones` where `is_active = TRUE`). Never exposes admin metadata,
 * audit fields, or inactive zones.
 */
export interface CustomerActiveServiceZone {
  id: string;
  code: string;
  name: string;
  pilotAreaCode: string;
  boundaryGeoJson: Record<string, unknown> | null;
  centroid: { latitude: number; longitude: number } | null;
}

export interface CustomerCoverageCatalogData {
  pilotAreas: string[];
  zones: CustomerActiveServiceZone[];
  destinations: CustomerDestinationOption[];
}

export type CustomerCoverageLoadResult =
  | { ok: true; data: CustomerCoverageCatalogData }
  | { ok: false; error: string };

export interface ServiceZoneVisualStyle {
  stroke: string;
  fill: string;
}

const CUSTOMER_ZONE_PALETTE: readonly ServiceZoneVisualStyle[] = [
  { stroke: '#0F766E', fill: '#14B8A6' },
  { stroke: '#1D4ED8', fill: '#3B82F6' },
  { stroke: '#B45309', fill: '#F59E0B' },
  { stroke: '#7E22CE', fill: '#A855F7' },
  { stroke: '#BE123C', fill: '#F43F5E' },
  { stroke: '#0F2A43', fill: '#1E40AF' },
];

export function getServiceZoneVisualStyle(index: number): ServiceZoneVisualStyle {
  const safeIndex = Math.abs(index) % CUSTOMER_ZONE_PALETTE.length;
  return CUSTOMER_ZONE_PALETTE[safeIndex];
}

/**
 * Escapes untrusted strings before interpolation into Leaflet divIcon HTML.
 */
export function escapeMapHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function parseGeoJsonRingToLeafletLatLngs(ring: unknown): Array<[number, number]> | null {
  if (!Array.isArray(ring) || ring.length < 3) return null;

  const coords: Array<[number, number]> = [];
  for (const pt of ring) {
    if (!Array.isArray(pt) || pt.length < 2) return null;
    const lng = pt[0];
    const lat = pt[1];
    if (!isValidCoordinatePair(lat, lng)) return null;
    coords.push([lat as number, lng as number]);
  }

  // Require at least 3 distinct vertices so degenerate rings are skipped
  const distinctKeys = new Set(
    coords.map(([lat, lng]) => `${lat.toFixed(6)},${lng.toFixed(6)}`)
  );
  if (distinctKeys.size < 3) return null;

  return coords;
}

function parsePolygonRingsToLeaflet(
  rings: unknown
): Array<Array<[number, number]>> | null {
  if (!Array.isArray(rings) || rings.length === 0) return null;
  const outer = parseGeoJsonRingToLeafletLatLngs(rings[0]);
  if (!outer) return null;

  const parsedRings: Array<Array<[number, number]>> = [outer];
  for (let i = 1; i < rings.length; i++) {
    const hole = parseGeoJsonRingToLeafletLatLngs(rings[i]);
    if (hole) {
      parsedRings.push(hole);
    }
  }
  return parsedRings;
}

/**
 * Converts a GeoJSON Polygon, MultiPolygon, Feature, or FeatureCollection
 * (`[lng, lat]` coordinate order) into Leaflet-ready polygon ring arrays
 * (`polygon -> ring -> [lat, lng]`, preserving interior holes).
 * Invalid or malformed geometries safely return an empty array.
 */
export function extractServiceZoneLeafletPolygons(
  geojson: Record<string, unknown> | null | undefined
): Array<Array<Array<[number, number]>>> {
  if (!geojson || typeof geojson !== 'object') return [];

  const type = geojson.type;
  if (type === 'Feature' && geojson.geometry && typeof geojson.geometry === 'object') {
    return extractServiceZoneLeafletPolygons(
      geojson.geometry as Record<string, unknown>
    );
  }

  if (type === 'FeatureCollection' && Array.isArray(geojson.features)) {
    const result: Array<Array<Array<[number, number]>>> = [];
    for (const feature of geojson.features) {
      if (feature && typeof feature === 'object') {
        result.push(
          ...extractServiceZoneLeafletPolygons(feature as Record<string, unknown>)
        );
      }
    }
    return result;
  }

  if (type === 'Polygon') {
    const parsed = parsePolygonRingsToLeaflet(geojson.coordinates);
    return parsed ? [parsed] : [];
  }

  if (type === 'MultiPolygon' && Array.isArray(geojson.coordinates)) {
    const polygons: Array<Array<Array<[number, number]>>> = [];
    for (const polygonRings of geojson.coordinates) {
      const parsed = parsePolygonRingsToLeaflet(polygonRings);
      if (parsed) {
        polygons.push(parsed);
      }
    }
    return polygons;
  }

  return [];
}

/**
 * Validates and normalizes stored `boundary_geojson` to a minimal Polygon or
 * MultiPolygon object suitable for public customer rendering, or returns `null`
 * if malformed/unusable.
 */
export function normalizePublicZoneBoundaryGeoJson(
  raw: unknown
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const target =
    record.type === 'Feature' &&
    record.geometry &&
    typeof record.geometry === 'object'
      ? (record.geometry as Record<string, unknown>)
      : record;

  if (target.type !== 'Polygon' && target.type !== 'MultiPolygon') {
    return null;
  }

  const parsedPolygons = extractServiceZoneLeafletPolygons(target);
  if (parsedPolygons.length === 0) {
    return null;
  }

  return {
    type: target.type,
    coordinates: target.coordinates,
  };
}

/**
 * Computes combined Leaflet bounding box `[[minLat, minLng], [maxLat, maxLng]]`
 * framing all active service zones. Returns `null` if no active zones have
 * valid boundary coordinates or centroids.
 */
export function computeActiveZonesBounds(
  zones: readonly Pick<CustomerActiveServiceZone, 'boundaryGeoJson' | 'centroid'>[]
): [[number, number], [number, number]] | null {
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  let minLng = Number.POSITIVE_INFINITY;
  let maxLng = Number.NEGATIVE_INFINITY;
  let hasPoints = false;

  const includePoint = (lat: number, lng: number) => {
    if (!isValidCoordinatePair(lat, lng)) return;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    hasPoints = true;
  };

  for (const zone of zones) {
    const polygons = extractServiceZoneLeafletPolygons(zone.boundaryGeoJson);
    if (polygons.length > 0) {
      for (const polygon of polygons) {
        for (const ring of polygon) {
          for (const [lat, lng] of ring) {
            includePoint(lat, lng);
          }
        }
      }
    } else if (zone.centroid) {
      includePoint(zone.centroid.latitude, zone.centroid.longitude);
    }
  }

  if (!hasPoints) return null;
  return [
    [minLat, minLng],
    [maxLat, maxLng],
  ];
}

/**
 * Computes a deterministic structural signature for a list of active zones
 * so client map layers can accurately detect activation, deactivation,
 * rename, or boundary edits.
 */
export function computeActiveZonesSignature(
  zones: readonly CustomerActiveServiceZone[]
): string {
  return zones
    .map((z) => {
      const polygons = extractServiceZoneLeafletPolygons(z.boundaryGeoJson);
      const firstPt = polygons[0]?.[0]?.[0];
      const vertexCount = polygons.reduce(
        (acc, poly) => acc + poly.reduce((rAcc, ring) => rAcc + ring.length, 0),
        0
      );
      return [
        z.id,
        z.code,
        z.name,
        polygons.length,
        vertexCount,
        firstPt ? `${firstPt[0].toFixed(5)},${firstPt[1].toFixed(5)}` : 'none',
      ].join(':');
    })
    .join('|');
}

/**
 * Formats a concise, honest customer-facing summary of active service zones.
 * Never invents or falls back to a hardcoded zone name when none are active.
 */
export function formatActiveCoverageSummary(
  zones: readonly Pick<CustomerActiveServiceZone, 'name'>[]
): string {
  if (zones.length === 0) {
    return 'No active service zones';
  }
  if (zones.length === 1) {
    return zones[0].name;
  }
  if (zones.length === 2) {
    return `${zones[0].name} & ${zones[1].name}`;
  }
  return `${zones[0].name} + ${zones.length - 1} more zones`;
}

/**
 * Resolves which active service zone contains a Leaflet `[latitude, longitude]`
 * pickup pin using deterministic GeoJSON polygon membership (matching server-side
 * `resolveActiveZoneForPoint` ordering by `code`).
 */
export function findActiveZoneForPickup(
  coords: [number, number] | null | undefined,
  zones: readonly CustomerActiveServiceZone[]
): CustomerActiveServiceZone | null {
  if (!coords || !isValidCoordinatePair(coords[0], coords[1])) {
    return null;
  }
  const ordered = [...zones]
    .filter((z) => z.boundaryGeoJson !== null)
    .sort((a, b) => a.code.localeCompare(b.code));

  const point = { latitude: coords[0], longitude: coords[1] };
  for (const zone of ordered) {
    if (isPointInGeoJsonPolygon(point, zone.boundaryGeoJson)) {
      return zone;
    }
  }
  return null;
}

type PublicZoneRow = Pick<
  ZoneRecord,
  'id' | 'pilot_area_code' | 'code' | 'name' | 'boundary_geojson' | 'is_active'
>;

type PublicLandmarkRow = Pick<
  LandmarkRecord,
  | 'id'
  | 'zone_id'
  | 'name'
  | 'slug'
  | 'landmark_type'
  | 'address_note'
  | 'latitude'
  | 'longitude'
  | 'is_verified'
  | 'is_active'
>;

interface MinimalQueryBuilder<T> {
  select: (columns: string) => MinimalQueryBuilder<T>;
  eq: (column: string, value: unknown) => MinimalQueryBuilder<T>;
  order: (
    column: string,
    options?: { ascending?: boolean }
  ) => Promise<{ data: T[] | null; error: { message?: string } | null }>;
}

export interface CustomerCoverageSupabaseClient {
  from: (table: string) => MinimalQueryBuilder<unknown>;
}

/**
 * Loads live customer-facing service coverage directly from `public.zones`
 * (`is_active = TRUE`) and verified `public.landmarks` (`is_verified = TRUE`,
 * `is_active = TRUE`) using an ordinary anon/session Supabase client
 * (RLS enforced; zero `service_role`; zero hardcoded fallback zones).
 */
export async function loadCustomerCoverageCatalogWithClient(
  supabase: CustomerCoverageSupabaseClient,
  options?: { includeLandmarks?: boolean }
): Promise<CustomerCoverageLoadResult> {
  const includeLandmarks = options?.includeLandmarks !== false;

  const [zonesRes, landmarksRes] = await Promise.all([
    supabase
      .from('zones')
      .select('id, pilot_area_code, code, name, boundary_geojson, is_active')
      .eq('is_active', true)
      .order('name', { ascending: true }),
    includeLandmarks
      ? supabase
          .from('landmarks')
          .select(
            'id, zone_id, name, slug, landmark_type, address_note, latitude, longitude, is_verified, is_active'
          )
          .eq('is_verified', true)
          .eq('is_active', true)
          .order('name', { ascending: true })
      : Promise.resolve({ data: [] as unknown[], error: null }),
  ]);

  if (zonesRes.error || landmarksRes.error) {
    return {
      ok: false,
      error: 'Unable to load active service zones and verified destinations.',
    };
  }

  // Defensive active-only filter in addition to SQL .eq('is_active', true) + RLS
  const rawZones = ((zonesRes.data ?? []) as PublicZoneRow[]).filter(
    (z) => z.is_active === true
  );

  const zones: CustomerActiveServiceZone[] = rawZones.map((z) => {
    const normalizedBoundary = normalizePublicZoneBoundaryGeoJson(z.boundary_geojson);
    return {
      id: z.id,
      code: z.code,
      name: z.name,
      pilotAreaCode: z.pilot_area_code,
      boundaryGeoJson: normalizedBoundary,
      centroid: computeGeoJsonCentroid(normalizedBoundary),
    };
  });

  const activeZoneMap = new Map(zones.map((z) => [z.id, z]));

  const destinations: CustomerDestinationOption[] = includeLandmarks
    ? ((landmarksRes.data ?? []) as PublicLandmarkRow[])
        .filter(
          (lm) =>
            lm.is_verified === true &&
            lm.is_active === true &&
            activeZoneMap.has(lm.zone_id)
        )
        .map((lm) => {
          const zone = activeZoneMap.get(lm.zone_id)!;
          return {
            id: lm.id,
            name: lm.name,
            slug: lm.slug,
            zoneId: lm.zone_id,
            zoneName: zone.name,
            pilotAreaCode: zone.pilotAreaCode,
            landmarkType: lm.landmark_type,
            addressNote: lm.address_note,
            latitude: Number(lm.latitude),
            longitude: Number(lm.longitude),
          };
        })
    : [];

  const pilotAreas = Array.from(
    new Set(
      zones
        .map((z) => z.pilotAreaCode.trim())
        .filter((code) => code.length > 0)
    )
  ).sort();

  return {
    ok: true,
    data: {
      pilotAreas,
      zones,
      destinations,
    },
  };
}


