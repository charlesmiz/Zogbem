import { NextResponse, type NextRequest } from 'next/server';
import {
  clearStaleServerAuthCookies,
  createSupabaseServerClient,
} from '@/lib/supabase/server';
import { verifyMutationOrigin } from '@/lib/auth/csrf';

export async function POST(request: NextRequest) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.' },
      { status: 403 }
    );
  }

  const supabase = await createSupabaseServerClient();
  if (supabase) {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) {
        await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
      }
    } catch {
      // Proceed to clear stale auth cookies locally.
    }
  }

  await clearStaleServerAuthCookies('default');

  return NextResponse.json({ signedOut: true });
}
