import { NextResponse } from 'next/server';
import { requireRiderSession } from '@/lib/auth/server-auth';
import { getRiderPushSetupStatus } from '@/lib/push/service';

/**
 * GET /api/rider/notifications/status
 * Returns server-authoritative Web Push setup, active device subscriptions,
 * pending test-alert challenge, and confirmation state for an approved rider.
 */
export async function GET() {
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

  try {
    const status = await getRiderPushSetupStatus(auth.context.userId);
    return NextResponse.json(status, { status: 200 });
  } catch {
    return NextResponse.json(
      { error: 'Could not load rider push notification status.' },
      { status: 500 }
    );
  }
}
