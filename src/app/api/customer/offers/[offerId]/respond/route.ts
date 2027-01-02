import { NextResponse, type NextRequest } from 'next/server';
import { requireCustomerSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseCustomerServerClient } from '@/lib/supabase/server';
import { notifyRideLifecyclePush } from '@/lib/push/service';

/**
 * POST /api/customer/offers/[offerId]/respond
 * Allows the owning customer to accept or decline a rider's counteroffer:
 *   - `accept`: invokes atomic `public.accept_ride_offer` (FOR UPDATE lock,
 *     single agreement, winning rider -> busy, competing offers declined).
 *   - `decline`: invokes `public.decline_ride_offer` (declines ONLY this
 *     counteroffer — keeps the customer's ride request OPEN for other riders!).
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ offerId: string }> }
) {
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

  const action =
    body && typeof body === 'object'
      ? (body as Record<string, unknown>).action
      : null;

  const { offerId } = await context.params;
  const supabase = await createSupabaseCustomerServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  if (action === 'accept') {
    const { data, error } = await supabase.rpc('accept_ride_offer', {
      p_offer_id: offerId,
    });

    if (error) {
      const status =
        error.code === '42501'
          ? 403
          : error.code === 'P0002'
            ? 404
            : error.code === '40001' || error.code === '23505'
              ? 409
              : 400;
      return NextResponse.json({ error: error.message }, { status });
    }

    const agreement = Array.isArray(data) ? data[0] : data;
    if (agreement?.ride_request_id) {
      await notifyRideLifecyclePush({
        rideRequestId: agreement.ride_request_id as string,
        eventType: 'customer_counteroffer_accepted',
        idempotencySuffix: offerId,
        targetPortals: ['rider'],
        fareNgn:
          typeof agreement.agreed_fare_ngn === 'number'
            ? agreement.agreed_fare_ngn
            : null,
        explicitRiderId:
          typeof agreement.matched_rider_id === 'string'
            ? agreement.matched_rider_id
            : null,
      });
    }
    return NextResponse.json({ action: 'accept', agreement }, { status: 200 });
  }

  if (action === 'decline') {
    const { data, error } = await supabase.rpc('decline_ride_offer', {
      p_offer_id: offerId,
    });

    if (error) {
      const status =
        error.code === '42501'
          ? 403
          : error.code === 'P0002'
            ? 404
            : error.code === '40001'
              ? 409
              : 400;
      return NextResponse.json({ error: error.message }, { status });
    }

    const result = Array.isArray(data) ? data[0] : data;
    return NextResponse.json(
      {
        action: 'decline',
        result,
        message: 'Counteroffer declined. Your ride request remains open.',
      },
      { status: 200 }
    );
  }

  return NextResponse.json(
    { error: 'Action must be accept or decline.' },
    { status: 400 }
  );
}
