import crypto from 'node:crypto';
import * as webpushModule from 'web-push';
import { getServerVapidEnv } from '@/config/server-env';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  assertPrivacySafePushPayload,
  buildPushPayloadForEvent,
  computePushRetryDelaySeconds,
  isExpiredPushSubscriptionStatus,
  type MinimalPushPayload,
  type PushNotificationEventType,
} from '@/lib/push/payloads';
import type { PushPortal, PushSubscriptionRecord } from '@/types/database';

const webpush =
  (webpushModule as unknown as { default?: typeof webpushModule }).default ??
  webpushModule;

export interface PushDeliveryTransportResult {
  ok: boolean;
  statusCode?: number;
  errorMessage?: string;
}

export type PushDeliveryTransport = (
  subscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  },
  payloadJson: string,
  options?: { TTL?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high' }
) => Promise<PushDeliveryTransportResult>;

export interface PushOutboxItem {
  id: string;
  idempotency_key: string;
  recipient_user_id: string;
  recipient_portal: PushPortal;
  event_type: string;
  ride_request_id: string | null;
  payload_json: MinimalPushPayload;
  status: string;
  attempts: number;
  max_attempts: number;
  next_attempt_at: string;
}

export interface ProcessOutboxSummary {
  claimed: number;
  sent: number;
  retried: number;
  deadLettered: number;
  prunedSubscriptions: number;
  skippedUnconfigured: boolean;
}

let vapidInitializedForKey: string | null = null;

function ensureWebPushConfigured(): { ok: boolean; error?: string } {
  const env = getServerVapidEnv();
  if (!env.isConfigured) {
    return {
      ok: false,
      error:
        'Web Push VAPID credentials are not configured on the server (NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT).',
    };
  }

  const fingerprint = `${env.subject}|${env.publicKey}`;
  if (vapidInitializedForKey !== fingerprint) {
    webpush.setVapidDetails(env.subject, env.publicKey, env.privateKey);
    vapidInitializedForKey = fingerprint;
  }
  return { ok: true };
}

export const defaultWebPushTransport: PushDeliveryTransport = async (
  subscription,
  payloadJson,
  options
) => {
  const configured = ensureWebPushConfigured();
  if (!configured.ok) {
    return {
      ok: false,
      statusCode: 503,
      errorMessage: configured.error,
    };
  }

  try {
    const response = await webpush.sendNotification(subscription, payloadJson, {
      TTL: options?.TTL ?? 300,
      urgency: options?.urgency ?? 'high',
    });
    return { ok: true, statusCode: response.statusCode };
  } catch (err) {
    const statusCode =
      typeof (err as { statusCode?: unknown })?.statusCode === 'number'
        ? ((err as { statusCode: number }).statusCode as number)
        : undefined;
    const rawMsg =
      err instanceof Error ? err.message : 'Web Push delivery failed.';
    return {
      ok: false,
      statusCode,
      errorMessage: rawMsg.slice(0, 240),
    };
  }
};

function hashChallengeToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function logPushWarning(
  event: string,
  meta: Record<string, string | number | boolean | null | undefined>
): void {
  // Never log endpoint secrets, p256dh/auth keys, phone numbers, or coordinates
  console.warn(`[GBEMIDEBE:push] ${event}`, meta);
}

/**
 * Pure delivery evaluator used by both the production outbox worker and unit tests
 * to verify 404/410 subscription pruning, multi-device fan-out, and retry scheduling.
 */
export async function deliverPayloadToSubscriptions(params: {
  subscriptions: ReadonlyArray<
    Pick<PushSubscriptionRecord, 'id' | 'endpoint' | 'p256dh' | 'auth'>
  >;
  payload: MinimalPushPayload;
  transport: PushDeliveryTransport;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
}): Promise<{
  deliveredCount: number;
  expiredSubscriptionIds: string[];
  transientFailureCount: number;
  lastError: string | null;
}> {
  const safePayload = assertPrivacySafePushPayload(params.payload);
  const serialized = JSON.stringify(safePayload);

  let deliveredCount = 0;
  const expiredSubscriptionIds: string[] = [];
  let transientFailureCount = 0;
  let lastError: string | null = null;

  for (const sub of params.subscriptions) {
    const res = await params.transport(
      {
        endpoint: sub.endpoint,
        keys: { p256dh: sub.p256dh, auth: sub.auth },
      },
      serialized,
      { TTL: 300, urgency: params.urgency ?? 'high' }
    );

    if (res.ok) {
      deliveredCount += 1;
    } else if (isExpiredPushSubscriptionStatus(res.statusCode)) {
      expiredSubscriptionIds.push(sub.id);
      lastError = `Subscription expired (${res.statusCode})`;
    } else {
      transientFailureCount += 1;
      lastError = res.errorMessage ?? `Push error (${res.statusCode ?? 'unknown'})`;
    }
  }

  return {
    deliveredCount,
    expiredSubscriptionIds,
    transientFailureCount,
    lastError,
  };
}

/**
 * Enqueues one or more privacy-safe push notifications into `public.push_notification_outbox`
 * with idempotency keys so duplicate webhook/retry dispatches never duplicate alerts.
 */
export async function enqueuePushNotifications(
  entries: ReadonlyArray<{
    idempotencyKey: string;
    recipientUserId: string;
    recipientPortal: PushPortal;
    eventType: PushNotificationEventType;
    rideRequestId?: string | null;
    payload: MinimalPushPayload;
  }>
): Promise<number> {
  if (entries.length === 0) return 0;

  try {
    const admin = createSupabaseAdminClient();
    const rows = entries.map((entry) => ({
      idempotency_key: entry.idempotencyKey.slice(0, 180),
      recipient_user_id: entry.recipientUserId,
      recipient_portal: entry.recipientPortal,
      event_type: entry.eventType,
      ride_request_id: entry.rideRequestId ?? null,
      payload_json: assertPrivacySafePushPayload(entry.payload),
      status: 'pending',
      attempts: 0,
      max_attempts: 5,
      next_attempt_at: new Date().toISOString(),
    }));

    const { error } = await admin
      .from('push_notification_outbox')
      .upsert(rows, {
        onConflict: 'idempotency_key',
        ignoreDuplicates: true,
      });

    if (error) {
      logPushWarning('outbox_enqueue_failed', {
        code: error.code,
        count: rows.length,
      });
      return 0;
    }
    return rows.length;
  } catch (err) {
    logPushWarning('outbox_enqueue_exception', {
      message: err instanceof Error ? err.message.slice(0, 120) : 'unknown',
    });
    return 0;
  }
}

/**
 * Claims and processes a batch of due rows from `public.push_notification_outbox`.
 * Safe to call immediately after enqueue (best-effort) and from `/api/cron/marketplace`
 * for durable retries.
 */
export async function processPushOutboxBatch(options?: {
  limit?: number;
  transport?: PushDeliveryTransport;
}): Promise<ProcessOutboxSummary> {
  const transport = options?.transport ?? defaultWebPushTransport;

  if (!options?.transport && !getServerVapidEnv().isConfigured) {
    return {
      claimed: 0,
      sent: 0,
      retried: 0,
      deadLettered: 0,
      prunedSubscriptions: 0,
      skippedUnconfigured: true,
    };
  }

  try {
    const admin = createSupabaseAdminClient();
    const { data, error } = await admin.rpc('claim_push_outbox_batch', {
      p_limit: options?.limit ?? 25,
    });

    if (error || !Array.isArray(data) || data.length === 0) {
      if (error) {
        logPushWarning('outbox_claim_failed', { code: error.code });
      }
      return {
        claimed: 0,
        sent: 0,
        retried: 0,
        deadLettered: 0,
        prunedSubscriptions: 0,
        skippedUnconfigured: false,
      };
    }

    const items = data as PushOutboxItem[];
    let sent = 0;
    let retried = 0;
    let deadLettered = 0;
    let prunedSubscriptions = 0;

    for (const item of items) {
      const now = new Date();
      const nowIso = now.toISOString();

      const { data: subsData, error: subsError } = await admin
        .from('push_subscriptions')
        .select('id, endpoint, p256dh, auth')
        .eq('user_id', item.recipient_user_id)
        .eq('portal', item.recipient_portal)
        .eq('is_active', true);

      if (subsError) {
        const nextDelaySec = computePushRetryDelaySeconds(item.attempts);
        const exhausted = item.attempts >= item.max_attempts;
        await admin
          .from('push_notification_outbox')
          .update({
            status: exhausted ? 'dead_letter' : 'failed',
            locked_at: null,
            next_attempt_at: new Date(
              now.getTime() + nextDelaySec * 1000
            ).toISOString(),
            last_error: 'Failed to load active push subscriptions.',
            updated_at: nowIso,
          })
          .eq('id', item.id);
        if (exhausted) deadLettered += 1;
        else retried += 1;
        continue;
      }

      const activeSubs = (subsData ?? []) as Array<
        Pick<PushSubscriptionRecord, 'id' | 'endpoint' | 'p256dh' | 'auth'>
      >;

      // No active device subscriptions for this user — mark sent (no-op) so queue stays clean
      if (activeSubs.length === 0) {
        await admin
          .from('push_notification_outbox')
          .update({
            status: 'sent',
            locked_at: null,
            sent_at: nowIso,
            last_error: 'no_active_subscriptions',
            updated_at: nowIso,
          })
          .eq('id', item.id);
        sent += 1;
        continue;
      }

      const result = await deliverPayloadToSubscriptions({
        subscriptions: activeSubs,
        payload: item.payload_json,
        transport,
      });

      // Prune/deactivate permanently expired subscriptions (HTTP 404/410)
      if (result.expiredSubscriptionIds.length > 0) {
        prunedSubscriptions += result.expiredSubscriptionIds.length;
        await admin
          .from('push_subscriptions')
          .update({
            is_active: false,
            last_error: 'Subscription expired (404/410)',
            updated_at: nowIso,
          })
          .in('id', result.expiredSubscriptionIds);
      }

      if (result.deliveredCount > 0) {
        const succeededIds = activeSubs
          .map((s) => s.id)
          .filter((id) => !result.expiredSubscriptionIds.includes(id));

        if (succeededIds.length > 0) {
          await admin
            .from('push_subscriptions')
            .update({
              last_success_at: nowIso,
              failure_count: 0,
              last_error: null,
              updated_at: nowIso,
            })
            .in('id', succeededIds);
        }

        await admin
          .from('push_notification_outbox')
          .update({
            status: 'sent',
            locked_at: null,
            sent_at: nowIso,
            last_error: null,
            updated_at: nowIso,
          })
          .eq('id', item.id);
        sent += 1;
      } else if (result.transientFailureCount === 0) {
        // Every subscription was 404/410 and has now been deactivated — do not retry endlessly
        await admin
          .from('push_notification_outbox')
          .update({
            status: 'dead_letter',
            locked_at: null,
            last_error: 'All subscriptions expired (404/410) and were deactivated.',
            updated_at: nowIso,
          })
          .eq('id', item.id);
        deadLettered += 1;
      } else {
        const exhausted = item.attempts >= item.max_attempts;
        const nextDelaySec = computePushRetryDelaySeconds(item.attempts);
        await admin
          .from('push_notification_outbox')
          .update({
            status: exhausted ? 'dead_letter' : 'failed',
            locked_at: null,
            next_attempt_at: new Date(
              now.getTime() + nextDelaySec * 1000
            ).toISOString(),
            last_error: (result.lastError ?? 'Transient push failure').slice(
              0,
              240
            ),
            updated_at: nowIso,
          })
          .eq('id', item.id);

        logPushWarning('outbox_delivery_retry', {
          eventType: item.event_type,
          portal: item.recipient_portal,
          attempts: item.attempts,
          exhausted,
        });

        if (exhausted) deadLettered += 1;
        else retried += 1;
      }
    }

    return {
      claimed: items.length,
      sent,
      retried,
      deadLettered,
      prunedSubscriptions,
      skippedUnconfigured: false,
    };
  } catch (err) {
    logPushWarning('outbox_batch_exception', {
      message: err instanceof Error ? err.message.slice(0, 120) : 'unknown',
    });
    return {
      claimed: 0,
      sent: 0,
      retried: 0,
      deadLettered: 0,
      prunedSubscriptions: 0,
      skippedUnconfigured: false,
    };
  }
}

/**
 * Resolves the customer auth `user_id` (`customers.profile_id`) and safe zone/landmark
 * labels for a ride request so push notifications never leak private pickup info.
 */
async function loadSafeRidePushContext(rideRequestId: string): Promise<{
  customerUserId: string | null;
  matchedRiderId: string | null;
  proposedFareNgn: number | null;
  agreedFareNgn: number | null;
  pickupZoneName: string | null;
  dropoffName: string | null;
} | null> {
  try {
    const admin = createSupabaseAdminClient();
    const { data: rr } = await admin
      .from('ride_requests')
      .select(
        `
          id,
          customer_id,
          matched_rider_id,
          proposed_fare_ngn,
          agreed_fare_ngn,
          pickup_zone_id,
          dropoff_landmark_id
        `
      )
      .eq('id', rideRequestId)
      .maybeSingle();

    if (!rr) return null;

    const [customerRes, zoneRes, dropoffRes] = await Promise.all([
      rr.customer_id
        ? admin
            .from('customers')
            .select('profile_id')
            .eq('id', rr.customer_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      rr.pickup_zone_id
        ? admin
            .from('zones')
            .select('name')
            .eq('id', rr.pickup_zone_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      rr.dropoff_landmark_id
        ? admin
            .from('landmarks')
            .select('name')
            .eq('id', rr.dropoff_landmark_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    return {
      customerUserId:
        (customerRes.data as { profile_id?: string | null } | null)
          ?.profile_id ?? null,
      matchedRiderId: (rr.matched_rider_id as string | null) ?? null,
      proposedFareNgn:
        typeof rr.proposed_fare_ngn === 'number' ? rr.proposed_fare_ngn : null,
      agreedFareNgn:
        typeof rr.agreed_fare_ngn === 'number' ? rr.agreed_fare_ngn : null,
      pickupZoneName:
        (zoneRes.data as { name?: string | null } | null)?.name ?? null,
      dropoffName:
        (dropoffRes.data as { name?: string | null } | null)?.name ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * Enqueues and best-effort delivers incoming-request push alerts to newly matched
 * riders. Never throws — ride dispatch always succeeds even if push is down.
 */
export async function notifyRidersOfIncomingRequest(params: {
  rideRequestId: string;
  stage: number;
  riderIds: ReadonlyArray<string>;
}): Promise<void> {
  if (params.riderIds.length === 0) return;

  try {
    const ctx = await loadSafeRidePushContext(params.rideRequestId);
    const payload = buildPushPayloadForEvent({
      eventType: 'incoming_ride_request',
      portal: 'rider',
      rideRequestId: params.rideRequestId,
      fareNgn: ctx?.proposedFareNgn ?? null,
      pickupZoneName: ctx?.pickupZoneName ?? null,
      dropoffName: ctx?.dropoffName ?? null,
    });

    await enqueuePushNotifications(
      params.riderIds.map((riderId) => ({
        idempotencyKey: `incoming:${params.rideRequestId}:s${params.stage}:r:${riderId}`,
        recipientUserId: riderId,
        recipientPortal: 'rider' as const,
        eventType: 'incoming_ride_request' as const,
        rideRequestId: params.rideRequestId,
        payload,
      }))
    );

    await processPushOutboxBatch({ limit: Math.max(10, params.riderIds.length) });
  } catch (err) {
    logPushWarning('notify_incoming_riders_failed', {
      rideRequestId: params.rideRequestId,
      message: err instanceof Error ? err.message.slice(0, 120) : 'unknown',
    });
  }
}

/**
 * Enqueues and best-effort delivers ride lifecycle/negotiation push notifications
 * to the appropriate participant(s). Strictly non-blocking/non-fatal.
 */
export async function notifyRideLifecyclePush(params: {
  rideRequestId: string;
  eventType: Exclude<
    PushNotificationEventType,
    'incoming_ride_request' | 'rider_test_alert'
  >;
  idempotencySuffix: string;
  targetPortals: ReadonlyArray<PushPortal>;
  fareNgn?: number | null;
  cancelledBy?: 'customer' | 'rider' | 'admin' | null;
  explicitRiderId?: string | null;
}): Promise<void> {
  try {
    const ctx = await loadSafeRidePushContext(params.rideRequestId);
    if (!ctx) return;

    const entries: Array<{
      idempotencyKey: string;
      recipientUserId: string;
      recipientPortal: PushPortal;
      eventType: PushNotificationEventType;
      rideRequestId: string;
      payload: MinimalPushPayload;
    }> = [];

    for (const portal of params.targetPortals) {
      const recipientUserId =
        portal === 'customer'
          ? ctx.customerUserId
          : (params.explicitRiderId ?? ctx.matchedRiderId);

      if (!recipientUserId) continue;

      const payload = buildPushPayloadForEvent({
        eventType: params.eventType,
        portal,
        rideRequestId: params.rideRequestId,
        fareNgn: params.fareNgn ?? ctx.agreedFareNgn ?? ctx.proposedFareNgn,
        pickupZoneName: ctx.pickupZoneName,
        dropoffName: ctx.dropoffName,
        cancelledBy: params.cancelledBy ?? null,
      });

      entries.push({
        idempotencyKey: `${params.eventType}:${params.rideRequestId}:${portal}:${params.idempotencySuffix}`,
        recipientUserId,
        recipientPortal: portal,
        eventType: params.eventType,
        rideRequestId: params.rideRequestId,
        payload,
      });
    }

    if (entries.length === 0) return;

    await enqueuePushNotifications(entries);
    await processPushOutboxBatch({ limit: entries.length + 5 });
  } catch (err) {
    logPushWarning('notify_lifecycle_push_failed', {
      eventType: params.eventType,
      rideRequestId: params.rideRequestId,
      message: err instanceof Error ? err.message.slice(0, 120) : 'unknown',
    });
  }
}

/**
 * Generates a server-originated test-alert challenge and delivers a real Web Push
 * notification to the rider's registered subscription(s).
 * NEVER marks the rider's push setup as confirmed — explicit confirmation via
 * `confirmRiderPushTestAlert()` is mandatory.
 */
export async function sendRiderPushTestAlert(params: {
  riderId: string;
  subscriptionId?: string | null;
  transport?: PushDeliveryTransport;
}): Promise<
  | {
      ok: true;
      challengeId: string;
      expiresAt: string;
      deliveredDevices: number;
    }
  | { ok: false; status: number; error: string }
> {
  const transport = params.transport ?? defaultWebPushTransport;

  if (!params.transport && !getServerVapidEnv().isConfigured) {
    return {
      ok: false,
      status: 503,
      error:
        'Background push notifications are not yet configured on this server (missing VAPID keys). Contact GBEMIDEBE operations.',
    };
  }

  const admin = createSupabaseAdminClient();
  let query = admin
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth')
    .eq('user_id', params.riderId)
    .eq('portal', 'rider')
    .eq('is_active', true)
    .order('updated_at', { ascending: false });

  if (params.subscriptionId) {
    query = query.eq('id', params.subscriptionId);
  }

  const { data: subs, error: subsError } = await query;
  if (subsError) {
    return {
      ok: false,
      status: 500,
      error: 'Could not load your registered notification devices.',
    };
  }

  const activeSubs = (subs ?? []) as Array<
    Pick<PushSubscriptionRecord, 'id' | 'endpoint' | 'p256dh' | 'auth'>
  >;
  if (activeSubs.length === 0) {
    return {
      ok: false,
      status: 400,
      error:
        'No active push subscription is registered for this device yet. Enable notifications first.',
    };
  }

  const primarySub = activeSubs[0];
  const challengeToken = crypto.randomBytes(16).toString('hex');
  const challengeTokenHash = hashChallengeToken(challengeToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 15 * 60_000).toISOString();

  const { data: inserted, error: insertError } = await admin
    .from('rider_push_test_challenges')
    .insert({
      rider_id: params.riderId,
      subscription_id: primarySub.id,
      endpoint: primarySub.endpoint,
      challenge_token_hash: challengeTokenHash,
      expires_at: expiresAt,
    })
    .select('id')
    .single();

  if (insertError || !inserted?.id) {
    return {
      ok: false,
      status: 500,
      error: 'Could not initialize test notification challenge.',
    };
  }

  const challengeId = inserted.id as string;
  const payload = buildPushPayloadForEvent({
    eventType: 'rider_test_alert',
    portal: 'rider',
    challengeId,
  });

  const delivery = await deliverPayloadToSubscriptions({
    subscriptions: activeSubs,
    payload,
    transport,
    urgency: 'high',
  });

  const sentAt = new Date().toISOString();

  if (delivery.expiredSubscriptionIds.length > 0) {
    await admin
      .from('push_subscriptions')
      .update({
        is_active: false,
        last_error: 'Subscription expired during test alert (404/410)',
        updated_at: sentAt,
      })
      .in('id', delivery.expiredSubscriptionIds);
  }

  if (delivery.deliveredCount === 0) {
    await admin
      .from('rider_push_test_challenges')
      .update({
        delivery_error: (
          delivery.lastError ?? 'Push provider rejected test alert.'
        ).slice(0, 240),
      })
      .eq('id', challengeId);

    return {
      ok: false,
      status: 502,
      error:
        delivery.expiredSubscriptionIds.length > 0
          ? 'Your browser push subscription had expired and was cleared. Please re-enable notifications and try the test alert again.'
          : 'Could not deliver the test push alert to your device. Check your internet connection and browser notification settings, then try again.',
    };
  }

  await admin
    .from('rider_push_test_challenges')
    .update({
      sent_at: sentAt,
      delivery_error: null,
    })
    .eq('id', challengeId);

  return {
    ok: true,
    challengeId,
    expiresAt,
    deliveredDevices: delivery.deliveredCount,
  };
}

/**
 * Confirms receipt of a genuinely sent, unexpired rider test push alert and
 * persists server-side confirmation (`riders.push_notifications_confirmed_at`).
 */
export async function confirmRiderPushTestAlert(params: {
  riderId: string;
  challengeId: string;
}): Promise<
  | { ok: true; confirmedAt: string }
  | { ok: false; status: number; error: string }
> {
  if (!params.challengeId || params.challengeId.trim().length < 10) {
    return {
      ok: false,
      status: 400,
      error: 'A valid test alert challenge ID is required to confirm receipt.',
    };
  }

  const admin = createSupabaseAdminClient();
  const { data: challenge, error } = await admin
    .from('rider_push_test_challenges')
    .select('id, rider_id, subscription_id, endpoint, sent_at, expires_at, confirmed_at')
    .eq('id', params.challengeId)
    .eq('rider_id', params.riderId)
    .maybeSingle();

  if (error || !challenge) {
    return {
      ok: false,
      status: 404,
      error: 'Test alert challenge not found. Send a new test alert first.',
    };
  }

  if (!challenge.sent_at) {
    return {
      ok: false,
      status: 400,
      error:
        'This test alert was never successfully delivered by the push service. Send a new test alert first.',
    };
  }

  const now = new Date();
  if (new Date(challenge.expires_at as string).getTime() <= now.getTime()) {
    return {
      ok: false,
      status: 410,
      error: 'This test alert expired. Send a fresh test alert and confirm receipt.',
    };
  }

  // Verify rider still has an active push subscription
  const { count: activeSubCount } = await admin
    .from('push_subscriptions')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', params.riderId)
    .eq('portal', 'rider')
    .eq('is_active', true);

  if (!activeSubCount || activeSubCount < 1) {
    return {
      ok: false,
      status: 400,
      error:
        'No active push subscription was found for your rider account. Re-register this device and send a new test alert.',
    };
  }

  const confirmedAt = (challenge.confirmed_at as string | null) ?? now.toISOString();

  await Promise.all([
    admin
      .from('rider_push_test_challenges')
      .update({ confirmed_at: confirmedAt })
      .eq('id', challenge.id),
    admin
      .from('riders')
      .update({
        push_notifications_confirmed_at: confirmedAt,
        push_notifications_confirmed_endpoint: challenge.endpoint as string,
        updated_at: now.toISOString(),
      })
      .eq('profile_id', params.riderId),
  ]);

  return { ok: true, confirmedAt };
}

/**
 * Loads the server-authoritative notification setup status for a rider.
 */
export async function getRiderPushSetupStatus(riderId: string): Promise<{
  vapidConfigured: boolean;
  publicVapidKey: string;
  activeSubscriptionCount: number;
  subscriptions: Array<{
    id: string;
    endpoint: string;
    deviceLabel: string | null;
    lastSeenAt: string;
    lastSuccessAt: string | null;
  }>;
  pushNotificationsConfirmedAt: string | null;
  pushNotificationsReady: boolean;
  pendingChallenge: {
    id: string;
    sentAt: string;
    expiresAt: string;
  } | null;
}> {
  const vapidEnv = getServerVapidEnv();
  const admin = createSupabaseAdminClient();
  const nowIso = new Date().toISOString();

  const [riderRes, subsRes, challengeRes] = await Promise.all([
    admin
      .from('riders')
      .select('push_notifications_confirmed_at')
      .eq('profile_id', riderId)
      .maybeSingle(),
    admin
      .from('push_subscriptions')
      .select('id, endpoint, device_label, last_seen_at, last_success_at')
      .eq('user_id', riderId)
      .eq('portal', 'rider')
      .eq('is_active', true)
      .order('updated_at', { ascending: false }),
    admin
      .from('rider_push_test_challenges')
      .select('id, sent_at, expires_at')
      .eq('rider_id', riderId)
      .not('sent_at', 'is', null)
      .is('confirmed_at', null)
      .gt('expires_at', nowIso)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  const subscriptions = (subsRes.data ?? []).map((row) => ({
    id: row.id as string,
    endpoint: row.endpoint as string,
    deviceLabel: (row.device_label as string | null) ?? null,
    lastSeenAt: row.last_seen_at as string,
    lastSuccessAt: (row.last_success_at as string | null) ?? null,
  }));

  const pushNotificationsConfirmedAt =
    (riderRes.data?.push_notifications_confirmed_at as string | null) ?? null;

  return {
    vapidConfigured: vapidEnv.isConfigured,
    publicVapidKey: vapidEnv.publicKey,
    activeSubscriptionCount: subscriptions.length,
    subscriptions,
    pushNotificationsConfirmedAt,
    pushNotificationsReady:
      Boolean(pushNotificationsConfirmedAt) && subscriptions.length > 0,
    pendingChallenge:
      challengeRes.data && challengeRes.data.sent_at
        ? {
            id: challengeRes.data.id as string,
            sentAt: challengeRes.data.sent_at as string,
            expiresAt: challengeRes.data.expires_at as string,
          }
        : null,
  };
}
