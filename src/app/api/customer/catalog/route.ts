import { NextResponse } from 'next/server';
import { createSupabasePublicServerClient } from '@/lib/supabase/server';
import {
  loadCustomerCoverageCatalogWithClient,
  type CustomerCoverageSupabaseClient,
} from '@/lib/marketplace/customer-coverage';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
};

/**
 * GET /api/customer/catalog
 * Returns active pilot areas, active service zones (minimal public fields with
 * validated Polygon/MultiPolygon boundaries & centroids), and administrator-verified
 * active landmarks for customer discovery.
 * Uses anon/session Supabase client (RLS enforced; zero service_role).
 */
export async function GET() {
  const supabase = createSupabasePublicServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Marketplace catalog service is not configured.' },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  const result = await loadCustomerCoverageCatalogWithClient(
    supabase as unknown as CustomerCoverageSupabaseClient
  );

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  return NextResponse.json(result.data, {
    status: 200,
    headers: NO_STORE_HEADERS,
  });
}
