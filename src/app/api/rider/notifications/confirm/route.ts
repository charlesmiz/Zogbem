import { NextResponse, type NextRequest } from 'next/server';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { requireRiderSession } from '@/lib/auth/server-auth';
import { confirmRiderPushTestAlert } from '@/lib/push/service';

/**
 * POST /api/rider/notifications/confirm
 * Persists server-side confirmation that an approved rider received the
 * server-originated test push alert, unlocking Free mode.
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

  let challengeId = '';
  try {
    const body = (await request.json()) as Record<string, unknown>;
    if (typeof body?.challengeId === 'string') {
      challengeId = body.challengeId.trim();
    }
  } catch {
    return NextResponse.json(
      { error: 'Malformed JSON request body.' },
      { status: 400 }
    );
  }

  const result = await confirmRiderPushTestAlert({
    riderId: auth.context.userId,
    challengeId,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status }
    );
  }

  return NextResponse.json(
    {
      confirmed: true,
      confirmedAt: result.confirmedAt,
      message:
        'Test alert confirmed. You can now switch to Free mode with fresh GPS inside an active service zone.',
    },
    { status: 200 }
  );
}
