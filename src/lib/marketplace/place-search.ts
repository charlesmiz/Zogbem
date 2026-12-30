import { BRAND_CONFIG } from '@/config/brand';
import type {
  CustomerActiveServiceZone,
  CustomerDestinationOption,
  CustomerRideDraft,
} from '@/components/customer/types';
import { findActiveZoneForPickup } from '@/lib/marketplace/customer-coverage';

export const GEOAPIFY_AUTOCOMPLETE_ENDPOINT =
  'https://api.geoapify.com/v1/geocode/autocomplete';
export const PLACE_SEARCH_MIN_CHARS = 3;
export const PLACE_SEARCH_MAX_QUERY_LENGTH = 120;
export const PLACE_SEARCH_MAX_EXTERNAL_RESULTS = 6;
export const PLACE_SEARCH_LOCAL_SUFFICIENCY_THRESHOLD = 4;
export const PLACE_SEARCH_TIMEOUT_MS = 4500;
export const GEOAPIFY_ATTRIBUTION_URL = 'https://www.geoapify.com/';

export type CustomerPlaceSuggestionSource = 'verified_landmark' | 'geoapify';

export interface CustomerPlaceSuggestion {
  id: string;
  source: CustomerPlaceSuggestionSource;
  name: string;
  subtitle: string;
  formattedAddress: string;
  latitude: number | null;
  longitude: number | null;
  landmarkId: string | null;
  zoneId: string | null;
  zoneName: string | null;
}

export interface GeoapifyFetchResult {
  ok: boolean;
  results: CustomerPlaceSuggestion[];
  degraded?: boolean;
}

export function isValidWgs84Coordinates(
  latitude: unknown,
  longitude: unknown
): boolean {
  if (typeof latitude !== 'number' || typeof longitude !== 'number') {
    return false;
  }
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return false;
  }
  return (
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

/**
 * Converts ZOGBEM's `[latitude, longitude]` map center into Geoapify's
 * required `proximity:${longitude},${latitude}` bias parameter format.
 */
export function formatGeoapifyProximityBias(
  center: readonly [number, number] = BRAND_CONFIG.pilotArea.defaultMapViewport.center
): string {
  const [latitude, longitude] = center;
  return `proximity:${longitude},${latitude}`;
}

export function buildGeoapifyAutocompleteUrl(
  query: string,
  apiKey: string,
  options?: {
    center?: readonly [number, number];
    limit?: number;
  }
): string {
  const trimmed = query.trim().slice(0, PLACE_SEARCH_MAX_QUERY_LENGTH);
  const limit = Math.max(
    1,
    Math.min(
      PLACE_SEARCH_MAX_EXTERNAL_RESULTS,
      options?.limit ?? PLACE_SEARCH_MAX_EXTERNAL_RESULTS
    )
  );
  const url = new URL(GEOAPIFY_AUTOCOMPLETE_ENDPOINT);
  url.searchParams.set('text', trimmed);
  url.searchParams.set('filter', 'countrycode:ng');
  url.searchParams.set(
    'bias',
    formatGeoapifyProximityBias(
      options?.center ?? BRAND_CONFIG.pilotArea.defaultMapViewport.center
    )
  );
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('format', 'json');
  url.searchParams.set('apiKey', apiKey);
  return url.toString();
}

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function extractGeoapifyRecords(payload: unknown): Record<string, unknown>[] {
  if (!payload || typeof payload !== 'object') {
    return [];
  }
  const obj = payload as Record<string, unknown>;
  if (Array.isArray(obj.results)) {
    return obj.results.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === 'object'
    );
  }
  if (Array.isArray(obj.features)) {
    return obj.features
      .map((feature): Record<string, unknown> | null => {
        if (!feature || typeof feature !== 'object') return null;
        const f = feature as Record<string, unknown>;
        const props =
          f.properties && typeof f.properties === 'object'
            ? (f.properties as Record<string, unknown>)
            : {};
        const geom =
          f.geometry && typeof f.geometry === 'object'
            ? (f.geometry as Record<string, unknown>)
            : null;
        const coords =
          geom && Array.isArray(geom.coordinates) ? geom.coordinates : null;
        const lon =
          typeof props.lon === 'number'
            ? props.lon
            : coords && typeof coords[0] === 'number'
              ? coords[0]
              : undefined;
        const lat =
          typeof props.lat === 'number'
            ? props.lat
            : coords && typeof coords[1] === 'number'
              ? coords[1]
              : undefined;
        return { ...props, lat, lon };
      })
      .filter((item): item is Record<string, unknown> => item !== null);
  }
  return [];
}

export function normalizeGeoapifyResults(
  payload: unknown,
  maxResults = PLACE_SEARCH_MAX_EXTERNAL_RESULTS
): CustomerPlaceSuggestion[] {
  const cap = Math.max(
    1,
    Math.min(PLACE_SEARCH_MAX_EXTERNAL_RESULTS, maxResults)
  );
  const rawRecords = extractGeoapifyRecords(payload);
  const normalized: CustomerPlaceSuggestion[] = [];
  const seenKeys = new Set<string>();

  for (let index = 0; index < rawRecords.length; index += 1) {
    if (normalized.length >= cap) {
      break;
    }

    const record = rawRecords[index];
    const lat =
      typeof record.lat === 'number'
        ? record.lat
        : typeof record.lat === 'string' && record.lat.trim() !== ''
          ? Number(record.lat)
          : NaN;
    const lon =
      typeof record.lon === 'number'
        ? record.lon
        : typeof record.lon === 'string' && record.lon.trim() !== ''
          ? Number(record.lon)
          : NaN;

    if (!isValidWgs84Coordinates(lat, lon)) {
      continue;
    }

    const addressLine1 = cleanString(record.address_line1);
    const addressLine2 = cleanString(record.address_line2);
    const formatted = cleanString(record.formatted);
    const nameField = cleanString(record.name);
    const street = cleanString(record.street);
    const suburb = cleanString(record.suburb) || cleanString(record.district);
    const city = cleanString(record.city) || cleanString(record.county);
    const state = cleanString(record.state);

    const primaryName =
      nameField || addressLine1 || street || suburb || formatted;
    if (!primaryName) {
      continue;
    }

    const localityParts = [suburb, city, state].filter(
      (part, idx, arr) =>
        Boolean(part) &&
        part.toLowerCase() !== primaryName.toLowerCase() &&
        arr.findIndex((p) => p.toLowerCase() === part.toLowerCase()) === idx
    );

    const subtitle =
      (addressLine2 && addressLine2.toLowerCase() !== primaryName.toLowerCase()
        ? addressLine2
        : localityParts.join(', ')) ||
      (formatted && formatted.toLowerCase() !== primaryName.toLowerCase()
        ? formatted
        : 'Ilorin, Nigeria');

    const formattedAddress =
      formatted ||
      (subtitle && subtitle.toLowerCase() !== primaryName.toLowerCase()
        ? `${primaryName}, ${subtitle}`
        : primaryName);

    const dedupeKey = `${primaryName.toLowerCase()}|${lat.toFixed(4)}|${lon.toFixed(4)}`;
    if (seenKeys.has(dedupeKey)) {
      continue;
    }
    seenKeys.add(dedupeKey);

    const placeId = cleanString(record.place_id) || `geo-${index}-${lat.toFixed(5)}-${lon.toFixed(5)}`;

    normalized.push({
      id: `geoapify:${placeId}`,
      source: 'geoapify',
      name: primaryName,
      subtitle,
      formattedAddress,
      latitude: lat,
      longitude: lon,
      landmarkId: null,
      zoneId: null,
      zoneName: null,
    });
  }

  return normalized;
}

export function searchLocalVerifiedLandmarks(
  query: string,
  verifiedDestinations: CustomerDestinationOption[],
  maxResults = PLACE_SEARCH_MAX_EXTERNAL_RESULTS
): CustomerPlaceSuggestion[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery || verifiedDestinations.length === 0) {
    return [];
  }

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);

  const scored = verifiedDestinations
    .map((dest) => {
      const nameLower = dest.name.toLowerCase();
      const zoneLower = dest.zoneName.toLowerCase();
      const addressLower = (dest.addressNote ?? '').toLowerCase();
      const combined = `${nameLower} ${zoneLower} ${addressLower}`;

      const matchesWhole =
        nameLower.includes(normalizedQuery) ||
        zoneLower.includes(normalizedQuery) ||
        addressLower.includes(normalizedQuery);
      const matchesAllTokens =
        tokens.length > 1 && tokens.every((token) => combined.includes(token));

      if (!matchesWhole && !matchesAllTokens) {
        return null;
      }

      let score = 0;
      if (nameLower === normalizedQuery) {
        score = 100;
      } else if (nameLower.startsWith(normalizedQuery)) {
        score = 80;
      } else if (nameLower.includes(normalizedQuery)) {
        score = 60;
      } else if (zoneLower.startsWith(normalizedQuery)) {
        score = 45;
      } else if (zoneLower.includes(normalizedQuery)) {
        score = 35;
      } else if (addressLower.includes(normalizedQuery)) {
        score = 25;
      } else {
        score = 15;
      }

      const lat =
        typeof dest.latitude === 'number' &&
        typeof dest.longitude === 'number' &&
        isValidWgs84Coordinates(dest.latitude, dest.longitude)
          ? dest.latitude
          : null;
      const lon = lat !== null ? dest.longitude! : null;

      const subtitle = dest.addressNote
        ? `${dest.zoneName} · ${dest.addressNote}`
        : dest.zoneName;

      const suggestion: CustomerPlaceSuggestion = {
        id: `landmark:${dest.id}`,
        source: 'verified_landmark',
        name: dest.name,
        subtitle,
        formattedAddress: dest.addressNote
          ? `${dest.name}, ${dest.addressNote} (${dest.zoneName})`
          : `${dest.name} (${dest.zoneName})`,
        latitude: lat,
        longitude: lon,
        landmarkId: dest.id,
        zoneId: dest.zoneId,
        zoneName: dest.zoneName,
      };

      return { score, suggestion };
    })
    .filter(
      (entry): entry is { score: number; suggestion: CustomerPlaceSuggestion } =>
        entry !== null
    )
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.suggestion.name.localeCompare(b.suggestion.name);
    });

  return scored.slice(0, maxResults).map((entry) => entry.suggestion);
}

/**
 * Local-first rule: query external Geoapify autocomplete only when the query
 * meets the minimum length and local verified landmarks are insufficient.
 */
export function shouldQueryExternalPlaces(
  query: string,
  localResults: CustomerPlaceSuggestion[]
): boolean {
  if (query.trim().length < PLACE_SEARCH_MIN_CHARS) {
    return false;
  }
  return localResults.length < PLACE_SEARCH_LOCAL_SUFFICIENCY_THRESHOLD;
}

export async function fetchGeoapifyPlaces(
  query: string,
  options: {
    apiKey: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    center?: readonly [number, number];
    limit?: number;
  }
): Promise<GeoapifyFetchResult> {
  const trimmed = query.trim();
  if (trimmed.length < PLACE_SEARCH_MIN_CHARS) {
    return { ok: true, results: [] };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? PLACE_SEARCH_TIMEOUT_MS;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = buildGeoapifyAutocompleteUrl(trimmed, options.apiKey, {
      center: options.center,
      limit: options.limit,
    });

    const response = await fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      cache: 'no-store',
      signal: controller.signal,
    });

    if (!response.ok) {
      return { ok: false, results: [], degraded: true };
    }

    const payload = await response.json().catch(() => null);
    if (!payload) {
      return { ok: false, results: [], degraded: true };
    }

    return {
      ok: true,
      results: normalizeGeoapifyResults(
        payload,
        options.limit ?? PLACE_SEARCH_MAX_EXTERNAL_RESULTS
      ),
    };
  } catch {
    // Never log or expose API keys or upstream provider error details.
    return { ok: false, results: [], degraded: true };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Combines the customer's selected pickup place label and optional extra pickup
 * instructions into the existing privacy-protected `pickupNote` payload field
 * (revealed to riders only after mutual fare agreement).
 */
export function composePrivatePickupNote(
  pickupPlaceName: string | undefined | null,
  pickupNote: string | undefined | null
): string | undefined {
  const place = (pickupPlaceName ?? '').trim();
  const note = (pickupNote ?? '').trim();

  if (!place && !note) {
    return undefined;
  }
  if (!place) {
    return note.slice(0, 300);
  }
  if (!note) {
    return place.slice(0, 300);
  }
  if (note.toLowerCase() === place.toLowerCase()) {
    return place.slice(0, 300);
  }
  return `${place} — ${note}`.slice(0, 300);
}

/**
 * A typed but unselected search query must NEVER count as a confirmed
 * destination. Only a verified landmark, map/search coordinates, or an
 * active service zone confirms the destination.
 */
export function hasConfirmedDestination(
  draft: Pick<
    CustomerRideDraft,
    'destination' | 'destinationCoords' | 'destinationZoneId'
  >
): boolean {
  return Boolean(
    draft.destination || draft.destinationCoords || draft.destinationZoneId
  );
}

export function applyPickupPlaceSelection(
  prev: CustomerRideDraft,
  place: CustomerPlaceSuggestion,
  verifiedDestinations: CustomerDestinationOption[]
): CustomerRideDraft {
  const hasCoords =
    place.latitude !== null &&
    place.longitude !== null &&
    isValidWgs84Coordinates(place.latitude, place.longitude);

  if (place.source === 'verified_landmark' && place.landmarkId) {
    const landmark =
      verifiedDestinations.find((d) => d.id === place.landmarkId) ?? null;
    const coords: [number, number] | null = hasCoords
      ? [place.latitude!, place.longitude!]
      : landmark &&
          typeof landmark.latitude === 'number' &&
          typeof landmark.longitude === 'number'
        ? [landmark.latitude, landmark.longitude]
        : prev.pickupCoords;

    return {
      ...prev,
      pickupCoords: coords,
      pickupLandmarkId: place.landmarkId,
      pickupPlaceName: place.name,
      routePreview: null,
      guidance: null,
    };
  }

  return {
    ...prev,
    pickupCoords: hasCoords ? [place.latitude!, place.longitude!] : prev.pickupCoords,
    pickupLandmarkId: null,
    pickupPlaceName: place.name,
    routePreview: null,
    guidance: null,
  };
}

export function applyManualPickupPin(
  prev: CustomerRideDraft,
  coords: [number, number]
): CustomerRideDraft {
  return {
    ...prev,
    pickupCoords: coords,
    pickupLandmarkId: null,
    pickupPlaceName: '',
    routePreview: null,
    guidance: null,
  };
}

export function applyDestinationPlaceSelection(
  prev: CustomerRideDraft,
  place: CustomerPlaceSuggestion,
  verifiedDestinations: CustomerDestinationOption[],
  activeZones: CustomerActiveServiceZone[]
): CustomerRideDraft {
  const hasCoords =
    place.latitude !== null &&
    place.longitude !== null &&
    isValidWgs84Coordinates(place.latitude, place.longitude);

  if (place.source === 'verified_landmark' && place.landmarkId) {
    const landmark =
      verifiedDestinations.find((d) => d.id === place.landmarkId) ?? null;
    const coords: [number, number] | null = hasCoords
      ? [place.latitude!, place.longitude!]
      : landmark &&
          typeof landmark.latitude === 'number' &&
          typeof landmark.longitude === 'number'
        ? [landmark.latitude, landmark.longitude]
        : prev.destinationCoords ?? null;

    const matchedZone = coords
      ? findActiveZoneForPickup(coords, activeZones)
      : null;

    return {
      ...prev,
      destination: landmark,
      destinationZoneId: matchedZone?.id ?? landmark?.zoneId ?? place.zoneId ?? null,
      destinationCoords: coords,
      destinationLabel: place.name,
      guidance: null,
      routePreview: null,
    };
  }

  const coords: [number, number] | null = hasCoords
    ? [place.latitude!, place.longitude!]
    : null;
  const matchedZone = coords
    ? findActiveZoneForPickup(coords, activeZones)
    : null;

  return {
    ...prev,
    destination: null,
    destinationZoneId: matchedZone?.id ?? null,
    destinationCoords: coords,
    destinationLabel: place.formattedAddress || place.name,
    guidance: null,
    routePreview: null,
  };
}

export function applyManualDestinationPin(
  prev: CustomerRideDraft,
  coords: [number, number],
  activeZones: CustomerActiveServiceZone[]
): CustomerRideDraft {
  const zoneForDest = findActiveZoneForPickup(coords, activeZones);
  return {
    ...prev,
    destination: null,
    destinationCoords: coords,
    destinationZoneId: zoneForDest?.id ?? null,
    destinationLabel: '',
    guidance: null,
    routePreview: null,
  };
}
