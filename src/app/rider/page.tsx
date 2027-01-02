import {
  getServerAuthContext,
  isRiderOperationallyVerified,
} from '@/lib/auth/server-auth';
import { getCanonicalAppOrigin } from '@/config/env';
import {
  createSupabasePublicServerClient,
  createSupabaseServerClient,
} from '@/lib/supabase/server';
import {
  loadCustomerCoverageCatalogWithClient,
  type CustomerActiveServiceZone,
  type CustomerCoverageSupabaseClient,
} from '@/lib/marketplace/customer-coverage';
import { loadRiderMarketplaceBundle } from '@/lib/marketplace/rider-views';
import { RiderShell } from '@/components/shells/RiderShell';
import type {
  RiderPostAgreementRideView,
  RiderPreAgreementRequestView,
} from '@/lib/marketplace/projections';
import type { RiderHistoryItem } from '@/components/rider/types';
import type { RiderAvailabilityStatus } from '@/types/database';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const ALLOWED_CALLBACK_ERRORS = new Set([
  'verification_cancelled',
  'missing_code',
  'service_unavailable',
  'exchange_failed',
]);

function readSingleQueryParam(
  value: string | string[] | undefined
): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return null;
}

export default async function RiderPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const publicSupabase = createSupabasePublicServerClient();
  const [auth, resolvedParams, coverageResult] = await Promise.all([
    getServerAuthContext(),
    searchParams,
    publicSupabase
      ? loadCustomerCoverageCatalogWithClient(
          publicSupabase as unknown as CustomerCoverageSupabaseClient,
          { includeLandmarks: false }
        )
      : Promise.resolve({
          ok: false as const,
          error: 'Database unavailable',
        }),
  ]);

  const initialActiveZones: CustomerActiveServiceZone[] = coverageResult.ok
    ? coverageResult.data.zones
    : [];

  const activePilotAreas = coverageResult.ok
    ? coverageResult.data.pilotAreas
    : [];
  const pilotAreasResult =
    activePilotAreas.length === 0
      ? {
          activePilotAreas: [] as string[],
          status: 'unavailable' as const,
          autoSelectedCode: null as string | null,
        }
      : activePilotAreas.length === 1
        ? {
            activePilotAreas,
            status: 'single' as const,
            autoSelectedCode: activePilotAreas[0],
          }
        : {
            activePilotAreas,
            status: 'multiple' as const,
            autoSelectedCode: null as string | null,
          };

  const isOperationallyVerifiedRider =
    auth.isAuthenticated &&
    !auth.isAnonymous &&
    auth.profile?.role === 'rider' &&
    auth.profile.account_status === 'active' &&
    isRiderOperationallyVerified(auth.rider);

  let initialActiveMatchedRide: RiderPostAgreementRideView | null = null;
  let initialIncomingRequests: RiderPreAgreementRequestView[] = [];
  let initialRideHistory: RiderHistoryItem[] = [];
  let initialAvailabilityStatus: RiderAvailabilityStatus =
    auth.rider?.availability_status ??
    (auth.rider?.is_online ? 'free' : 'offline');
  let initialIsOnline = auth.rider?.is_online ?? false;
  let initialFreeExpiresAt = auth.rider?.free_expires_at ?? null;
  let initialLocationUpdatedAt = auth.rider?.location_updated_at ?? null;
  let initialRequiresFreshLocation =
    auth.rider?.requires_fresh_location_for_free ?? false;

  if (isOperationallyVerifiedRider && auth.profile) {
    const supabase = await createSupabaseServerClient();
    if (supabase) {
      const [bundle, availRes] = await Promise.all([
        loadRiderMarketplaceBundle(supabase, auth.profile.id),
        supabase.rpc('get_my_rider_availability'),
      ]);
      initialActiveMatchedRide = bundle.activeRide;
      initialIncomingRequests = bundle.incomingRequests;
      initialRideHistory = bundle.history;

      const availRow = Array.isArray(availRes.data)
        ? availRes.data[0]
        : availRes.data;
      if (availRow && typeof availRow === 'object') {
        initialAvailabilityStatus = (availRow.availability_status ??
          'offline') as RiderAvailabilityStatus;
        initialIsOnline = Boolean(availRow.is_online);
        initialFreeExpiresAt = (availRow.free_expires_at as string | null) ?? null;
        initialLocationUpdatedAt =
          (availRow.location_updated_at as string | null) ?? null;
        initialRequiresFreshLocation = Boolean(
          availRow.requires_fresh_location_for_free
        );
      }
    }
  }

  const applicationParam = readSingleQueryParam(resolvedParams.application);
  const rawAuthError = readSingleQueryParam(resolvedParams.auth_error);
  const rawPushChallenge = readSingleQueryParam(
    resolvedParams.pushTestChallenge
  );
  const initialPushTestChallengeId =
    rawPushChallenge && /^[a-f0-9-]{16,64}$/i.test(rawPushChallenge)
      ? rawPushChallenge
      : null;
  const authCallbackError =
    rawAuthError && ALLOWED_CALLBACK_ERRORS.has(rawAuthError)
      ? rawAuthError
      : null;

  const originValidation = getCanonicalAppOrigin();

  return (
    <RiderShell
      initialState={{
        dbConfigured: auth.dbConfigured,
        configuredAppOrigin: originValidation.ok ? originValidation.origin : null,
        isAuthenticated: auth.isAuthenticated,
        isAnonymous: auth.isAnonymous,
        profileId: auth.profile?.id ?? null,
        email: auth.email,
        emailVerified: auth.emailVerified,
        authFullName: auth.authFullName,
        role: auth.profile?.role ?? null,
        accountStatus: auth.profile?.account_status ?? null,
        fullName: auth.profile?.full_name ?? null,
        approvalStatus: auth.rider?.approval_status ?? null,
        verificationStatus: auth.rider?.verification_status ?? null,
        contactVerificationChannel:
          auth.rider?.contact_verification_channel ?? null,
        legacyVerificationReviewRequired:
          auth.rider?.legacy_verification_review_required ?? false,
        operationallyVerified: isOperationallyVerifiedRider,
        rejectionReason: auth.rider?.rejection_reason ?? null,
        pilotAreaCode: auth.rider?.pilot_area_code ?? null,
        plateNumber: auth.rider?.plate_number ?? null,
        bikeModel: auth.rider?.bike_model ?? null,
        bikeColor: auth.rider?.bike_color ?? null,
        isOnline: initialIsOnline,
        availabilityStatus: initialAvailabilityStatus,
        freeExpiresAt: initialFreeExpiresAt,
        locationUpdatedAt: initialLocationUpdatedAt,
        requiresFreshLocationForFree: initialRequiresFreshLocation,
        pushNotificationsConfirmedAt:
          auth.rider?.push_notifications_confirmed_at ?? null,
        initialPushTestChallengeId,
        activePilotAreas: pilotAreasResult.activePilotAreas,
        pilotAreaStatus: pilotAreasResult.status,
        autoSelectedPilotAreaCode: pilotAreasResult.autoSelectedCode,
        initialApplicationMode: applicationParam === 'complete',
        authCallbackError,
      }}
      initialActiveZones={initialActiveZones}
      initialActiveMatchedRide={initialActiveMatchedRide}
      initialIncomingRequests={initialIncomingRequests}
      initialRideHistory={initialRideHistory}
    />
  );
}
