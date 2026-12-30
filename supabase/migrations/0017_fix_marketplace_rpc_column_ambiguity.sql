-- =============================================================================
-- Migration 0017: Fix PL/pgSQL 42702 Column Ambiguity in Marketplace RPCs
-- Purpose:
--   Resolve PostgreSQL SQLSTATE 42702 ("column reference ... is ambiguous")
--   defects caused by unqualified table columns colliding with RETURNS TABLE
--   output parameters in four SECURITY DEFINER marketplace RPCs:
--     1. public.transition_ride_lifecycle(UUID, TEXT, TEXT)
--        - `cancel` branch: unqualified `ride_request_id` and `status` in
--          UPDATE public.offers / UPDATE public.request_notifications collided
--          with RETURNS TABLE columns `ride_request_id` and `status`.
--        - `en_route` & `arrived` branches: unqualified `rider_en_route_at`
--          and `arrived_at` in COALESCE(...) collided with RETURNS TABLE
--          output columns of the same names.
--     2. public.rider_accept_ride_request(UUID, TEXT)
--        - Unqualified `ride_request_id` and `status` in UPDATE public.offers
--          and UPDATE public.request_notifications collided with RETURNS TABLE
--          columns `ride_request_id` and `status`.
--     3. public.accept_ride_offer(UUID)
--        - Unqualified `ride_request_id` and `status` in UPDATE public.offers
--          and UPDATE public.request_notifications collided with RETURNS TABLE
--          columns `ride_request_id` and `status`.
--     4. public.admin_close_stuck_ride(UUID, public.ride_request_status, TEXT, TEXT)
--        - Unqualified `ride_request_id` in UPDATE public.offers and
--          UPDATE public.request_notifications collided with RETURNS TABLE
--          column `ride_request_id`.
--
--   Remediation (forward-only, zero destructive changes):
--     - Preserves exact function signatures, return columns, SECURITY DEFINER,
--       SET search_path = '', REVOKE/GRANT privileges, canonical FOR UPDATE
--       locking order, and all Migration 0014 & 0015 security invariants.
--     - Adds `#variable_conflict use_column` (matching Migration 0010).
--     - Aliases every UPDATE target table (`rr`, `o`, `rn`, `r`) and qualifies
--       every column reference in WHERE clauses and SET expressions.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. public.transition_ride_lifecycle()
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.transition_ride_lifecycle(
  p_ride_request_id UUID,
  p_action TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  ride_request_id UUID,
  status public.ride_request_status,
  rider_en_route_at TIMESTAMPTZ,
  arrived_at TIMESTAMPTZ,
  trip_started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancelled_by_role public.app_role,
  cancellation_reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid UUID := auth.uid();
  v_customer_id UUID := app_private.current_customer_id();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_request RECORD;
  v_is_customer BOOLEAN := FALSE;
  v_is_matched_rider BOOLEAN := FALSE;
  v_clean_reason TEXT := NULLIF(pg_catalog.btrim(p_reason), '');
  v_actor_role public.app_role;
  v_event_type TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_ride_request_id IS NULL OR p_action IS NULL THEN
    RAISE EXCEPTION 'Ride request ID and action are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT rr.*
  INTO v_request
  FROM public.ride_requests AS rr
  WHERE rr.id = p_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request not found.'
      USING ERRCODE = 'P0002';
  END IF;

  v_is_customer := (v_customer_id IS NOT NULL AND v_request.customer_id = v_customer_id);
  v_is_matched_rider := (app_private.is_approved_rider() AND v_request.matched_rider_id = v_uid);

  IF NOT v_is_customer AND NOT v_is_matched_rider THEN
    RAISE EXCEPTION 'You are not authorized to update this ride.'
      USING ERRCODE = '42501';
  END IF;

  IF p_action = 'en_route' THEN
    IF NOT v_is_matched_rider THEN
      RAISE EXCEPTION 'Only the matched rider may mark heading to pickup.'
        USING ERRCODE = '42501';
    END IF;
    IF v_request.status <> 'agreed'::public.ride_request_status THEN
      RAISE EXCEPTION 'Ride must be in agreed status to mark heading to pickup.'
        USING ERRCODE = '40001';
    END IF;

    UPDATE public.ride_requests AS rr
    SET status = 'rider_en_route'::public.ride_request_status,
        rider_en_route_at = COALESCE(rr.rider_en_route_at, v_now),
        updated_at = v_now
    WHERE rr.id = v_request.id;

    v_actor_role := 'rider'::public.app_role;
    v_event_type := 'rider_en_route';

  ELSIF p_action = 'arrived' THEN
    IF NOT v_is_matched_rider THEN
      RAISE EXCEPTION 'Only the matched rider may mark arrival at pickup.'
        USING ERRCODE = '42501';
    END IF;
    IF v_request.status NOT IN ('agreed'::public.ride_request_status, 'rider_en_route'::public.ride_request_status) THEN
      RAISE EXCEPTION 'Arrival can only be marked while agreed or heading to pickup.'
        USING ERRCODE = '40001';
    END IF;

    UPDATE public.ride_requests AS rr
    SET status = 'rider_en_route'::public.ride_request_status,
        rider_en_route_at = COALESCE(rr.rider_en_route_at, v_now),
        arrived_at = COALESCE(rr.arrived_at, v_now),
        updated_at = v_now
    WHERE rr.id = v_request.id;

    v_actor_role := 'rider'::public.app_role;
    v_event_type := 'rider_arrived_at_pickup';

  ELSIF p_action = 'start_trip' THEN
    IF NOT v_is_matched_rider THEN
      RAISE EXCEPTION 'Only the matched rider may start the trip.'
        USING ERRCODE = '42501';
    END IF;
    IF v_request.status <> 'rider_en_route'::public.ride_request_status OR v_request.arrived_at IS NULL THEN
      RAISE EXCEPTION 'Mark arrival at pickup before starting the trip.'
        USING ERRCODE = '40001';
    END IF;

    UPDATE public.ride_requests AS rr
    SET status = 'in_progress'::public.ride_request_status,
        trip_started_at = v_now,
        updated_at = v_now
    WHERE rr.id = v_request.id;

    v_actor_role := 'rider'::public.app_role;
    v_event_type := 'trip_started';

  ELSIF p_action = 'complete_trip' THEN
    IF NOT v_is_matched_rider THEN
      RAISE EXCEPTION 'Only the matched rider may complete the trip.'
        USING ERRCODE = '42501';
    END IF;
    IF v_request.status <> 'in_progress'::public.ride_request_status THEN
      RAISE EXCEPTION 'Only an in-progress trip can be marked completed.'
        USING ERRCODE = '40001';
    END IF;

    UPDATE public.ride_requests AS rr
    SET status = 'completed'::public.ride_request_status,
        completed_at = v_now,
        updated_at = v_now
    WHERE rr.id = v_request.id;

    -- Rider must confirm fresh GPS before becoming Free again
    UPDATE public.riders AS r
    SET availability_status = 'offline'::public.rider_availability_status,
        is_online = FALSE,
        free_expires_at = NULL,
        requires_fresh_location_for_free = TRUE,
        last_seen_at = v_now,
        updated_at = v_now
    WHERE r.profile_id = v_uid;

    v_actor_role := 'rider'::public.app_role;
    v_event_type := 'trip_completed';

  ELSIF p_action = 'cancel' THEN
    IF v_request.status = 'in_progress'::public.ride_request_status THEN
      RAISE EXCEPTION 'Ordinary cancellation is not permitted once the trip is in progress. Submit a problem report for administrator review.'
        USING ERRCODE = '40001';
    END IF;

    IF v_request.status IN (
      'completed'::public.ride_request_status,
      'cancelled'::public.ride_request_status,
      'expired'::public.ride_request_status
    ) THEN
      RAISE EXCEPTION 'This ride is already in a terminal state (%).', v_request.status
        USING ERRCODE = '40001';
    END IF;

    IF v_clean_reason IS NULL OR pg_catalog.char_length(v_clean_reason) < 3 THEN
      RAISE EXCEPTION 'A cancellation reason is required.'
        USING ERRCODE = '22023';
    END IF;

    IF v_is_customer THEN
      v_actor_role := 'customer'::public.app_role;
    ELSIF v_is_matched_rider THEN
      IF v_request.status NOT IN ('agreed'::public.ride_request_status, 'rider_en_route'::public.ride_request_status) THEN
        RAISE EXCEPTION 'Riders may only cancel an agreed trip before pickup.'
          USING ERRCODE = '40001';
      END IF;
      v_actor_role := 'rider'::public.app_role;
    END IF;

    UPDATE public.ride_requests AS rr
    SET status = 'cancelled'::public.ride_request_status,
        cancelled_by_role = v_actor_role,
        cancellation_reason = pg_catalog.left(v_clean_reason, 300),
        cancelled_at = v_now,
        updated_at = v_now
    WHERE rr.id = v_request.id;

    -- Close any remaining pending offers and notifications (qualified aliases prevent 42702)
    UPDATE public.offers AS o
    SET status = 'declined'::public.offer_status,
        responded_at = v_now,
        updated_at = v_now
    WHERE o.ride_request_id = v_request.id
      AND o.status = 'pending'::public.offer_status;

    UPDATE public.request_notifications AS rn
    SET status = 'expired'::public.notification_status,
        updated_at = v_now
    WHERE rn.ride_request_id = v_request.id
      AND rn.status IN (
        'queued'::public.notification_status,
        'sent'::public.notification_status,
        'viewed'::public.notification_status
      );

    -- Release matched rider from Busy back to Offline (requiring fresh GPS to go Free)
    IF v_request.matched_rider_id IS NOT NULL THEN
      UPDATE public.riders AS r
      SET availability_status = 'offline'::public.rider_availability_status,
          is_online = FALSE,
          free_expires_at = NULL,
          requires_fresh_location_for_free = TRUE,
          last_seen_at = v_now,
          updated_at = v_now
      WHERE r.profile_id = v_request.matched_rider_id;
    END IF;

    v_event_type := CASE
      WHEN v_actor_role = 'customer'::public.app_role THEN 'ride_cancelled_by_customer'
      ELSE 'ride_cancelled_by_rider'
    END;

  ELSE
    RAISE EXCEPTION 'Unsupported ride lifecycle action: %', p_action
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.events (
    ride_request_id,
    actor_role,
    actor_user_id,
    actor_customer_id,
    event_type,
    payload
  )
  VALUES (
    v_request.id,
    v_actor_role,
    v_uid,
    CASE WHEN v_actor_role = 'customer'::public.app_role THEN v_customer_id ELSE NULL END,
    v_event_type,
    pg_catalog.jsonb_build_object(
      'action', p_action,
      'previous_status', v_request.status,
      'reason', v_clean_reason
    )
  );

  RETURN QUERY
  SELECT
    rr.id AS ride_request_id,
    rr.status,
    rr.rider_en_route_at,
    rr.arrived_at,
    rr.trip_started_at,
    rr.completed_at,
    rr.cancelled_at,
    rr.cancelled_by_role,
    rr.cancellation_reason
  FROM public.ride_requests AS rr
  WHERE rr.id = v_request.id;
END;
$$;

REVOKE ALL ON FUNCTION public.transition_ride_lifecycle(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transition_ride_lifecycle(UUID, TEXT, TEXT) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. public.rider_accept_ride_request()
--    Preserves Migration 0015 canonical locking & live eligibility checks while
--    qualifying all UPDATE targets to eliminate 42702 ambiguity.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rider_accept_ride_request(
  p_ride_request_id UUID,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS TABLE (
  ride_request_id UUID,
  offer_id UUID,
  matched_rider_id UUID,
  agreed_fare_ngn INTEGER,
  status public.ride_request_status,
  customer_agreed_at TIMESTAMPTZ,
  rider_agreed_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_request RECORD;
  v_notif RECORD;
  v_offer_id UUID;
BEGIN
  IF v_uid IS NULL OR NOT app_private.is_non_anonymous_authenticated() THEN
    RAISE EXCEPTION 'An authenticated non-anonymous rider session is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_ride_request_id IS NULL THEN
    RAISE EXCEPTION 'Ride request ID is required.'
      USING ERRCODE = '22023';
  END IF;

  -- Lock 1: ride_requests
  SELECT rr.*
  INTO v_request
  FROM public.ride_requests AS rr
  WHERE rr.id = p_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Idempotent replay check: if this same rider already won this ride, return cleanly
  IF v_request.matched_rider_id = v_uid
     AND v_request.status IN (
       'agreed'::public.ride_request_status,
       'rider_en_route'::public.ride_request_status,
       'in_progress'::public.ride_request_status
     ) THEN
    SELECT o.id
    INTO v_offer_id
    FROM public.offers AS o
    WHERE o.ride_request_id = v_request.id
      AND o.rider_id = v_uid
      AND o.status = 'accepted'::public.offer_status
    LIMIT 1;

    RETURN QUERY
    SELECT
      v_request.id,
      v_offer_id,
      v_request.matched_rider_id,
      v_request.agreed_fare_ngn,
      v_request.status,
      v_request.customer_agreed_at,
      v_request.rider_agreed_at;
    RETURN;
  END IF;

  IF v_request.status NOT IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
     OR v_request.matched_rider_id IS NOT NULL THEN
    RAISE EXCEPTION 'This ride request has already been taken or is no longer open.'
      USING ERRCODE = '40001';
  END IF;

  IF v_request.expires_at <= v_now THEN
    RAISE EXCEPTION 'This ride request has expired.'
      USING ERRCODE = '22023';
  END IF;

  -- Lock 2: riders
  PERFORM 1
  FROM public.riders AS r
  WHERE r.profile_id = v_uid
  FOR UPDATE;

  PERFORM app_private.assert_rider_live_marketplace_eligibility(
    v_uid,
    v_request.pilot_area_code,
    v_now,
    v_request.id
  );

  -- Lock 3: request_notifications (must be active sent/viewed and unexpired)
  SELECT rn.*
  INTO v_notif
  FROM public.request_notifications AS rn
  WHERE rn.ride_request_id = v_request.id
    AND rn.rider_id = v_uid
  FOR UPDATE;

  IF NOT FOUND
     OR v_notif.status NOT IN ('sent'::public.notification_status, 'viewed'::public.notification_status)
     OR v_notif.expires_at <= v_now THEN
    RAISE EXCEPTION 'You do not have an active, unresponded notification for this ride request.'
      USING ERRCODE = '42501';
  END IF;

  -- Lock 4: check existing accepted offers
  IF EXISTS (
    SELECT 1
    FROM public.offers AS o
    WHERE o.ride_request_id = v_request.id
      AND o.status = 'accepted'::public.offer_status
  ) THEN
    RAISE EXCEPTION 'Another offer has already been accepted for this ride request.'
      USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.offers (
    ride_request_id,
    rider_id,
    actor_type,
    offer_kind,
    proposed_fare_ngn,
    note,
    status,
    idempotency_key,
    expires_at,
    responded_at
  )
  VALUES (
    v_request.id,
    v_uid,
    'rider'::public.offer_actor_type,
    'accept_original',
    v_request.proposed_fare_ngn,
    'Accepted customer proposed fare.',
    'accepted'::public.offer_status,
    NULLIF(pg_catalog.btrim(p_idempotency_key), ''),
    v_request.expires_at,
    v_now
  )
  RETURNING id INTO v_offer_id;

  UPDATE public.offers AS o
  SET status = 'declined'::public.offer_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE o.ride_request_id = v_request.id
    AND o.id <> v_offer_id
    AND o.status = 'pending'::public.offer_status;

  UPDATE public.ride_requests AS rr
  SET status = 'agreed'::public.ride_request_status,
      matched_rider_id = v_uid,
      agreed_fare_ngn = v_request.proposed_fare_ngn,
      customer_agreed_at = v_request.created_at,
      rider_agreed_at = v_now,
      updated_at = v_now
  WHERE rr.id = v_request.id;

  UPDATE public.riders AS r
  SET availability_status = 'busy'::public.rider_availability_status,
      is_online = FALSE,
      free_expires_at = NULL,
      last_seen_at = v_now,
      updated_at = v_now
  WHERE r.profile_id = v_uid;

  UPDATE public.request_notifications AS rn
  SET status = 'responded'::public.notification_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE rn.id = v_notif.id;

  UPDATE public.request_notifications AS rn
  SET status = 'expired'::public.notification_status,
      updated_at = v_now
  WHERE rn.ride_request_id = v_request.id
    AND rn.rider_id <> v_uid
    AND rn.status IN (
      'queued'::public.notification_status,
      'sent'::public.notification_status,
      'viewed'::public.notification_status
    );

  INSERT INTO public.events (
    ride_request_id,
    actor_role,
    actor_user_id,
    actor_customer_id,
    event_type,
    payload
  )
  VALUES (
    v_request.id,
    'rider'::public.app_role,
    v_uid,
    NULL,
    'fare_agreed_original',
    pg_catalog.jsonb_build_object(
      'offer_id', v_offer_id,
      'matched_rider_id', v_uid,
      'agreed_fare_ngn', v_request.proposed_fare_ngn
    )
  );

  RETURN QUERY
  SELECT
    v_request.id AS ride_request_id,
    v_offer_id AS offer_id,
    v_uid AS matched_rider_id,
    v_request.proposed_fare_ngn AS agreed_fare_ngn,
    'agreed'::public.ride_request_status AS status,
    v_request.created_at AS customer_agreed_at,
    v_now AS rider_agreed_at;
END;
$$;

REVOKE ALL ON FUNCTION public.rider_accept_ride_request(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rider_accept_ride_request(UUID, TEXT) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. public.accept_ride_offer()
--    Preserves Migration 0015 canonical locking & live eligibility checks while
--    qualifying all UPDATE targets to eliminate 42702 ambiguity.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accept_ride_offer(p_offer_id UUID)
RETURNS TABLE (
  ride_request_id UUID,
  offer_id UUID,
  matched_rider_id UUID,
  agreed_fare_ngn INTEGER,
  status public.ride_request_status,
  customer_agreed_at TIMESTAMPTZ,
  rider_agreed_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_ride_request_id UUID;
  v_offer_rider_id UUID;
  v_request RECORD;
  v_notif RECORD;
  v_offer RECORD;
  v_customer_id UUID;
  v_actor_role public.app_role;
  v_actor_user_id UUID;
  v_actor_customer_id UUID;
  v_customer_agreed_at TIMESTAMPTZ;
  v_rider_agreed_at TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to accept an offer.'
      USING ERRCODE = '42501';
  END IF;

  IF p_offer_id IS NULL THEN
    RAISE EXCEPTION 'Offer ID is required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT o.ride_request_id, o.rider_id
  INTO v_ride_request_id, v_offer_rider_id
  FROM public.offers AS o
  WHERE o.id = p_offer_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Offer not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Consistent Lock 1: ride_requests
  SELECT rr.*
  INTO v_request
  FROM public.ride_requests AS rr
  WHERE rr.id = v_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Consistent Lock 2: riders
  PERFORM 1
  FROM public.riders AS r
  WHERE r.profile_id = v_offer_rider_id
  FOR UPDATE;

  -- Consistent Lock 3: request_notifications
  SELECT rn.*
  INTO v_notif
  FROM public.request_notifications AS rn
  WHERE rn.ride_request_id = v_request.id
    AND rn.rider_id = v_offer_rider_id
  FOR UPDATE;

  -- Consistent Lock 4: offers
  SELECT o.*
  INTO v_offer
  FROM public.offers AS o
  WHERE o.id = p_offer_id
    AND o.ride_request_id = v_request.id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Offer not found for ride request.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_request.status NOT IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
     OR v_request.matched_rider_id IS NOT NULL THEN
    RAISE EXCEPTION 'This ride request is no longer available for offer acceptance.'
      USING ERRCODE = '40001';
  END IF;

  IF v_request.expires_at <= v_now THEN
    RAISE EXCEPTION 'This ride request has expired.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.offers AS o
    WHERE o.ride_request_id = v_request.id
      AND o.status = 'accepted'::public.offer_status
  ) THEN
    RAISE EXCEPTION 'Another offer has already been accepted for this ride request.'
      USING ERRCODE = '40001';
  END IF;

  IF v_offer.status <> 'pending'::public.offer_status THEN
    RAISE EXCEPTION 'This offer is no longer pending.'
      USING ERRCODE = '40001';
  END IF;

  IF v_offer.expires_at <= v_now THEN
    RAISE EXCEPTION 'This offer has expired.'
      USING ERRCODE = '22023';
  END IF;

  -- Full live rider eligibility revalidation
  PERFORM app_private.assert_rider_live_marketplace_eligibility(
    v_offer.rider_id,
    v_request.pilot_area_code,
    v_now,
    v_request.id
  );

  IF v_offer.actor_type = 'rider'::public.offer_actor_type THEN
    v_customer_id := app_private.current_customer_id();
    IF v_customer_id IS NULL OR v_customer_id <> v_request.customer_id THEN
      RAISE EXCEPTION 'Only the customer who owns this ride request may accept a rider offer.'
        USING ERRCODE = '42501';
    END IF;

    IF v_notif.id IS NULL
       OR v_notif.status NOT IN (
         'sent'::public.notification_status,
         'viewed'::public.notification_status,
         'responded'::public.notification_status
       )
       OR v_notif.expires_at <= v_now THEN
      RAISE EXCEPTION 'The rider notification associated with this offer has expired.'
        USING ERRCODE = '42501';
    END IF;

    v_actor_role := 'customer'::public.app_role;
    v_actor_user_id := v_uid;
    v_actor_customer_id := v_customer_id;
    v_rider_agreed_at := v_offer.created_at;
    v_customer_agreed_at := v_now;

  ELSIF v_offer.actor_type = 'customer'::public.offer_actor_type THEN
    IF v_uid IS DISTINCT FROM v_offer.rider_id
       OR NOT app_private.is_approved_rider() THEN
      RAISE EXCEPTION 'Only the targeted, approved and fully verified rider may accept this customer offer.'
        USING ERRCODE = '42501';
    END IF;

    IF v_notif.id IS NULL
       OR v_notif.status NOT IN ('sent'::public.notification_status, 'viewed'::public.notification_status)
       OR v_notif.expires_at <= v_now THEN
      RAISE EXCEPTION 'You do not have an active, unresponded notification for this ride request.'
        USING ERRCODE = '42501';
    END IF;

    v_actor_role := 'rider'::public.app_role;
    v_actor_user_id := v_uid;
    v_actor_customer_id := NULL;
    v_customer_agreed_at := v_offer.created_at;
    v_rider_agreed_at := v_now;
  ELSE
    RAISE EXCEPTION 'Unsupported offer actor type.'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.offers AS o
  SET status = 'accepted'::public.offer_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE o.id = v_offer.id;

  UPDATE public.offers AS o
  SET status = 'declined'::public.offer_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE o.ride_request_id = v_request.id
    AND o.id <> v_offer.id
    AND o.status = 'pending'::public.offer_status;

  UPDATE public.ride_requests AS rr
  SET status = 'agreed'::public.ride_request_status,
      matched_rider_id = v_offer.rider_id,
      agreed_fare_ngn = v_offer.proposed_fare_ngn,
      customer_agreed_at = v_customer_agreed_at,
      rider_agreed_at = v_rider_agreed_at,
      updated_at = v_now
  WHERE rr.id = v_request.id;

  UPDATE public.riders AS r
  SET availability_status = 'busy'::public.rider_availability_status,
      is_online = FALSE,
      free_expires_at = NULL,
      last_seen_at = v_now,
      updated_at = v_now
  WHERE r.profile_id = v_offer.rider_id;

  UPDATE public.request_notifications AS rn
  SET status = 'responded'::public.notification_status,
      responded_at = COALESCE(rn.responded_at, v_now),
      updated_at = v_now
  WHERE rn.id = v_notif.id;

  UPDATE public.request_notifications AS rn
  SET status = 'expired'::public.notification_status,
      updated_at = v_now
  WHERE rn.ride_request_id = v_request.id
    AND rn.rider_id <> v_offer.rider_id
    AND rn.status IN (
      'queued'::public.notification_status,
      'sent'::public.notification_status,
      'viewed'::public.notification_status
    );

  INSERT INTO public.events (
    ride_request_id,
    actor_role,
    actor_user_id,
    actor_customer_id,
    event_type,
    payload
  )
  VALUES (
    v_request.id,
    v_actor_role,
    v_actor_user_id,
    v_actor_customer_id,
    'offer_accepted',
    pg_catalog.jsonb_build_object(
      'offer_id', v_offer.id,
      'matched_rider_id', v_offer.rider_id,
      'agreed_fare_ngn', v_offer.proposed_fare_ngn,
      'accepted_by', v_actor_role
    )
  );

  RETURN QUERY
  SELECT
    v_request.id AS ride_request_id,
    v_offer.id AS offer_id,
    v_offer.rider_id AS matched_rider_id,
    v_offer.proposed_fare_ngn AS agreed_fare_ngn,
    'agreed'::public.ride_request_status AS status,
    v_customer_agreed_at AS customer_agreed_at,
    v_rider_agreed_at AS rider_agreed_at;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_ride_offer(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_ride_offer(UUID) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. public.admin_close_stuck_ride()
--    Qualifies all UPDATE targets to eliminate 42702 ambiguity on ride_request_id.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_close_stuck_ride(
  p_ride_request_id UUID,
  p_target_status public.ride_request_status,
  p_reason TEXT,
  p_ip_hash TEXT DEFAULT NULL
)
RETURNS TABLE (
  ride_request_id UUID,
  previous_status public.ride_request_status,
  new_status public.ride_request_status,
  audit_log_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_admin_id UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_request RECORD;
  v_clean_reason TEXT := NULLIF(pg_catalog.btrim(p_reason), '');
  v_audit_id UUID;
BEGIN
  IF v_admin_id IS NULL OR NOT app_private.is_active_admin() THEN
    RAISE EXCEPTION 'An active administrator session is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_ride_request_id IS NULL THEN
    RAISE EXCEPTION 'Ride request ID is required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_target_status NOT IN (
    'cancelled'::public.ride_request_status,
    'expired'::public.ride_request_status,
    'completed'::public.ride_request_status
  ) THEN
    RAISE EXCEPTION 'Admin closure target status must be cancelled, expired, or completed.'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_reason IS NULL OR pg_catalog.char_length(v_clean_reason) < 10 THEN
    RAISE EXCEPTION 'An administrative closure reason of at least 10 characters is required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT rr.*
  INTO v_request
  FROM public.ride_requests AS rr
  WHERE rr.id = p_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_request.status IN (
    'completed'::public.ride_request_status,
    'cancelled'::public.ride_request_status,
    'expired'::public.ride_request_status
  ) THEN
    RAISE EXCEPTION 'Ride request is already in terminal state (%).', v_request.status
      USING ERRCODE = '40001';
  END IF;

  IF p_target_status = 'completed'::public.ride_request_status
     AND v_request.status <> 'in_progress'::public.ride_request_status THEN
    RAISE EXCEPTION 'Admin completion is only valid for an in_progress trip.'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.ride_requests AS rr
  SET status = p_target_status,
      cancelled_by_role = CASE
        WHEN p_target_status = 'cancelled'::public.ride_request_status THEN 'admin'::public.app_role
        ELSE NULL
      END,
      cancellation_reason = CASE
        WHEN p_target_status = 'cancelled'::public.ride_request_status THEN pg_catalog.left(v_clean_reason, 300)
        ELSE rr.cancellation_reason
      END,
      cancelled_at = CASE
        WHEN p_target_status = 'cancelled'::public.ride_request_status THEN v_now
        ELSE rr.cancelled_at
      END,
      expired_at = CASE
        WHEN p_target_status = 'expired'::public.ride_request_status THEN v_now
        ELSE rr.expired_at
      END,
      completed_at = CASE
        WHEN p_target_status = 'completed'::public.ride_request_status THEN v_now
        ELSE rr.completed_at
      END,
      updated_at = v_now
  WHERE rr.id = v_request.id;

  -- Close pending offers and notifications (qualified aliases prevent 42702)
  UPDATE public.offers AS o
  SET status = 'expired'::public.offer_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE o.ride_request_id = v_request.id
    AND o.status = 'pending'::public.offer_status;

  UPDATE public.request_notifications AS rn
  SET status = 'expired'::public.notification_status,
      updated_at = v_now
  WHERE rn.ride_request_id = v_request.id
    AND rn.status IN (
      'queued'::public.notification_status,
      'sent'::public.notification_status,
      'viewed'::public.notification_status
    );

  -- Release matched rider back to offline with fresh-GPS requirement
  IF v_request.matched_rider_id IS NOT NULL THEN
    UPDATE public.riders AS r
    SET availability_status = 'offline'::public.rider_availability_status,
        is_online = FALSE,
        free_expires_at = NULL,
        requires_fresh_location_for_free = TRUE,
        updated_at = v_now
    WHERE r.profile_id = v_request.matched_rider_id;
  END IF;

  INSERT INTO public.events (
    ride_request_id,
    actor_role,
    actor_user_id,
    actor_customer_id,
    event_type,
    payload
  )
  VALUES (
    v_request.id,
    'admin'::public.app_role,
    v_admin_id,
    NULL,
    'admin_closed_ride',
    pg_catalog.jsonb_build_object(
      'previous_status', v_request.status,
      'new_status', p_target_status,
      'reason', v_clean_reason
    )
  );

  INSERT INTO public.admin_audit_logs (
    admin_user_id,
    action,
    target_table,
    target_id,
    before_state,
    after_state,
    reason,
    ip_hash
  )
  VALUES (
    v_admin_id,
    'ride_admin_close',
    'ride_requests',
    v_request.id::TEXT,
    pg_catalog.jsonb_build_object(
      'status', v_request.status,
      'matched_rider_id', v_request.matched_rider_id
    ),
    pg_catalog.jsonb_build_object(
      'status', p_target_status,
      'matched_rider_id', v_request.matched_rider_id
    ),
    v_clean_reason,
    NULLIF(pg_catalog.btrim(p_ip_hash), '')
  )
  RETURNING public.admin_audit_logs.id INTO v_audit_id;

  RETURN QUERY
  SELECT v_request.id, v_request.status, p_target_status, v_audit_id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_close_stuck_ride(UUID, public.ride_request_status, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_close_stuck_ride(UUID, public.ride_request_status, TEXT, TEXT) TO authenticated, service_role;
