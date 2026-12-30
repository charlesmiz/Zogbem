import { NextResponse, type NextRequest } from 'next/server';
import { requireCustomerSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseCustomerServerClient } from '@/lib/supabase/server';
import { loadAuthoritativeMarketplaceConfig } from '@/lib/marketplace/config';
import {
  isValidCoordinatePair,
  resolveActiveZoneForPoint,
} from '@/lib/marketplace/geo';
import {
  resolveDirectionalFareGuidance,
  validateWholeNairaFare,
} from '@/lib/marketplace/fares';
import { dispatchMatchingBatchForRequest } from '@/lib/marketplace/dispatcher';
import { loadCustomerRidesBundle } from '@/lib/marketplace/customer-views';
import type {
  DirectionalRoutePriceRecord,
  DirectionalZonePriceRecord,
  LandmarkRecord,
  RideRequestRecord,
  ZoneRecord,
} from '@/types/database';

/**
 * GET /api/customer/requests
 * Returns the authenticated customer's active ride and personal ride history.
 */
export async function GET() {
  const auth = await requireCustomerSession();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  const supabase = await createSupabaseCustomerServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  const bundle = await loadCustomerRidesBundle(
    supabase,
    auth.customer.customerId
  );

  // Opportunistically advance stage/expiry if the customer's own active request is searching.
  // Atomic PostgreSQL stage-claim RPC ensures at most one batch per stage even under concurrent polling.
  if (
    bundle.activeRide &&
    (bundle.activeRide.status === 'open' ||
      bundle.activeRide.status === 'negotiating')
  ) {
    try {
      await dispatchMatchingBatchForRequest(bundle.activeRide.id);
      const refreshed = await loadCustomerRidesBundle(
        supabase,
        auth.customer.customerId
      );
      return NextResponse.json(refreshed, { status: 200 });
    } catch {
      // Return current bundle cleanly if service-role dispatch is unavailable
    }
  }

  return NextResponse.json(bundle, { status: 200 });
}

/**
 * POST /api/customer/requests
 * Creates a server-validated ride request (pickup strictly inside an active
 * `public.zones` polygon OR verified pickup landmark). Destinations are
 * flexible: customers may pin any destination on the map (inside the same
 * active zone, another active zone, or outside active zones), select an active
 * service zone, type a destination place/address, or optionally pick a verified
 * landmark. Enforces one active request per customer (409 on conflict) and
 * dispatches Stage 1 matching.
 */
export async function POST(request: NextRequest) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.' },
      { status: 403 }
    );
  }

  const auth = await requireCustomerSession();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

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
      { error: 'Invalid ride request payload.' },
      { status: 400 }
    );
  }

  const input = body as Record<string, unknown>;
  const rawDestinationLandmarkId =
    typeof input.dropoffLandmarkId === 'string'
      ? input.dropoffLandmarkId
      : typeof input.destinationLandmarkId === 'string'
        ? input.destinationLandmarkId
        : '';
  const destinationLandmarkId = rawDestinationLandmarkId.trim() || null;

  const rawDestinationZoneId =
    typeof input.dropoffZoneId === 'string'
      ? input.dropoffZoneId
      : typeof input.destinationZoneId === 'string'
        ? input.destinationZoneId
        : '';
  const requestedDropoffZoneId = rawDestinationZoneId.trim() || null;

  const rawDropoffLat =
    input.dropoffLatitude !== undefined
      ? input.dropoffLatitude
      : input.destinationLatitude;
  const rawDropoffLng =
    input.dropoffLongitude !== undefined
      ? input.dropoffLongitude
      : input.destinationLongitude;
  const dropoffLatitude =
    rawDropoffLat !== undefined && rawDropoffLat !== null
      ? Number(rawDropoffLat)
      : null;
  const dropoffLongitude =
    rawDropoffLng !== undefined && rawDropoffLng !== null
      ? Number(rawDropoffLng)
      : null;

  const rawDropoffLabel =
    typeof input.dropoffLabel === 'string'
      ? input.dropoffLabel
      : typeof input.destinationLabel === 'string'
        ? input.destinationLabel
        : '';
  const dropoffLabel = rawDropoffLabel.trim()
    ? rawDropoffLabel.trim().slice(0, 160)
    : null;

  const pickupLandmarkId =
    typeof input.pickupLandmarkId === 'string' && input.pickupLandmarkId.trim()
      ? input.pickupLandmarkId.trim()
      : null;
  const pickupLatitude =
    input.pickupLatitude !== undefined && input.pickupLatitude !== null
      ? Number(input.pickupLatitude)
      : null;
  const pickupLongitude =
    input.pickupLongitude !== undefined && input.pickupLongitude !== null
      ? Number(input.pickupLongitude)
      : null;
  const pickupAccuracyM =
    input.pickupAccuracyM !== undefined &&
    input.pickupAccuracyM !== null &&
    Number.isFinite(Number(input.pickupAccuracyM)) &&
    Number(input.pickupAccuracyM) >= 0
      ? Number(input.pickupAccuracyM)
      : null;
  const pickupNote =
    typeof input.pickupNote === 'string' && input.pickupNote.trim()
      ? input.pickupNote.trim().slice(0, 300)
      : null;
  const dropoffNote =
    typeof input.dropoffNote === 'string' && input.dropoffNote.trim()
      ? input.dropoffNote.trim().slice(0, 300)
      : null;
  const customerDisplayName =
    typeof input.customerDisplayName === 'string' &&
    input.customerDisplayName.trim()
      ? input.customerDisplayName.trim().slice(0, 80)
      : null;
  const customerPhone =
    typeof input.customerPhone === 'string' && input.customerPhone.trim()
      ? input.customerPhone.trim().slice(0, 25)
      : null;

  const fareCheck = validateWholeNairaFare(
    input.proposedFareNgn,
    'Proposed fare'
  );
  if (!fareCheck.ok) {
    return NextResponse.json({ error: fareCheck.error }, { status: 400 });
  }

  const hasAnyDropoffCoord =
    dropoffLatitude !== null || dropoffLongitude !== null;
  if (
    hasAnyDropoffCoord &&
    !isValidCoordinatePair(dropoffLatitude, dropoffLongitude)
  ) {
    return NextResponse.json(
      { error: 'Destination map coordinates must be a valid latitude and longitude pair.' },
      { status: 400 }
    );
  }
  const hasValidDropoffCoords =
    hasAnyDropoffCoord &&
    isValidCoordinatePair(dropoffLatitude, dropoffLongitude);

  if (
    !destinationLandmarkId &&
    !requestedDropoffZoneId &&
    !hasValidDropoffCoords &&
    !dropoffLabel &&
    !dropoffNote
  ) {
    return NextResponse.json(
      {
        error:
          'Set a destination by pinning a spot on the map, choosing a service zone, entering a destination name, or picking an optional landmark.',
      },
      { status: 400 }
    );
  }

  const hasAnyPickupCoord =
    pickupLatitude !== null || pickupLongitude !== null;
  if (
    hasAnyPickupCoord &&
    !isValidCoordinatePair(pickupLatitude, pickupLongitude)
  ) {
    return NextResponse.json(
      { error: 'Pickup map coordinates must be a valid latitude and longitude pair.' },
      { status: 400 }
    );
  }
  const hasValidPickupCoords =
    hasAnyPickupCoord &&
    isValidCoordinatePair(pickupLatitude, pickupLongitude);

  if (!pickupLandmarkId && !hasValidPickupCoords) {
    return NextResponse.json(
      {
        error:
          'Provide GPS/pin pickup coordinates or select a verified pickup location.',
      },
      { status: 400 }
    );
  }

  if (
    pickupLandmarkId &&
    destinationLandmarkId &&
    pickupLandmarkId === destinationLandmarkId
  ) {
    return NextResponse.json(
      { error: 'Pickup and destination reference landmarks must be distinct.' },
      { status: 400 }
    );
  }

  const supabase = await createSupabaseCustomerServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  // Prevent duplicate simultaneous active ride requests for the same customer
  // (also enforced atomically at the DB boundary via uq_ride_requests_one_active_per_customer)
  const [config, existingActiveRes, zonesRes, dropoffRes, pickupLmRes] =
    await Promise.all([
      loadAuthoritativeMarketplaceConfig(supabase),
      supabase
        .from('ride_requests')
        .select('id, status')
        .eq('customer_id', auth.customer.customerId)
        .in('status', [
          'open',
          'negotiating',
          'agreed',
          'rider_en_route',
          'in_progress',
        ])
        .limit(1),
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

  if (existingActiveRes.data && existingActiveRes.data.length > 0) {
    return NextResponse.json(
      {
        error:
          'You already have an active ride request. Complete or cancel it before creating another.',
        activeRideId: existingActiveRes.data[0].id,
      },
      { status: 409 }
    );
  }

  // Persist optional customer contact updates so matched rider receives valid phone after agreement
  if (customerDisplayName || customerPhone) {
    await supabase.rpc('ensure_customer_profile', {
      p_display_name: customerDisplayName,
      p_contact_phone: customerPhone,
    });
  }

  if (zonesRes.error) {
    return NextResponse.json(
      { error: 'Unable to load active GBEMIDEBE service zones.' },
      { status: 500 }
    );
  }

  if (destinationLandmarkId && !dropoffRes.data) {
    return NextResponse.json(
      { error: 'Selected destination landmark is not active and verified.' },
      { status: 404 }
    );
  }

  if (pickupLandmarkId && !pickupLmRes.data) {
    return NextResponse.json(
      { error: 'Selected pickup landmark is not verified and active.' },
      { status: 404 }
    );
  }

  const activeZones = (zonesRes.data ?? []) as Pick<
    ZoneRecord,
    'id' | 'pilot_area_code' | 'code' | 'name' | 'boundary_geojson' | 'is_active'
  >[];

  // Resolve flexible destination while keeping actual trip coordinates separate
  // from optional landmark pricing references (never overwrite actual map-pin
  // coordinates or customer custom destination labels with landmark data).
  let dropoffZone: (typeof activeZones)[number] | null = null;
  let finalDropoffLat: number | null = hasValidDropoffCoords
    ? (dropoffLatitude as number)
    : null;
  let finalDropoffLng: number | null = hasValidDropoffCoords
    ? (dropoffLongitude as number)
    : null;
  let finalDropoffLabel: string | null = dropoffLabel;

  if (hasValidDropoffCoords) {
    dropoffZone = resolveActiveZoneForPoint(
      {
        latitude: dropoffLatitude as number,
        longitude: dropoffLongitude as number,
      },
      activeZones
    );
  } else if (dropoffRes.data) {
    dropoffZone =
      activeZones.find((z) => z.id === dropoffRes.data!.zone_id) ?? null;
    finalDropoffLat = Number(dropoffRes.data.latitude);
    finalDropoffLng = Number(dropoffRes.data.longitude);
  } else if (requestedDropoffZoneId) {
    const matchedRequestedZone = activeZones.find(
      (z) => z.id === requestedDropoffZoneId
    );
    if (!matchedRequestedZone) {
      return NextResponse.json(
        { error: 'Selected destination service zone is not currently active.' },
        { status: 404 }
      );
    }
    dropoffZone = matchedRequestedZone;
  }

  if (!finalDropoffLabel) {
    if (dropoffRes.data && !hasValidDropoffCoords) {
      finalDropoffLabel = dropoffRes.data.name;
    } else if (dropoffNote) {
      finalDropoffLabel = dropoffNote.slice(0, 160);
    } else if (dropoffZone && !hasValidDropoffCoords) {
      finalDropoffLabel = dropoffZone.name;
    } else if (hasValidDropoffCoords) {
      finalDropoffLabel = dropoffZone
        ? `${dropoffZone.name} (${(dropoffLatitude as number).toFixed(4)}, ${(dropoffLongitude as number).toFixed(4)})`
        : `Pinned destination (${(dropoffLatitude as number).toFixed(4)}, ${(dropoffLongitude as number).toFixed(4)})`;
    } else if (dropoffRes.data) {
      finalDropoffLabel = dropoffRes.data.name;
    }
  }

  // Strict active-zone pickup validation:
  // Whenever actual pickup coordinates are provided, ALWAYS validate them
  // against active zone polygons and preserve them unchanged — an optional
  // pickupLandmarkId reference NEVER bypasses the polygon check or replaces coords.
  let pickupZone: (typeof activeZones)[number] | null = null;
  let finalPickupLat: number | null = hasValidPickupCoords
    ? (pickupLatitude as number)
    : null;
  let finalPickupLng: number | null = hasValidPickupCoords
    ? (pickupLongitude as number)
    : null;
  let pickupAreaLabel = '';

  if (hasValidPickupCoords) {
    pickupZone = resolveActiveZoneForPoint(
      {
        latitude: pickupLatitude as number,
        longitude: pickupLongitude as number,
      },
      activeZones
    );
    pickupAreaLabel = pickupZone ? `${pickupZone.name} area` : '';
  } else if (pickupLmRes.data) {
    const candidateZone =
      activeZones.find((z) => z.id === pickupLmRes.data!.zone_id) ?? null;
    pickupZone = resolveActiveZoneForPoint(
      {
        latitude: Number(pickupLmRes.data.latitude),
        longitude: Number(pickupLmRes.data.longitude),
      },
      candidateZone ? [candidateZone] : []
    );
    finalPickupLat = Number(pickupLmRes.data.latitude);
    finalPickupLng = Number(pickupLmRes.data.longitude);
    // Keep pre-agreement area label general (zone-level) so exact pickup landmark is withheld until agreement
    pickupAreaLabel = pickupZone ? `${pickupZone.name} area` : 'Pickup area';
  }

  if (!pickupZone) {
    return NextResponse.json(
      {
        error:
          'Pickup location is outside active GBEMIDEBE service zones. Move the pin inside an active service zone to request a ride.',
      },
      { status: 422 }
    );
  }

  // Look up indicative directional fare guidance when available (route first -> zone fallback; never blocks custom/same-zone/out-of-zone trips)
  const [routePricesRes, zonePricesRes] = await Promise.all([
    pickupLandmarkId && destinationLandmarkId
      ? supabase
          .from('directional_route_prices')
          .select('*')
          .eq('origin_landmark_id', pickupLandmarkId)
          .eq('destination_landmark_id', destinationLandmarkId)
          .eq('is_active', true)
      : Promise.resolve({ data: [] }),
    dropoffZone
      ? supabase
          .from('directional_zone_prices')
          .select('*')
          .eq('origin_zone_id', pickupZone.id)
          .eq('destination_zone_id', dropoffZone.id)
          .eq('is_active', true)
      : Promise.resolve({ data: [] }),
  ]);

  resolveDirectionalFareGuidance({
    originLandmarkId: pickupLandmarkId,
    destinationLandmarkId,
    originZoneId: pickupZone.id,
    destinationZoneId: dropoffZone?.id ?? null,
    routePrices: (routePricesRes.data ?? []) as DirectionalRoutePriceRecord[],
    zonePrices: (zonePricesRes.data ?? []) as DirectionalZonePriceRecord[],
  });

  const expiresAt = new Date(
    Date.now() + config.requestExpirySeconds * 1000
  ).toISOString();

  // Insert strictly through session-bound client so RLS & validate_ride_request_insert() enforce all DB invariants
  const { data: created, error: insertError } = await supabase
    .from('ride_requests')
    .insert({
      customer_id: auth.customer.customerId,
      pilot_area_code: pickupZone.pilot_area_code,
      vehicle_type: 'okada',
      pickup_landmark_id: pickupLandmarkId,
      dropoff_landmark_id: destinationLandmarkId,
      pickup_zone_id: pickupZone.id,
      dropoff_zone_id: dropoffZone?.id ?? null,
      pickup_latitude: finalPickupLat,
      pickup_longitude: finalPickupLng,
      pickup_accuracy_m: pickupAccuracyM,
      pickup_area_label: pickupAreaLabel.slice(0, 160),
      pickup_note: pickupNote,
      dropoff_latitude: finalDropoffLat,
      dropoff_longitude: finalDropoffLng,
      dropoff_label: finalDropoffLabel ? finalDropoffLabel.slice(0, 160) : null,
      dropoff_note: dropoffNote,
      proposed_fare_ngn: fareCheck.value,
      status: 'open',
      search_radius_m: config.matchingRadiusStagesM[0],
      matching_stage: 1,
      expires_at: expiresAt,
    })
    .select('*')
    .single<RideRequestRecord>();

  if (insertError || !created) {
    if (insertError?.code === '23505') {
      return NextResponse.json(
        {
          error:
            'You already have an active ride request. Complete or cancel it before creating another.',
          code: 'duplicate_active_request',
        },
        { status: 409 }
      );
    }

    const rawMsg = insertError?.message ?? '';
    const needsMigration0016 =
      /dropoff_landmark_id|dropoff_zone_id|dropoff_latitude|dropoff_longitude|dropoff_label|verified destination landmark is required/i.test(
        rawMsg
      );

    return NextResponse.json(
      {
        error: needsMigration0016
          ? 'Flexible destinations require database Migration 0016. Apply supabase/migrations/0016_flexible_destinations_optional_landmarks.sql in Supabase SQL Editor and retry.'
          : rawMsg ||
            'Unable to create ride request. Ensure database migrations through 0016 are applied.',
        code: needsMigration0016 ? 'migration_0016_required' : undefined,
      },
      { status: needsMigration0016 ? 503 : 400 }
    );
  }

  // Trigger Stage 1 nearby rider matching immediately
  let dispatchSummary = {
    stage: 1,
    radiusMeters: config.matchingRadiusStagesM[0],
    notifiedCount: 0,
  };
  try {
    const dispatched = await dispatchMatchingBatchForRequest(
      created.id,
      new Date(),
      config
    );
    dispatchSummary = {
      stage: dispatched.stage,
      radiusMeters: dispatched.radiusMeters,
      notifiedCount: dispatched.notifiedCount,
    };
  } catch {
    // Request remains open even if service-role dispatch key is absent in local dev
  }

  const bundle = await loadCustomerRidesBundle(
    supabase,
    auth.customer.customerId
  );

  return NextResponse.json(
    {
      rideRequestId: created.id,
      activeRide: bundle.activeRide,
      history: bundle.history,
      dispatch: dispatchSummary,
    },
    { status: 201 }
  );
}
