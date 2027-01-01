'use client';

import { useCallback, useEffect, useState } from 'react';
import { Clock, Loader2, Navigation, RefreshCw, Route } from 'lucide-react';
import { PilotMapShell } from '@/components/map/PilotMapShell';
import type {
  MapMarkerOverlay,
  MapRouteOverlay,
} from '@/components/map/PilotMapCanvas';
import { Button } from '@/components/ui/Button';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { StatusTag } from '@/components/ui/StatusTag';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import type { CustomerActiveServiceZone } from '@/lib/marketplace/customer-coverage';
import {
  formatRouteDistanceKm,
  formatRouteDurationMin,
  formatRouteProfileLabel,
  formatSnapshotTimestamp,
  type AssignedRideJourneyRoutes,
} from '@/lib/marketplace/routing-types';

interface JourneyRoutesPanelProps {
  rideId: string;
  portal: 'customer' | 'rider';
  pickupCoords?: [number, number] | null;
  dropoffCoords?: [number, number] | null;
  pickupLabel: string;
  destinationLabel: string;
  activeZones?: CustomerActiveServiceZone[];
  /** Emphasize Segment B only during in_progress while still keeping full journey context visible */
  rideInProgress?: boolean;
}

interface RideRoutesApiResponse {
  rideId: string;
  pickupPoint: { latitude: number; longitude: number } | null;
  dropoffPoint: { latitude: number; longitude: number } | null;
  routes: AssignedRideJourneyRoutes;
}

/**
 * Shared post-assignment dual-segment journey view for BOTH the assigned
 * customer and the matched rider:
 *   - Segment A: Rider dispatch location snapshot -> Customer actual pickup
 *   - Segment B: Customer actual pickup -> Customer actual destination
 *
 * Uses a one-shot dispatch location snapshot (no continuous live GPS tracking
 * or simulated movement) and renders honest unavailable states if the rider's
 * dispatch location is missing/stale or road routing is unreachable.
 */
export function JourneyRoutesPanel({
  rideId,
  portal,
  pickupCoords = null,
  dropoffCoords = null,
  pickupLabel,
  destinationLabel,
  activeZones = [],
  rideInProgress = false,
}: JourneyRoutesPanelProps) {
  const [data, setData] = useState<RideRoutesApiResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadRoutes = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/rides/${encodeURIComponent(rideId)}/routes`, {
        cache: 'no-store',
        headers: {
          'X-Zogbem-Portal': portal,
        },
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.routes) {
        setError(
          json?.error ||
            'Road route estimates are temporarily unavailable for this ride.'
        );
        return;
      }
      setData(json as RideRoutesApiResponse);
    } catch {
      setError('Could not load road route estimates right now.');
    } finally {
      setLoading(false);
    }
  }, [rideId, portal]);

  useEffect(() => {
    void loadRoutes();
  }, [loadRoutes]);

  const effectivePickup: [number, number] | null = data?.pickupPoint
    ? [data.pickupPoint.latitude, data.pickupPoint.longitude]
    : pickupCoords;

  const effectiveDropoff: [number, number] | null = data?.dropoffPoint
    ? [data.dropoffPoint.latitude, data.dropoffPoint.longitude]
    : dropoffCoords;

  const routes = data?.routes ?? null;
  const dispatchLoc = routes?.riderDispatchLocation ?? null;
  const approach = routes?.approach ?? null;
  const trip = routes?.trip ?? null;
  const combined = routes?.combined ?? null;

  const snapshotTimeLabel = formatSnapshotTimestamp(
    dispatchLoc?.recordedAt ?? null
  );

  const routeOverlays: MapRouteOverlay[] = [];
  if (approach?.status === 'ok' && approach.geometry.length >= 2) {
    routeOverlays.push({
      id: 'segment-a-approach',
      coordinates: approach.geometry,
      color: '#FF6A0D',
      weight: rideInProgress ? 4 : 5,
      opacity: rideInProgress ? 0.65 : 0.92,
      dashArray: '8 6',
    });
  }
  if (trip?.status === 'ok' && trip.geometry.length >= 2) {
    routeOverlays.push({
      id: 'segment-b-trip',
      coordinates: trip.geometry,
      color: '#0F2A43',
      weight: 5,
      opacity: 0.95,
    });
  }

  const extraMarkers: MapMarkerOverlay[] = [];
  if (
    dispatchLoc?.status === 'available' &&
    dispatchLoc.latitude !== null &&
    dispatchLoc.longitude !== null
  ) {
    extraMarkers.push({
      id: 'rider-dispatch-snapshot',
      position: [dispatchLoc.latitude, dispatchLoc.longitude],
      label: snapshotTimeLabel
        ? `Rider snapshot (${snapshotTimeLabel})`
        : 'Rider dispatch snapshot',
      tone: 'emerald',
    });
  }
  if (effectivePickup) {
    extraMarkers.push({
      id: 'ride-pickup-point',
      position: effectivePickup,
      label: 'Pickup',
      tone: 'navy',
    });
  }
  if (effectiveDropoff) {
    extraMarkers.push({
      id: 'ride-dropoff-point',
      position: effectiveDropoff,
      label: 'Destination',
      tone: 'amber',
    });
  }

  return (
    <SurfaceCard
      kicker="Complete Journey Route"
      title={
        rideInProgress
          ? 'Pickup to destination & approach summary'
          : 'Rider approach & ride route estimates'
      }
      action={
        <Button
          variant="secondary"
          size="sm"
          disabled={loading}
          onClick={() => void loadRoutes()}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Refresh</span>
        </Button>
      }
    >
      <div className="space-y-4">
        <PilotMapShell
          heightClass={portal === 'customer' ? 'h-[280px] sm:h-[340px]' : 'h-56 sm:h-64'}
          enableEnhancedControls={portal === 'customer'}
          defaultMapTheme={portal === 'customer' ? 'daylight' : 'ink'}
          activeZones={activeZones}
          fitActiveZones={false}
          routeOverlays={routeOverlays}
          extraMarkers={extraMarkers}
          fitRoutes
          caption={
            dispatchLoc?.status === 'available' && snapshotTimeLabel
              ? `Dashed green: rider approach estimate from dispatch snapshot recorded at ${snapshotTimeLabel} WAT (not live GPS tracking). Solid navy: pickup to destination road route.`
              : 'Solid navy line shows the suggested road route from actual pickup to destination. Approach route is shown only when a fresh rider dispatch snapshot is available.'
          }
        />

        {loading && !routes && (
          <div className="flex items-center gap-2 rounded-3xl border border-hairline bg-canvas/50 px-3.5 py-3 text-xs text-ink-muted">
            <Loader2 className="h-4 w-4 animate-spin text-brand-navy" aria-hidden="true" />
            <span>Calculating road distance and indicative durations...</span>
          </div>
        )}

        {error && (
          <NoticeBanner tone="warning" title="Route estimate unavailable">
            {error}
          </NoticeBanner>
        )}

        {routes && (
          <div className="space-y-3">
            {/* Segment A: Rider dispatch snapshot -> Customer pickup */}
            <div className="rounded-3xl border border-hairline bg-canvas/50 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-status-success text-[11px] font-bold text-white">
                    A
                  </span>
                  <p className="text-xs font-semibold tracking-wider text-ink uppercase">
                    Rider to Pickup · Approach Estimate
                  </p>
                </div>
                {approach?.status === 'ok' ? (
                  <StatusTag tone="success">
                    {formatRouteDistanceKm(approach.distanceKm)} ·{' '}
                    {formatRouteDurationMin(approach.durationMinutes)}
                  </StatusTag>
                ) : (
                  <StatusTag tone="warning">Unavailable</StatusTag>
                )}
              </div>

              {approach?.status === 'ok' ? (
                <div className="mt-2 space-y-1 text-xs text-ink-muted">
                  <p className="flex items-center gap-1.5 text-ink">
                    <Navigation className="h-3.5 w-3.5 shrink-0 text-status-success" aria-hidden="true" />
                    <span>
                      From rider dispatch location to{' '}
                      <strong className="font-semibold">{pickupLabel}</strong>
                    </span>
                  </p>
                  <p>
                    {formatRouteProfileLabel(approach.profile)} · Based on rider
                    location snapshot
                    {snapshotTimeLabel ? ` recorded at ${snapshotTimeLabel} WAT` : ''}.
                    Not live tracking.
                  </p>
                </div>
              ) : (
                <p className="mt-2 text-xs leading-relaxed text-ink-muted">
                  {approach?.unavailableReason ??
                    dispatchLoc?.unavailableReason ??
                    'Rider approach estimate is unavailable.'}
                </p>
              )}
            </div>

            {/* Segment B: Customer pickup -> Customer destination */}
            <div className="rounded-3xl border border-hairline bg-canvas/50 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-brand-navy text-[11px] font-bold text-white">
                    B
                  </span>
                  <p className="text-xs font-semibold tracking-wider text-ink uppercase">
                    Pickup to Destination · Ride Route
                  </p>
                </div>
                {trip?.status === 'ok' ? (
                  <StatusTag tone="navy">
                    {formatRouteDistanceKm(trip.distanceKm)} ·{' '}
                    {formatRouteDurationMin(trip.durationMinutes)}
                  </StatusTag>
                ) : (
                  <StatusTag tone="warning">Unavailable</StatusTag>
                )}
              </div>

              {trip?.status === 'ok' ? (
                <div className="mt-2 space-y-1 text-xs text-ink-muted">
                  <p className="flex items-center gap-1.5 text-ink">
                    <Route className="h-3.5 w-3.5 shrink-0 text-brand-navy" aria-hidden="true" />
                    <span>
                      <strong className="font-semibold">{pickupLabel}</strong> →{' '}
                      <strong className="font-semibold">{destinationLabel}</strong>
                    </span>
                  </p>
                  <p>
                    {formatRouteProfileLabel(trip.profile)} using actual trip
                    coordinates.
                  </p>
                </div>
              ) : (
                <p className="mt-2 text-xs leading-relaxed text-ink-muted">
                  {trip?.unavailableReason ??
                    'Road route between pickup and destination is unavailable.'}
                </p>
              )}
            </div>

            {/* Combined estimate shown ONLY when BOTH Segment A and Segment B succeeded */}
            {combined && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand-navy-border bg-brand-navy-soft px-3.5 py-2.5 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-brand-navy">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Combined estimate (approach + ride)</span>
                </span>
                <span className="font-semibold text-brand-navy tabular-nums">
                  ~{combined.totalDurationMinutes} min total (
                  {combined.approachDurationMinutes} min approach +{' '}
                  {combined.tripDurationMinutes} min ride ·{' '}
                  {combined.totalDistanceKm.toFixed(1)} km)
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </SurfaceCard>
  );
}
