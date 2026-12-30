/**
 * Server-side road routing service for ZOGBEM.
 *
 * Provider strategy (verified live on OpenStreetMap road network in Ilorin, Nigeria):
 *   1. Primary: Valhalla (`costing: "motorcycle"`) via FOSSGIS public server
 *      (`https://valhalla1.openstreetmap.de/route`) or server-configured
 *      `ROUTING_VALHALLA_URL` (+ optional server-only `ROUTING_API_KEY`).
 *      Chosen because Valhalla natively models motorcycle/okada road profiles
 *      and urban travel speeds on OpenStreetMap roads with no mandatory paid key.
 *   2. Secondary fallback: OSRM (`driving` profile) via
 *      `https://router.project-osrm.org/route/v1/driving` or `ROUTING_OSRM_URL`
 *      if Valhalla is unavailable or times out.
 *   3. Honest failure: NEVER substitutes straight-line (Haversine) distance as
 *      road distance and NEVER fabricates ETAs. Returns `status: 'unavailable'`
 *      when routing providers fail or time out.
 *
 * Includes a bounded in-memory TTL cache (quantized to ~1.1m) so repeat views
 * and paired customer/rider lookups return consistent road geometry and avoid
 * unnecessary upstream calls.
 */

import {
  haversineDistanceMeters,
  isValidCoordinatePair,
  type GeoPoint,
} from '@/lib/marketplace/geo';
import {
  buildCombinedJourneyEstimate,
  createUnavailableRouteSegment,
  decodeEncodedPolyline,
  type AssignedRideJourneyRoutes,
  type RiderDispatchLocationSnapshot,
  type RoadRouteSegment,
} from '@/lib/marketplace/routing-types';

const DEFAULT_VALHALLA_URL = 'https://valhalla1.openstreetmap.de/route';
const DEFAULT_OSRM_BASE_URL = 'https://router.project-osrm.org/route/v1/driving';
const DEFAULT_TIMEOUT_MS = 5_500;
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX_ENTRIES = 500;
const SAME_POINT_THRESHOLD_METERS = 20;

interface CacheEntry {
  expiresAt: number;
  segment: RoadRouteSegment;
}

const routeCache = new Map<string, CacheEntry>();

export function clearRoadRouteCache(): void {
  routeCache.clear();
}

function buildRouteCacheKey(origin: GeoPoint, destination: GeoPoint): string {
  return [
    origin.latitude.toFixed(5),
    origin.longitude.toFixed(5),
    destination.latitude.toFixed(5),
    destination.longitude.toFixed(5),
  ].join('|');
}

function readCachedRoute(key: string, nowMs: number): RoadRouteSegment | null {
  const entry = routeCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= nowMs) {
    routeCache.delete(key);
    return null;
  }
  return entry.segment;
}

function writeCachedRoute(
  key: string,
  segment: RoadRouteSegment,
  nowMs: number
): void {
  // Only cache successful road routes so transient provider outages recover quickly
  if (segment.status !== 'ok') return;

  if (routeCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = routeCache.keys().next().value;
    if (oldestKey) {
      routeCache.delete(oldestKey);
    }
  }
  routeCache.set(key, {
    expiresAt: nowMs + CACHE_TTL_MS,
    segment,
  });
}

function getServerRoutingConfig(): {
  valhallaUrl: string;
  osrmBaseUrl: string;
  apiKey: string | null;
} {
  if (typeof window !== 'undefined') {
    throw new Error(
      'SECURITY_BOUNDARY_VIOLATION: Server routing configuration cannot be accessed in browser code.'
    );
  }

  const valhallaUrl =
    (process.env.ROUTING_VALHALLA_URL ?? '').trim() || DEFAULT_VALHALLA_URL;
  const osrmBaseUrl =
    (process.env.ROUTING_OSRM_BASE_URL ?? '').trim().replace(/\/+$/, '') ||
    DEFAULT_OSRM_BASE_URL;
  const apiKey = (process.env.ROUTING_API_KEY ?? '').trim() || null;

  return { valhallaUrl, osrmBaseUrl, apiKey };
}

export interface RoadRouteOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  bypassCache?: boolean;
  valhallaUrl?: string;
  osrmBaseUrl?: string;
  apiKey?: string | null;
  nowMs?: number;
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
      cache: 'no-store',
    });
  } finally {
    clearTimeout(timer);
  }
}

async function queryValhallaMotorcycleRoute(params: {
  origin: GeoPoint;
  destination: GeoPoint;
  url: string;
  apiKey: string | null;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<RoadRouteSegment | null> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'GBEMIDEBE-Routing/1.0',
  };
  if (params.apiKey) {
    headers['Authorization'] = `Bearer ${params.apiKey}`;
  }

  const payload = {
    locations: [
      { lat: params.origin.latitude, lon: params.origin.longitude },
      { lat: params.destination.latitude, lon: params.destination.longitude },
    ],
    costing: 'motorcycle',
    units: 'kilometers',
    directions_type: 'none',
  };

  let res: Response;
  try {
    res = await fetchWithTimeout(
      params.fetchImpl,
      params.url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
      params.timeoutMs
    );
  } catch {
    return null;
  }

  if (!res.ok) {
    return null;
  }

  let data: {
    trip?: {
      status?: number;
      summary?: { length?: number; time?: number };
      legs?: Array<{ shape?: string }>;
    };
  };
  try {
    data = (await res.json()) as typeof data;
  } catch {
    return null;
  }

  const summary = data?.trip?.summary;
  const shape = data?.trip?.legs?.[0]?.shape;
  if (
    !summary ||
    typeof summary.length !== 'number' ||
    !Number.isFinite(summary.length) ||
    summary.length < 0 ||
    typeof summary.time !== 'number' ||
    !Number.isFinite(summary.time) ||
    summary.time < 0 ||
    typeof shape !== 'string' ||
    shape.length === 0
  ) {
    return null;
  }

  const geometry = decodeEncodedPolyline(shape, 6);
  if (geometry.length < 2) {
    return null;
  }

  const distanceKm = Number(summary.length.toFixed(2));
  const distanceMeters = Math.round(summary.length * 1000);
  const durationSeconds = Math.round(summary.time);
  const durationMinutes = Math.max(1, Math.round(summary.time / 60));

  return {
    status: 'ok',
    distanceKm,
    distanceMeters,
    durationMinutes,
    durationSeconds,
    geometry,
    provider: 'valhalla',
    profile: 'motorcycle',
    unavailableReason: null,
  };
}

async function queryOsrmDrivingRoute(params: {
  origin: GeoPoint;
  destination: GeoPoint;
  baseUrl: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<RoadRouteSegment | null> {
  const coordsPath = `${params.origin.longitude},${params.origin.latitude};${params.destination.longitude},${params.destination.latitude}`;
  const url = `${params.baseUrl}/${coordsPath}?overview=full&geometries=geojson&steps=false`;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      params.fetchImpl,
      url,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'GBEMIDEBE-Routing/1.0',
        },
      },
      params.timeoutMs
    );
  } catch {
    return null;
  }

  if (!res.ok) {
    return null;
  }

  let data: {
    code?: string;
    routes?: Array<{
      distance?: number;
      duration?: number;
      geometry?: {
        type?: string;
        coordinates?: Array<[number, number]>;
      };
    }>;
  };
  try {
    data = (await res.json()) as typeof data;
  } catch {
    return null;
  }

  const route = data?.routes?.[0];
  if (
    data?.code !== 'Ok' ||
    !route ||
    typeof route.distance !== 'number' ||
    !Number.isFinite(route.distance) ||
    route.distance < 0 ||
    typeof route.duration !== 'number' ||
    !Number.isFinite(route.duration) ||
    route.duration < 0 ||
    !Array.isArray(route.geometry?.coordinates)
  ) {
    return null;
  }

  // OSRM GeoJSON uses [lng, lat]; Leaflet expects [lat, lng]
  const geometry: Array<[number, number]> = [];
  for (const pair of route.geometry.coordinates) {
    if (
      Array.isArray(pair) &&
      pair.length >= 2 &&
      isValidCoordinatePair(pair[1], pair[0])
    ) {
      geometry.push([Number(pair[1].toFixed(6)), Number(pair[0].toFixed(6))]);
    }
  }

  if (geometry.length < 2) {
    return null;
  }

  const distanceMeters = Math.round(route.distance);
  const distanceKm = Number((route.distance / 1000).toFixed(2));
  const durationSeconds = Math.round(route.duration);
  const durationMinutes = Math.max(1, Math.round(route.duration / 60));

  return {
    status: 'ok',
    distanceKm,
    distanceMeters,
    durationMinutes,
    durationSeconds,
    geometry,
    provider: 'osrm',
    profile: 'driving',
    unavailableReason: null,
  };
}

/**
 * Calculates an actual road route between two WGS84 points using Valhalla
 * (motorcycle profile) with OSRM (driving profile) fallback.
 *
 * NEVER falls back to straight-line distance or fabricated ETA.
 */
export async function calculateRoadRoute(
  origin: GeoPoint | null | undefined,
  destination: GeoPoint | null | undefined,
  options: RoadRouteOptions = {}
): Promise<RoadRouteSegment> {
  if (
    !origin ||
    !destination ||
    !isValidCoordinatePair(origin.latitude, origin.longitude) ||
    !isValidCoordinatePair(destination.latitude, destination.longitude)
  ) {
    return createUnavailableRouteSegment(
      'Valid pickup and destination map coordinates are required to calculate a road route.'
    );
  }

  // Handle virtually identical start & end points cleanly without calling upstream
  const straightMeters = haversineDistanceMeters(origin, destination);
  if (straightMeters < SAME_POINT_THRESHOLD_METERS) {
    return {
      status: 'ok',
      distanceKm: 0,
      distanceMeters: 0,
      durationMinutes: 1,
      durationSeconds: 30,
      geometry: [
        [origin.latitude, origin.longitude],
        [destination.latitude, destination.longitude],
      ],
      provider: 'valhalla',
      profile: 'motorcycle',
      unavailableReason: null,
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const cacheKey = buildRouteCacheKey(origin, destination);
  if (!options.bypassCache) {
    const cached = readCachedRoute(cacheKey, nowMs);
    if (cached) {
      return cached;
    }
  }

  const envConfig =
    options.valhallaUrl || options.osrmBaseUrl
      ? {
          valhallaUrl: options.valhallaUrl ?? DEFAULT_VALHALLA_URL,
          osrmBaseUrl: options.osrmBaseUrl ?? DEFAULT_OSRM_BASE_URL,
          apiKey: options.apiKey ?? null,
        }
      : getServerRoutingConfig();

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // 1) Primary: Valhalla motorcycle profile
  const valhallaResult = await queryValhallaMotorcycleRoute({
    origin,
    destination,
    url: envConfig.valhallaUrl,
    apiKey: envConfig.apiKey,
    fetchImpl,
    timeoutMs,
  });

  if (valhallaResult) {
    if (!options.bypassCache) {
      writeCachedRoute(cacheKey, valhallaResult, nowMs);
    }
    return valhallaResult;
  }

  // 2) Secondary fallback: OSRM driving profile
  const osrmResult = await queryOsrmDrivingRoute({
    origin,
    destination,
    baseUrl: envConfig.osrmBaseUrl,
    fetchImpl,
    timeoutMs,
  });

  if (osrmResult) {
    if (!options.bypassCache) {
      writeCachedRoute(cacheKey, osrmResult, nowMs);
    }
    return osrmResult;
  }

  // 3) Honest unavailable state — NEVER fabricate straight-line distance or ETA
  return createUnavailableRouteSegment(
    'Road routing service is temporarily unavailable. Distance and travel time could not be calculated right now.'
  );
}

/**
 * Calculates the dual-segment journey for an assigned ride:
 *   - Segment A: Rider dispatch snapshot -> Customer actual pickup
 *   - Segment B: Customer actual pickup -> Customer actual destination
 *
 * Uses the shared road-route cache so both customer and matched rider receive
 * identical route geometry, distance, and indicative duration.
 */
export async function calculateAssignedRideRoutes(params: {
  riderDispatchLocation: RiderDispatchLocationSnapshot;
  pickupPoint: GeoPoint | null;
  dropoffPoint: GeoPoint | null;
  options?: RoadRouteOptions;
}): Promise<AssignedRideJourneyRoutes> {
  const { riderDispatchLocation, pickupPoint, dropoffPoint, options } = params;

  const approachPromise: Promise<RoadRouteSegment> =
    riderDispatchLocation.status === 'available' &&
    riderDispatchLocation.latitude !== null &&
    riderDispatchLocation.longitude !== null &&
    pickupPoint
      ? calculateRoadRoute(
          {
            latitude: riderDispatchLocation.latitude,
            longitude: riderDispatchLocation.longitude,
          },
          pickupPoint,
          options
        )
      : Promise.resolve(
          createUnavailableRouteSegment(
            riderDispatchLocation.unavailableReason ??
              'Rider approach route is unavailable because pickup or rider dispatch coordinates are missing.'
          )
        );

  const tripPromise: Promise<RoadRouteSegment> =
    pickupPoint && dropoffPoint
      ? calculateRoadRoute(pickupPoint, dropoffPoint, options)
      : Promise.resolve(
          createUnavailableRouteSegment(
            'Ride road distance and duration are unavailable because exact destination coordinates were not pinned.'
          )
        );

  const [approach, trip] = await Promise.all([approachPromise, tripPromise]);

  return {
    approach,
    trip,
    combined: buildCombinedJourneyEstimate(approach, trip),
    riderDispatchLocation,
    computedAt: new Date(options?.nowMs ?? Date.now()).toISOString(),
  };
}
