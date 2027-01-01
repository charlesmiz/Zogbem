'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Compass,
  Loader2,
  MapPin,
  Maximize2,
  Minimize2,
  Minus,
  Navigation,
  Plus,
  RefreshCw,
  Route,
  ShieldCheck,
  X,
} from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { PilotMapShell } from '@/components/map/PilotMapShell';
import type {
  MapFocusTarget,
  MapMarkerOverlay,
  MapRouteOverlay,
  MapVisualTheme,
} from '@/components/map/PilotMapCanvas';
import { BookingStepHeader } from '@/components/customer/BookingStepHeader';
import { CustomerLocationSearch } from '@/components/customer/CustomerLocationSearch';
import { LandmarkDiscoveryGallery } from '@/components/customer/LandmarkDiscoveryGallery';
import { LandmarkRecognitionBanner } from '@/components/customer/LandmarkRecognitionBanner';
import { Button } from '@/components/ui/Button';
import { FareInput } from '@/components/ui/FareInput';
import { FormField } from '@/components/ui/FormField';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { StatusTag } from '@/components/ui/StatusTag';
import {
  findActiveZoneForPickup,
  formatActiveCoverageSummary,
  getServiceZoneVisualStyle,
} from '@/lib/marketplace/customer-coverage';
import {
  recognizeLandmarksForPoint,
  resolveSelectedRecognitionMatch,
} from '@/lib/marketplace/landmark-recognition';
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

const STEP_BADGE_MAP: Record<CustomerDiscoveryStep, string> = {
  C01: 'Home',
  C02: '01 / 05',
  C03: '02 / 05',
  C04: '03 / 05',
  C05: '04 / 05',
  C06: '05 / 05',
};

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
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [userGpsLocation, setUserGpsLocation] = useState<[number, number] | null>(null);
  const [mapTheme, setMapTheme] = useState<MapVisualTheme>('daylight');
  const [mobileMapExpanded, setMobileMapExpanded] = useState(false);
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

  // Real-world landmark recognition (area boundary or configurable radius).
  // Strictly contextual: never alters draft.pickupCoords or draft.destinationCoords,
  // and never influences fare guidance or pricing calculations.
  const pickupRecognition = useMemo(
    () => recognizeLandmarksForPoint(draft.pickupCoords, verifiedDestinations),
    [draft.pickupCoords?.[0], draft.pickupCoords?.[1], verifiedDestinations]
  );

  const activePickupRecognition = useMemo(
    () =>
      resolveSelectedRecognitionMatch(
        pickupRecognition,
        draft.pickupRecognizedLandmarkId
      ),
    [pickupRecognition, draft.pickupRecognizedLandmarkId]
  );

  const destinationRecognition = useMemo(
    () =>
      recognizeLandmarksForPoint(
        draft.destinationCoords ?? null,
        verifiedDestinations
      ),
    [
      draft.destinationCoords?.[0],
      draft.destinationCoords?.[1],
      verifiedDestinations,
    ]
  );

  const activeDestinationRecognition = useMemo(
    () =>
      resolveSelectedRecognitionMatch(
        destinationRecognition,
        draft.destinationRecognizedLandmarkId
      ),
    [destinationRecognition, draft.destinationRecognizedLandmarkId]
  );

  const trimmedPickupPlaceName = (draft.pickupPlaceName ?? '').trim();

  const pickupDisplay =
    trimmedPickupPlaceName ||
    selectedPickupLandmark?.name ||
    activePickupRecognition?.displayLabel ||
    draft.pickupNote.trim() ||
    (draft.pickupCoords
      ? matchedPickupZone
        ? `Pinned near ${matchedPickupZone.name}`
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
    activeDestinationRecognition?.displayLabel ||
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

  function selectPickupLandmarkOption(landmark: CustomerDestinationOption) {
    setGpsError(null);
    const lmCoords: [number, number] | null =
      landmark.latitude !== undefined && landmark.longitude !== undefined
        ? [landmark.latitude, landmark.longitude]
        : null;
    onDraftChange((prev) => ({
      ...prev,
      pickupLandmarkId: landmark.id,
      pickupPlaceName: landmark.name,
      pickupRecognizedLandmarkId: undefined,
      pickupCoords: lmCoords ?? prev.pickupCoords,
      routePreview: null,
      guidance: null,
    }));
    if (lmCoords) {
      setPickupFocusTarget({
        coords: lmCoords,
        zoom: 16,
        token: Date.now(),
      });
    }
  }

  function selectQuickPickupZone(zone: CustomerActiveServiceZone) {
    setGpsError(null);
    const centerCoords: [number, number] | null = zone.centroid
      ? [zone.centroid.latitude, zone.centroid.longitude]
      : null;
    if (!centerCoords) return;
    onDraftChange((prev) => ({
      ...prev,
      pickupCoords: centerCoords,
      pickupLandmarkId: null,
      pickupPlaceName: `Pinned near ${zone.name}`,
      pickupRecognizedLandmarkId: undefined,
      routePreview: null,
      guidance: null,
    }));
    setPickupFocusTarget({
      coords: centerCoords,
      zoom: 16,
      token: Date.now(),
    });
  }

  function selectDestinationLandmarkOption(landmark: CustomerDestinationOption) {
    const lmCoords: [number, number] | null =
      landmark.latitude !== undefined && landmark.longitude !== undefined
        ? [landmark.latitude, landmark.longitude]
        : null;
    onDraftChange((prev) => ({
      ...prev,
      destination: landmark,
      destinationZoneId: landmark.zoneId,
      destinationLabel: landmark.name,
      destinationRecognizedLandmarkId: undefined,
      destinationCoords: lmCoords ?? prev.destinationCoords ?? null,
      guidance: null,
      routePreview: null,
    }));
    if (lmCoords) {
      setDestinationFocusTarget({
        coords: lmCoords,
        zoom: 16,
        token: Date.now(),
      });
    }
  }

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

  function adjustProposedFare(deltaNgn: number) {
    setFareError(null);
    const current = Number.parseInt(draft.proposedFareNgn, 10);
    const baseline =
      Number.isFinite(current) && current > 0
        ? current
        : draft.guidance?.recommendedFareNgn ?? 500;
    const next = Math.max(100, Math.round((baseline + deltaNgn) / 50) * 50);
    onDraftChange((prev) => ({ ...prev, proposedFareNgn: String(next) }));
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
    if (
      !Number.isFinite(parsed) ||
      parsed <= 0 ||
      String(parsed) !== draft.proposedFareNgn.trim()
    ) {
      setFareError('Enter a whole fare amount above ₦0 in Nigerian Naira.');
      return;
    }
    setFareError(null);

    const result = await onSubmitRequest(draft);
    if (!result.ok) {
      setFareError(result.error || 'Could not submit ride request.');
    }
  }

  // Persistent map state shared smoothly across C01 -> C06 (never unmounts Leaflet)
  const recognizedIdsForMap = useMemo(() => {
    const ids: string[] = [];
    if (activePickupRecognition) ids.push(activePickupRecognition.landmark.id);
    if (activeDestinationRecognition) ids.push(activeDestinationRecognition.landmark.id);
    return ids;
  }, [activePickupRecognition, activeDestinationRecognition]);

  const selectedIdsForMap = useMemo(() => {
    const ids: string[] = [];
    if (draft.pickupLandmarkId) ids.push(draft.pickupLandmarkId);
    if (draft.destination?.id) ids.push(draft.destination.id);
    return ids;
  }, [draft.pickupLandmarkId, draft.destination?.id]);

  const isPickupMapStep = step === 'C01' || step === 'C02';
  const isDestinationMapStep = step === 'C03';
  const isSummaryMapStep = step === 'C04' || step === 'C05' || step === 'C06';

  const c03RouteOverlays: MapRouteOverlay[] =
    (isDestinationMapStep || isSummaryMapStep) &&
    draft.routePreview?.status === 'ok' &&
    draft.routePreview.geometry.length >= 2
      ? [
          {
            id: 'customer-preview-route',
            coordinates: draft.routePreview.geometry,
            color: '#FF6A0D',
            weight: 5,
            dashArray: '2 10',
            opacity: 0.94,
          },
        ]
      : [];

  const mapExtraMarkers: MapMarkerOverlay[] = useMemo(() => {
    const markers: MapMarkerOverlay[] = [];
    if (isDestinationMapStep && draft.pickupCoords) {
      markers.push({
        id: 'customer-selected-pickup',
        position: draft.pickupCoords,
        label: activePickupRecognition?.displayLabel ?? 'Pickup',
        tone: 'navy',
      });
    } else if (isSummaryMapStep) {
      if (draft.pickupCoords) {
        markers.push({
          id: 'summary-pickup',
          position: draft.pickupCoords,
          label: activePickupRecognition?.displayLabel ?? 'Pickup',
          tone: 'navy',
        });
      }
      if (draft.destinationCoords) {
        markers.push({
          id: 'summary-destination',
          position: draft.destinationCoords,
          label: activeDestinationRecognition?.displayLabel ?? 'Destination',
          tone: 'amber',
        });
      }
    }
    return markers;
  }, [
    isDestinationMapStep,
    isSummaryMapStep,
    draft.pickupCoords,
    draft.destinationCoords,
    activePickupRecognition?.displayLabel,
    activeDestinationRecognition?.displayLabel,
  ]);

  const pickupPinDisplayLabel =
    activePickupRecognition?.displayLabel ??
    (trimmedPickupPlaceName || 'Pickup point');

  const c03DestPinLabel =
    activeDestinationRecognition?.displayLabel ??
    (trimmedDestinationLabel || 'Destination');

  const guidePresetAmounts = draft.guidance
    ? Array.from(
        new Set([
          draft.guidance.minFareNgn,
          draft.guidance.recommendedFareNgn,
          draft.guidance.maxFareNgn,
        ])
      ).sort((a, b) => a - b)
    : [];

  const mapOverlayHint = isPickupMapStep
    ? 'Tap the map or drag the pickup pin to fine-tune your exact spot.'
    : isDestinationMapStep
      ? 'Tap anywhere on the map or hover a dot to set your destination.'
      : draft.routePreview?.status === 'ok'
        ? `Road route: ${formatRouteDistanceKm(draft.routePreview.distanceKm)} · ${formatRouteDurationMin(draft.routePreview.durationMinutes)}`
        : 'Selected pickup and destination pins.';

  return (
    <div className="flex flex-col lg:h-[calc(100dvh-64px)] lg:min-h-[640px] lg:flex-row lg:overflow-hidden">
      {/* Persistent Live Map Pane (Top on Mobile, Right flex-1 on Desktop) */}
      <section
        aria-label="Interactive Ilorin service map"
        className={`relative order-1 w-full bg-brand-sand/30 transition-[height] duration-300 lg:order-2 lg:h-full lg:min-w-0 lg:flex-1 ${
          mobileMapExpanded
            ? 'h-[62dvh] min-h-[380px]'
            : 'h-[36dvh] min-h-[250px] sm:h-[40dvh]'
        }`}
      >
        {isDestinationMapStep ? (
          <PilotMapShell
            fillContainer
            interactivePickup
            enableEnhancedControls
            mapTheme={mapTheme}
            onMapThemeChange={setMapTheme}
            activeZones={activeZones}
            landmarks={verifiedDestinations}
            recognizedLandmarkIds={recognizedIdsForMap}
            selectedLandmarkIds={selectedIdsForMap}
            onLandmarkSelect={selectDestinationLandmarkOption}
            fitActiveZones={c03RouteOverlays.length === 0 && !draft.destinationCoords}
            routeOverlays={c03RouteOverlays}
            extraMarkers={mapExtraMarkers}
            fitRoutes={c03RouteOverlays.length > 0}
            pinPosition={draft.destinationCoords ?? null}
            focusTarget={destinationFocusTarget}
            userLocation={userGpsLocation}
            onPinChange={(coords) => {
              onDraftChange((prev) => ({
                ...applyManualDestinationPin(prev, coords, activeZones),
                destinationRecognizedLandmarkId: undefined,
              }));
            }}
            pinLabel="Destination"
            pinDisplayLabel={c03DestPinLabel}
            pinTone="amber"
          />
        ) : (
          <PilotMapShell
            fillContainer
            interactivePickup={isPickupMapStep}
            enableEnhancedControls
            mapTheme={mapTheme}
            onMapThemeChange={setMapTheme}
            activeZones={activeZones}
            landmarks={verifiedDestinations}
            recognizedLandmarkIds={
              isPickupMapStep && activePickupRecognition
                ? [activePickupRecognition.landmark.id]
                : recognizedIdsForMap
            }
            selectedLandmarkIds={
              isPickupMapStep
                ? draft.pickupLandmarkId
                  ? [draft.pickupLandmarkId]
                  : []
                : selectedIdsForMap
            }
            onLandmarkSelect={
              isPickupMapStep ? selectPickupLandmarkOption : undefined
            }
            fitActiveZones={isPickupMapStep && !draft.pickupCoords}
            routeOverlays={c03RouteOverlays}
            extraMarkers={mapExtraMarkers}
            fitRoutes={isSummaryMapStep && (c03RouteOverlays.length > 0 || mapExtraMarkers.length >= 2)}
            pinPosition={isPickupMapStep ? draft.pickupCoords : null}
            focusTarget={isPickupMapStep ? pickupFocusTarget : null}
            userLocation={userGpsLocation}
            onUserLocationDetected={setUserGpsLocation}
            onPinChange={
              isPickupMapStep
                ? (coords) => {
                    setGpsError(null);
                    onDraftChange((prev) => ({
                      ...applyManualPickupPin(prev, coords),
                      pickupRecognizedLandmarkId: undefined,
                    }));
                  }
                : undefined
            }
            pinLabel={pickupPinDisplayLabel}
            pinDisplayLabel={pickupPinDisplayLabel}
            pinTone="navy"
            showLocateControl={isPickupMapStep}
            onLocateError={setGpsError}
          />
        )}

        {/* Mobile Expand/Collapse Map Pill */}
        <button
          type="button"
          onClick={() => setMobileMapExpanded((v) => !v)}
          aria-expanded={mobileMapExpanded}
          className="absolute top-3 left-3 z-[410] inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-hairline bg-brand-cream/95 px-3.5 text-xs font-bold text-brand-navy shadow-md backdrop-blur-md transition-colors hover:bg-surface lg:hidden"
        >
          {mobileMapExpanded ? (
            <>
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Show booking</span>
            </>
          ) : (
            <>
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Expand map</span>
            </>
          )}
        </button>

        {/* Desktop Floating Bottom-Left Coverage Card (Kimi-style frosted card) */}
        <div className="pointer-events-none absolute bottom-5 left-5 z-[400] hidden max-w-xs lg:block">
          <div className="rounded-2xl border border-hairline bg-brand-cream/95 px-4 py-3 shadow-[0_12px_30px_rgba(0,18,49,0.14)] backdrop-blur-md">
            <div className="flex items-center justify-between gap-2">
              <p className="font-display text-xs font-extrabold text-brand-navy">
                {BRAND_CONFIG.pilotArea.city} live coverage
              </p>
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
            <p className="mt-1 text-[11px] leading-relaxed text-ink-muted">
              {mapOverlayHint}
            </p>
            {activeZones.length > 0 && (
              <div
                aria-label="Active service zones"
                className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline pt-2 text-[11px] font-medium text-ink"
              >
                {activeZones.map((zone, index) => {
                  const style = getServiceZoneVisualStyle(index);
                  return (
                    <span
                      key={zone.id}
                      className="inline-flex items-center gap-1.5"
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
      </section>

      {/* Left Scrollable Booking Panel (Desktop) / Bottom Sheet (Mobile) */}
      <aside
        aria-label="Ride booking workspace"
        className="relative z-10 order-2 -mt-4 flex w-full flex-col rounded-t-[28px] border-t border-hairline bg-brand-cream shadow-[0_-10px_30px_rgba(0,18,49,0.10)] lg:order-1 lg:mt-0 lg:h-full lg:w-[450px] lg:shrink-0 lg:rounded-none lg:border-t-0 lg:border-r lg:shadow-none xl:w-[480px]"
      >
        {/* Mobile Sheet Grab Handle */}
        <button
          type="button"
          onClick={() => setMobileMapExpanded((v) => !v)}
          aria-label={mobileMapExpanded ? 'Expand booking sheet' : 'Expand map view'}
          className="flex w-full flex-col items-center gap-1 pt-2.5 pb-1.5 lg:hidden"
        >
          <span className="h-1.5 w-11 rounded-full bg-brand-navy/20" />
        </button>

        {/* Slim Top Status Header Rail (Desktop & Mobile) */}
        <div className="flex items-center justify-between gap-2 border-b border-hairline bg-surface/65 px-5 py-2.5">
          <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-ink-muted">
            <Compass className="h-3.5 w-3.5 shrink-0 text-brand-navy" aria-hidden="true" />
            <span className="truncate">Plan a new okada ride</span>
          </div>
          <span className="shrink-0 rounded-full bg-brand-navy px-2.5 py-0.5 font-mono text-[11px] font-bold text-brand-cream tabular-nums">
            {STEP_BADGE_MAP[step]}
          </span>
        </div>

        {/* Scrollable Step Content Body */}
        <div className="gb-thin-scroll flex-1 overflow-y-auto px-4 py-4 sm:px-5 sm:py-5">
          {/* ==================== C01 — Home / Discovery ==================== */}
          {step === 'C01' && (
            <div className="gb-fade-in space-y-5">
              <div>
                <p className="text-[11px] font-bold tracking-[0.12em] text-brand-orange-deep uppercase">
                  Okada Only · Mutual Cash Fare
                </p>
                <h1 className="mt-1 font-display text-2xl font-black tracking-tight text-brand-navy sm:text-[1.7rem]">
                  Where are you heading?
                </h1>
                <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">
                  {hasActiveCoverage
                    ? `Live in ${coverageSummary}. Pin pickup inside an active zone, head anywhere across ${BRAND_CONFIG.pilotArea.city}, and propose your fare.`
                    : `Pin pickup inside an active ${BRAND_CONFIG.pilotArea.city} service zone, choose any destination, and propose your fare.`}
                </p>
              </div>

              {dbConfigured && !hasActiveCoverage && (
                <NoticeBanner tone="warning" title="No active service coverage right now">
                  There are currently no active GBEMIDEBE service zones live in the database. Active service boundaries will appear on the map automatically once an administrator activates a service zone.
                </NoticeBanner>
              )}

              {/* Connected Pickup -> Destination Card */}
              <div className="relative overflow-hidden rounded-3xl border border-hairline bg-surface shadow-[0_6px_18px_rgba(0,18,49,0.06)]">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-9 bottom-9 left-[26px] border-l-2 border-dashed border-brand-navy/20"
                />
                <button
                  type="button"
                  onClick={() => onStepChange('C02')}
                  className="flex min-h-[62px] w-full items-center gap-3.5 border-b border-hairline px-3.5 py-3 text-left transition-colors hover:bg-brand-cream/65 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-amber"
                >
                  <span className="relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand-navy text-brand-cream shadow-xs">
                    <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-bold tracking-wider text-brand-teal-deep uppercase">
                      Pickup location
                    </p>
                    <p className="truncate text-sm font-semibold text-ink">
                      {pickupDisplay || 'Pin on map or select pickup landmark'}
                    </p>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  onClick={() => onStepChange('C03')}
                  className="flex min-h-[62px] w-full items-center gap-3.5 px-3.5 py-3 text-left transition-colors hover:bg-brand-cream/65 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-amber"
                >
                  <span className="relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand-orange text-white shadow-xs">
                    <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-bold tracking-wider text-brand-orange-deep uppercase">
                      Destination
                    </p>
                    <p className="truncate text-sm font-semibold text-ink">
                      {destinationSummary
                        ? destinationAreaTag && !destinationSummary.includes(destinationAreaTag)
                          ? `${destinationSummary} · ${destinationAreaTag}`
                          : destinationSummary
                        : 'Search anywhere or pick a landmark'}
                    </p>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                </button>
              </div>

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
                    : 'Set pickup & plan ride'}
                </span>
                {(!dbConfigured || hasActiveCoverage) && (
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                )}
              </Button>

              {activePickupRecognition && draft.pickupCoords && (
                <LandmarkRecognitionBanner
                  role="pickup"
                  recognition={pickupRecognition}
                  activeMatch={activePickupRecognition}
                  dismissedByCustomer={draft.pickupRecognizedLandmarkId === null}
                  onSelectCandidate={(landmarkId) =>
                    onDraftChange((prev) => ({
                      ...prev,
                      pickupRecognizedLandmarkId: landmarkId,
                    }))
                  }
                  onKeepOrdinaryLocation={() =>
                    onDraftChange((prev) => ({
                      ...prev,
                      pickupRecognizedLandmarkId: null,
                    }))
                  }
                  onRestoreRecognition={() =>
                    onDraftChange((prev) => ({
                      ...prev,
                      pickupRecognizedLandmarkId: undefined,
                    }))
                  }
                />
              )}

              {/* Popular & Nearby Landmarks Placard Showcase */}
              {verifiedDestinations.length > 0 && (
                <div className="rounded-3xl border border-hairline bg-surface p-4">
                  <LandmarkDiscoveryGallery
                    landmarks={verifiedDestinations}
                    activeZones={activeZones}
                    referenceCoords={draft.pickupCoords ?? userGpsLocation}
                    selectedLandmarkId={draft.destination?.id ?? null}
                    variant="compact"
                    initialVisibleCount={4}
                    title={
                      draft.pickupCoords || userGpsLocation
                        ? 'Popular & nearby destinations'
                        : 'Popular Ilorin landmarks'
                    }
                    subtitle="Tap a landmark placard to set your destination."
                    onSelectLandmark={(landmark) => {
                      selectDestinationLandmarkOption(landmark);
                      onStepChange(draft.pickupCoords ? 'C03' : 'C02');
                    }}
                  />
                </div>
              )}

              {/* 3-Column Value Strip */}
              <div className="grid grid-cols-3 gap-2 border-t border-hairline pt-3.5 text-center">
                <div>
                  <p className="text-xs font-extrabold text-brand-navy">Fare guide</p>
                  <p className="mt-0.5 text-[11px] text-ink-muted">Indicative only</p>
                </div>
                <div className="border-x border-hairline px-1">
                  <p className="text-xs font-extrabold text-brand-navy">1× counter</p>
                  <p className="mt-0.5 text-[11px] text-ink-muted">Then you decide</p>
                </div>
                <div>
                  <p className="text-xs font-extrabold text-brand-navy">Cash direct</p>
                  <p className="mt-0.5 text-[11px] text-ink-muted">No wallet fees</p>
                </div>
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
          )}

          {/* ==================== C02 — Step 01 of 05: Pickup Pin ==================== */}
          {step === 'C02' && (
            <div className="gb-fade-in space-y-4">
              <BookingStepHeader
                step={1}
                totalSteps={5}
                title="Set your pickup pin"
                currentStep="C02"
                onBack={() => onStepChange('C01')}
                backLabel="Back to home"
              />

              {dbConfigured && !hasActiveCoverage && (
                <NoticeBanner tone="warning" title="No active service coverage right now">
                  No GBEMIDEBE service zones are currently active. Pickup validation requires an active service zone.
                </NoticeBanner>
              )}

              {/* Typable Pickup Search Input */}
              <div className="relative z-20 rounded-2xl border border-hairline bg-surface p-3.5 shadow-xs">
                <CustomerLocationSearch
                  id="customer-pickup-search"
                  label="Pickup location"
                  placeholder={
                    pickupDisplay || 'Pinned near a landmark or search street...'
                  }
                  helperText="Search verified landmarks or type a street / business name (3+ characters)."
                  verifiedDestinations={verifiedDestinations}
                  selectedPlaceName={trimmedPickupPlaceName}
                  accentTone="navy"
                  onSelectPlace={(place: CustomerPlaceSuggestion) => {
                    setGpsError(null);
                    onDraftChange((prev) => ({
                      ...applyPickupPlaceSelection(prev, place, verifiedDestinations),
                      pickupRecognizedLandmarkId: undefined,
                    }));
                    if (place.latitude !== null && place.longitude !== null) {
                      setPickupFocusTarget({
                        coords: [place.latitude, place.longitude],
                        zoom: 16,
                        token: Date.now(),
                      });
                    }
                  }}
                  onClearSelection={() => {
                    onDraftChange((prev) => ({
                      ...prev,
                      pickupPlaceName: '',
                      pickupLandmarkId: null,
                      pickupRecognizedLandmarkId: undefined,
                    }));
                  }}
                />
              </div>

              {/* Quick Pickup Zones — dynamically populated from live Supabase activeZones */}
              {activeZones.length > 0 && (
                <div className="space-y-2">
                  <p className="text-[11px] font-bold tracking-wider text-ink-muted uppercase">
                    Quick pickup zones
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {activeZones.map((zone, index) => {
                      const style = getServiceZoneVisualStyle(index);
                      const isCurrentZone = matchedPickupZone?.id === zone.id;
                      return (
                        <button
                          key={zone.id}
                          type="button"
                          aria-pressed={isCurrentZone}
                          onClick={() => selectQuickPickupZone(zone)}
                          className={`inline-flex min-h-[38px] items-center gap-2 rounded-full border px-3.5 text-xs font-semibold transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber ${
                            isCurrentZone
                              ? 'border-brand-navy bg-brand-navy text-brand-cream shadow-xs'
                              : 'border-hairline bg-surface text-brand-navy hover:border-brand-navy/35 hover:bg-brand-sand/40'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{
                              backgroundColor: isCurrentZone ? '#24A997' : style.stroke,
                            }}
                          />
                          <span>{zone.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Live Zone Validation & Coordinate Status Card */}
              {matchedPickupZone ? (
                <div className="rounded-2xl border border-status-success-border bg-status-success-soft p-3.5">
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2
                      className="mt-0.5 h-4 w-4 shrink-0 text-status-success"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-status-success">
                        Inside {matchedPickupZone.name} — pickup allowed
                      </p>
                      <p className="mt-1 font-mono text-xs font-semibold text-brand-navy tabular-nums">
                        {draft.pickupCoords
                          ? `${draft.pickupCoords[0].toFixed(5)}, ${draft.pickupCoords[1].toFixed(5)}`
                          : selectedPickupLandmark
                            ? `Landmark: ${selectedPickupLandmark.name}`
                            : 'Zone selected'}
                      </p>
                      <p className="mt-1 text-[11px] leading-relaxed text-ink-muted">
                        Tap the map or drag the pickup pin to fine-tune your exact spot.
                      </p>
                    </div>
                  </div>
                </div>
              ) : pickupPinOutsideActiveZones ? (
                <NoticeBanner tone="warning" title="Pin outside active service zones">
                  Move your pickup pin inside a shaded service boundary ({coverageSummary}) so your request can be matched.
                </NoticeBanner>
              ) : (
                <div className="rounded-2xl border border-hairline bg-surface p-3.5">
                  <p className="text-xs font-bold text-brand-navy">
                    No pickup pin placed yet
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-ink-muted">
                    Tap the map, select a quick pickup zone above, or search a verified landmark to set your exact pickup spot.
                  </p>
                </div>
              )}

              {/* Real-world Landmark Recognition Banner */}
              {draft.pickupCoords && (
                <LandmarkRecognitionBanner
                  role="pickup"
                  recognition={pickupRecognition}
                  activeMatch={activePickupRecognition}
                  dismissedByCustomer={draft.pickupRecognizedLandmarkId === null}
                  onSelectCandidate={(landmarkId) =>
                    onDraftChange((prev) => ({
                      ...prev,
                      pickupRecognizedLandmarkId: landmarkId,
                    }))
                  }
                  onKeepOrdinaryLocation={() =>
                    onDraftChange((prev) => ({
                      ...prev,
                      pickupRecognizedLandmarkId: null,
                    }))
                  }
                  onRestoreRecognition={() =>
                    onDraftChange((prev) => ({
                      ...prev,
                      pickupRecognizedLandmarkId: undefined,
                    }))
                  }
                />
              )}

              {/* Private Pickup Note */}
              <div className="rounded-2xl border border-hairline bg-surface p-3.5">
                <FormField
                  id="customer-pickup-note"
                  label="Pickup note (unlocked after fare agreement)"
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
              </div>

              {gpsError && (
                <NoticeBanner tone="warning" title="Pickup needed">
                  {gpsError}
                </NoticeBanner>
              )}

              <Button
                variant="accent"
                size="lg"
                fullWidth
                onClick={handleConfirmPickup}
              >
                <span>Confirm pickup point</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>

              <p className="flex items-start gap-2 px-1 text-[11px] leading-relaxed text-ink-muted">
                <ShieldCheck
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-success"
                  aria-hidden="true"
                />
                <span>
                  Your exact pickup coordinates, pickup note, and phone number stay private until mutual fare agreement.
                </span>
              </p>

              {/* Scalable Pickup Landmarks Gallery */}
              {verifiedDestinations.length > 0 && (
                <div className="rounded-2xl border border-hairline bg-surface p-3.5">
                  <LandmarkDiscoveryGallery
                    landmarks={verifiedDestinations}
                    activeZones={activeZones}
                    referenceCoords={draft.pickupCoords ?? userGpsLocation}
                    selectedLandmarkId={draft.pickupLandmarkId ?? null}
                    title="Or pick a verified pickup landmark"
                    subtitle="Browse by zone or distance when GPS is unavailable."
                    initialVisibleCount={4}
                    searchInputId="pickup-landmark-gallery-search"
                    onSelectLandmark={selectPickupLandmarkOption}
                  />
                </div>
              )}
            </div>
          )}

          {/* ==================== C03 — Step 02 of 05: Destination ==================== */}
          {step === 'C03' && (
            <div className="gb-fade-in space-y-4">
              <BookingStepHeader
                step={2}
                totalSteps={5}
                title="Set your destination"
                currentStep="C03"
                onBack={() => onStepChange('C02')}
                onJumpToStep={onStepChange}
                backLabel="Back to pickup"
              />

              {/* Compact Pickup Context Chip */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-hairline bg-surface px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="text-[10px] font-bold tracking-wider text-ink-muted uppercase">
                    Pickup locked
                  </p>
                  <p className="truncate text-xs font-semibold text-brand-navy">
                    {pickupDisplay || 'Pickup set'}
                  </p>
                </div>
                {matchedPickupZone ? (
                  <StatusTag tone="success">
                    Pickup in {matchedPickupZone.name}
                  </StatusTag>
                ) : pickupPinOutsideActiveZones ? (
                  <StatusTag tone="warning">Pickup outside active zones</StatusTag>
                ) : null}
              </div>

              {pickupPinOutsideActiveZones && (
                <NoticeBanner tone="warning" title="Pickup pin is outside active service zones">
                  Pickup must be inside an active zone ({coverageSummary}), while your destination can be anywhere. Go back to Step 01 to move your pickup pin inside a shaded boundary.
                </NoticeBanner>
              )}

              {/* Typable Destination Search */}
              <div className="relative z-20 rounded-2xl border border-hairline bg-surface p-3.5 shadow-xs">
                <CustomerLocationSearch
                  id="customer-destination-label"
                  label="Destination"
                  placeholder="Search e.g. Challenge, Fate Roundabout, Tipper Garage..."
                  helperText="Search verified landmarks or type any street / business name (3+ characters). Destinations outside active zones are allowed."
                  verifiedDestinations={verifiedDestinations}
                  selectedPlaceName={trimmedDestinationLabel}
                  accentTone="amber"
                  onSelectPlace={(place: CustomerPlaceSuggestion) => {
                    onDraftChange((prev) => ({
                      ...applyDestinationPlaceSelection(
                        prev,
                        place,
                        verifiedDestinations,
                        activeZones
                      ),
                      destinationRecognizedLandmarkId: undefined,
                    }));
                    if (place.latitude !== null && place.longitude !== null) {
                      setDestinationFocusTarget({
                        coords: [place.latitude, place.longitude],
                        zoom: 16,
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
                      destinationRecognizedLandmarkId: undefined,
                      guidance: null,
                      routePreview: null,
                    }));
                  }}
                />
              </div>

              {/* Selected Destination Status Box */}
              <div className="rounded-2xl border border-hairline bg-surface p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-bold tracking-wider text-ink-muted uppercase">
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
                <p className="mt-1 text-sm font-bold text-brand-navy">
                  {destinationSummary ||
                    'Search above, tap the map, or choose a landmark below'}
                </p>
                {draft.destinationCoords && (
                  <p className="mt-0.5 font-mono text-xs text-ink-muted tabular-nums">
                    {draft.destinationCoords[0].toFixed(5)},{' '}
                    {draft.destinationCoords[1].toFixed(5)}
                  </p>
                )}
              </div>

              {/* Real-world Destination Recognition Banner */}
              {draft.destinationCoords && (
                <LandmarkRecognitionBanner
                  role="destination"
                  recognition={destinationRecognition}
                  activeMatch={activeDestinationRecognition}
                  dismissedByCustomer={draft.destinationRecognizedLandmarkId === null}
                  onSelectCandidate={(landmarkId) =>
                    onDraftChange((prev) => ({
                      ...prev,
                      destinationRecognizedLandmarkId: landmarkId,
                    }))
                  }
                  onKeepOrdinaryLocation={() =>
                    onDraftChange((prev) => ({
                      ...prev,
                      destinationRecognizedLandmarkId: null,
                    }))
                  }
                  onRestoreRecognition={() =>
                    onDraftChange((prev) => ({
                      ...prev,
                      destinationRecognizedLandmarkId: undefined,
                    }))
                  }
                />
              )}

              {/* Road Route Preview Card */}
              <div className="rounded-2xl border border-hairline bg-surface p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold tracking-wider text-ink-muted uppercase">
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
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin text-brand-navy"
                      aria-hidden="true"
                    />
                    <span>Calculating actual road distance and journey duration...</span>
                  </div>
                ) : draft.routePreview?.status === 'ok' ? (
                  <div className="mt-2 space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <div className="rounded-xl border border-hairline bg-canvas/55 px-3 py-2">
                        <p className="text-[10px] font-semibold tracking-wider text-ink-muted uppercase">
                          Road distance
                        </p>
                        <p className="mt-0.5 text-sm font-bold text-brand-navy tabular-nums">
                          {formatRouteDistanceKm(draft.routePreview.distanceKm)}
                        </p>
                      </div>
                      <div className="rounded-xl border border-hairline bg-canvas/55 px-3 py-2">
                        <p className="text-[10px] font-semibold tracking-wider text-ink-muted uppercase">
                          Indicative time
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
                    Drop a destination pin on the map or pick a landmark to preview road distance and duration. Route preview is separate from fare pricing.
                  </p>
                )}
              </div>

              {/* Optional Destination Instructions */}
              <div className="rounded-2xl border border-hairline bg-surface p-3.5">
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
                  helperText="Optional dropoff details to help your rider recognise the exact gate or junction."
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
              </div>

              {/* Primary Destination CTA */}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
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

              {/* Scalable Destination Landmarks Gallery */}
              {verifiedDestinations.length > 0 && (
                <div className="rounded-2xl border border-hairline bg-surface p-3.5">
                  <LandmarkDiscoveryGallery
                    landmarks={verifiedDestinations}
                    activeZones={activeZones}
                    referenceCoords={draft.pickupCoords ?? userGpsLocation}
                    selectedLandmarkId={draft.destination?.id ?? null}
                    title="Optional verified landmarks"
                    subtitle="Filter by service zone, category, popular hubs, or distance."
                    initialVisibleCount={6}
                    searchInputId="destination-search"
                    onSelectLandmark={selectDestinationLandmarkOption}
                  />
                </div>
              )}

              {/* Quick-select Active Service Zone fallback */}
              {activeZones.length > 0 && (
                <div className="space-y-2 rounded-2xl border border-hairline bg-surface p-3.5">
                  <p className="text-[11px] font-bold tracking-wider text-ink-muted uppercase">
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
                              destinationRecognizedLandmarkId: undefined,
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
                                zoom: 16,
                                token: Date.now(),
                              });
                            }
                          }}
                          className={`flex min-h-[48px] w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors ${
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
                              <p className="truncate text-xs font-bold text-ink">
                                {zone.name}
                              </p>
                              <p className="text-[11px] text-ink-muted">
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
            </div>
          )}

          {/* ==================== C04 — Step 03 of 05: Fare Guidance ==================== */}
          {step === 'C04' && (
            <div className="gb-fade-in space-y-4">
              <BookingStepHeader
                step={3}
                totalSteps={5}
                title="Indicative fare guidance"
                currentStep="C04"
                onBack={() => onStepChange('C03')}
                onJumpToStep={onStepChange}
                backLabel="Back to destination"
              />

              {/* Journey Recap Card (live route stays visible on the persistent map beside this) */}
              <div className="space-y-3 rounded-2xl border border-hairline bg-surface p-4 text-sm">
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-brand-navy text-brand-cream">
                    <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-bold tracking-wider text-brand-teal-deep uppercase">
                      Pickup
                    </p>
                    <p className="font-semibold text-ink">
                      {pickupDisplay || 'Not set yet'}
                      {pickupZoneLabel ? ` (${pickupZoneLabel})` : ''}
                    </p>
                    {activePickupRecognition &&
                      pickupDisplay !== activePickupRecognition.displayLabel && (
                        <p className="mt-0.5 text-xs text-brand-teal-deep">
                          {activePickupRecognition.displayLabel} ·{' '}
                          {activePickupRecognition.distanceLabel}
                        </p>
                      )}
                  </div>
                </div>

                <div className="flex items-start gap-3 border-t border-hairline pt-3">
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-brand-orange text-white">
                    <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-bold tracking-wider text-brand-orange-deep uppercase">
                      Destination
                    </p>
                    <p className="font-semibold text-ink">
                      {destinationSummary
                        ? destinationAreaTag &&
                          !destinationSummary.includes(destinationAreaTag)
                          ? `${destinationSummary} (${destinationAreaTag})`
                          : destinationSummary
                        : 'Destination not set yet'}
                    </p>
                    {activeDestinationRecognition &&
                      destinationSummary !==
                        activeDestinationRecognition.displayLabel && (
                        <p className="mt-0.5 text-xs text-brand-teal-deep">
                          {activeDestinationRecognition.displayLabel} ·{' '}
                          {activeDestinationRecognition.distanceLabel}
                        </p>
                      )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-1 border-t border-hairline pt-3">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                    <Clock className="h-3.5 w-3.5 text-brand-navy" aria-hidden="true" />
                    <span>Road distance &amp; duration</span>
                  </span>
                  <span className="text-xs font-bold text-brand-navy tabular-nums">
                    {routePreviewLoading ? (
                      <span className="font-normal text-ink-muted">Calculating...</span>
                    ) : draft.routePreview?.status === 'ok' ? (
                      <span>
                        {formatRouteDistanceKm(draft.routePreview.distanceKm)} ·{' '}
                        {formatRouteDurationMin(draft.routePreview.durationMinutes)}
                      </span>
                    ) : (
                      <span className="font-normal text-ink-muted">
                        {draft.destinationCoords
                          ? draft.routePreview?.unavailableReason ??
                            'Road route estimate unavailable'
                          : 'No destination map pin set'}
                      </span>
                    )}
                  </span>
                </div>
              </div>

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

              <section className="rounded-3xl border border-status-warning-border bg-status-warning-soft p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-bold tracking-wider text-status-warning uppercase">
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
                  <div className="mt-3 space-y-1.5">
                    <p className="font-display text-3xl font-black tracking-tight text-brand-navy tabular-nums">
                      {formatNaira(draft.guidance.minFareNgn)} –{' '}
                      {formatNaira(draft.guidance.maxFareNgn)}
                    </p>
                    <p className="text-xs font-medium text-ink-muted tabular-nums">
                      Recommended reference:{' '}
                      <strong className="text-brand-navy">
                        {formatNaira(draft.guidance.recommendedFareNgn)}
                      </strong>{' '}
                      · {draft.guidance.directionLabel}
                    </p>
                  </div>
                ) : (
                  <div className="mt-3 space-y-1.5">
                    <p className="text-sm font-bold text-ink">
                      No published directional fare guide for this trip yet
                    </p>
                    <p className="text-xs leading-relaxed text-ink-muted">
                      You can propose your own fair whole-Naira fare on the next step — directional guides are optional and indicative only.
                    </p>
                  </div>
                )}
              </section>

              <NoticeBanner tone="success" title="Mutual agreement before trip starts">
                Guidance is not a fixed meter price. You propose your fare next, and an approved okada rider may accept or send one counteroffer. Payment is settled offline in cash after the trip.
              </NoticeBanner>

              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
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
          )}

          {/* ==================== C05 — Step 04 of 05: Propose Fare ==================== */}
          {step === 'C05' && (
            <div className="gb-fade-in space-y-4">
              <BookingStepHeader
                step={4}
                totalSteps={5}
                title="Propose your fare"
                currentStep="C05"
                onBack={() => onStepChange('C04')}
                onJumpToStep={onStepChange}
                backLabel="Back to fare guidance"
              />

              <div className="rounded-2xl border border-hairline bg-surface p-3.5 text-xs">
                <p className="font-bold text-brand-navy">
                  {pickupDisplay || 'Pickup not set'} →{' '}
                  {destinationSummary || 'Destination not set'}
                </p>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-ink-muted tabular-nums">
                  <span>
                    {draft.guidance
                      ? `Guide: ${formatNaira(draft.guidance.minFareNgn)}–${formatNaira(draft.guidance.maxFareNgn)}`
                      : 'No published guidance band'}
                  </span>
                  {draft.routePreview?.status === 'ok' && (
                    <span>
                      {formatRouteDistanceKm(draft.routePreview.distanceKm)} ·{' '}
                      {formatRouteDurationMin(draft.routePreview.durationMinutes)}
                    </span>
                  )}
                </div>
              </div>

              <div className="space-y-3 rounded-2xl border border-hairline bg-surface p-4">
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

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => adjustProposedFare(-100)}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-hairline bg-brand-cream px-3 text-xs font-bold text-brand-navy transition-colors hover:border-brand-navy/35 hover:bg-brand-sand/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
                    >
                      <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="tabular-nums">₦100</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => adjustProposedFare(100)}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-hairline bg-brand-cream px-3 text-xs font-bold text-brand-navy transition-colors hover:border-brand-navy/35 hover:bg-brand-sand/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="tabular-nums">₦100</span>
                    </button>
                  </div>

                  {guidePresetAmounts.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {guidePresetAmounts.map((amount) => {
                        const active = draft.proposedFareNgn.trim() === String(amount);
                        return (
                          <button
                            key={amount}
                            type="button"
                            aria-pressed={active}
                            onClick={() => {
                              setFareError(null);
                              onDraftChange((prev) => ({
                                ...prev,
                                proposedFareNgn: String(amount),
                              }));
                            }}
                            className={`min-h-[36px] rounded-xl border px-2.5 text-xs font-bold tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber ${
                              active
                                ? 'border-brand-navy bg-brand-navy text-brand-cream shadow-xs'
                                : 'border-hairline bg-surface text-ink hover:border-brand-navy/35 hover:text-brand-navy'
                            }`}
                          >
                            {formatNaira(amount)}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {[
                  {
                    num: '01',
                    title: 'Send offer',
                    body: 'Nearby riders review your fare.',
                  },
                  {
                    num: '02',
                    title: '1× counter',
                    body: 'Accept or review one counter.',
                  },
                  {
                    num: '03',
                    title: 'Cash trip',
                    body: 'Pin unlocks after agreement.',
                  },
                ].map((item) => (
                  <div
                    key={item.num}
                    className="rounded-2xl border border-hairline bg-surface p-3"
                  >
                    <p className="text-[11px] font-bold text-brand-orange-deep tabular-nums">
                      {item.num}
                    </p>
                    <p className="mt-0.5 text-xs font-bold text-brand-navy">{item.title}</p>
                    <p className="mt-0.5 text-[11px] leading-snug text-ink-muted">
                      {item.body}
                    </p>
                  </div>
                ))}
              </div>

              <NoticeBanner tone="success" title="Pickup privacy active">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck
                    className="h-3.5 w-3.5 shrink-0 text-status-success"
                    aria-hidden="true"
                  />
                  Exact pickup coordinates, notes, and your phone number stay hidden until mutual fare agreement.
                </span>
              </NoticeBanner>

              <NoticeBanner tone="info" title="Offline cash settlement">
                GBEMIDEBE does not process payments, wallets, or commissions. Arrange cash payment directly with your rider at the end of the trip.
              </NoticeBanner>

              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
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
          )}

          {/* ==================== C06 — Step 05 of 05: Match Handoff ==================== */}
          {step === 'C06' && (
            <div className="gb-fade-in space-y-4">
              <BookingStepHeader
                step={5}
                totalSteps={5}
                title="Looking for nearby okada riders"
                currentStep="C06"
                onBack={() => onStepChange('C05')}
                onJumpToStep={onStepChange}
                backLabel="Edit fare proposal"
              />

              <div className="flex flex-col items-center justify-center gap-4 rounded-3xl border border-hairline bg-surface px-5 py-10 text-center">
                <div className="relative flex h-16 w-16 items-center justify-center rounded-full bg-brand-navy text-brand-cream shadow-lg">
                  <Loader2
                    className="h-8 w-8 animate-spin text-brand-amber"
                    aria-hidden="true"
                  />
                </div>
                <div className="space-y-1.5">
                  <p className="font-display text-lg font-black text-brand-navy">
                    Connecting your request to nearby riders
                  </p>
                  <p className="text-xs leading-relaxed text-ink-muted">
                    Sending your fare proposal to nearby approved riders in expanding distance batches. Exact pickup coordinates and phone details stay hidden until you and a rider mutually agree on a fare.
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
