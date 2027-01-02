-- =============================================================================
-- Migration 0018: Tighten Rider GPS Stale Threshold from 10 Minutes to 3 Minutes
-- Purpose:
--   Forward-only operational reliability migration (preserving historical
--   migrations 0001-0017 verbatim).
--
--   1. Updates `public.app_config` key `rider_location_stale_minutes` from 10
--      to 3 (while preserving the existing 90-second foreground GPS heartbeat).
--   2. Updates the four PostgreSQL functions referencing the fallback default
--      of 10 minutes (`assert_rider_live_marketplace_eligibility`,
--      `set_rider_availability`, `get_my_rider_availability`, and
--      `process_marketplace_maintenance`) so their fallback default is 3 minutes
--      while preserving every Migration 0015 & 0017 security invariant,
--      signature, and privilege grant.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Update authoritative app_config default to 3 minutes
-- -----------------------------------------------------------------------------

INSERT INTO public.app_config (key, value, description, is_public)
VALUES (
  'rider_location_stale_minutes',
  '3'::jsonb,
  'Maximum age in minutes for a rider foreground GPS update to remain eligible for matching (90s foreground heartbeat, 3-minute stale threshold).',
  TRUE
)
ON CONFLICT (key) DO UPDATE
SET value = '3'::jsonb,
    description = EXCLUDED.description,
    updated_at = pg_catalog.now();

-- -----------------------------------------------------------------------------
-- 2. app_private.assert_rider_live_marketplace_eligibility() — 3-min default
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.assert_rider_live_marketplace_eligibility(
  p_rider_id UUID,
  p_pilot_area_code TEXT,
  p_now TIMESTAMPTZ,
  p_exclude_ride_request_id UUID DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rider RECORD;
  v_stale_minutes INTEGER;
  v_resolved_zone_id UUID;
BEGIN
  SELECT r.*, p.role AS profile_role, p.account_status
  INTO v_rider
  FROM public.riders AS r
  INNER JOIN public.profiles AS p ON p.id = r.profile_id
  WHERE r.profile_id = p_rider_id;

  IF NOT FOUND
     OR v_rider.profile_role IS DISTINCT FROM 'rider'::public.app_role
     OR v_rider.account_status IS DISTINCT FROM 'active'::public.account_status THEN
    RAISE EXCEPTION 'Rider account is not active.'
      USING ERRCODE = '42501';
  END IF;

  IF v_rider.approval_status IS DISTINCT FROM 'approved'::public.rider_approval_status
     OR v_rider.verification_status IS DISTINCT FROM 'verified'::public.rider_verification_status
     OR v_rider.contact_verified_at IS NULL
     OR v_rider.identity_verified_at IS NULL
     OR v_rider.eligibility_verified_at IS NULL
     OR v_rider.legacy_verification_review_required = TRUE THEN
    RAISE EXCEPTION 'Rider must complete administrator approval and full operational verification before accepting rides.'
      USING ERRCODE = '42501';
  END IF;

  IF p_pilot_area_code IS NULL OR v_rider.pilot_area_code IS DISTINCT FROM p_pilot_area_code THEN
    RAISE EXCEPTION 'Rider is not assigned to the ride request pilot operating area.'
      USING ERRCODE = '42501';
  END IF;

  IF v_rider.availability_status IS DISTINCT FROM 'free'::public.rider_availability_status
     OR v_rider.free_expires_at IS NULL
     OR v_rider.free_expires_at <= p_now THEN
    RAISE EXCEPTION 'Rider is not currently Free with an active availability window.'
      USING ERRCODE = '40001';
  END IF;

  v_stale_minutes := app_private.get_config_int('rider_location_stale_minutes', 3, 2, 60);

  IF v_rider.location_updated_at IS NULL
     OR v_rider.location_updated_at < (p_now - pg_catalog.make_interval(mins => v_stale_minutes)) THEN
    RAISE EXCEPTION 'Rider GPS location is stale. Refresh GPS inside an active service zone before responding.'
      USING ERRCODE = '40001';
  END IF;

  v_resolved_zone_id := app_private.resolve_active_zone_for_point(
    v_rider.current_latitude,
    v_rider.current_longitude,
    v_rider.pilot_area_code
  );

  IF v_resolved_zone_id IS NULL THEN
    RAISE EXCEPTION 'Rider current GPS location is outside an active service zone.'
      USING ERRCODE = '40001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.ride_requests AS active_rr
    WHERE active_rr.matched_rider_id = p_rider_id
      AND (p_exclude_ride_request_id IS NULL OR active_rr.id <> p_exclude_ride_request_id)
      AND active_rr.status IN (
        'agreed'::public.ride_request_status,
        'rider_en_route'::public.ride_request_status,
        'in_progress'::public.ride_request_status
      )
  ) THEN
    RAISE EXCEPTION 'Rider already has an active matched trip in progress.'
      USING ERRCODE = '40001';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app_private.assert_rider_live_marketplace_eligibility(UUID, TEXT, TIMESTAMPTZ, UUID) FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. public.set_rider_availability() — 3-min default
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_rider_availability(
  p_status public.rider_availability_status,
  p_latitude DOUBLE PRECISION DEFAULT NULL,
  p_longitude DOUBLE PRECISION DEFAULT NULL,
  p_accuracy_m DOUBLE PRECISION DEFAULT NULL,
  p_zone_id UUID DEFAULT NULL,
  p_in_service_area BOOLEAN DEFAULT FALSE
)
RETURNS TABLE (
  profile_id UUID,
  availability_status public.rider_availability_status,
  is_online BOOLEAN,
  free_expires_at TIMESTAMPTZ,
  location_updated_at TIMESTAMPTZ,
  location_zone_id UUID,
  requires_fresh_location_for_free BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_rider RECORD;
  v_free_minutes INTEGER;
  v_stale_minutes INTEGER;
  v_effective_lat DOUBLE PRECISION;
  v_effective_lng DOUBLE PRECISION;
  v_effective_acc DOUBLE PRECISION;
  v_effective_zone_id UUID;
  v_effective_loc_updated TIMESTAMPTZ;
  v_has_active_trip BOOLEAN := FALSE;
  v_new_free_expires TIMESTAMPTZ := NULL;
  v_new_requires_fresh BOOLEAN;
BEGIN
  IF v_uid IS NULL OR NOT app_private.is_non_anonymous_authenticated() THEN
    RAISE EXCEPTION 'An authenticated non-anonymous rider session is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_status IS NULL THEN
    RAISE EXCEPTION 'Target availability status is required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT r.*, p.role AS profile_role, p.account_status
  INTO v_rider
  FROM public.riders AS r
  INNER JOIN public.profiles AS p ON p.id = r.profile_id
  WHERE r.profile_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rider profile not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_rider.profile_role IS DISTINCT FROM 'rider'::public.app_role
     OR v_rider.account_status IS DISTINCT FROM 'active'::public.account_status
     OR v_rider.approval_status IS DISTINCT FROM 'approved'::public.rider_approval_status
     OR v_rider.verification_status IS DISTINCT FROM 'verified'::public.rider_verification_status
     OR v_rider.contact_verified_at IS NULL
     OR v_rider.identity_verified_at IS NULL
     OR v_rider.eligibility_verified_at IS NULL
     OR v_rider.legacy_verification_review_required = TRUE THEN
    RAISE EXCEPTION 'Only active, approved, and fully verified riders may change availability.'
      USING ERRCODE = '42501';
  END IF;

  v_free_minutes := app_private.get_config_int('rider_free_duration_minutes', 30, 5, 120);
  v_stale_minutes := app_private.get_config_int('rider_location_stale_minutes', 3, 2, 60);

  SELECT EXISTS (
    SELECT 1
    FROM public.ride_requests AS rr
    WHERE rr.matched_rider_id = v_uid
      AND rr.status IN (
        'agreed'::public.ride_request_status,
        'rider_en_route'::public.ride_request_status,
        'in_progress'::public.ride_request_status
      )
  ) INTO v_has_active_trip;

  IF p_status = 'free'::public.rider_availability_status AND v_has_active_trip THEN
    RAISE EXCEPTION 'You cannot switch to Free while an active matched trip is underway.'
      USING ERRCODE = '40001';
  END IF;

  IF (p_latitude IS NOT NULL AND p_longitude IS NULL)
     OR (p_latitude IS NULL AND p_longitude IS NOT NULL) THEN
    RAISE EXCEPTION 'Both latitude and longitude must be provided together.'
      USING ERRCODE = '22023';
  END IF;

  IF p_latitude IS NOT NULL THEN
    IF NOT app_private.is_valid_coordinate_pair(p_latitude, p_longitude) THEN
      RAISE EXCEPTION 'GPS coordinates are invalid or out of valid geographic bounds.'
        USING ERRCODE = '22023';
    END IF;
    IF p_accuracy_m IS NOT NULL AND (p_accuracy_m < 0 OR p_accuracy_m <> p_accuracy_m OR p_accuracy_m = 'Infinity'::DOUBLE PRECISION) THEN
      RAISE EXCEPTION 'GPS accuracy must be a finite non-negative number.'
        USING ERRCODE = '22023';
    END IF;

    v_effective_lat := p_latitude;
    v_effective_lng := p_longitude;
    v_effective_acc := p_accuracy_m;
    v_effective_zone_id := app_private.resolve_active_zone_for_point(
      p_latitude,
      p_longitude,
      v_rider.pilot_area_code
    );
    v_effective_loc_updated := v_now;
    v_new_requires_fresh := CASE
      WHEN v_effective_zone_id IS NOT NULL THEN FALSE
      ELSE v_rider.requires_fresh_location_for_free
    END;
  ELSE
    v_effective_lat := v_rider.current_latitude;
    v_effective_lng := v_rider.current_longitude;
    v_effective_acc := v_rider.location_accuracy_m;
    v_effective_loc_updated := v_rider.location_updated_at;
    v_effective_zone_id := CASE
      WHEN app_private.is_valid_coordinate_pair(v_rider.current_latitude, v_rider.current_longitude) THEN
        app_private.resolve_active_zone_for_point(
          v_rider.current_latitude,
          v_rider.current_longitude,
          v_rider.pilot_area_code
        )
      ELSE NULL
    END;
    v_new_requires_fresh := v_rider.requires_fresh_location_for_free;
  END IF;

  IF p_status = 'free'::public.rider_availability_status THEN
    IF v_rider.requires_fresh_location_for_free = TRUE AND p_latitude IS NULL THEN
      RAISE EXCEPTION 'Fresh GPS confirmation is required before becoming Free again after a completed or cancelled trip.'
        USING ERRCODE = '22023';
    END IF;

    IF NOT app_private.is_valid_coordinate_pair(v_effective_lat, v_effective_lng)
       OR v_effective_loc_updated IS NULL THEN
      RAISE EXCEPTION 'A current GPS location inside an active service zone is required before becoming Free.'
        USING ERRCODE = '22023';
    END IF;

    IF v_effective_loc_updated < (v_now - pg_catalog.make_interval(mins => v_stale_minutes)) THEN
      RAISE EXCEPTION 'Your GPS location is older than % minutes. Refresh location before becoming Free.', v_stale_minutes
        USING ERRCODE = '22023';
    END IF;

    IF v_effective_zone_id IS NULL THEN
      RAISE EXCEPTION 'Your current GPS coordinates are outside active GBEMIDEBE service coverage for your assigned pilot area.'
        USING ERRCODE = '22023';
    END IF;

    v_new_free_expires := v_now + pg_catalog.make_interval(mins => v_free_minutes);
    v_new_requires_fresh := FALSE;
  ELSE
    v_new_free_expires := NULL;
  END IF;

  UPDATE public.riders AS r
  SET availability_status = p_status,
      is_online = (p_status = 'free'::public.rider_availability_status),
      free_expires_at = v_new_free_expires,
      current_latitude = v_effective_lat,
      current_longitude = v_effective_lng,
      location_accuracy_m = v_effective_acc,
      location_updated_at = v_effective_loc_updated,
      location_zone_id = v_effective_zone_id,
      requires_fresh_location_for_free = v_new_requires_fresh,
      last_seen_at = v_now,
      updated_at = v_now
  WHERE r.profile_id = v_uid;

  RETURN QUERY
  SELECT
    r.profile_id,
    r.availability_status,
    r.is_online,
    r.free_expires_at,
    r.location_updated_at,
    r.location_zone_id,
    r.requires_fresh_location_for_free
  FROM public.riders AS r
  WHERE r.profile_id = v_uid;
END;
$$;

REVOKE ALL ON FUNCTION public.set_rider_availability(public.rider_availability_status, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_rider_availability(public.rider_availability_status, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, UUID, BOOLEAN) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. public.get_my_rider_availability() — 3-min default
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_my_rider_availability()
RETURNS TABLE (
  profile_id UUID,
  availability_status public.rider_availability_status,
  is_online BOOLEAN,
  free_expires_at TIMESTAMPTZ,
  location_updated_at TIMESTAMPTZ,
  location_zone_id UUID,
  zone_name TEXT,
  in_service_area BOOLEAN,
  location_stale BOOLEAN,
  requires_fresh_location_for_free BOOLEAN,
  expired_reason TEXT,
  free_duration_minutes INTEGER,
  location_stale_minutes INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_rider RECORD;
  v_free_minutes INTEGER;
  v_stale_minutes INTEGER;
  v_resolved_zone_id UUID := NULL;
  v_zone_name TEXT := NULL;
  v_is_stale BOOLEAN := TRUE;
  v_expired_reason TEXT := NULL;
  v_next_status public.rider_availability_status;
  v_next_expires TIMESTAMPTZ;
  v_verified BOOLEAN := FALSE;
BEGIN
  IF v_uid IS NULL OR NOT app_private.is_non_anonymous_authenticated() THEN
    RAISE EXCEPTION 'An authenticated non-anonymous rider session is required.'
      USING ERRCODE = '42501';
  END IF;

  v_free_minutes := app_private.get_config_int('rider_free_duration_minutes', 30, 5, 120);
  v_stale_minutes := app_private.get_config_int('rider_location_stale_minutes', 3, 2, 60);

  SELECT r.*, p.role AS profile_role, p.account_status
  INTO v_rider
  FROM public.riders AS r
  INNER JOIN public.profiles AS p ON p.id = r.profile_id
  WHERE r.profile_id = v_uid
  FOR UPDATE;

  IF NOT FOUND OR v_rider.profile_role IS DISTINCT FROM 'rider'::public.app_role THEN
    RAISE EXCEPTION 'Rider profile not found.'
      USING ERRCODE = 'P0002';
  END IF;

  v_verified := (
    v_rider.account_status = 'active'::public.account_status
    AND v_rider.approval_status = 'approved'::public.rider_approval_status
    AND v_rider.verification_status = 'verified'::public.rider_verification_status
    AND v_rider.contact_verified_at IS NOT NULL
    AND v_rider.identity_verified_at IS NOT NULL
    AND v_rider.eligibility_verified_at IS NOT NULL
    AND v_rider.legacy_verification_review_required = FALSE
  );

  IF app_private.is_valid_coordinate_pair(v_rider.current_latitude, v_rider.current_longitude) THEN
    v_resolved_zone_id := app_private.resolve_active_zone_for_point(
      v_rider.current_latitude,
      v_rider.current_longitude,
      v_rider.pilot_area_code
    );
  END IF;

  IF v_resolved_zone_id IS NOT NULL THEN
    SELECT z.name INTO v_zone_name FROM public.zones AS z WHERE z.id = v_resolved_zone_id;
  END IF;

  v_is_stale := (
    v_rider.location_updated_at IS NULL
    OR v_rider.location_updated_at < (v_now - pg_catalog.make_interval(mins => v_stale_minutes))
  );

  v_next_status := v_rider.availability_status;
  v_next_expires := v_rider.free_expires_at;

  IF v_next_status = 'free'::public.rider_availability_status THEN
    IF NOT v_verified THEN
      v_next_status := 'offline'::public.rider_availability_status;
      v_next_expires := NULL;
      v_expired_reason := 'verification_required';
    ELSIF v_next_expires IS NULL OR v_next_expires <= v_now THEN
      v_next_status := 'offline'::public.rider_availability_status;
      v_next_expires := NULL;
      v_expired_reason := 'free_window_expired';
    ELSIF v_is_stale THEN
      v_next_status := 'offline'::public.rider_availability_status;
      v_next_expires := NULL;
      v_expired_reason := 'stale_location';
    ELSIF v_resolved_zone_id IS NULL THEN
      v_next_status := 'offline'::public.rider_availability_status;
      v_next_expires := NULL;
      v_expired_reason := 'outside_service_zone';
    END IF;
  END IF;

  IF v_next_status IS DISTINCT FROM v_rider.availability_status
     OR v_next_expires IS DISTINCT FROM v_rider.free_expires_at
     OR v_resolved_zone_id IS DISTINCT FROM v_rider.location_zone_id THEN
    UPDATE public.riders AS r
    SET availability_status = v_next_status,
        is_online = (v_next_status = 'free'::public.rider_availability_status),
        free_expires_at = v_next_expires,
        location_zone_id = v_resolved_zone_id,
        updated_at = v_now
    WHERE r.profile_id = v_uid;
  END IF;

  RETURN QUERY
  SELECT
    v_uid,
    v_next_status,
    (v_next_status = 'free'::public.rider_availability_status),
    v_next_expires,
    v_rider.location_updated_at,
    v_resolved_zone_id,
    v_zone_name,
    (v_resolved_zone_id IS NOT NULL),
    v_is_stale,
    v_rider.requires_fresh_location_for_free,
    v_expired_reason,
    v_free_minutes,
    v_stale_minutes;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_rider_availability() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_rider_availability() TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. public.process_marketplace_maintenance() — 3-min default
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.process_marketplace_maintenance()
RETURNS TABLE (
  expired_free_riders INTEGER,
  expired_stale_riders INTEGER,
  expired_offers INTEGER,
  expired_requests INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_stale_minutes INTEGER;
  v_expired_free INTEGER := 0;
  v_expired_stale INTEGER := 0;
  v_expired_offers INTEGER := 0;
  v_expired_requests INTEGER := 0;
  v_req_id UUID;
BEGIN
  IF NOT app_private.is_privileged_db_context() THEN
    RAISE EXCEPTION 'Marketplace maintenance may only run in a privileged server context.'
      USING ERRCODE = '42501';
  END IF;

  v_stale_minutes := app_private.get_config_int('rider_location_stale_minutes', 3, 2, 60);

  WITH updated AS (
    UPDATE public.riders AS r
    SET availability_status = 'offline'::public.rider_availability_status,
        is_online = FALSE,
        free_expires_at = NULL,
        updated_at = v_now
    WHERE r.availability_status = 'free'::public.rider_availability_status
      AND (
        r.free_expires_at IS NULL
        OR r.free_expires_at <= v_now
        OR NOT app_private.is_rider_verified_and_approved(r.profile_id)
      )
    RETURNING r.profile_id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_expired_free FROM updated;

  WITH updated_stale AS (
    UPDATE public.riders AS r
    SET availability_status = 'offline'::public.rider_availability_status,
        is_online = FALSE,
        free_expires_at = NULL,
        location_zone_id = CASE
          WHEN app_private.is_valid_coordinate_pair(r.current_latitude, r.current_longitude) THEN
            app_private.resolve_active_zone_for_point(r.current_latitude, r.current_longitude, r.pilot_area_code)
          ELSE NULL
        END,
        updated_at = v_now
    WHERE r.availability_status = 'free'::public.rider_availability_status
      AND (
        r.location_updated_at IS NULL
        OR r.location_updated_at < (v_now - pg_catalog.make_interval(mins => v_stale_minutes))
        OR app_private.resolve_active_zone_for_point(r.current_latitude, r.current_longitude, r.pilot_area_code) IS NULL
      )
    RETURNING r.profile_id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_expired_stale FROM updated_stale;

  WITH updated_offers AS (
    UPDATE public.offers AS o
    SET status = 'expired'::public.offer_status,
        updated_at = v_now
    WHERE o.status = 'pending'::public.offer_status
      AND o.expires_at <= v_now
    RETURNING o.id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_expired_offers FROM updated_offers;

  FOR v_req_id IN
    SELECT rr.id
    FROM public.ride_requests AS rr
    WHERE rr.status IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
      AND rr.matched_rider_id IS NULL
      AND rr.expires_at <= v_now
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.ride_requests AS rr
    SET status = 'expired'::public.ride_request_status,
        expired_at = v_now,
        updated_at = v_now
    WHERE rr.id = v_req_id;

    UPDATE public.offers AS o
    SET status = 'expired'::public.offer_status,
        updated_at = v_now
    WHERE o.ride_request_id = v_req_id
      AND o.status = 'pending'::public.offer_status;

    UPDATE public.request_notifications AS rn
    SET status = 'expired'::public.notification_status,
        updated_at = v_now
    WHERE rn.ride_request_id = v_req_id
      AND rn.status IN ('queued'::public.notification_status, 'sent'::public.notification_status, 'viewed'::public.notification_status);

    INSERT INTO public.events (
      ride_request_id,
      actor_role,
      actor_user_id,
      actor_customer_id,
      event_type,
      payload
    )
    VALUES (
      v_req_id,
      'admin'::public.app_role,
      NULL,
      NULL,
      'request_expired',
      pg_catalog.jsonb_build_object('reason', 'server_expiry_window_elapsed')
    );

    v_expired_requests := v_expired_requests + 1;
  END LOOP;

  RETURN QUERY
  SELECT v_expired_free, v_expired_stale, v_expired_offers, v_expired_requests;
END;
$$;

REVOKE ALL ON FUNCTION public.process_marketplace_maintenance() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_marketplace_maintenance() TO service_role;
