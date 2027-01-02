import type { PushPortal } from '@/types/database';

export type PushNotificationEventType =
  | 'incoming_ride_request'
  | 'customer_counteroffer_accepted'
  | 'rider_counteroffer_received'
  | 'fare_agreement_confirmed'
  | 'rider_en_route'
  | 'rider_arrived'
  | 'trip_completed'
  | 'ride_cancelled'
  | 'ride_expired'
  | 'rider_test_alert';

export interface MinimalPushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  eventType: PushNotificationEventType;
  rideRequestId?: string | null;
  challengeId?: string | null;
  requireInteraction?: boolean;
}

const PHONE_LIKE_PATTERN = /(?:\+?\d[\d\s()-]{8,}\d)/;
const COORDINATE_PAIR_PATTERN =
  /-?\d{1,2}\.\d{3,}\s*[,/]\s*-?\d{1,3}\.\d{3,}/;

const PRIVATE_OR_LOOPBACK_HOSTS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\.0\.0\.0$/,
  /^::1$/,
  /^\[::1\]$/,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /\.local$/i,
  /\.internal$/i,
];

/**
 * Validates that a browser Web Push endpoint URL is a well-formed public HTTPS
 * push-service URL (rejecting HTTP, embedded credentials, loopback, and private
 * network SSRF targets).
 */
export function validatePushEndpointUrl(
  rawEndpoint: unknown
): { ok: true; endpoint: string } | { ok: false; error: string } {
  if (typeof rawEndpoint !== 'string') {
    return { ok: false, error: 'Push subscription endpoint is required.' };
  }

  const trimmed = rawEndpoint.trim();
  if (trimmed.length < 16 || trimmed.length > 2048) {
    return { ok: false, error: 'Push subscription endpoint length is invalid.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Push subscription endpoint must be a valid URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'Push subscription endpoint must use HTTPS.',
    };
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return {
      ok: false,
      error: 'Push subscription endpoint cannot contain credentials.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || PRIVATE_OR_LOOPBACK_HOSTS.some((pattern) => pattern.test(host))) {
    return {
      ok: false,
      error: 'Push subscription endpoint host is not allowed.',
    };
  }

  return { ok: true, endpoint: trimmed };
}

/**
 * Validates a subscription payload coming from `PushSubscription.toJSON()`.
 */
export function validatePushSubscriptionInput(input: unknown):
  | {
      ok: true;
      endpoint: string;
      p256dh: string;
      auth: string;
      portal: PushPortal;
      deviceLabel: string | null;
    }
  | { ok: false; error: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Invalid push subscription payload.' };
  }

  const record = input as Record<string, unknown>;
  const portal = record.portal;
  if (portal !== 'customer' && portal !== 'rider') {
    return { ok: false, error: 'Portal must be customer or rider.' };
  }

  const endpointCheck = validatePushEndpointUrl(record.endpoint);
  if (!endpointCheck.ok) {
    return endpointCheck;
  }

  const keys =
    record.keys && typeof record.keys === 'object'
      ? (record.keys as Record<string, unknown>)
      : record;

  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';

  if (
    p256dh.length < 16 ||
    p256dh.length > 512 ||
    !/^[A-Za-z0-9\-_=]+$/.test(p256dh)
  ) {
    return { ok: false, error: 'Push subscription p256dh key is invalid.' };
  }

  if (
    auth.length < 8 ||
    auth.length > 256 ||
    !/^[A-Za-z0-9\-_=]+$/.test(auth)
  ) {
    return { ok: false, error: 'Push subscription auth key is invalid.' };
  }

  const deviceLabel =
    typeof record.deviceLabel === 'string' && record.deviceLabel.trim()
      ? record.deviceLabel.trim().slice(0, 80)
      : null;

  return {
    ok: true,
    endpoint: endpointCheck.endpoint,
    p256dh,
    auth,
    portal,
    deviceLabel,
  };
}

/**
 * Runtime privacy guard for Web Push payloads.
 * Guarantees push notifications NEVER expose customer phone numbers, exact
 * GPS coordinate pairs, private pickup notes, or external redirect URLs.
 */
export function assertPrivacySafePushPayload(
  payload: MinimalPushPayload
): MinimalPushPayload {
  const combinedText = `${payload.title} ${payload.body}`;

  if (PHONE_LIKE_PATTERN.test(combinedText)) {
    throw new Error(
      'PUSH_PRIVACY_VIOLATION: Push payload must not contain phone numbers.'
    );
  }

  if (COORDINATE_PAIR_PATTERN.test(combinedText)) {
    throw new Error(
      'PUSH_PRIVACY_VIOLATION: Push payload must not contain exact GPS coordinates.'
    );
  }

  if (!payload.url.startsWith('/') || payload.url.startsWith('//')) {
    throw new Error(
      'PUSH_PRIVACY_VIOLATION: Push notification URL must be a same-origin relative path.'
    );
  }

  return {
    title: payload.title.trim().slice(0, 100),
    body: payload.body.trim().slice(0, 200),
    url: payload.url,
    tag: payload.tag.trim().slice(0, 80),
    eventType: payload.eventType,
    rideRequestId: payload.rideRequestId ?? null,
    challengeId: payload.challengeId ?? null,
    requireInteraction: Boolean(payload.requireInteraction),
  };
}

function formatNairaSafe(amount: number | null | undefined): string | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return null;
  }
  return `₦${Math.round(amount).toLocaleString('en-NG')}`;
}

function sanitizeShortAreaLabel(value: string | null | undefined): string | null {
  if (!value || typeof value !== 'string') return null;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  if (PHONE_LIKE_PATTERN.test(cleaned) || COORDINATE_PAIR_PATTERN.test(cleaned)) {
    return null;
  }
  return cleaned.slice(0, 48);
}

/**
 * Builds minimal, privacy-safe Web Push payloads for all Phase 1 marketplace events.
 * Notice: NEVER accepts customer phone, exact pickup coordinates, or private pickup notes.
 */
export function buildPushPayloadForEvent(params: {
  eventType: PushNotificationEventType;
  portal: PushPortal;
  rideRequestId?: string | null;
  challengeId?: string | null;
  fareNgn?: number | null;
  pickupZoneName?: string | null;
  dropoffName?: string | null;
  cancelledBy?: 'customer' | 'rider' | 'admin' | null;
}): MinimalPushPayload {
  const fareText = formatNairaSafe(params.fareNgn);
  const pickupArea = sanitizeShortAreaLabel(params.pickupZoneName);
  const dropoffArea = sanitizeShortAreaLabel(params.dropoffName);
  const rideTag = params.rideRequestId
    ? `gbemidebe-${params.eventType}-${params.rideRequestId.slice(0, 8)}`
    : `gbemidebe-${params.eventType}`;

  switch (params.eventType) {
    case 'incoming_ride_request': {
      const routeHint =
        pickupArea && dropoffArea
          ? `${pickupArea} → ${dropoffArea}`
          : dropoffArea
            ? `Destination: ${dropoffArea}`
            : pickupArea
              ? `Near ${pickupArea}`
              : 'Nearby pickup in your active service zone';
      return assertPrivacySafePushPayload({
        title: 'New GBEMIDEBE Ride Request',
        body: fareText
          ? `${routeHint} · Proposed ${fareText}. Open Rider Portal to respond.`
          : `${routeHint}. Open Rider Portal to review and respond.`,
        url: '/rider',
        tag: rideTag,
        eventType: params.eventType,
        rideRequestId: params.rideRequestId ?? null,
        requireInteraction: true,
      });
    }

    case 'customer_counteroffer_accepted':
      return assertPrivacySafePushPayload({
        title: 'Counteroffer Accepted',
        body: fareText
          ? `Customer accepted ${fareText}. Open GBEMIDEBE to view pickup details and head out.`
          : 'Customer accepted your counteroffer. Open GBEMIDEBE to view pickup details.',
        url: '/rider',
        tag: rideTag,
        eventType: params.eventType,
        rideRequestId: params.rideRequestId ?? null,
        requireInteraction: true,
      });

    case 'rider_counteroffer_received':
      return assertPrivacySafePushPayload({
        title: 'New Fare Counteroffer',
        body: fareText
          ? `A nearby rider proposed ${fareText}. Open GBEMIDEBE to accept or decline.`
          : 'A nearby rider sent a fare counteroffer. Open GBEMIDEBE to review.',
        url: '/ride',
        tag: rideTag,
        eventType: params.eventType,
        rideRequestId: params.rideRequestId ?? null,
        requireInteraction: true,
      });

    case 'fare_agreement_confirmed':
      return assertPrivacySafePushPayload({
        title: 'Rider Matched & Fare Agreed',
        body: fareText
          ? `Your okada ride is confirmed at ${fareText}. Open GBEMIDEBE for rider details.`
          : 'Your okada ride is confirmed. Open GBEMIDEBE for rider details.',
        url: '/ride',
        tag: rideTag,
        eventType: params.eventType,
        rideRequestId: params.rideRequestId ?? null,
        requireInteraction: true,
      });

    case 'rider_en_route':
      return assertPrivacySafePushPayload({
        title: 'Your Rider Is On The Way',
        body: 'Your matched GBEMIDEBE rider is heading to your pickup spot.',
        url: '/ride',
        tag: rideTag,
        eventType: params.eventType,
        rideRequestId: params.rideRequestId ?? null,
      });

    case 'rider_arrived':
      return assertPrivacySafePushPayload({
        title: 'Your Rider Has Arrived',
        body: 'Your GBEMIDEBE rider has arrived at your pickup point.',
        url: '/ride',
        tag: rideTag,
        eventType: params.eventType,
        rideRequestId: params.rideRequestId ?? null,
        requireInteraction: true,
      });

    case 'trip_completed':
      return assertPrivacySafePushPayload({
        title: 'Trip Completed',
        body:
          params.portal === 'customer'
            ? 'Your GBEMIDEBE trip is complete. Settle the agreed cash fare and leave feedback.'
            : 'Trip marked complete. Refresh your GPS inside an active zone when ready to go Free.',
        url: params.portal === 'rider' ? '/rider' : '/ride',
        tag: rideTag,
        eventType: params.eventType,
        rideRequestId: params.rideRequestId ?? null,
      });

    case 'ride_cancelled':
      return assertPrivacySafePushPayload({
        title: 'Ride Cancelled',
        body:
          params.portal === 'rider'
            ? 'The customer cancelled the ride request before pickup.'
            : params.cancelledBy === 'rider'
              ? 'Your matched rider cancelled before pickup. Open GBEMIDEBE to request another ride.'
              : 'Your GBEMIDEBE ride request was cancelled.',
        url: params.portal === 'rider' ? '/rider' : '/ride',
        tag: rideTag,
        eventType: params.eventType,
        rideRequestId: params.rideRequestId ?? null,
      });

    case 'ride_expired':
      return assertPrivacySafePushPayload({
        title: 'Ride Request Expired',
        body:
          params.portal === 'rider'
            ? 'An open ride request expired before a fare was agreed.'
            : 'Your ride request expired before a rider matched. Open GBEMIDEBE to try again.',
        url: params.portal === 'rider' ? '/rider' : '/ride',
        tag: rideTag,
        eventType: params.eventType,
        rideRequestId: params.rideRequestId ?? null,
      });

    case 'rider_test_alert':
      return assertPrivacySafePushPayload({
        title: 'GBEMIDEBE Test Ride Alert',
        body: 'Your rider notifications are working! Tap this alert or return to the Rider Portal to confirm receipt.',
        url: params.challengeId
          ? `/rider?pushTestChallenge=${encodeURIComponent(params.challengeId)}`
          : '/rider',
        tag: 'gbemidebe-rider-test-alert',
        eventType: 'rider_test_alert',
        challengeId: params.challengeId ?? null,
        requireInteraction: true,
      });
  }
}

/**
 * HTTP status codes from Web Push services indicating the subscription is
 * permanently invalid or expired and must be deactivated/pruned.
 */
export function isExpiredPushSubscriptionStatus(
  statusCode: number | null | undefined
): boolean {
  return statusCode === 404 || statusCode === 410;
}

/**
 * Computes exponential retry delay in seconds for transient push delivery failures.
 */
export function computePushRetryDelaySeconds(attempts: number): number {
  const safeAttempts = Math.max(1, Math.min(attempts, 6));
  const scheduleSeconds = [15, 60, 180, 600, 1800, 3600];
  return scheduleSeconds[safeAttempts - 1] ?? 1800;
}
