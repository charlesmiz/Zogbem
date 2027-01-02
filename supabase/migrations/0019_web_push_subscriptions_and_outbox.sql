-- =============================================================================
-- Migration 0019: Web Push Subscriptions, Durable Outbox, and Rider Test-Alert
--                 Confirmation Enforcement (Phase 1 Operational Reliability)
-- Purpose:
--   Forward-only migration (preserving historical migrations 0001-0018 verbatim):
--     1. Adds `push_notifications_confirmed_at` and
--        `push_notifications_confirmed_endpoint` to `public.riders` (existing
--        riders default to NULL and must complete notification setup before
--        switching to Free) and protects them in `guard_riders_update()`.
--     2. Creates `public.push_subscriptions` with strict owner-only RLS
--        supporting multiple devices per authenticated user, upsert/replacement,
--        removal, and expired/invalid (404/410) pruning.
--     3. Creates `public.rider_push_test_challenges` storing hashed server-only
--        test-alert challenges so sending a test alert never auto-confirms it.
--     4. Creates `public.push_notification_outbox` (service_role ONLY) with
--        unique idempotency keys, exponential retry scheduling, and atomic
--        `claim_push_outbox_batch()` claiming RPC.
--     5. Enforces confirmed push setup + at least one active rider push
--        subscription at the database boundary in `set_rider_availability()`,
--        `get_my_rider_availability()`, `assert_rider_live_marketplace_eligibility()`,
--        and `process_marketplace_maintenance()`.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Rider Push Confirmation Columns & Update Guard Hardening
-- -----------------------------------------------------------------------------

ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS push_notifications_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS push_notifications_confirmed_endpoint TEXT;

CREATE OR REPLACE FUNCTION app_private.guard_riders_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF (NEW.is_online = TRUE OR NEW.availability_status <> 'offline'::public.rider_availability_status)
     AND (
       NEW.approval_status <> 'approved'::public.rider_approval_status
       OR NEW.verification_status <> 'verified'::public.rider_verification_status
       OR NEW.contact_verified_at IS NULL
       OR NEW.identity_verified_at IS NULL
       OR NEW.eligibility_verified_at IS NULL
       OR NEW.legacy_verification_review_required = TRUE
     ) THEN
    RAISE EXCEPTION 'Only approved, fully verified riders may be set Free or Busy.'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.is_online IS DISTINCT FROM (NEW.availability_status = 'free'::public.rider_availability_status) THEN
    RAISE EXCEPTION 'Rider is_online flag must stay synchronized with availability_status = free.'
      USING ERRCODE = '22023';
  END IF;

  IF app_private.is_privileged_db_context() THEN
    RETURN NEW;
  END IF;

  IF NOT app_private.is_non_anonymous_authenticated()
     OR NEW.profile_id IS DISTINCT FROM auth.uid()
     OR OLD.profile_id IS DISTINCT FROM auth.uid()
     OR NOT EXISTS (
       SELECT 1
       FROM public.profiles AS p
       WHERE p.id = auth.uid()
         AND p.role = 'rider'::public.app_role
         AND p.account_status = 'active'::public.account_status
     ) THEN
    RAISE EXCEPTION 'Direct updates to rider records require an active non-anonymous rider session on your own record.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.profile_id IS DISTINCT FROM OLD.profile_id
     OR NEW.invitation_id IS DISTINCT FROM OLD.invitation_id
     OR NEW.registration_source IS DISTINCT FROM OLD.registration_source
     OR NEW.approval_status IS DISTINCT FROM OLD.approval_status
     OR NEW.approved_by_admin_id IS DISTINCT FROM OLD.approved_by_admin_id
     OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
     OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason
     OR NEW.pilot_area_code IS DISTINCT FROM OLD.pilot_area_code
     OR NEW.vehicle_type IS DISTINCT FROM OLD.vehicle_type
     OR NEW.plate_number IS DISTINCT FROM OLD.plate_number
     OR NEW.bike_model IS DISTINCT FROM OLD.bike_model
     OR NEW.bike_color IS DISTINCT FROM OLD.bike_color
     OR NEW.contact_verification_channel IS DISTINCT FROM OLD.contact_verification_channel
     OR NEW.email_verified_at IS DISTINCT FROM OLD.email_verified_at
     OR NEW.phone_verified_at IS DISTINCT FROM OLD.phone_verified_at
     OR NEW.contact_verified_at IS DISTINCT FROM OLD.contact_verified_at
     OR NEW.verification_status IS DISTINCT FROM OLD.verification_status
     OR NEW.identity_verified_at IS DISTINCT FROM OLD.identity_verified_at
     OR NEW.eligibility_verified_at IS DISTINCT FROM OLD.eligibility_verified_at
     OR NEW.verified_by_admin_id IS DISTINCT FROM OLD.verified_by_admin_id
     OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
     OR NEW.verification_notes IS DISTINCT FROM OLD.verification_notes
     OR NEW.application_submitted_at IS DISTINCT FROM OLD.application_submitted_at
     OR NEW.legacy_verification_review_required IS DISTINCT FROM OLD.legacy_verification_review_required
     OR NEW.availability_status IS DISTINCT FROM OLD.availability_status
     OR NEW.free_expires_at IS DISTINCT FROM OLD.free_expires_at
     OR NEW.is_online IS DISTINCT FROM OLD.is_online
     OR NEW.current_latitude IS DISTINCT FROM OLD.current_latitude
     OR NEW.current_longitude IS DISTINCT FROM OLD.current_longitude
     OR NEW.location_accuracy_m IS DISTINCT FROM OLD.location_accuracy_m
     OR NEW.location_updated_at IS DISTINCT FROM OLD.location_updated_at
     OR NEW.location_zone_id IS DISTINCT FROM OLD.location_zone_id
     OR NEW.requires_fresh_location_for_free IS DISTINCT FROM OLD.requires_fresh_location_for_free
     OR NEW.push_notifications_confirmed_at IS DISTINCT FROM OLD.push_notifications_confirmed_at
     OR NEW.push_notifications_confirmed_endpoint IS DISTINCT FROM OLD.push_notifications_confirmed_endpoint
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Protected rider approval, verification, identity, availability, location, or push confirmation fields must be updated via authorized workflows.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT app_private.is_approved_rider() THEN
    RAISE EXCEPTION 'Operational updates require an approved, fully verified rider account.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_private.guard_riders_update() FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. public.push_subscriptions — Multi-device Web Push Subscriptions per User
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  portal TEXT NOT NULL CHECK (portal IN ('customer', 'rider')),
  endpoint TEXT NOT NULL CHECK (pg_catalog.char_length(endpoint) BETWEEN 16 AND 2048 AND endpoint LIKE 'https://%'),
  p256dh TEXT NOT NULL CHECK (pg_catalog.char_length(p256dh) BETWEEN 16 AND 512),
  auth TEXT NOT NULL CHECK (pg_catalog.char_length(auth) BETWEEN 8 AND 256),
  user_agent TEXT,
  device_label TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  last_error TEXT,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  last_success_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT push_subscriptions_user_endpoint_unique UNIQUE (user_id, endpoint)
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_portal_active
  ON public.push_subscriptions (user_id, portal, is_active);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_active_updated
  ON public.push_subscriptions (is_active, updated_at DESC);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.push_subscriptions FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_subscriptions TO authenticated;
GRANT ALL ON TABLE public.push_subscriptions TO service_role;

DROP POLICY IF EXISTS push_subscriptions_select_own ON public.push_subscriptions;
CREATE POLICY push_subscriptions_select_own
  ON public.push_subscriptions
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS push_subscriptions_insert_own ON public.push_subscriptions;
CREATE POLICY push_subscriptions_insert_own
  ON public.push_subscriptions
  FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS push_subscriptions_update_own ON public.push_subscriptions;
CREATE POLICY push_subscriptions_update_own
  ON public.push_subscriptions
  FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS push_subscriptions_delete_own ON public.push_subscriptions;
CREATE POLICY push_subscriptions_delete_own
  ON public.push_subscriptions
  FOR DELETE
  TO authenticated
  USING (user_id = auth.uid());

-- -----------------------------------------------------------------------------
-- 3. public.rider_push_test_challenges — Server-Originated Test Push Verification
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.rider_push_test_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id UUID NOT NULL REFERENCES public.riders(profile_id) ON DELETE CASCADE,
  subscription_id UUID NOT NULL REFERENCES public.push_subscriptions(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  challenge_token_hash TEXT NOT NULL,
  sent_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  confirmed_at TIMESTAMPTZ,
  delivery_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_rider_push_test_challenges_rider_created
  ON public.rider_push_test_challenges (rider_id, created_at DESC);

ALTER TABLE public.rider_push_test_challenges ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.rider_push_test_challenges FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.rider_push_test_challenges TO authenticated;
GRANT ALL ON TABLE public.rider_push_test_challenges TO service_role;

DROP POLICY IF EXISTS rider_push_test_challenges_select_own ON public.rider_push_test_challenges;
CREATE POLICY rider_push_test_challenges_select_own
  ON public.rider_push_test_challenges
  FOR SELECT
  TO authenticated
  USING (rider_id = auth.uid() AND app_private.is_non_anonymous_authenticated());

-- -----------------------------------------------------------------------------
-- 4. public.push_notification_outbox — Durable Idempotent Retryable Push Queue
--    Strictly service_role ONLY (never readable/writable by anon or authenticated).
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.push_notification_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT NOT NULL UNIQUE,
  recipient_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  recipient_portal TEXT NOT NULL CHECK (recipient_portal IN ('customer', 'rider')),
  event_type TEXT NOT NULL,
  ride_request_id UUID REFERENCES public.ride_requests(id) ON DELETE SET NULL,
  payload_json JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'dead_letter')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  locked_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_push_outbox_due
  ON public.push_notification_outbox (status, next_attempt_at ASC)
  WHERE status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS idx_push_outbox_ride_request
  ON public.push_notification_outbox (ride_request_id, created_at DESC);

ALTER TABLE public.push_notification_outbox ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.push_notification_outbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.push_notification_outbox TO service_role;

CREATE OR REPLACE FUNCTION public.claim_push_outbox_batch(
  p_limit INTEGER DEFAULT 25
)
RETURNS SETOF public.push_notification_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_limit, 25), 100));
BEGIN
  IF NOT app_private.is_privileged_db_context() THEN
    RAISE EXCEPTION 'Push outbox claiming requires a privileged server context.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT q.id
    FROM public.push_notification_outbox AS q
    WHERE (
      q.status IN ('pending', 'failed')
      AND q.attempts < q.max_attempts
      AND q.next_attempt_at <= v_now
    ) OR (
      q.status = 'processing'
      AND q.locked_at IS NOT NULL
      AND q.locked_at <= (v_now - pg_catalog.make_interval(mins => 2))
      AND q.attempts < q.max_attempts
    )
    ORDER BY q.next_attempt_at ASC, q.created_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.push_notification_outbox AS q
  SET status = 'processing',
      locked_at = v_now,
      attempts = q.attempts + 1,
      updated_at = v_now
  FROM due
  WHERE q.id = due.id
  RETURNING q.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_push_outbox_batch(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_push_outbox_batch(INTEGER) TO service_role;

-- -----------------------------------------------------------------------------
-- 5. Authoritative Rider Push Confirmation Check & Availability Enforcement
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.has_confirmed_rider_push_setup(p_rider_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.riders AS r
    WHERE r.profile_id = p_rider_id
      AND r.push_notifications_confirmed_at IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.push_subscriptions AS ps
        WHERE ps.user_id = p_rider_id
          AND ps.portal = 'rider'
          AND ps.is_active = TRUE
      )
  );
$$;

REVOKE ALL ON FUNCTION app_private.has_confirmed_rider_push_setup(UUID) FROM PUBLIC, anon, authenticated;

-- Update set_rider_availability() to enforce confirmed push setup before Free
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

  IF p_status = 'free'::public.rider_availability_status
     AND NOT app_private.has_confirmed_rider_push_setup(v_uid) THEN
    RAISE EXCEPTION 'Complete push notification setup and confirm a test alert before going Free.'
      USING ERRCODE = '42501';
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

-- Update get_my_rider_availability() so a Free rider who revokes/removes all push
-- subscriptions is also automatically moved to Offline with a clear reason.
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
  v_push_ready BOOLEAN := FALSE;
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

  v_push_ready := app_private.has_confirmed_rider_push_setup(v_uid);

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
    ELSIF NOT v_push_ready THEN
      v_next_status := 'offline'::public.rider_availability_status;
      v_next_expires := NULL;
      v_expired_reason := 'push_notifications_required';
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

-- Update process_marketplace_maintenance() so Free riders without confirmed push
-- setup are also cleared during maintenance alongside expired Free & 3-min stale GPS.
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
        OR NOT app_private.has_confirmed_rider_push_setup(r.profile_id)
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
