import { getVerifiedCustomerSession } from '@/lib/auth/customer-session';
import {
  createSupabaseCustomerServerClient,
  createSupabasePublicServerClient,
} from '@/lib/supabase/server';
import {
  loadCustomerCoverageCatalogWithClient,
  type CustomerActiveServiceZone,
  type CustomerCoverageSupabaseClient,
} from '@/lib/marketplace/customer-coverage';
import { loadCustomerRidesBundle } from '@/lib/marketplace/customer-views';
import { CustomerShell } from '@/components/shells/CustomerShell';
import type {
  CustomerActiveRideView,
  CustomerDestinationOption,
  CustomerRideHistoryItem,
} from '@/components/customer/types';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function CustomerRidePortalPage() {
  const publicSupabase = createSupabasePublicServerClient();

  const [sessionResult, catalogResult] = await Promise.all([
    getVerifiedCustomerSession(),
    publicSupabase
      ? loadCustomerCoverageCatalogWithClient(
          publicSupabase as unknown as CustomerCoverageSupabaseClient
        )
      : Promise.resolve({
          ok: false as const,
          error: 'Database unavailable',
        }),
  ]);

  const { session, dbConfigured } = sessionResult;

  const initialActiveZones: CustomerActiveServiceZone[] =
    dbConfigured && catalogResult.ok ? catalogResult.data.zones : [];
  const initialDestinations: CustomerDestinationOption[] =
    dbConfigured && catalogResult.ok ? catalogResult.data.destinations : [];
  let initialActiveRide: CustomerActiveRideView | null = null;
  const initialRideHistory: CustomerRideHistoryItem[] = [];

  if (dbConfigured && session?.customerId) {
    const customerSupabase = await createSupabaseCustomerServerClient();
    if (customerSupabase) {
      const bundle = await loadCustomerRidesBundle(
        customerSupabase,
        session.customerId,
        { includeHistory: false }
      );
      initialActiveRide = bundle.activeRide;
    }
  }

  return (
    <CustomerShell
      initialSession={{
        dbConfigured,
        authenticated: Boolean(session),
        userId: session?.userId ?? null,
        customerId: session?.customerId ?? null,
        isAnonymous: session?.isAnonymous ?? false,
        displayName: session?.displayName ?? null,
        contactPhone: session?.contactPhone ?? null,
        phoneVerified: session?.phoneVerified ?? false,
      }}
      initialActiveZones={initialActiveZones}
      initialDestinations={initialDestinations}
      initialActiveRide={initialActiveRide}
      initialRideHistory={initialRideHistory}
    />
  );
}
