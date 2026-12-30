import { NextResponse, type NextRequest } from 'next/server';
import { createSupabasePublicServerClient } from '@/lib/supabase/server';
import {
  isValidCoordinatePair,
  resolveActiveZoneForPoint,
  type GeoPoint,
} from '@/lib/marketplace/geo';
import {
  estimateIndicativeFareGuidance,
  findNearestPricingReferenceLandmark,
  type PricingReferenceLandmark,
} from '@/lib/marketplace/fares';
import type {
  DirectionalRoutePriceRecord,
  DirectionalZonePriceRecord,
  LandmarkRecord,
  ZoneRecord,
} from '@/types/database';

/**
 * POST /api/customer/fare-guidance
 * Authoritatively validates actual pickup coordinates (or landmark-only pickup)
 * against active `public.zones` polygons on the server. When pickup coordinates
 * are supplied, they are ALWAYS checked against active service-zone boundaries
 * even if an optional `pickupLandmarkId` pricing reference is also supplied.
 *
 * Destinations may be any map pin (inside same zone, another zone, or outside
 * active zones), an active service zone, a custom place label, or an optional
 * verified landmark. Landmarks act as indicative pricing references and never
 * overwrite actual trip coordinates or block submission when guidance is absent.
 */
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Malformed JSON request body.' },
      { status: 400 }
    );
  }

  if (!body || typeof body !== 'object') {
    return NextResponse.json(
      { error: 'Invalid fare guidance request.' },
      { status: 400 }
    );
  }

  const input = body as Record<string, unknown>;
  const destinationLandmarkId =
    typeof input.destinationLandmarkId === 'string' &&
    input.destinationLandmarkId.trim()
      ? input.destinationLandmarkId.trim()
      : typeof input.dropoffLandmarkId === 'string' &&
          input.dropoffLandmarkId.trim()
        ? input.dropoffLandmarkId.trim()
        : null;
  const destinationZoneId =
    typeof input.destinationZoneId === 'string' && input.destinationZoneId.trim()
      ? input.destinationZoneId.trim()
      : typeof input.dropoffZoneId === 'string' && input.dropoffZoneId.trim()
        ? input.dropoffZoneId.trim()
        : null;
  const destinationLabel =
    typeof input.destinationLabel === 'string' && input.destinationLabel.trim()
      ? input.destinationLabel.trim().slice(0, 160)
      : typeof input.dropoffLabel === 'string' && input.dropoffLabel.trim()
        ? input.dropoffLabel.trim().slice(0, 160)
        : null;

  const rawDestLat = input.destinationLatitude ?? input.dropoffLatitude;
  const rawDestLng = input.destinationLongitude ?? input.dropoffLongitude;
  const destinationLat =
    rawDestLat !== undefined && rawDestLat !== null && rawDestLat !== ''
      ? Number(rawDestLat)
      : null;
  const destinationLng =
    rawDestLng !== undefined && rawDestLng !== null && rawDestLng !== ''
      ? Number(rawDestLng)
      : null;
  const hasDestCoords =
    destinationLat !== null || destinationLng !== null;

  if (hasDestCoords && !isValidCoordinatePair(destinationLat, destinationLng)) {
    return NextResponse.json(
      { error: 'Destination map coordinates must be valid latitude and longitude values.' },
      { status: 400 }
    );
  }

  if (
    !destinationLandmarkId &&
    !destinationZoneId &&
    !hasDestCoords &&
    !destinationLabel
  ) {
    return NextResponse.json(
      { error: 'Pin a destination on the map, choose a service zone, enter a place name, or pick an optional landmark.' },
      { status: 400 }
    );
  }

  const pickupLandmarkId =
    typeof input.pickupLandmarkId === 'string' && input.pickupLandmarkId.trim()
      ? input.pickupLandmarkId.trim()
      : null;
  const pickupLat =
    input.pickupLatitude !== undefined &&
    input.pickupLatitude !== null &&
    input.pickupLatitude !== ''
      ? Number(input.pickupLatitude)
      : null;
  const pickupLng =
    input.pickupLongitude !== undefined &&
    input.pickupLongitude !== null &&
    input.pickupLongitude !== ''
      ? Number(input.pickupLongitude)
      : null;
  const hasPickupCoords = pickupLat !== null || pickupLng !== null;

  if (hasPickupCoords && !isValidCoordinatePair(pickupLat, pickupLng)) {
    return NextResponse.json(
      { error: 'Pickup map coordinates must be valid latitude and longitude values.' },
      { status: 400 }
    );
  }

  if (!hasPickupCoords && !pickupLandmarkId) {
    return NextResponse.json(
      {
        error:
          'Provide valid pickup GPS coordinates or choose a verified pickup location.',
      },
      { status: 400 }
    );
  }

  if (pickupLandmarkId && destinationLandmarkId && pickupLandmarkId === destinationLandmarkId) {
    return NextResponse.json(
      { error: 'Pickup and destination reference landmarks must be different.' },
      { status: 400 }
    );
  }

  try {
    const supabase = createSupabasePublicServerClient();
    if (!supabase) {
      return NextResponse.json(
        { error: 'Marketplace service is not configured.' },
        { status: 503 }
      );
    }

    const [zonesRes, dropoffLandmarkRes, pickupLandmarkRes] = await Promise.all([
      supabase
        .from('zones')
        .select('id, pilot_area_code, code, name, boundary_geojson, is_active')
        .eq('is_active', true),
      destinationLandmarkId
        ? supabase
            .from('landmarks')
            .select('id, zone_id, name, latitude, longitude, is_verified, is_active')
            .eq('id', destinationLandmarkId)
            .eq('is_verified', true)
            .eq('is_active', true)
            .maybeSingle<
              Pick<
                LandmarkRecord,
                | 'id'
                | 'zone_id'
                | 'name'
                | 'latitude'
                | 'longitude'
                | 'is_verified'
                | 'is_active'
              >
            >()
        : Promise.resolve({ data: null, error: null }),
      pickupLandmarkId
        ? supabase
            .from('landmarks')
            .select('id, zone_id, name, latitude, longitude, is_verified, is_active')
            .eq('id', pickupLandmarkId)
            .eq('is_verified', true)
            .eq('is_active', true)
            .maybeSingle<
              Pick<
                LandmarkRecord,
                | 'id'
                | 'zone_id'
                | 'name'
                | 'latitude'
                | 'longitude'
                | 'is_verified'
                | 'is_active'
              >
            >()
        : Promise.resolve({ data: null, error: null }),
    ]);

    if (zonesRes.error) {
      return NextResponse.json(
        { error: 'Unable to verify active service zones right now.' },
        { status: 500 }
      );
    }

    if (destinationLandmarkId && !dropoffLandmarkRes.data) {
      return NextResponse.json(
        { error: 'Selected destination landmark is not verified and active.' },
        { status: 404 }
      );
    }

    if (pickupLandmarkId && !pickupLandmarkRes.data) {
      return NextResponse.json(
        { error: 'Selected pickup landmark is not verified and active.' },
        { status: 404 }
      );
    }

    const activeZones = (zonesRes.data ?? []) as Pick<
      ZoneRecord,
      'id' | 'pilot_area_code' | 'code' | 'name' | 'boundary_geojson' | 'is_active'
    >[];

    // Pickup validation:
    // Whenever actual pickup coordinates are provided, ALWAYS validate them
    // against active zone boundary polygons — an optional pickupLandmarkId
    // reference NEVER bypasses the active-zone boundary check.
    let resolvedPickupZone: (typeof activeZones)[number] | null = null;
    let resolvedPickupPoint: GeoPoint | null = null;
    let resolvedPickupLabel = '';

    if (hasPickupCoords) {
      resolvedPickupPoint = {
        latitude: pickupLat as number,
        longitude: pickupLng as number,
      };
      resolvedPickupZone = resolveActiveZoneForPoint(
        resolvedPickupPoint,
        activeZones
      );
      resolvedPickupLabel = resolvedPickupZone
        ? `${resolvedPickupZone.name} pickup`
        : '';
    } else if (pickupLandmarkRes.data) {
      const lmPoint: GeoPoint = {
        latitude: Number(pickupLandmarkRes.data.latitude),
        longitude: Number(pickupLandmarkRes.data.longitude),
      };
      const candidateZone =
        activeZones.find((z) => z.id === pickupLandmarkRes.data!.zone_id) ?? null;
      const pointVerifiedZone = resolveActiveZoneForPoint(
        lmPoint,
        candidateZone ? [candidateZone] : []
      );
      resolvedPickupZone = pointVerifiedZone;
      resolvedPickupPoint = lmPoint;
      resolvedPickupLabel = pickupLandmarkRes.data.name;
    }

    if (!resolvedPickupZone) {
      return NextResponse.json(
        {
          inServiceArea: false,
          error:
            'Your pickup location is outside active GBEMIDEBE service zones. Move your pickup pin inside a shaded active service zone.',
        },
        { status: 422 }
      );
    }

    // Resolve optional dropoff zone from actual destination coordinates first
    // (outside active zones => null, which is allowed!). Optional landmark
    // references never overwrite actual map-pin coordinates.
    let dropoffZone: (typeof activeZones)[number] | null = null;
    let resolvedDropoffPoint: GeoPoint | null = null;

    if (hasDestCoords) {
      resolvedDropoffPoint = {
        latitude: destinationLat as number,
        longitude: destinationLng as number,
      };
      dropoffZone = resolveActiveZoneForPoint(resolvedDropoffPoint, activeZones);
    } else if (dropoffLandmarkRes.data) {
      resolvedDropoffPoint = {
        latitude: Number(dropoffLandmarkRes.data.latitude),
        longitude: Number(dropoffLandmarkRes.data.longitude),
      };
      dropoffZone =
        activeZones.find((z) => z.id === dropoffLandmarkRes.data!.zone_id) ?? null;
    } else if (destinationZoneId) {
      dropoffZone = activeZones.find((z) => z.id === destinationZoneId) ?? null;
      if (!dropoffZone) {
        return NextResponse.json(
          { error: 'Selected destination zone is not currently active.' },
          { status: 404 }
        );
      }
    }

    // Optional nearest verified landmarks used strictly as indicative pricing
    // references when actual coordinates were provided without explicit landmarks
    let pricingLandmarks: PricingReferenceLandmark[] = [];
    if (
      resolvedPickupPoint &&
      resolvedDropoffPoint &&
      (!pickupLandmarkId || !destinationLandmarkId)
    ) {
      const { data: lmRows } = await supabase
        .from('landmarks')
        .select('id, zone_id, name, latitude, longitude, is_verified, is_active')
        .eq('is_verified', true)
        .eq('is_active', true);
      pricingLandmarks = (lmRows ?? []) as PricingReferenceLandmark[];
    }

    const refOriginLandmarkId =
      pickupLandmarkId ??
      findNearestPricingReferenceLandmark({
        point: resolvedPickupPoint,
        landmarks: pricingLandmarks,
      })?.landmark.id ??
      null;
    const refDestinationLandmarkId =
      destinationLandmarkId ??
      findNearestPricingReferenceLandmark({
        point: resolvedDropoffPoint,
        landmarks: pricingLandmarks,
      })?.landmark.id ??
      null;

    const [routePricesRes, zonePricesRes] = await Promise.all([
      refOriginLandmarkId &&
      refDestinationLandmarkId &&
      refOriginLandmarkId !== refDestinationLandmarkId
        ? supabase
            .from('directional_route_prices')
            .select('*')
            .eq('origin_landmark_id', refOriginLandmarkId)
            .eq('destination_landmark_id', refDestinationLandmarkId)
            .eq('is_active', true)
        : Promise.resolve({ data: [] }),
      dropoffZone
        ? supabase
            .from('directional_zone_prices')
            .select('*')
            .eq('origin_zone_id', resolvedPickupZone.id)
            .eq('destination_zone_id', dropoffZone.id)
            .eq('is_active', true)
        : Promise.resolve({ data: [] }),
    ]);

    const resolvedGuidance = estimateIndicativeFareGuidance({
      pickupPoint: resolvedPickupPoint,
      dropoffPoint: resolvedDropoffPoint,
      originLandmarkId: pickupLandmarkId,
      destinationLandmarkId,
      originZoneId: resolvedPickupZone.id,
      destinationZoneId: dropoffZone?.id ?? null,
      landmarks: pricingLandmarks,
      routePrices: (routePricesRes.data ?? []) as DirectionalRoutePriceRecord[],
      zonePrices: (zonePricesRes.data ?? []) as DirectionalZonePriceRecord[],
    });

    const guidance =
      resolvedGuidance.source !== 'none' &&
      resolvedGuidance.minFareNgn !== null &&
      resolvedGuidance.recommendedFareNgn !== null &&
      resolvedGuidance.maxFareNgn !== null
        ? {
            minFareNgn: resolvedGuidance.minFareNgn,
            recommendedFareNgn: resolvedGuidance.recommendedFareNgn,
            maxFareNgn: resolvedGuidance.maxFareNgn,
            source:
              resolvedGuidance.source === 'directional_route'
                ? ('route' as const)
                : ('zone' as const),
            directionLabel: dropoffZone
              ? `${resolvedPickupZone.name} → ${dropoffZone.name}`
              : `${resolvedPickupZone.name} → Destination`,
          }
        : null;

    return NextResponse.json(
      {
        inServiceArea: true,
        pilotAreaCode: resolvedPickupZone.pilot_area_code,
        pickupZone: {
          id: resolvedPickupZone.id,
          code: resolvedPickupZone.code,
          name: resolvedPickupZone.name,
        },
        dropoffZone: dropoffZone
          ? {
              id: dropoffZone.id,
              code: dropoffZone.code,
              name: dropoffZone.name,
            }
          : null,
        destinationInsideActiveZone: Boolean(dropoffZone),
        pickupAreaLabel: resolvedPickupLabel,
        guidance,
        // Fare guidance is strictly indicative and never blocks ride-request submission
        fareGuidanceRequired: false,
      },
      { status: 200 }
    );
  } catch (err) {
    console.error('[/api/customer/fare-guidance] Unexpected error:', err);
    return NextResponse.json(
      {
        error:
          'Fare guidance service encountered a temporary error. Please retry in a moment.',
      },
      { status: 500 }
    );
  }
}
