import { getServerAuthContext } from '@/lib/auth/server-auth';
import { isActiveAdminActor } from '@/lib/auth/access-control';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { listAdminAuditLogsWithClient } from '@/lib/admin/audit-logs';
import { loadAdminRecentRidesWithClient } from '@/lib/admin/monitoring';
import { AdminShell, type AdminInitialCounts } from '@/components/shells/AdminShell';
import type { AdminAuditRow, AdminRideRow } from '@/components/admin/types';
import type { RiderRecord } from '@/types/database';

export const dynamic = 'force-dynamic';

type RiderSummaryRow = Pick<
  RiderRecord,
  | 'approval_status'
  | 'verification_status'
  | 'legacy_verification_review_required'
  | 'contact_verified_at'
  | 'identity_verified_at'
  | 'eligibility_verified_at'
>;

export default async function AdminPage() {
  const auth = await getServerAuthContext();
  const isAuthorizedAdmin = isActiveAdminActor(auth.actor);

  let counts: AdminInitialCounts | null = null;
  let recentRides: AdminRideRow[] = [];
  let auditLogEntries: AdminAuditRow[] = [];

  if (isAuthorizedAdmin) {
    const supabase = await createSupabaseServerClient();
    if (supabase) {
      // Load ONLY the lightweight Overview metrics, top 8 recent rides, and
      // top 15 audit entries on initial render. Heavy secondary tabs (250-ward
      // GeoJSON catalogue, full monitoring, riders, landmarks, fares) lazy-load
      // from their authenticated /api/admin/* endpoints when opened.
      const [
        zonesCountRes,
        landmarksCountRes,
        invitationsCountRes,
        routeFaresCountRes,
        zoneFaresCountRes,
        ridersSummaryRes,
        recentRidesRes,
        auditLogsRes,
      ] = await Promise.all([
        supabase.from('zones').select('id', { count: 'exact', head: true }),
        supabase.from('landmarks').select('id', { count: 'exact', head: true }),
        supabase.from('invitations').select('id', { count: 'exact', head: true }),
        supabase
          .from('directional_route_prices')
          .select('id', { count: 'exact', head: true }),
        supabase
          .from('directional_zone_prices')
          .select('id', { count: 'exact', head: true }),
        supabase
          .from('riders')
          .select(
            'approval_status, verification_status, legacy_verification_review_required, contact_verified_at, identity_verified_at, eligibility_verified_at'
          ),
        loadAdminRecentRidesWithClient(supabase, 8),
        listAdminAuditLogsWithClient(supabase, { limit: 15 }),
      ]);

      recentRides = recentRidesRes;
      if (auditLogsRes.ok) {
        auditLogEntries = auditLogsRes.entries;
      }

      const riderRows = (ridersSummaryRes.data ?? []) as RiderSummaryRow[];
      let pendingApplications = 0;
      let readyForApproval = 0;
      let legacyReviewRequired = 0;
      let approvedRiders = 0;
      let suspendedRiders = 0;

      for (const r of riderRows) {
        if (r.approval_status === 'approved') {
          approvedRiders += 1;
        } else if (r.approval_status === 'suspended') {
          suspendedRiders += 1;
        } else if (r.approval_status === 'pending_approval') {
          pendingApplications += 1;
          const isReady =
            !r.legacy_verification_review_required &&
            r.verification_status === 'verified' &&
            Boolean(r.contact_verified_at) &&
            Boolean(r.identity_verified_at) &&
            Boolean(r.eligibility_verified_at);
          if (isReady) {
            readyForApproval += 1;
          }
        }
        if (r.legacy_verification_review_required) {
          legacyReviewRequired += 1;
        }
      }

      counts = {
        zones: zonesCountRes.count ?? 0,
        landmarks: landmarksCountRes.count ?? 0,
        invitations: invitationsCountRes.count ?? 0,
        riders: riderRows.length,
        directionalRoutePrices: routeFaresCountRes.count ?? 0,
        directionalZonePrices: zoneFaresCountRes.count ?? 0,
        adminAuditLogs: auditLogsRes.ok ? auditLogsRes.totalCount : 0,
        pendingApplications,
        readyForApproval,
        legacyReviewRequired,
        approvedRiders,
        suspendedRiders,
      };
    }
  }

  return (
    <AdminShell
      initialState={{
        dbConfigured: auth.dbConfigured,
        isAuthenticated: auth.isAuthenticated,
        isAuthorizedAdmin,
        fullName: auth.profile?.full_name ?? null,
        email: auth.email,
        counts,
        recentRides,
        auditLogs: auditLogEntries,
      }}
    />
  );
}
