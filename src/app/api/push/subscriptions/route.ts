import { NextResponse, type NextRequest } from 'next/server';
import { getServerVapidEnv } from '@/config/server-env';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import {
  requireCustomerSession,
  requireRiderSession,
} from '@/lib/auth/server-auth';
import {
  validatePushEndpointUrl,
  validatePushSubscriptionInput,
} from '@/lib/push/payloads';
import {
  createSupabaseCustomerServerClient,
  createSupabaseServerClient,
} from '@/lib/supabase/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import type { PushPortal } from '@/types/database';

function resolveRequestedPortal(
  request: NextRequest,
  bodyPortal?: unknown
): PushPortal | null {
  if (bodyPortal === 'customer' || bodyPortal === 'rider') {
    return bodyPortal;
  }
  const queryPortal = request.nextUrl.searchParams.get('portal')?.trim().toLowerCase();
  if (queryPortal === 'customer' || queryPortal === 'rider') {
    return queryPortal;
  }
  const headerPortal = request.headers
    .get('x-zogbem-portal')
    ?.trim()
    .toLowerCase();
  if (headerPortal === 'customer' || headerPortal === 'rider') {
    return headerPortal;
  }
  return null;
}

async function authenticateForPortal(portal: PushPortal) {
  if (portal === 'rider') {
    const auth = await requireRiderSession({ requireApproved: false });
    if (!auth.ok) {
      return { ok: false as const, status: auth.status, message: auth.message };
    }
    const supabase = await createSupabaseServerClient();
    if (!supabase || !auth.context.userId) {
      return {
        ok: false as const,
        status: 503 as const,
        message: 'Supabase client is unavailable.',
      };
    }
    return {
      ok: true as const,
      userId: auth.context.userId,
      supabase,
    };
  }

  const auth = await requireCustomerSession();
  if (!auth.ok) {
    return { ok: false as const, status: auth.status, message: auth.message };
  }
  const supabase = await createSupabaseCustomerServerClient();
  if (!supabase) {
    return {
      ok: false as const,
      status: 503 as const,
      message: 'Supabase client is unavailable.',
    };
  }
  return {
    ok: true as const,
    userId: auth.customer.userId,
    supabase,
  };
}

/**
 * GET /api/push/subscriptions?portal=customer|rider
 * Lists the authenticated user's active Web Push subscriptions for the portal.
 */
export async function GET(request: NextRequest) {
  const portal = resolveRequestedPortal(request);
  if (!portal) {
    return NextResponse.json(
      { error: 'Portal query parameter or header (customer or rider) is required.' },
      { status: 400 }
    );
  }

  const auth = await authenticateForPortal(portal);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  const vapid = getServerVapidEnv();
  const { data, error } = await auth.supabase
    .from('push_subscriptions')
    .select('id, endpoint, device_label, is_active, last_seen_at, last_success_at, created_at')
    .eq('user_id', auth.userId)
    .eq('portal', portal)
    .eq('is_active', true)
    .order('updated_at', { ascending: false });

  if (error) {
    return NextResponse.json(
      { error: 'Could not load push subscriptions.' },
      { status: 500 }
    );
  }

  return NextResponse.json(
    {
      portal,
      vapidConfigured: vapid.isConfigured,
      publicVapidKey: vapid.publicKey,
      subscriptions: (data ?? []).map((row) => ({
        id: row.id as string,
        endpoint: row.endpoint as string,
        deviceLabel: (row.device_label as string | null) ?? null,
        lastSeenAt: row.last_seen_at as string,
        lastSuccessAt: (row.last_success_at as string | null) ?? null,
        createdAt: row.created_at as string,
      })),
    },
    { status: 200 }
  );
}

/**
 * POST /api/push/subscriptions
 * Registers or replaces a browser PushSubscription for the authenticated user.
 * Supports multiple devices per user and optional `previousEndpoint` rotation.
 */
export async function POST(request: NextRequest) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.' },
      { status: 403 }
    );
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

  const bodyObj =
    body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const portal = resolveRequestedPortal(request, bodyObj.portal);
  if (!portal) {
    return NextResponse.json(
      { error: 'Portal must be customer or rider.' },
      { status: 400 }
    );
  }

  const validation = validatePushSubscriptionInput({
    ...bodyObj,
    portal,
  });
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }

  const auth = await authenticateForPortal(portal);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  const nowIso = new Date().toISOString();
  const userAgent = request.headers.get('user-agent')?.slice(0, 240) ?? null;

  // If the browser rotated an old endpoint, deactivate the previous one cleanly
  if (
    typeof bodyObj.previousEndpoint === 'string' &&
    bodyObj.previousEndpoint.trim() &&
    bodyObj.previousEndpoint.trim() !== validation.endpoint
  ) {
    const prevCheck = validatePushEndpointUrl(bodyObj.previousEndpoint);
    if (prevCheck.ok) {
      await auth.supabase
        .from('push_subscriptions')
        .delete()
        .eq('user_id', auth.userId)
        .eq('portal', portal)
        .eq('endpoint', prevCheck.endpoint);
    }
  }

  const { data, error } = await auth.supabase
    .from('push_subscriptions')
    .upsert(
      {
        user_id: auth.userId,
        portal,
        endpoint: validation.endpoint,
        p256dh: validation.p256dh,
        auth: validation.auth,
        user_agent: userAgent,
        device_label: validation.deviceLabel,
        is_active: true,
        failure_count: 0,
        last_error: null,
        last_seen_at: nowIso,
        updated_at: nowIso,
      },
      {
        onConflict: 'user_id,endpoint',
      }
    )
    .select('id, endpoint, device_label, is_active, last_seen_at, updated_at')
    .single();

  if (error || !data) {
    return NextResponse.json(
      { error: 'Could not save push notification subscription.' },
      { status: 500 }
    );
  }

  return NextResponse.json(
    {
      subscription: {
        id: data.id as string,
        endpoint: data.endpoint as string,
        deviceLabel: (data.device_label as string | null) ?? null,
        isActive: Boolean(data.is_active),
        lastSeenAt: data.last_seen_at as string,
      },
    },
    { status: 201 }
  );
}

/**
 * DELETE /api/push/subscriptions
 * Removes a user's registered device subscription by `endpoint` or `id`.
 */
export async function DELETE(request: NextRequest) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.' },
      { status: 403 }
    );
  }

  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const bodyObj =
    body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const portal = resolveRequestedPortal(request, bodyObj.portal);
  if (!portal) {
    return NextResponse.json(
      { error: 'Portal must be customer or rider.' },
      { status: 400 }
    );
  }

  const auth = await authenticateForPortal(portal);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  const subscriptionId =
    typeof bodyObj.id === 'string' && bodyObj.id.trim()
      ? bodyObj.id.trim()
      : null;
  const endpoint =
    typeof bodyObj.endpoint === 'string' && bodyObj.endpoint.trim()
      ? bodyObj.endpoint.trim()
      : null;

  if (!subscriptionId && !endpoint) {
    return NextResponse.json(
      { error: 'Provide either subscription id or endpoint to remove.' },
      { status: 400 }
    );
  }

  let deleteQuery = auth.supabase
    .from('push_subscriptions')
    .delete()
    .eq('user_id', auth.userId)
    .eq('portal', portal);

  if (subscriptionId) {
    deleteQuery = deleteQuery.eq('id', subscriptionId);
  } else if (endpoint) {
    deleteQuery = deleteQuery.eq('endpoint', endpoint);
  }

  const { error } = await deleteQuery;
  if (error) {
    return NextResponse.json(
      { error: 'Could not remove push subscription.' },
      { status: 500 }
    );
  }

  // If a rider removed their last active device subscription, ensure they are not
  // left in Free mode without an active notification channel.
  if (portal === 'rider') {
    const { count } = await auth.supabase
      .from('push_subscriptions')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', auth.userId)
      .eq('portal', 'rider')
      .eq('is_active', true);

    if (!count || count === 0) {
      try {
        const admin = createSupabaseAdminClient();
        await admin
          .from('riders')
          .update({
            availability_status: 'offline',
            is_online: false,
            free_expires_at: null,
            push_notifications_confirmed_at: null,
            push_notifications_confirmed_endpoint: null,
            updated_at: new Date().toISOString(),
          })
          .eq('profile_id', auth.userId)
          .eq('availability_status', 'free');
      } catch {
        // DB RPC get_my_rider_availability() also enforces this on next read
      }
    }
  }

  return NextResponse.json({ removed: true }, { status: 200 });
}
