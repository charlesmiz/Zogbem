'use client';

import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Clock,
  Compass,
  Loader2,
  MapPin,
  Navigation,
  RefreshCw,
  Route,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { PilotMapShell } from '@/components/map/PilotMapShell';
import type {
  MapFocusTarget,
  MapMarkerOverlay,
  MapRouteOverlay,
} from '@/components/map/PilotMapCanvas';
import { CustomerLocationSearch } from '@/components/customer/CustomerLocationSearch';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { Button } from '@/components/ui/Button';
import { FareInput } from '@/components/ui/FareInput';
import { FormField } from '@/components/ui/FormField';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { StatusTag } from '@/components/ui/StatusTag';
import { StepProgressHeader } from '@/components/ui/StepProgressHeader';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import {
  findActiveZoneForPickup,
  formatActiveCoverageSummary,
  getServiceZoneVisualStyle,
} from '@/lib/marketplace/customer-coverage';
import {
  applyDestinationPlaceSelection,
  applyManualDestinationPin,
  applyManualPickupPin,
  applyPickupPlaceSelection,
  hasConfirmedDestination,
  type CustomerPlaceSuggestion,
} from '@/lib/marketplace/place-search';
import {
  createUnavailableRouteSegment,
  formatRouteDistanceKm,
  formatRouteDurationMin,
  formatRouteProfileLabel,
  type RoadRouteSegment,
} from '@/lib/marketplace/routing-types';
import {
  formatNaira,
  type CustomerActiveServiceZone,
  type CustomerDestinationOption,
  type CustomerDiscoveryStep,
  type CustomerFareGuidanceBand,
  type CustomerRideDraft,
} from '@/components/customer/types';

interface CustomerDiscoveryFlowProps {
  step: CustomerDiscoveryStep;
  onStepChange: (step: CustomerDiscoveryStep) => void;
  draft: CustomerRideDraft;
  onDraftChange: (updater: (prev: CustomerRideDraft) => CustomerRideDraft) => void;
  dbConfigured: boolean;
  sessionAuthenticated: boolean;
  activeZones?: CustomerActiveServiceZone[];
  verifiedDestinations: CustomerDestinationOption[];
  onStartSessionPrompt: () => void;
  onSubmitRequest: (draft: CustomerRideDraft) => Promise<{ ok: boolean; error?: string }>;
  submittingRequest?: boolean;
}

export function CustomerDiscoveryFlow({
  step,
  onStepChange,
  draft,
  onDraftChange,
  dbConfigured,
  sessionAuthenticated,
  activeZones = [],
  verifiedDestinations,
  onStartSessionPrompt,
  onSubmitRequest,
  submittingRequest = false,
}: CustomerDiscoveryFlowProps) {
  const hasActiveCoverage = dbConfigured && activeZones.length > 0;
  const coverageSummary = formatActiveCoverageSummary(activeZones);
  const [destinationSearch, setDestinationSearch] = useState('');
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [fareError, setFareError] = useState<string | null>(null);
  const [guidanceLoading, setGuidanceLoading] = useState(false);
  const [guidanceError, setGuidanceError] = useState<string | null>(null);
  const [guidanceErrorKind, setGuidanceErrorKind] = useState<
    'coverage' | 'network' | 'request' | null
  >(null);
  const [guidanceRetryCount, setGuidanceRetryCount] = useState(0);
  const [fareGuidanceRequired, setFareGuidanceRequired] = useState(false);
  const [pickupZoneLabel, setPickupZoneLabel] = useState<string | null>(null);
  const [destinationZoneLabel, setDestinationZoneLabel] = useState<string | null>(null);
  const [routePreviewLoading, setRoutePreviewLoading] = useState(false);
  const [routePreviewRetryCount, setRoutePreviewRetryCount] = useState(0);
  const [pickupFocusTarget, setPickupFocusTarget] = useState<MapFocusTarget | null>(null);
  const [destinationFocusTarget, setDestinationFocusTarget] =
    useState<MapFocusTarget | null>(null);

  const selectedPickupLandmark = draft.pickupLandmarkId
    ? verifiedDestinations.find((d) => d.id === draft.pickupLandmarkId) ?? null
    : null;

  const matchedPickupZone = draft.pickupCoords
    ? findActiveZoneForPickup(draft.pickupCoords, activeZones)
    : selectedPickupLandmark
      ? activeZones.find((z) => z.id === selectedPickupLandmark.zoneId) ?? null
      : null;

  const pickupPinOutsideActiveZones =
    hasActiveCoverage &&
    draft.pickupCoords !== null &&
    matchedPickupZone === null;

  const trimmedPickupPlaceName = (draft.pickupPlaceName ?? '').trim();

  const pickupDisplay =
    trimmedPickupPlaceName ||
    selectedPickupLandmark?.name ||
    draft.pickupNote.trim() ||
    (draft.pickupCoords
      ? matchedPickupZone
        ? `${matchedPickupZone.name} (${draft.pickupCoords[0].toFixed(4)}, ${draft.pickupCoords[1].toFixed(4)})`
        : `Pin set (${draft.pickupCoords[0].toFixed(4)}, ${draft.pickupCoords[1].toFixed(4)})`
      : '');

  const trimmedDestinationLabel = (draft.destinationLabel ?? '').trim();
  const matchedDestinationZone = draft.destination
    ? activeZones.find((z) => z.id === draft.destination!.zoneId) ?? null
    : draft.destinationCoords
      ? findActiveZoneForPickup(draft.destinationCoords, activeZones)
      : draft.destinationZoneId
        ? activeZones.find((z) => z.id === draft.destinationZoneId) ?? null
        : null;

  const hasDestination = hasConfirmedDestination(draft);

  const destinationSummary =
    draft.destination?.name ||
    trimmedDestinationLabel ||
    (matchedDestinationZone && draft.destinationCoords
      ? `${matchedDestinationZone.name} (${draft.destinationCoords[0].toFixed(4)}, ${draft.destinationCoords[1].toFixed(4)})`
      : matchedDestinationZone?.name) ||
    (draft.destinationCoords
      ? `Pinned destination (${draft.destinationCoords[0].toFixed(4)}, ${draft.destinationCoords[1].toFixed(4)})`
      : '');

  const destinationIsSameZone = Boolean(
    matchedPickupZone &&
      matchedDestinationZone &&
      matchedPickupZone.id === matchedDestinationZone.id
  );

  const destinationAreaTag = matchedDestinationZone
    ? destinationIsSameZone
      ? `${matchedDestinationZone.name} · same zone`
      : matchedDestinationZone.name
    : destinationZoneLabel
      ? destinationZoneLabel
      : hasDestination
        ? 'Outside active zones'
        : null;

  const filteredDestinations = verifiedDestinations.filter((d) => {
    const q = destinationSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      d.name.toLowerCase().includes(q) ||
      d.zoneName.toLowerCase().includes(q) ||
      (d.addressNote ?? '').toLowerCase().includes(q)
    );
  });

  // Fetch actual road-route preview (km, indicative duration, road polyline)
  // using the customer's actual pickup & destination coordinates — kept strictly
  // separate from directional fare guidance and never substituting landmarks.
  const pickupLat = draft.pickupCoords?.[0] ?? null;
  const pickupLng = draft.pickupCoords?.[1] ?? null;
  const destLat = draft.destinationCoords?.[0] ?? null;
  const destLng = draft.destinationCoords?.[1] ?? null;

  useEffect(() => {
    if (step !== 'C03' && step !== 'C04') {
      return;
    }
    if (
      pickupLat === null ||
      pickupLng === null ||
      destLat === null ||
      destLng === null
    ) {
      onDraftChange((prev) =>
        prev.routePreview ? { ...prev, routePreview: null } : prev
      );
      setRoutePreviewLoading(false);
      return;
    }

    let cancelled = false;
    async function loadRoutePreview() {
      setRoutePreviewLoading(true);
      try {
        const res = await fetch('/api/routing/preview', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'ZOGBEM',
          },
          body: JSON.stringify({
            pickupLatitude: pickupLat,
            pickupLongitude: pickupLng,
            destinationLatitude: destLat,
            destinationLongitude: destLng,
          }),
        });
        const data = await res.json().catch(() => null);
        if (cancelled) return;

        if (!res.ok || !data?.route) {
          onDraftChange((prev) => ({
            ...prev,
            routePreview: createUnavailableRouteSegment(
              typeof data?.error === 'string' && data.error.trim()
                ? data.error
                : 'Road route preview is temporarily unavailable. You can still continue to fare guidance.'
            ),
          }));
          return;
        }

        onDraftChange((prev) => ({
          ...prev,
          routePreview: data.route as RoadRouteSegment,
        }));
      } catch {
        if (!cancelled) {
          onDraftChange((prev) => ({
            ...prev,
            routePreview: createUnavailableRouteSegment(
              'Could not reach the road routing service right now. You can still continue to fare guidance.'
            ),
          }));
        }
      } finally {
        if (!cancelled) {
          setRoutePreviewLoading(false);
        }
      }
    }

    void loadRoutePreview();
    return () => {
      cancelled = true;
    };
  }, [step, pickupLat, pickupLng, destLat, destLng, routePreviewRetryCount]);

  // Fetch optional directional fare guidance & validate active-zone pickup coverage on C04
  useEffect(() => {
    if (step !== 'C04' || !hasDestination) {
      return;
    }
    if (!draft.pickupCoords && !draft.pickupLandmarkId) {
      return;
    }

    let cancelled = false;
    async function loadGuidance() {
      setGuidanceLoading(true);
      setGuidanceError(null);
      setGuidanceErrorKind(null);

      const requestPayload = JSON.stringify({
        pickupLatitude: draft.pickupCoords ? draft.pickupCoords[0] : undefined,
        pickupLongitude: draft.pickupCoords ? draft.pickupCoords[1] : undefined,
        pickupLandmarkId: draft.pickupLandmarkId ?? undefined,
        destinationLandmarkId: draft.destination?.id ?? undefined,
        destinationZoneId:
          matchedDestinationZone?.id ?? draft.destinationZoneId ?? undefined,
        destinationLatitude: draft.destinationCoords
          ? draft.destinationCoords[0]
          : undefined,
        destinationLongitude: draft.destinationCoords
          ? draft.destinationCoords[1]
          : undefined,
        destinationLabel:
          trimmedDestinationLabel || draft.destination?.name || undefined,
      });

      const maxAttempts = 2;
      try {
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          let res: Response;
          try {
            res = await fetch('/api/customer/fare-guidance', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Requested-With': 'ZOGBEM',
              },
              body: requestPayload,
            });
          } catch {
            if (attempt < maxAttempts && !cancelled) {
              await new Promise((resolve) => setTimeout(resolve, 600));
              continue;
            }
            if (!cancelled) {
              setGuidanceErrorKind('network');
              setGuidanceError(
                'Could not reach the fare guidance service right now. Tap Retry to try again.'
              );
            }
            return;
          }

          const data = await res.json().catch(() => null);
          if (cancelled) return;

          const isTransientServerFailure = res.status >= 500 || !data;
          if (isTransientServerFailure && attempt < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 600));
            continue;
          }

          if (!res.ok) {
            setPickupZoneLabel(null);
            setDestinationZoneLabel(null);
            onDraftChange((prev) => ({ ...prev, guidance: null }));
            if (res.status === 422 || data?.inServiceArea === false) {
              setGuidanceErrorKind('coverage');
              setGuidanceError(
                data?.error ||
                  'Pickup location could not be validated inside an active service zone.'
              );
            } else if (isTransientServerFailure) {
              setGuidanceErrorKind('network');
              setGuidanceError(
                data?.error ||
                  'Fare guidance service was temporarily unavailable. Tap Retry to try again.'
              );
            } else {
              setGuidanceErrorKind('request');
              setGuidanceError(
                data?.error ||
                  'Unable to validate this route right now. Please check your pickup and destination.'
              );
            }
            return;
          }

          setPickupZoneLabel(data.pickupZone?.name ?? null);
          setDestinationZoneLabel(data.dropoffZone?.name ?? null);
          setFareGuidanceRequired(
            typeof data.fareGuidanceRequired === 'boolean'
              ? data.fareGuidanceRequired
              : false
          );
          const guidance: CustomerFareGuidanceBand | null = data.guidance
            ? {
                minFareNgn: data.guidance.minFareNgn,
                recommendedFareNgn: data.guidance.recommendedFareNgn,
                maxFareNgn: data.guidance.maxFareNgn,
                source: data.guidance.source,
                directionLabel: data.guidance.directionLabel,
              }
            : null;

          onDraftChange((prev) => ({
            ...prev,
            guidance,
            proposedFareNgn:
              prev.proposedFareNgn ||
              (guidance ? String(guidance.recommendedFareNgn) : ''),
          }));
          return;
        }
      } finally {
        if (!cancelled) {
          setGuidanceLoading(false);
        }
      }
    }

    loadGuidance();
    return () => {
      cancelled = true;
    };
  }, [
    step,
    hasDestination,
    draft.destination?.id,
    draft.destinationZoneId,
    draft.destinationCoords?.[0],
    draft.destinationCoords?.[1],
    trimmedDestinationLabel,
    matchedDestinationZone?.id,
    draft.pickupLandmarkId,
    draft.pickupCoords?.[0],
    draft.pickupCoords?.[1],
    guidanceRetryCount,
  ]);

  function handleConfirmPickup() {
    if (!draft.pickupCoords && !draft.pickupLandmarkId) {
      setGpsError(
        'Place a pin inside an active service zone on the map, use GPS locate, or select a verified pickup landmark to continue.'
      );
      return;
    }
    setGpsError(null);
    onDraftChange((prev) => ({ ...prev, pickupConfirmed: true }));
    onStepChange('C03');
  }

  async function handleValidateAndSubmitProposal() {
    if (!hasDestination) {
      setFareError(
        'Set a destination on the map, pick a service zone, or enter a destination place before sending your request.'
      );
      return;
    }
    if (!draft.pickupCoords && !draft.pickupLandmarkId) {
      setFareError('Set a pickup point or select a verified pickup landmark first.');
      return;
    }
    const parsed = Number.parseInt(draft.proposedFareNgn, 10);
    if (!Number.isFinite(parsed) || parsed <= 0 || String(parsed) !== draft.proposedFareNgn.trim()) {
      setFareError('Enter a whole fare amount above ₦0 in Nigerian Naira.');
      return;
    }
    setFareError(null);

    const result = await onSubmitRequest(draft);
    if (!result.ok) {
      setFareError(result.error || 'Could not submit ride request.');
    }
  }

  // C01 — Home / Discovery
  if (step === 'C01') {
    return (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-12 md:items-start md:gap-6">
        <div className="md:col-span-7">
          <div className="relative overflow-hidden rounded-[2rem] border border-brand-teal-deep bg-brand-teal-deep p-2 text-white shadow-[0_18px_40px_rgba(8,77,80,0.30)] sm:p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
              <div className="flex min-w-0 items-center gap-2">
                <Compass className="h-4 w-4 shrink-0 text-brand-navy" aria-hidden="true" />
                <span className="zog-glass truncate rounded-full px-3 py-1.5 text-xs font-bold text-brand-navy">
                  {hasActiveCoverage
                    ? `Active coverage: ${coverageSummary}`
                    : `${BRAND_CONFIG.pilotArea.city} Service Coverage`}
                </span>
              </div>
              <StatusTag tone={hasActiveCoverage ? 'success' : 'warning'}>
                {!dbConfigured
                  ? 'Setup required'
                  : hasActiveCoverage
                    ? activeZones.length === 1
                      ? '1 active zone'
                      : `${activeZones.length} active zones`
                    : 'No active coverage'}
              </StatusTag>
            </div>
            <PilotMapShell
              heightClass="h-[46dvh] min-h-[340px] sm:h-[420px] lg:h-[540px]"
              interactivePickup
              activeZones={activeZones}
              pinPosition={draft.pickupCoords}
              onPinChange={(coords) => {
                setGpsError(null);
                onDraftChange((prev) => applyManualPickupPin(prev, coords));
              }}
              showLocateControl
              onLocateError={setGpsError}
              caption={
                hasActiveCoverage
                  ? 'Shaded boundaries show currently active GBEMIDEBE service zones. Tap or drag to place your pickup pin inside an active zone.'
                  : 'No active GBEMIDEBE service zones are currently live on the map.'
              }
            />
            {activeZones.length > 0 && (
              <div
                aria-label="Active service zones"
                className="mt-2.5 flex flex-wrap items-center gap-1.5 px-1"
              >
                {activeZones.map((zone, index) => {
                  const style = getServiceZoneVisualStyle(index);
                  return (
                    <span
                      key={zone.id}
                      className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-canvas px-2.5 py-1 text-[11px] font-medium text-ink"
                    >
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: style.stroke }}
                      />
                      <span>{zone.name}</span>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="relative z-10 -mt-10 px-1 md:col-span-5 md:mt-0 md:px-0">
          <BottomSheet
            footer={
              <Button
                variant="primary"
                size="lg"
                fullWidth
                disabled={dbConfigured && !hasActiveCoverage}
                onClick={() => onStepChange('C02')}
              >
                <span>
                  {dbConfigured && !hasActiveCoverage
                    ? 'Service coverage currently paused'
                    : 'Continue to Pickup & Fare Guidance'}
                </span>
                {(!dbConfigured || hasActiveCoverage) && (
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                )}
              </Button>
            }
          >
            <div className="space-y-4">
              <div>
                <p className="text-[11px] font-semibold tracking-wider text-brand-amber uppercase">
                  Okada Only · Offline Cash Settlement
                </p>
                <h1 className="mt-1 text-xl font-black tracking-tight text-ink text-balance sm:text-2xl">
                  Where are you heading?
                </h1>
                <p className="mt-1 text-sm text-ink-muted">
                  {hasActiveCoverage
                    ? `Active now in ${coverageSummary}. Set your pickup inside a shaded service zone, choose any destination (same zone or anywhere outside), and propose your fare.`
                    : `Set your pickup inside an active ${BRAND_CONFIG.pilotArea.city} service zone, choose any destination, and propose your fare.`}
                </p>
              </div>

              {dbConfigured && !hasActiveCoverage && (
                <NoticeBanner tone="warning" title="No active service coverage right now">
                  There are currently no active GBEMIDEBE service zones live in the database. Active service boundaries will appear on the map automatically once an administrator activates a service zone.
                </NoticeBanner>
              )}

              <div className="divide-y divide-hairline overflow-hidden rounded-3xl border border-hairline bg-canvas/40">
                <button
                  type="button"
                  onClick={() => onStepChange('C02')}
                  className="flex min-h-[56px] w-full items-center gap-3 px-3.5 py-3 text-left transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-amber"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-navy text-white">
                    <Navigation className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-semibold tracking-wide text-ink-muted uppercase">
                      Pickup location
                    </p>
                    <p className="truncate text-sm font-medium text-ink">
                      {pickupDisplay || 'Pin on map or select pickup landmark'}
                    </p>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  onClick={() => onStepChange('C03')}
                  className="flex min-h-[56px] w-full items-center gap-3 px-3.5 py-3 text-left transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-amber"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-amber text-brand-navy">
                    <MapPin className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-semibold tracking-wide text-ink-muted uppercase">
                      Destination
                    </p>
                    <p className="truncate text-sm font-medium text-ink">
                      {destinationSummary
                        ? destinationAreaTag && !destinationSummary.includes(destinationAreaTag)
                          ? `${destinationSummary} · ${destinationAreaTag}`
                          : destinationSummary
                        : 'Pin on map, pick a zone, or enter any destination'}
                    </p>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" onClick={() => onStepChange('C02')}>
                  <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Pin pickup</span>
                </Button>
                <Button variant="secondary" size="sm" onClick={() => onStepChange('C03')}>
                  <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Set destination</span>
                </Button>
              </div>


              <div aria-label="Ilorin landmarks" className="grid grid-cols-4 gap-2">
                {[
                  { src: '/images/landmarks/unilorin-gate.webp', label: 'UNILORIN' },
                  { src: '/images/landmarks/emir-palace.webp', label: "Emir's Palace" },
                  { src: '/images/landmarks/tipper-garage-bridge.webp', label: 'Tipper Garage' },
                  { src: '/images/landmarks/okada.webp', label: 'Okada' },
                ].map((item) => (
                  <figure key={item.src} className="zog-tile overflow-hidden bg-brand-sand">
                    <img src={item.src} alt="" className="aspect-square w-full object-cover" loading="lazy" />
                    <figcaption className="truncate px-1.5 py-1 text-center text-[10px] font-bold text-brand-navy">{item.label}</figcaption>
                  </figure>
                ))}
              </div>

              {!sessionAuthenticated && (
                <NoticeBanner
                  tone="info"
                  title="Guest session starts automatically"
                  action={
                    <Button variant="secondary" size="sm" onClick={onStartSessionPrompt}>
                      Profile
                    </Button>
                  }
                >
                  You can set up your display name and phone number in Profile, or send a request directly and GBEMIDEBE will initialize your private guest session automatically.
                </NoticeBanner>
              )}

              {gpsError && (
                <NoticeBanner tone="warning" title="Location unavailable">
                  {gpsError}
                </NoticeBanner>
              )}
            </div>
          </BottomSheet>
        </div>
      </div>
    );
  }

  // C02 — Set Your Pickup (Step 01 / 05)
  if (step === 'C02') {
    return (
      <div className="mx-auto max-w-5xl space-y-5">
        <StepProgressHeader
          step={1}
          totalSteps={5}
          title="Set your pickup point"
          subtitle={
            hasActiveCoverage
              ? `Tap or drag the pin inside an active service zone (${coverageSummary}), or choose a verified pickup landmark fallback.`
              : 'Tap or drag the pin inside an active service zone, or choose a verified pickup landmark fallback.'
          }
          onBack={() => onStepChange('C01')}
          backLabel="Back to home"
          rightSlot={
            <StatusTag tone={hasActiveCoverage ? 'success' : 'warning'}>
              {!dbConfigured
                ? 'Setup required'
                : hasActiveCoverage
                  ? 'Service active'
                  : 'No active coverage'}
            </StatusTag>
          }
        />

        {dbConfigured && !hasActiveCoverage && (
          <NoticeBanner tone="warning" title="No active service coverage right now">
            No GBEMIDEBE service zones are currently active. Pickup validation requires an active service zone.
          </NoticeBanner>
        )}

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
          <div className="space-y-4 lg:col-span-7">
            <SurfaceCard className="p-4">
              <CustomerLocationSearch
                id="customer-pickup-search"
                label="Search pickup place or landmark"
                placeholder="Search e.g. UNILORIN Gate, street, or junction..."
                helperText="Searches verified GBEMIDEBE landmarks first, then Ilorin addresses. You can also tap or drag the pin on the map."
                verifiedDestinations={verifiedDestinations}
                selectedPlaceName={trimmedPickupPlaceName}
                accentTone="navy"
                onSelectPlace={(place: CustomerPlaceSuggestion) => {
                  setGpsError(null);
                  onDraftChange((prev) =>
                    applyPickupPlaceSelection(prev, place, verifiedDestinations)
                  );
                  if (place.latitude !== null && place.longitude !== null) {
                    setPickupFocusTarget({
                      coords: [place.latitude, place.longitude],
                      zoom: 15,
                      token: Date.now(),
                    });
                  }
                }}
                onClearSelection={() => {
                  onDraftChange((prev) => ({
                    ...prev,
                    pickupPlaceName: '',
                    pickupLandmarkId: null,
                  }));
                }}
              />
            </SurfaceCard>

            <SurfaceCard padded={false} className="overflow-hidden p-3">
              <PilotMapShell
                heightClass="h-[280px] sm:h-[360px] lg:h-[440px]"
                interactivePickup
                activeZones={activeZones}
                pinPosition={draft.pickupCoords}
                focusTarget={pickupFocusTarget}
                onPinChange={(coords) => {
                  setGpsError(null);
                  onDraftChange((prev) => applyManualPickupPin(prev, coords));
                }}
                pinLabel="Pickup point"
                showLocateControl
                onLocateError={setGpsError}
                caption="Shaded boundaries show currently active GBEMIDEBE service zones. Search above, tap anywhere on the map to drop your pickup pin, or drag an existing pin to refine."
              />
              {activeZones.length > 0 && (
                <div
                  aria-label="Active service zones"
                  className="mt-2.5 flex flex-wrap items-center gap-1.5"
                >
                  {activeZones.map((zone, index) => {
                    const style = getServiceZoneVisualStyle(index);
                    return (
                      <span
                        key={zone.id}
                        className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-canvas px-2.5 py-1 text-[11px] font-medium text-ink"
                      >
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: style.stroke }}
                        />
                        <span>{zone.name}</span>
                      </span>
                    );
                  })}
                </div>
              )}
            </SurfaceCard>
          </div>

          <div className="space-y-4 lg:col-span-5">
            <SurfaceCard kicker="Pickup Details" title="Selected pickup location">
              <div className="space-y-4">
                <div className="rounded-3xl border border-hairline bg-canvas/60 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                      Map pin coordinates
                    </p>
                    {matchedPickupZone ? (
                      <StatusTag tone="success">
                        Inside {matchedPickupZone.name}
                      </StatusTag>
                    ) : pickupPinOutsideActiveZones ? (
                      <StatusTag tone="warning">Outside active zones</StatusTag>
                    ) : null}
                  </div>
                  {trimmedPickupPlaceName && (
                    <p className="mt-1 text-sm font-semibold text-ink">
                      {trimmedPickupPlaceName}
                    </p>
                  )}
                  <p className="mt-1 font-mono text-sm font-medium text-ink tabular-nums">
                    {draft.pickupCoords
                      ? `${draft.pickupCoords[0].toFixed(5)}, ${draft.pickupCoords[1].toFixed(5)}`
                      : selectedPickupLandmark
                        ? `Landmark fallback: ${selectedPickupLandmark.name}`
                        : 'No map pin placed yet'}
                  </p>
                </div>

                {pickupPinOutsideActiveZones && (
                  <NoticeBanner tone="warning" title="Pin outside active service zones">
                    Move your pickup pin inside a shaded service boundary ({coverageSummary}) so your request can be matched.
                  </NoticeBanner>
                )}

                {verifiedDestinations.length > 0 && (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="pickup-landmark-fallback"
                      className="block text-sm font-medium text-ink"
                    >
                      Or choose a verified pickup landmark (optional)
                    </label>
                    <select
                      id="pickup-landmark-fallback"
                      value={draft.pickupLandmarkId ?? ''}
                      onChange={(e) => {
                        const val = e.target.value || null;
                        const lm = val
                          ? verifiedDestinations.find((d) => d.id === val) ?? null
                          : null;
                        setGpsError(null);
                        onDraftChange((prev) => ({
                          ...prev,
                          pickupLandmarkId: val,
                          pickupPlaceName: lm ? lm.name : '',
                          pickupCoords:
                            lm && lm.latitude !== undefined && lm.longitude !== undefined
                              ? [lm.latitude, lm.longitude]
                              : prev.pickupCoords,
                          routePreview: null,
                          guidance: null,
                        }));
                        if (
                          lm &&
                          lm.latitude !== undefined &&
                          lm.longitude !== undefined
                        ) {
                          setPickupFocusTarget({
                            coords: [lm.latitude, lm.longitude],
                            zoom: 15,
                            token: Date.now(),
                          });
                        }
                      }}
                      className="min-h-[44px] w-full rounded-3xl border border-hairline bg-surface shadow-[0_10px_28px_rgba(0,18,49,0.07)] px-3.5 text-sm text-ink focus:border-brand-navy focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-amber"
                    >
                      <option value="">Use map pin / GPS coordinates</option>
                      {verifiedDestinations.map((lm) => (
                        <option key={lm.id} value={lm.id}>
                          {lm.name} ({lm.zoneName})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <FormField
                  id="customer-pickup-note"
                  label="Pickup description note (unlocked after agreement)"
                  value={draft.pickupNote}
                  onChange={(e) =>
                    onDraftChange((prev) => ({ ...prev, pickupNote: e.target.value }))
                  }
                  placeholder="e.g. Opposite the main gate, beside the pharmacy"
                  helperText="Shared with your matched rider only after both parties agree on a fare."
                  maxLength={160}
                  rightSlot={
                    draft.pickupNote ? (
                      <button
                        type="button"
                        onClick={() =>
                          onDraftChange((prev) => ({ ...prev, pickupNote: '' }))
                        }
                        aria-label="Clear pickup description"
                        className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-ink-muted hover:bg-canvas hover:text-ink"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    ) : undefined
                  }
                />

                {gpsError && (
                  <NoticeBanner tone="warning" title="Pickup needed">
                    {gpsError}
                  </NoticeBanner>
                )}

                <NoticeBanner tone="success" title="Pickup privacy protection">
                  Your exact pickup coordinates, pickup note, and phone number are shared with a matched rider only after mutual fare agreement.
                </NoticeBanner>

                <Button
                  variant="accent"
                  size="lg"
                  fullWidth
                  onClick={handleConfirmPickup}
                >
                  <span>Confirm pickup point</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </SurfaceCard>
          </div>
        </div>
      </div>
    );
  }

  // C03 — Flexible Destination Selection & Pre-Pricing Road Route Preview (Step 02 / 05)
  if (step === 'C03') {
    const c03RouteOverlays: MapRouteOverlay[] =
      draft.routePreview?.status === 'ok' && draft.routePreview.geometry.length >= 2
        ? [
            {
              id: 'customer-preview-route',
              coordinates: draft.routePreview.geometry,
              color: '#FF6A0D',
              weight: 5,
              dashArray: '2 10',
              opacity: 0.92,
            },
          ]
        : [];

    const c03ExtraMarkers: MapMarkerOverlay[] = draft.pickupCoords
      ? [
          {
            id: 'customer-selected-pickup',
            position: draft.pickupCoords,
            label: 'Pickup',
            tone: 'navy',
          },
        ]
      : [];

    return (
      <div className="mx-auto max-w-5xl space-y-5">
        <StepProgressHeader
          step={2}
          totalSteps={5}
          title="Set your destination"
          subtitle="Drop a pin anywhere on the map (inside your pickup zone, another zone, or outside active zones), select an active zone, enter a place name, or pick an optional landmark."
          onBack={() => onStepChange('C02')}
          backLabel="Back to pickup"
          rightSlot={
            matchedPickupZone ? (
              <StatusTag tone="success">
                Pickup in {matchedPickupZone.name}
              </StatusTag>
            ) : pickupPinOutsideActiveZones ? (
              <StatusTag tone="warning">Pickup outside active zones</StatusTag>
            ) : undefined
          }
        />

        {pickupPinOutsideActiveZones && (
          <NoticeBanner tone="warning" title="Pickup pin is outside active service zones">
            Pickup must be inside an active zone ({coverageSummary}), while your destination can be anywhere. Go back to Step 01 to move your pickup pin inside a shaded boundary.
          </NoticeBanner>
        )}

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
          <div className="space-y-4 lg:col-span-7">
            <SurfaceCard className="p-4">
              <CustomerLocationSearch
                id="customer-destination-label"
                label="Search destination anywhere in Ilorin"
                placeholder="Search e.g. Challenge, Fate Roundabout, Tipper Garage..."
                helperText="Select a search result, tap anywhere on the map, or quick-select an active zone below. Destinations outside active zones are allowed."
                verifiedDestinations={verifiedDestinations}
                selectedPlaceName={trimmedDestinationLabel}
                accentTone="amber"
                onSelectPlace={(place: CustomerPlaceSuggestion) => {
                  onDraftChange((prev) =>
                    applyDestinationPlaceSelection(
                      prev,
                      place,
                      verifiedDestinations,
                      activeZones
                    )
                  );
                  if (place.latitude !== null && place.longitude !== null) {
                    setDestinationFocusTarget({
                      coords: [place.latitude, place.longitude],
                      zoom: 15,
                      token: Date.now(),
                    });
                  }
                }}
                onClearSelection={() => {
                  onDraftChange((prev) => ({
                    ...prev,
                    destination: null,
                    destinationCoords: null,
                    destinationZoneId: null,
                    destinationLabel: '',
                    guidance: null,
                    routePreview: null,
                  }));
                }}
              />
            </SurfaceCard>

            <SurfaceCard padded={false} className="overflow-hidden p-3">
              <PilotMapShell
                heightClass="h-[280px] sm:h-[360px] lg:h-[460px]"
                interactivePickup
                activeZones={activeZones}
                fitActiveZones={c03RouteOverlays.length === 0 && !draft.destinationCoords}
                routeOverlays={c03RouteOverlays}
                extraMarkers={c03ExtraMarkers}
                fitRoutes={c03RouteOverlays.length > 0}
                pinPosition={draft.destinationCoords ?? null}
                focusTarget={destinationFocusTarget}
                onPinChange={(coords) => {
                  onDraftChange((prev) =>
                    applyManualDestinationPin(prev, coords, activeZones)
                  );
                }}
                pinLabel="Destination"
                caption={
                  draft.routePreview?.status === 'ok'
                    ? 'Route line shows the suggested road path between your actual pickup pin and destination pin. Tap or drag to adjust your destination.'
                    : 'Search above or tap anywhere on the map to drop your destination pin — inside the same zone, another active zone, or anywhere outside shaded boundaries.'
                }
              />
              {activeZones.length > 0 && (
                <div
                  aria-label="Active service zones"
                  className="mt-2.5 flex flex-wrap items-center gap-1.5"
                >
                  {activeZones.map((zone, index) => {
                    const style = getServiceZoneVisualStyle(index);
                    return (
                      <span
                        key={zone.id}
                        className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-canvas px-2.5 py-1 text-[11px] font-medium text-ink"
                      >
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: style.stroke }}
                        />
                        <span>{zone.name}</span>
                      </span>
                    );
                  })}
                </div>
              )}
            </SurfaceCard>
          </div>

          <div className="space-y-4 lg:col-span-5">
            <SurfaceCard kicker="Destination Details" title="Where are you heading?">
              <div className="space-y-4">
                <div className="rounded-3xl border border-hairline bg-canvas/60 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                      Selected destination
                    </p>
                    {matchedDestinationZone ? (
                      <StatusTag tone="success">
                        {destinationIsSameZone
                          ? `Inside ${matchedDestinationZone.name} (same zone)`
                          : `Inside ${matchedDestinationZone.name}`}
                      </StatusTag>
                    ) : hasDestination ? (
                      <StatusTag tone="navy">Outside active zones (allowed)</StatusTag>
                    ) : null}
                  </div>
                  <p className="mt-1 text-sm font-medium text-ink">
                    {destinationSummary || 'Select a search result, tap the map, or choose an active zone'}
                  </p>
                  {draft.destinationCoords && (
                    <p className="mt-0.5 font-mono text-xs text-ink-muted tabular-nums">
                      Pin: {draft.destinationCoords[0].toFixed(5)},{' '}
                      {draft.destinationCoords[1].toFixed(5)}
                    </p>
                  )}
                </div>

                <FormField
                  id="customer-destination-note"
                  label="Additional destination instructions (optional)"
                  value={draft.destinationNote ?? ''}
                  onChange={(e) =>
                    onDraftChange((prev) => ({
                      ...prev,
                      destinationNote: e.target.value,
                    }))
                  }
                  placeholder="e.g. Peace Hostel, use the second gate beside the security post."
                  helperText="Optional dropoff details to help your rider recognise the exact gate, building, or junction."
                  maxLength={160}
                  rightSlot={
                    draft.destinationNote ? (
                      <button
                        type="button"
                        onClick={() =>
                          onDraftChange((prev) => ({
                            ...prev,
                            destinationNote: '',
                          }))
                        }
                        aria-label="Clear destination instructions"
                        className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-ink-muted hover:bg-canvas hover:text-ink"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    ) : undefined
                  }
                />

                {activeZones.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold tracking-wide text-ink-muted uppercase">
                      Quick-select an active service zone (same zone allowed)
                    </p>
                    <div className="divide-y divide-hairline overflow-hidden rounded-xl border border-hairline">
                      {activeZones.map((zone, index) => {
                        const style = getServiceZoneVisualStyle(index);
                        const isSameAsPickup = matchedPickupZone?.id === zone.id;
                        const isSelectedZone =
                          !draft.destination && draft.destinationZoneId === zone.id;
                        return (
                          <button
                            key={zone.id}
                            type="button"
                            aria-pressed={isSelectedZone}
                            onClick={() => {
                              const centerCoords: [number, number] | null =
                                zone.centroid
                                  ? [zone.centroid.latitude, zone.centroid.longitude]
                                  : null;
                              onDraftChange((prev) => ({
                                ...prev,
                                destination: null,
                                destinationZoneId: zone.id,
                                destinationLabel: zone.name,
                                destinationCoords:
                                  prev.destinationCoords &&
                                  findActiveZoneForPickup(
                                    prev.destinationCoords,
                                    activeZones
                                  )?.id === zone.id
                                    ? prev.destinationCoords
                                    : centerCoords,
                                guidance: null,
                                routePreview: null,
                              }));
                              if (centerCoords) {
                                setDestinationFocusTarget({
                                  coords: centerCoords,
                                  zoom: 14,
                                  token: Date.now(),
                                });
                              }
                            }}
                            className={`flex min-h-[52px] w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors ${
                              isSelectedZone
                                ? 'bg-brand-navy-soft text-brand-navy'
                                : 'bg-surface hover:bg-canvas/60'
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span
                                aria-hidden="true"
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: style.stroke }}
                              />
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold text-ink">
                                  {zone.name}
                                </p>
                                <p className="text-xs text-ink-muted">
                                  {isSameAsPickup
                                    ? 'Same zone as pickup · tap map to pinpoint exact spot'
                                    : 'Active service zone · tap map to pinpoint exact spot'}
                                </p>
                              </div>
                            </div>
                            <StatusTag tone={isSelectedZone ? 'navy' : 'neutral'}>
                              {isSelectedZone ? 'Selected' : 'Zone'}
                            </StatusTag>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {verifiedDestinations.length > 0 && (
                  <div className="space-y-2 border-t border-hairline pt-3">
                    <FormField
                      id="destination-search"
                      label="Optional verified landmarks"
                      type="search"
                      value={destinationSearch}
                      onChange={(e) => setDestinationSearch(e.target.value)}
                      placeholder="Filter optional landmarks..."
                      leftSlot={<Search className="h-4 w-4" aria-hidden="true" />}
                      rightSlot={
                        destinationSearch ? (
                          <button
                            type="button"
                            onClick={() => setDestinationSearch('')}
                            aria-label="Clear search"
                            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-ink-muted hover:bg-canvas hover:text-ink"
                          >
                            <X className="h-4 w-4" aria-hidden="true" />
                          </button>
                        ) : undefined
                      }
                    />
                    {filteredDestinations.length > 0 && (
                      <div className="max-h-52 divide-y divide-hairline overflow-y-auto rounded-xl border border-hairline">
                        {filteredDestinations.map((dest) => {
                          const selected = draft.destination?.id === dest.id;
                          return (
                            <button
                              key={dest.id}
                              type="button"
                              onClick={() => {
                                const lmCoords: [number, number] | null =
                                  dest.latitude !== undefined &&
                                  dest.longitude !== undefined
                                    ? [dest.latitude, dest.longitude]
                                    : null;
                                onDraftChange((prev) => ({
                                  ...prev,
                                  destination: dest,
                                  destinationZoneId: dest.zoneId,
                                  destinationLabel: dest.name,
                                  destinationCoords:
                                    lmCoords ?? prev.destinationCoords ?? null,
                                  guidance: null,
                                  routePreview: null,
                                }));
                                if (lmCoords) {
                                  setDestinationFocusTarget({
                                    coords: lmCoords,
                                    zoom: 15,
                                    token: Date.now(),
                                  });
                                }
                              }}
                              aria-pressed={selected}
                              className={`flex min-h-[54px] w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors ${
                                selected
                                  ? 'bg-brand-navy-soft text-brand-navy'
                                  : 'bg-surface hover:bg-canvas/60'
                              }`}
                            >
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold text-ink">
                                  {dest.name}
                                </p>
                                <p className="mt-0.5 truncate text-xs text-ink-muted">
                                  {dest.zoneName}
                                  {dest.addressNote ? ` · ${dest.addressNote}` : ''}
                                </p>
                              </div>
                              <StatusTag tone={selected ? 'navy' : 'neutral'}>
                                {selected ? 'Selected' : 'Landmark'}
                              </StatusTag>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                <div className="rounded-3xl border border-hairline bg-canvas/60 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                      <Route className="h-3.5 w-3.5 text-brand-navy" aria-hidden="true" />
                      <span>Road Route Preview</span>
                    </span>
                    {routePreviewLoading ? (
                      <StatusTag tone="navy">Calculating...</StatusTag>
                    ) : draft.routePreview?.status === 'ok' ? (
                      <StatusTag tone="success">
                        {formatRouteDistanceKm(draft.routePreview.distanceKm)} ·{' '}
                        {formatRouteDurationMin(draft.routePreview.durationMinutes)}
                      </StatusTag>
                    ) : draft.destinationCoords && draft.pickupCoords ? (
                      <StatusTag tone="warning">Unavailable</StatusTag>
                    ) : (
                      <StatusTag tone="neutral">Pin required</StatusTag>
                    )}
                  </div>

                  {routePreviewLoading ? (
                    <div className="mt-2 flex items-center gap-2 text-xs text-ink-muted">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-navy" aria-hidden="true" />
                      <span>Calculating actual road distance and journey duration...</span>
                    </div>
                  ) : draft.routePreview?.status === 'ok' ? (
                    <div className="mt-2 space-y-1.5">
                      <div className="grid grid-cols-2 gap-2">
                        <div className="rounded-lg border border-hairline bg-surface px-2.5 py-2">
                          <p className="text-[10px] font-semibold tracking-wider text-ink-muted uppercase">
                            Road distance
                          </p>
                          <p className="mt-0.5 text-sm font-bold text-brand-navy tabular-nums">
                            {formatRouteDistanceKm(draft.routePreview.distanceKm)}
                          </p>
                        </div>
                        <div className="rounded-lg border border-hairline bg-surface px-2.5 py-2">
                          <p className="text-[10px] font-semibold tracking-wider text-ink-muted uppercase">
                            Indicative ride time
                          </p>
                          <p className="mt-0.5 text-sm font-bold text-brand-navy tabular-nums">
                            {formatRouteDurationMin(draft.routePreview.durationMinutes)}
                          </p>
                        </div>
                      </div>
                      <p className="text-[11px] leading-relaxed text-ink-muted">
                        {formatRouteProfileLabel(draft.routePreview.profile)} between your exact pickup and destination pins. Route preview is separate from fare pricing.
                      </p>
                    </div>
                  ) : draft.destinationCoords && draft.pickupCoords ? (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs leading-relaxed text-ink-muted">
                        {draft.routePreview?.unavailableReason ??
                          'Road route preview could not be calculated right now. You can still proceed to fare guidance.'}
                      </p>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setRoutePreviewRetryCount((c) => c + 1)}
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Retry</span>
                      </Button>
                    </div>
                  ) : (
                    <p className="mt-2 text-xs leading-relaxed text-ink-muted">
                      Drop a destination pin on the map (or select a zone/landmark with coordinates) to preview actual road distance and indicative duration before fare guidance.
                    </p>
                  )}
                </div>

                <div className="flex flex-col-reverse gap-2.5 border-t border-hairline pt-4 sm:flex-row sm:justify-between">
                  <Button variant="secondary" onClick={() => onStepChange('C02')}>
                    Edit pickup
                  </Button>
                  <Button
                    variant="accent"
                    size="lg"
                    disabled={!hasDestination}
                    onClick={() => onStepChange('C04')}
                  >
                    <span>Continue to Fare Guidance</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            </SurfaceCard>
          </div>
        </div>
      </div>
    );
  }

  // C04 — Indicative Fare Guidance (Step 03 / 05)
  if (step === 'C04') {
    const c04RouteOverlays: MapRouteOverlay[] =
      draft.routePreview?.status === 'ok' && draft.routePreview.geometry.length >= 2
        ? [
            {
              id: 'c04-road-route',
              coordinates: draft.routePreview.geometry,
              color: '#FF6A0D',
              weight: 5,
              dashArray: '2 10',
              opacity: 0.92,
            },
          ]
        : [];

    const c04ExtraMarkers: MapMarkerOverlay[] = [];
    if (draft.pickupCoords) {
      c04ExtraMarkers.push({
        id: 'c04-pickup',
        position: draft.pickupCoords,
        label: 'Pickup',
        tone: 'navy',
      });
    }
    if (draft.destinationCoords) {
      c04ExtraMarkers.push({
        id: 'c04-destination',
        position: draft.destinationCoords,
        label: 'Destination',
        tone: 'amber',
      });
    }

    return (
      <div className="mx-auto max-w-3xl space-y-5">
        <StepProgressHeader
          step={3}
          totalSteps={5}
          title="Indicative fare guidance"
          subtitle="Review your road route separately from directional NGN fare guidance. Final fare is always mutually agreed."
          onBack={() => onStepChange('C03')}
          backLabel="Back to destination"
        />

        <SurfaceCard kicker="Your Journey" title="Route summary">
          <div className="space-y-4">
            {draft.pickupCoords && draft.destinationCoords && (
              <PilotMapShell
                heightClass="h-48 sm:h-56"
                activeZones={activeZones}
                fitActiveZones={false}
                routeOverlays={c04RouteOverlays}
                extraMarkers={c04ExtraMarkers}
                fitRoutes
                caption={
                  draft.routePreview?.status === 'ok'
                    ? 'Suggested road route calculated between your selected pickup and destination coordinates.'
                    : 'Selected pickup and destination pins.'
                }
              />
            )}

            <dl className="space-y-3 text-sm">
              <div className="flex flex-col gap-1 border-b border-hairline pb-3 sm:flex-row sm:justify-between">
                <dt className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
                  Pickup
                </dt>
                <dd className="font-medium text-ink">
                  {pickupDisplay || 'Not set yet'}
                  {pickupZoneLabel ? ` (${pickupZoneLabel})` : ''}
                </dd>
              </div>
              <div className="flex flex-col gap-1 border-b border-hairline pb-3 sm:flex-row sm:justify-between">
                <dt className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
                  Destination
                </dt>
                <dd className="font-medium text-ink">
                  {destinationSummary
                    ? destinationAreaTag && !destinationSummary.includes(destinationAreaTag)
                      ? `${destinationSummary} (${destinationAreaTag})`
                      : destinationSummary
                    : 'Destination not set yet'}
                </dd>
              </div>
              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                <dt className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-ink-muted uppercase">
                  <Clock className="h-3.5 w-3.5 text-brand-navy" aria-hidden="true" />
                  <span>Road distance &amp; duration</span>
                </dt>
                <dd className="font-medium text-ink tabular-nums">
                  {routePreviewLoading ? (
                    <span className="text-ink-muted">Calculating road route...</span>
                  ) : draft.routePreview?.status === 'ok' ? (
                    <span>
                      {formatRouteDistanceKm(draft.routePreview.distanceKm)} ·{' '}
                      {formatRouteDurationMin(draft.routePreview.durationMinutes)}
                    </span>
                  ) : (
                    <span className="text-xs text-ink-muted">
                      {draft.destinationCoords
                        ? draft.routePreview?.unavailableReason ??
                          'Road route estimate unavailable'
                        : 'No destination map pin set'}
                    </span>
                  )}
                </dd>
              </div>
            </dl>
          </div>
        </SurfaceCard>

        {guidanceError && (
          <NoticeBanner
            tone={guidanceErrorKind === 'network' ? 'warning' : 'danger'}
            title={
              guidanceErrorKind === 'coverage'
                ? 'Outside active pickup coverage'
                : guidanceErrorKind === 'network'
                  ? 'Temporary connection issue'
                  : 'Route validation issue'
            }
            action={
              guidanceErrorKind === 'network' ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setGuidanceRetryCount((c) => c + 1)}
                >
                  Retry
                </Button>
              ) : undefined
            }
          >
            {guidanceError}
          </NoticeBanner>
        )}

        <section className="rounded-2xl border border-status-warning-border bg-status-warning-soft p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-semibold tracking-wider text-status-warning uppercase">
              Indicative Guidance · Directional NGN
            </p>
            <StatusTag tone="warning">
              {draft.guidance
                ? draft.guidance.source === 'route'
                  ? 'Route guide'
                  : 'Zone guide'
                : 'Guide only'}
            </StatusTag>
          </div>

          {guidanceLoading ? (
            <div className="mt-4 flex items-center gap-2 text-sm text-ink-muted">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Checking active pickup coverage &amp; optional fare guidance...</span>
            </div>
          ) : draft.guidance ? (
            <div className="mt-3 space-y-2">
              <p className="text-3xl font-black tracking-tight text-brand-navy tabular-nums">
                {formatNaira(draft.guidance.minFareNgn)} –{' '}
                {formatNaira(draft.guidance.maxFareNgn)}
              </p>
              <p className="text-xs text-ink-muted tabular-nums">
                Recommended reference: {formatNaira(draft.guidance.recommendedFareNgn)} ·{' '}
                {draft.guidance.directionLabel}
              </p>
            </div>
          ) : (
            <div className="mt-3 space-y-1.5">
              <p className="text-base font-semibold text-ink">
                No published directional fare guide for this trip yet
              </p>
              <p className="text-sm leading-relaxed text-ink-muted">
                You can propose your own fair whole-Naira fare on the next step — directional guides are optional and indicative only.
              </p>
            </div>
          )}
        </section>

        <NoticeBanner tone="success" title="Mutual agreement before trip starts">
          Guidance is not a fixed meter price. You propose your fare next, and an approved okada rider may accept or send one counteroffer. Payment is settled offline in cash after the trip.
        </NoticeBanner>

        <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-between">
          <Button variant="secondary" onClick={() => onStepChange('C03')}>
            Change destination
          </Button>
          <Button
            variant="accent"
            size="lg"
            disabled={
              guidanceLoading ||
              Boolean(guidanceError) ||
              !hasDestination ||
              (fareGuidanceRequired && !draft.guidance)
            }
            onClick={() => onStepChange('C05')}
          >
            <span>Propose your fare</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
    );
  }

  // C06 — Request Dispatching & Matching Handoff (Step 05 / 05)
  if (step === 'C06') {
    return (
      <div className="mx-auto max-w-3xl space-y-5">
        <StepProgressHeader
          step={5}
          totalSteps={5}
          title="Looking for nearby okada riders"
          subtitle="Sending your fare proposal to nearby approved riders in expanding distance batches."
          onBack={() => onStepChange('C05')}
          backLabel="Edit fare proposal"
        />

        <SurfaceCard>
          <div className="flex flex-col items-center justify-center gap-3 py-8 text-center">
            <Loader2
              className="h-8 w-8 animate-spin text-brand-amber"
              aria-hidden="true"
            />
            <p className="text-base font-semibold text-ink">
              Connecting your request to nearby riders
            </p>
            <p className="max-w-md text-sm text-ink-muted">
              Exact pickup coordinates and phone details stay hidden until you and a rider mutually agree on a fare.
            </p>
          </div>
        </SurfaceCard>
      </div>
    );
  }

  // C05 — Customer Fare Proposal (Step 04 / 05)
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <StepProgressHeader
        step={4}
        totalSteps={5}
        title="Propose your fare"
        subtitle="Enter the whole Naira amount you want to offer for this okada journey."
        onBack={() => onStepChange('C04')}
        backLabel="Back to fare guidance"
      />

      <SurfaceCard>
        <div className="space-y-5">
          <div className="rounded-3xl border border-hairline bg-canvas/60 p-4 text-xs sm:text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-ink">
                {pickupDisplay || 'Pickup not set'} →{' '}
                {destinationSummary || 'Destination not set'}
              </span>
              <span className="text-ink-muted tabular-nums">
                {draft.guidance
                  ? `Guide: ${formatNaira(draft.guidance.minFareNgn)}–${formatNaira(draft.guidance.maxFareNgn)}`
                  : 'No published guidance band'}
              </span>
            </div>
            {draft.routePreview?.status === 'ok' && (
              <p className="mt-1.5 text-xs text-ink-muted tabular-nums">
                Road route: {formatRouteDistanceKm(draft.routePreview.distanceKm)} ·{' '}
                {formatRouteDurationMin(draft.routePreview.durationMinutes)} (
                {formatRouteProfileLabel(draft.routePreview.profile)})
              </p>
            )}
          </div>

          <FareInput
            id="customer-proposed-fare"
            label="Your proposed fare (NGN)"
            value={draft.proposedFareNgn}
            onChange={(val) => {
              setFareError(null);
              onDraftChange((prev) => ({ ...prev, proposedFareNgn: val }));
            }}
            placeholder="Enter whole amount"
            guidanceLabel="Whole Naira · Offline cash"
            helperText="Check your amount before sending. GBEMIDEBE does not charge in-app wallets or online payments."
            error={fareError ?? undefined}
          />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {[
              {
                num: '01',
                title: 'Send proposal',
                body: 'Nearby approved riders in Free mode review your offer in expanding batches.',
              },
              {
                num: '02',
                title: 'Accept or 1× counter',
                body: 'A rider can accept directly or send a single counteroffer.',
              },
              {
                num: '03',
                title: 'Confirm & pay cash',
                body: 'Exact pickup unlocks only after agreement; settle offline.',
              },
            ].map((item) => (
              <div
                key={item.num}
                className="rounded-3xl border border-hairline bg-canvas/40 p-3.5"
              >
                <p className="text-xs font-bold text-brand-amber tabular-nums">
                  {item.num}
                </p>
                <p className="mt-1 text-sm font-semibold text-ink">{item.title}</p>
                <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                  {item.body}
                </p>
              </div>
            ))}
          </div>

          <NoticeBanner tone="success" title="Pickup privacy active">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-status-success" aria-hidden="true" />
              Exact pickup coordinates, notes, and your phone number stay hidden until mutual fare agreement.
            </span>
          </NoticeBanner>

          <NoticeBanner tone="info" title="Offline cash settlement">
            GBEMIDEBE does not process payments, wallets, or commissions. Arrange cash payment directly with your rider at the end of the trip.
          </NoticeBanner>

          <div className="flex flex-col-reverse gap-2.5 border-t border-hairline pt-4 sm:flex-row sm:justify-between">
            <Button variant="secondary" onClick={() => onStepChange('C04')}>
              Back to guidance
            </Button>
            <Button
              variant="accent"
              size="lg"
              disabled={submittingRequest}
              onClick={handleValidateAndSubmitProposal}
            >
              {submittingRequest ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Sending request...</span>
                </>
              ) : (
                <>
                  <span>Send fare proposal</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </>
              )}
            </Button>
          </div>
        </div>
      </SurfaceCard>
    </div>
  );
}
