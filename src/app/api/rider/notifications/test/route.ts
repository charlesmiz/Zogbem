import { NextResponse, type NextRequest } from 'next/server';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { requireRiderSession } from '@/lib/auth/server-auth';
import { sendRiderPushTestAlert } from '@/lib/push/service';

/**
 * POST /api/rider/notifications/test
 * Sends a genuine server-originated Web Push test alert to the approved rider's
 * registered subscription(s). NEVER marks setup as confirmed — the rider must
 * explicitly confirm receipt via POST /api/rider/notifications/confirm.
 */
export async function POST(request: NextRequest) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.' },
      { status: 403 }
    );
  }

  const auth = await requireRiderSession({ requireApproved: true });
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  if (!auth.context.userId) {
    return NextResponse.json(
      { error: 'Rider session is unavailable.' },
      { status: 401 }
    );
  }

  let subscriptionId: string | null = null;
  try {
    const body = (await request.json()) as Record<string, unknown>;
    if (typeof body?.subscriptionId === 'string' && body.subscriptionId.trim()) {
      subscriptionId = body.subscriptionId.trim();
    }
  } catch {
    // Optional body
  }

  const result = await sendRiderPushTestAlert({
    riderId: auth.context.userId,
    subscriptionId,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status }
    );
  }

  return NextResponse.json(
    {
      sent: true,
      confirmed: false,
      challengeId: result.challengeId,
      expiresAt: result.expiresAt,
      deliveredDevices: result.deliveredDevices,
      message:
        'Test push alert sent! Once you see the notification on your device, tap it or press "I received the test alert" below to finish setup.',
    },
    { status: 200 }
  );
}
