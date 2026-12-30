import { NextResponse } from 'next/server';
import { createSupabasePublicServerClient } from '@/lib/supabase/server';
import { getActivePilotAreasWithClient } from '@/lib/rider/application';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
};

/**
 * Read-only availability endpoint returning distinct active `pilot_area_code` values
 * from `public.zones` using the ordinary public active-zone RLS read grant.
 * Never hardcodes or activates any service zone.
 */
export async function GET() {
  try {
    const supabase = createSupabasePublicServerClient();
    if (!supabase) {
      return NextResponse.json(
        {
          dbConfigured: false,
          activePilotAreas: [],
          status: 'unavailable',
          autoSelectedCode: null,
          error: 'Service area lookup is unavailable because the database is not configured.',
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const result = await getActivePilotAreasWithClient(supabase);
    if (result.error) {
      return NextResponse.json(
        {
          dbConfigured: true,
          activePilotAreas: [],
          status: 'unavailable',
          autoSelectedCode: null,
          error: result.error,
        },
        { status: 500, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        dbConfigured: true,
        activePilotAreas: result.activePilotAreas,
        status: result.status,
        autoSelectedCode: result.autoSelectedCode,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      {
        dbConfigured: true,
        activePilotAreas: [],
        status: 'unavailable',
        autoSelectedCode: null,
        error: 'Unable to check active pilot service areas right now.',
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
