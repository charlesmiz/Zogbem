import {
  computeGeoJsonCentroid,
  haversineDistanceMeters,
  isPointInGeoJsonPolygon,
  isValidCoordinatePair,
} from '@/lib/marketplace/geo';
import type { CustomerDestinationOption } from '@/components/customer/types';

/**
 * Real-world landmark recognition, scalable discovery ranking, and
 * collision-aware map placard selection for GBEMIDEBE's customer portal.
 *
 * CRITICAL INVARIANTS:
 * - Recognition is strictly contextual ("At [Landmark]" / "Near [Landmark]").
 * - It NEVER mutates or snaps a customer's actual selected latitude/longitude.
 * - It NEVER alters fare calculations, directional guidance, or pricing logic.
 */

export type LandmarkCategoryKey =
  | 'campus'
  | 'market'
  | 'junction'
  | 'transit'
  | 'health'
  | 'civic'
  | 'estate'
  | 'landmark';

export interface LandmarkRecognitionRadii {
  recognitionRadiusMeters: number;
  nearbyRadiusMeters: number;
}

export interface LandmarkPlacardMeta {
  category: LandmarkCategoryKey;
  categoryLabel: string;
  shortLabel: string;
  monogram: string;
  accentBg: string;
  accentText: string;
  accentBorder: string;
  dotColor: string;
  imageUrl: string | null;
}

export interface LandmarkRecognitionMatch {
  landmark: CustomerDestinationOption;
  matchKind: 'at' | 'near';
  matchedBy: 'boundary' | 'radius';
  distanceMeters: number;
  displayLabel: string;
  distanceLabel: string;
  placard: LandmarkPlacardMeta;
}

export interface LandmarkRecognitionResult {
  status: 'at' | 'near' | 'none';
  primary: LandmarkRecognitionMatch | null;
  candidates: LandmarkRecognitionMatch[];
  isAmbiguous: boolean;
}

export interface RankedLandmarkItem {
  landmark: CustomerDestinationOption;
  placard: LandmarkPlacardMeta;
  distanceMeters: number | null;
  distanceLabel: string | null;
  isPopular: boolean;
  isNearby: boolean;
}

export interface ScalableLandmarkQueryResult {
  items: RankedLandmarkItem[];
  totalMatching: number;
  hasMore: boolean;
  availableCategories: Array<{ key: LandmarkCategoryKey; label: string; count: number }>;
  zoneCounts: Record<string, number>;
}

export interface MapBoundsBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface MapLandmarkPlacardItem {
  id: string;
  landmark: CustomerDestinationOption;
  position: [number, number];
  placard: LandmarkPlacardMeta;
  tier: 'recognized' | 'placard' | 'dot';
  showFullLabel: boolean;
  isSelected: boolean;
}

const DEFAULT_CATEGORY_RADII: Record<LandmarkCategoryKey, LandmarkRecognitionRadii> = {
  campus: { recognitionRadiusMeters: 240, nearbyRadiusMeters: 650 },
  market: { recognitionRadiusMeters: 200, nearbyRadiusMeters: 550 },
  health: { recognitionRadiusMeters: 180, nearbyRadiusMeters: 500 },
  estate: { recognitionRadiusMeters: 220, nearbyRadiusMeters: 600 },
  civic: { recognitionRadiusMeters: 180, nearbyRadiusMeters: 500 },
  transit: { recognitionRadiusMeters: 140, nearbyRadiusMeters: 460 },
  junction: { recognitionRadiusMeters: 110, nearbyRadiusMeters: 420 },
  landmark: { recognitionRadiusMeters: 120, nearbyRadiusMeters: 450 },
};

const CATEGORY_VISUALS: Record<
  LandmarkCategoryKey,
  {
    label: string;
    accentBg: string;
    accentText: string;
    accentBorder: string;
    dotColor: string;
  }
> = {
  campus: {
    label: 'Campus',
    accentBg: '#001231',
    accentText: '#FFF6E9',
    accentBorder: '#0F2A43',
    dotColor: '#001231',
  },
  market: {
    label: 'Market',
    accentBg: '#FF6A0D',
    accentText: '#FFFFFF',
    accentBorder: '#E2540A',
    dotColor: '#FF6A0D',
  },
  junction: {
    label: 'Junction',
    accentBg: '#08847B',
    accentText: '#FFFFFF',
    accentBorder: '#084D50',
    dotColor: '#08847B',
  },
  transit: {
    label: 'Transit',
    accentBg: '#084D50',
    accentText: '#FFF6E9',
    accentBorder: '#08847B',
    dotColor: '#24A997',
  },
  health: {
    label: 'Health',
    accentBg: '#08847B',
    accentText: '#FFFFFF',
    accentBorder: '#24A997',
    dotColor: '#24A997',
  },
  civic: {
    label: 'Civic',
    accentBg: '#B28A4A',
    accentText: '#001231',
    accentBorder: '#9A7437',
    dotColor: '#B28A4A',
  },
  estate: {
    label: 'Area',
    accentBg: '#0F2A43',
    accentText: '#FFF6E9',
    accentBorder: '#001231',
    dotColor: '#0F2A43',
  },
  landmark: {
    label: 'Landmark',
    accentBg: '#001231',
    accentText: '#FFF6E9',
    accentBorder: '#084D50',
    dotColor: '#08847B',
  },
};

export function inferLandmarkCategory(
  landmark: Pick<CustomerDestinationOption, 'name' | 'slug' | 'landmarkType'>
): LandmarkCategoryKey {
  const haystack = `${landmark.landmarkType ?? ''} ${landmark.name} ${landmark.slug ?? ''}`.toLowerCase();

  if (
    /\b(university|unilorin|campus|polytechnic|college|school|faculty|hostel|gate|senate|ps\b)\b/.test(
      haystack
    )
  ) {
    return 'campus';
  }
  if (/\b(market|mall|plaza|shoprite|supermarket|mart|complex|shopping)\b/.test(haystack)) {
    return 'market';
  }
  if (/\b(hospital|clinic|medical|health|teaching|pharmacy|uith)\b/.test(haystack)) {
    return 'health';
  }
  if (/\b(garage|park|station|terminal|motor|airport|bus\s*stop|depot)\b/.test(haystack)) {
    return 'transit';
  }
  if (/\b(junction|roundabout|bridge|flyover|cross|intersection|bend|turning)\b/.test(haystack)) {
    return 'junction';
  }
  if (/\b(palace|mosque|church|secretariat|stadium|government|ministry|court|post\s*office)\b/.test(haystack)) {
    return 'civic';
  }
  if (/\b(estate|gra|quarters|layout|housing|avenue|road|phase)\b/.test(haystack)) {
    return 'estate';
  }
  return 'landmark';
}

export function getDefaultRecognitionRadii(
  landmarkType?: string,
  category?: LandmarkCategoryKey
): LandmarkRecognitionRadii {
  const resolved =
    category ??
    inferLandmarkCategory({
      name: landmarkType ?? '',
      landmarkType,
    });
  return DEFAULT_CATEGORY_RADII[resolved];
}

export function getEffectiveRecognitionRadii(
  landmark: Pick<
    CustomerDestinationOption,
    'name' | 'slug' | 'landmarkType' | 'recognitionRadiusMeters' | 'nearbyRadiusMeters'
  >
): LandmarkRecognitionRadii {
  const category = inferLandmarkCategory(landmark);
  const defaults = DEFAULT_CATEGORY_RADII[category];

  const recognitionRadiusMeters =
    typeof landmark.recognitionRadiusMeters === 'number' &&
    Number.isFinite(landmark.recognitionRadiusMeters) &&
    landmark.recognitionRadiusMeters >= 20
      ? Math.min(2000, Math.round(landmark.recognitionRadiusMeters))
      : defaults.recognitionRadiusMeters;

  const rawNearby =
    typeof landmark.nearbyRadiusMeters === 'number' &&
    Number.isFinite(landmark.nearbyRadiusMeters) &&
    landmark.nearbyRadiusMeters >= 40
      ? Math.min(4000, Math.round(landmark.nearbyRadiusMeters))
      : defaults.nearbyRadiusMeters;

  const nearbyRadiusMeters = Math.max(recognitionRadiusMeters + 60, rawNearby);

  return {
    recognitionRadiusMeters,
    nearbyRadiusMeters,
  };
}

export function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '';
  if (meters < 30) return 'Right here';
  if (meters < 1000) {
    const rounded = Math.max(10, Math.round(meters / 10) * 10);
    return `~${rounded} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

function buildCompactPlacardLabel(name: string, maxLength = 22): string {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (trimmed.length <= maxLength) return trimmed;
  const words = trimmed.split(' ');
  if (words.length >= 2) {
    const firstTwo = `${words[0]} ${words[1]}`;
    if (firstTwo.length <= maxLength) {
      return firstTwo;
    }
  }
  return `${trimmed.slice(0, maxLength - 1).trimEnd()}…`;
}

function buildLandmarkMonogram(name: string): string {
  const words = name
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && !['the', 'of', 'at', 'by', 'and'].includes(w.toLowerCase()));
  if (words.length === 0) return 'LM';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

function matchBundledLandmarkImage(
  landmark: Pick<CustomerDestinationOption, 'name' | 'slug' | 'imageUrl'>
): string | null {
  if (typeof landmark.imageUrl === 'string' && landmark.imageUrl.trim().startsWith('/')) {
    return landmark.imageUrl.trim();
  }
  const probe = `${landmark.slug ?? ''} ${landmark.name}`.toLowerCase();
  if (probe.includes('unilorin')) {
    return '/images/landmarks/unilorin-gate.webp';
  }
  if (probe.includes('emir') || probe.includes('palace')) {
    return '/images/landmarks/emir-palace.webp';
  }
  if (probe.includes('tipper') || probe.includes('garage')) {
    return '/images/landmarks/tipper-garage-bridge.webp';
  }
  return null;
}

export function getLandmarkPlacardMeta(
  landmark: Pick<
    CustomerDestinationOption,
    'name' | 'slug' | 'landmarkType' | 'placardShortLabel' | 'imageUrl'
  >
): LandmarkPlacardMeta {
  const category = inferLandmarkCategory(landmark);
  const visual = CATEGORY_VISUALS[category];
  const shortLabel =
    typeof landmark.placardShortLabel === 'string' &&
    landmark.placardShortLabel.trim().length > 0
      ? buildCompactPlacardLabel(landmark.placardShortLabel, 24)
      : buildCompactPlacardLabel(landmark.name, 22);

  return {
    category,
    categoryLabel: visual.label,
    shortLabel,
    monogram: buildLandmarkMonogram(landmark.name),
    accentBg: visual.accentBg,
    accentText: visual.accentText,
    accentBorder: visual.accentBorder,
    dotColor: visual.dotColor,
    imageUrl: matchBundledLandmarkImage(landmark),
  };
}

function getLandmarkReferencePoint(
  landmark: CustomerDestinationOption
): { latitude: number; longitude: number } | null {
  if (
    typeof landmark.latitude === 'number' &&
    typeof landmark.longitude === 'number' &&
    isValidCoordinatePair(landmark.latitude, landmark.longitude)
  ) {
    return { latitude: landmark.latitude, longitude: landmark.longitude };
  }
  if (landmark.boundaryGeoJson) {
    return computeGeoJsonCentroid(landmark.boundaryGeoJson);
  }
  return null;
}

/**
 * Recognizes real-world landmarks around a customer-selected coordinate pair.
 *
 * Rules:
 * - If a landmark defines a valid `boundaryGeoJson` polygon:
 *   - Point inside polygon -> `"At [Landmark]"` (`matchedBy: 'boundary'`)
 *   - Point outside polygon but within `nearbyRadiusMeters` -> `"Near [Landmark]"`
 * - If no `boundaryGeoJson` is available:
 *   - Point within `recognitionRadiusMeters` -> `"At [Landmark]"` (`matchedBy: 'radius'`)
 *   - Point outside inner radius but within `nearbyRadiusMeters` -> `"Near [Landmark]"`
 * - If multiple landmarks are plausible, all ranked candidates are returned so
 *   the customer can choose (or retain the ordinary map pin).
 * - NEVER mutates the customer's selected coordinates.
 */
export function recognizeLandmarksForPoint(
  coords: readonly [number, number] | null | undefined,
  landmarks: readonly CustomerDestinationOption[],
  options?: { maxCandidates?: number }
): LandmarkRecognitionResult {
  if (!coords || !isValidCoordinatePair(coords[0], coords[1]) || landmarks.length === 0) {
    return {
      status: 'none',
      primary: null,
      candidates: [],
      isAmbiguous: false,
    };
  }

  const maxCandidates = Math.max(1, Math.min(6, options?.maxCandidates ?? 4));
  const point = { latitude: coords[0], longitude: coords[1] };
  const matches: LandmarkRecognitionMatch[] = [];

  for (const landmark of landmarks) {
    const refPoint = getLandmarkReferencePoint(landmark);
    const hasBoundary = Boolean(
      landmark.boundaryGeoJson && typeof landmark.boundaryGeoJson === 'object'
    );
    const distanceMeters = refPoint
      ? Math.round(haversineDistanceMeters(point, refPoint))
      : 0;
    const { recognitionRadiusMeters, nearbyRadiusMeters } =
      getEffectiveRecognitionRadii(landmark);

    if (hasBoundary) {
      const insideBoundary = isPointInGeoJsonPolygon(point, landmark.boundaryGeoJson);
      if (insideBoundary) {
        matches.push({
          landmark,
          matchKind: 'at',
          matchedBy: 'boundary',
          distanceMeters,
          displayLabel: `At ${landmark.name}`,
          distanceLabel: 'Inside landmark area',
          placard: getLandmarkPlacardMeta(landmark),
        });
        continue;
      }

      if (refPoint && distanceMeters <= nearbyRadiusMeters) {
        matches.push({
          landmark,
          matchKind: 'near',
          matchedBy: 'radius',
          distanceMeters,
          displayLabel: `Near ${landmark.name}`,
          distanceLabel: `${formatDistanceMeters(distanceMeters)} away`,
          placard: getLandmarkPlacardMeta(landmark),
        });
      }
      continue;
    }

    if (!refPoint) continue;

    if (distanceMeters <= recognitionRadiusMeters) {
      matches.push({
        landmark,
        matchKind: 'at',
        matchedBy: 'radius',
        distanceMeters,
        displayLabel: `At ${landmark.name}`,
        distanceLabel:
          distanceMeters < 30
            ? 'At landmark'
            : `Within ${recognitionRadiusMeters} m area`,
        placard: getLandmarkPlacardMeta(landmark),
      });
    } else if (distanceMeters <= nearbyRadiusMeters) {
      matches.push({
        landmark,
        matchKind: 'near',
        matchedBy: 'radius',
        distanceMeters,
        displayLabel: `Near ${landmark.name}`,
        distanceLabel: `${formatDistanceMeters(distanceMeters)} away`,
        placard: getLandmarkPlacardMeta(landmark),
      });
    }
  }

  matches.sort((a, b) => {
    if (a.matchKind !== b.matchKind) {
      return a.matchKind === 'at' ? -1 : 1;
    }
    if (a.matchKind === 'at' && a.matchedBy !== b.matchedBy) {
      return a.matchedBy === 'boundary' ? -1 : 1;
    }
    if (a.distanceMeters !== b.distanceMeters) {
      return a.distanceMeters - b.distanceMeters;
    }
    const popA = a.landmark.popularityRank ?? Number.MAX_SAFE_INTEGER;
    const popB = b.landmark.popularityRank ?? Number.MAX_SAFE_INTEGER;
    if (popA !== popB) {
      return popA - popB;
    }
    return a.landmark.name.localeCompare(b.landmark.name);
  });

  const candidates = matches.slice(0, maxCandidates);
  const primary = candidates[0] ?? null;

  return {
    status: primary ? primary.matchKind : 'none',
    primary,
    candidates,
    isAmbiguous: candidates.length > 1,
  };
}

/**
 * Resolves the active contextual landmark match for display, honoring an
 * explicit customer choice (including `null` = keep ordinary map location).
 */
export function resolveSelectedRecognitionMatch(
  result: LandmarkRecognitionResult,
  selectedLandmarkId: string | null | undefined
): LandmarkRecognitionMatch | null {
  if (selectedLandmarkId === null) {
    return null;
  }
  if (typeof selectedLandmarkId === 'string' && selectedLandmarkId.trim().length > 0) {
    const exact = result.candidates.find(
      (candidate) => candidate.landmark.id === selectedLandmarkId
    );
    if (exact) return exact;
  }
  return result.primary;
}

/**
 * Scales smoothly to 20+ landmarks per service zone (100+ total):
 * supports live search, per-zone tabs, category/popular/nearby filters,
 * and deterministic pagination so the UI never dumps an entire catalogue at once.
 */
export function filterAndRankScalableLandmarks(
  landmarks: readonly CustomerDestinationOption[],
  options?: {
    referenceCoords?: readonly [number, number] | null;
    zoneId?: string | 'all';
    filterMode?: 'popular' | 'nearby' | 'all' | LandmarkCategoryKey;
    query?: string;
    limit?: number;
  }
): ScalableLandmarkQueryResult {
  const refPoint =
    options?.referenceCoords &&
    isValidCoordinatePair(options.referenceCoords[0], options.referenceCoords[1])
      ? {
          latitude: options.referenceCoords[0],
          longitude: options.referenceCoords[1],
        }
      : null;

  const zoneId = options?.zoneId ?? 'all';
  const filterMode = options?.filterMode ?? 'popular';
  const normalizedQuery = (options?.query ?? '').trim().toLowerCase();
  const limit = Math.max(1, options?.limit ?? 6);

  const zoneCounts: Record<string, number> = {};
  const categoryCountMap = new Map<LandmarkCategoryKey, number>();

  const enriched: Array<RankedLandmarkItem & { popularityScore: number; searchScore: number }> = [];

  for (let index = 0; index < landmarks.length; index += 1) {
    const landmark = landmarks[index];
    zoneCounts[landmark.zoneId] = (zoneCounts[landmark.zoneId] ?? 0) + 1;

    if (zoneId !== 'all' && landmark.zoneId !== zoneId) {
      continue;
    }

    const placard = getLandmarkPlacardMeta(landmark);
    categoryCountMap.set(
      placard.category,
      (categoryCountMap.get(placard.category) ?? 0) + 1
    );

    const landmarkRef = getLandmarkReferencePoint(landmark);
    const distanceMeters =
      refPoint && landmarkRef
        ? Math.round(haversineDistanceMeters(refPoint, landmarkRef))
        : null;

    let searchScore = 0;
    if (normalizedQuery) {
      const nameLower = landmark.name.toLowerCase();
      const zoneLower = landmark.zoneName.toLowerCase();
      const noteLower = (landmark.addressNote ?? '').toLowerCase();
      const categoryLower = placard.categoryLabel.toLowerCase();

      if (nameLower === normalizedQuery) searchScore = 100;
      else if (nameLower.startsWith(normalizedQuery)) searchScore = 80;
      else if (nameLower.includes(normalizedQuery)) searchScore = 60;
      else if (zoneLower.includes(normalizedQuery)) searchScore = 40;
      else if (noteLower.includes(normalizedQuery) || categoryLower.includes(normalizedQuery)) {
        searchScore = 25;
      } else {
        continue;
      }
    }

    const popularityRank =
      typeof landmark.popularityRank === 'number' && Number.isFinite(landmark.popularityRank)
        ? landmark.popularityRank
        : null;
    const isMajorHub =
      placard.category === 'campus' ||
      placard.category === 'market' ||
      placard.category === 'transit' ||
      placard.category === 'junction';
    const popularityScore =
      popularityRank !== null
        ? Math.max(1, 1000 - popularityRank)
        : (placard.imageUrl ? 120 : 0) + (isMajorHub ? 50 : 20);

    const isPopular = popularityRank !== null ? popularityRank <= 8 : Boolean(placard.imageUrl || isMajorHub);
    const isNearby = distanceMeters !== null && distanceMeters <= 2500;

    if (
      !normalizedQuery &&
      filterMode !== 'all' &&
      filterMode !== 'popular' &&
      filterMode !== 'nearby' &&
      placard.category !== filterMode
    ) {
      continue;
    }

    enriched.push({
      landmark,
      placard,
      distanceMeters,
      distanceLabel: distanceMeters !== null ? formatDistanceMeters(distanceMeters) : null,
      isPopular,
      isNearby,
      popularityScore,
      searchScore,
    });
  }

  enriched.sort((a, b) => {
    if (normalizedQuery && a.searchScore !== b.searchScore) {
      return b.searchScore - a.searchScore;
    }
    if (filterMode === 'nearby') {
      const distA = a.distanceMeters ?? Number.MAX_SAFE_INTEGER;
      const distB = b.distanceMeters ?? Number.MAX_SAFE_INTEGER;
      if (distA !== distB) return distA - distB;
    }
    if (a.popularityScore !== b.popularityScore) {
      return b.popularityScore - a.popularityScore;
    }
    if (a.distanceMeters !== null && b.distanceMeters !== null && a.distanceMeters !== b.distanceMeters) {
      return a.distanceMeters - b.distanceMeters;
    }
    return a.landmark.name.localeCompare(b.landmark.name);
  });

  const availableCategories = Array.from(categoryCountMap.entries())
    .map(([key, count]) => ({
      key,
      label: CATEGORY_VISUALS[key].label,
      count,
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  const sliced = enriched.slice(0, limit).map((item) => ({
    landmark: item.landmark,
    placard: item.placard,
    distanceMeters: item.distanceMeters,
    distanceLabel: item.distanceLabel,
    isPopular: item.isPopular,
    isNearby: item.isNearby,
  }));

  return {
    items: sliced,
    totalMatching: enriched.length,
    hasMore: enriched.length > sliced.length,
    availableCategories,
    zoneCounts,
  };
}

/**
 * Selects a decluttered, collision-avoidant set of landmark map placards for
 * the current map zoom and viewport, preventing visual overcrowding on mobile
 * even when every service zone has 20+ verified landmarks.
 */
export function selectVisibleMapPlacards(
  landmarks: readonly CustomerDestinationOption[],
  options: {
    zoom: number;
    bounds?: MapBoundsBox | null;
    pickupCoords?: readonly [number, number] | null;
    destinationCoords?: readonly [number, number] | null;
    recognizedLandmarkIds?: readonly string[];
    selectedLandmarkIds?: readonly string[];
    isMobile?: boolean;
    maxPlacards?: number;
  }
): MapLandmarkPlacardItem[] {
  if (landmarks.length === 0) return [];

  const zoom = Number.isFinite(options.zoom) ? options.zoom : 13;
  const isMobile = Boolean(options.isMobile);
  const recognizedSet = new Set(options.recognizedLandmarkIds ?? []);
  const selectedSet = new Set(options.selectedLandmarkIds ?? []);

  // Strict density caps so the map stays legible on phones and desktops alike
  const defaultCap = isMobile
    ? zoom <= 13
      ? 6
      : zoom === 14
        ? 10
        : 14
    : zoom <= 13
      ? 10
      : zoom === 14
        ? 14
        : 20;
  const maxTotal = Math.max(1, options.maxPlacards ?? defaultCap);

  // Minimum ground separation in meters between ordinary landmark dots at a given zoom
  const minDotSeparationMeters =
    zoom <= 12
      ? isMobile
        ? 800
        : 550
      : zoom === 13
        ? isMobile
          ? 450
          : 320
        : zoom === 14
          ? isMobile
            ? 240
            : 170
          : isMobile
            ? 120
            : 90;

  const candidates: Array<{
    landmark: CustomerDestinationOption;
    position: [number, number];
    placard: LandmarkPlacardMeta;
    isRecognized: boolean;
    isSelected: boolean;
    priorityScore: number;
  }> = [];

  const bounds = options.bounds;
  const latPad = bounds ? Math.max(0.002, (bounds.north - bounds.south) * 0.12) : 0;
  const lngPad = bounds ? Math.max(0.002, (bounds.east - bounds.west) * 0.12) : 0;

  for (const landmark of landmarks) {
    const refPoint = getLandmarkReferencePoint(landmark);
    if (!refPoint) continue;

    if (bounds) {
      if (
        refPoint.latitude < bounds.south - latPad ||
        refPoint.latitude > bounds.north + latPad ||
        refPoint.longitude < bounds.west - lngPad ||
        refPoint.longitude > bounds.east + lngPad
      ) {
        continue;
      }
    }

    const isRecognized = recognizedSet.has(landmark.id);
    const isSelected = selectedSet.has(landmark.id);

    // Avoid visually colliding with active Pickup / Destination pins unless explicitly recognized
    const nearPickup =
      options.pickupCoords &&
      isValidCoordinatePair(options.pickupCoords[0], options.pickupCoords[1]) &&
      haversineDistanceMeters(refPoint, {
        latitude: options.pickupCoords[0],
        longitude: options.pickupCoords[1],
      }) < 45;
    const nearDest =
      options.destinationCoords &&
      isValidCoordinatePair(options.destinationCoords[0], options.destinationCoords[1]) &&
      haversineDistanceMeters(refPoint, {
        latitude: options.destinationCoords[0],
        longitude: options.destinationCoords[1],
      }) < 45;

    if ((nearPickup || nearDest) && !isRecognized && !isSelected) {
      continue;
    }

    const placard = getLandmarkPlacardMeta(landmark);
    const popularityBonus =
      typeof landmark.popularityRank === 'number' && Number.isFinite(landmark.popularityRank)
        ? Math.max(0, 200 - landmark.popularityRank * 5)
        : 0;
    const categoryBonus =
      placard.category === 'campus' ||
      placard.category === 'market' ||
      placard.category === 'transit'
        ? 45
        : placard.category === 'junction'
          ? 30
          : 15;

    const priorityScore =
      (isSelected ? 2000 : 0) +
      (isRecognized ? 1500 : 0) +
      (placard.imageUrl ? 90 : 0) +
      popularityBonus +
      categoryBonus;

    candidates.push({
      landmark,
      position: [refPoint.latitude, refPoint.longitude],
      placard,
      isRecognized,
      isSelected,
      priorityScore,
    });
  }

  candidates.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    return a.landmark.name.localeCompare(b.landmark.name);
  });

  const accepted: MapLandmarkPlacardItem[] = [];

  for (const candidate of candidates) {
    if (accepted.length >= maxTotal) break;

    const pt = {
      latitude: candidate.position[0],
      longitude: candidate.position[1],
    };

    // Full architectural placard ONLY for active/recognized pickup or destination landmarks.
    // All other landmarks render as clean hoverable dots to avoid visual confusion.
    const isActivePickupOrDestination = candidate.isRecognized || candidate.isSelected;
    if (isActivePickupOrDestination) {
      accepted.push({
        id: candidate.landmark.id,
        landmark: candidate.landmark,
        position: candidate.position,
        placard: candidate.placard,
        tier: 'recognized',
        showFullLabel: true,
        isSelected: candidate.isSelected,
      });
      continue;
    }

    const clearOfOthers = accepted.every((existing) => {
      const dist = haversineDistanceMeters(pt, {
        latitude: existing.position[0],
        longitude: existing.position[1],
      });
      return dist >= minDotSeparationMeters;
    });

    if (clearOfOthers) {
      accepted.push({
        id: candidate.landmark.id,
        landmark: candidate.landmark,
        position: candidate.position,
        placard: candidate.placard,
        tier: 'dot',
        showFullLabel: false,
        isSelected: false,
      });
    }
  }

  return accepted;
}
