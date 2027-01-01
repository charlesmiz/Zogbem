'use client';

import { useCallback, useEffect, useRef } from 'react';
import L from 'leaflet';
import { BRAND_CONFIG } from '@/config/brand';
import type { CustomerDestinationOption } from '@/components/customer/types';
import {
  computeActiveZonesBounds,
  computeActiveZonesSignature,
  escapeMapHtml,
  extractServiceZoneLeafletPolygons,
  getServiceZoneVisualStyle,
  type CustomerActiveServiceZone,
} from '@/lib/marketplace/customer-coverage';
import {
  selectVisibleMapPlacards,
  type MapLandmarkPlacardItem,
} from '@/lib/marketplace/landmark-recognition';

export type MapVisualTheme = 'daylight' | 'ink';

export interface MapRouteOverlay {
  id: string;
  /** Ordered [latitude, longitude] coordinate pairs along the road route */
  coordinates: Array<[number, number]>;
  color: string;
  weight?: number;
  opacity?: number;
  dashArray?: string;
}

export interface MapMarkerOverlay {
  id: string;
  position: [number, number];
  label: string;
  tone: 'navy' | 'amber' | 'emerald';
}

export interface MapFocusTarget {
  coords: [number, number];
  zoom?: number;
  token: number;
}

export interface MapControlCommand {
  type: 'zoomIn' | 'zoomOut' | 'fitZones';
  token: number;
}

export interface PilotMapCanvasProps {
  heightClass?: string;
  interactivePickup?: boolean;
  pinPosition?: [number, number] | null;
  onPinChange?: (coords: [number, number]) => void;
  pinLabel?: string;
  /** Optional rich display label (e.g. "At UNILORIN Gate") overriding pinLabel visually */
  pinDisplayLabel?: string | null;
  pinTone?: MapMarkerOverlay['tone'];
  activeZones?: CustomerActiveServiceZone[];
  fitActiveZones?: boolean;
  routeOverlays?: MapRouteOverlay[];
  extraMarkers?: MapMarkerOverlay[];
  fitRoutes?: boolean;
  focusTarget?: MapFocusTarget | null;
  /** Optional customer map theme ('daylight' warm parchment or 'ink' deep teal). Defaults to 'ink' for backwards compatibility. */
  mapTheme?: MapVisualTheme;
  /** Optional verified landmarks to render as collision-avoidant map placards */
  landmarks?: CustomerDestinationOption[];
  /** Landmark IDs currently recognized ("At"/"Near") to elevate with placard treatment */
  recognizedLandmarkIds?: string[];
  /** Landmark IDs explicitly selected by the customer */
  selectedLandmarkIds?: string[];
  /** Callback when a customer taps a landmark map placard */
  onLandmarkSelect?: (landmark: CustomerDestinationOption) => void;
  /** Optional distinct GPS geolocation dot (kept visually separate from pickup/destination pins) */
  userLocation?: [number, number] | null;
  /** Hide Leaflet's built-in zoom bar when custom floating controls are rendered */
  hideDefaultZoomControl?: boolean;
  /** Imperative control command (zoomIn / zoomOut / fitZones) */
  mapCommand?: MapControlCommand | null;
}

const MARKER_TONE_STYLES: Record<
  MapMarkerOverlay['tone'],
  {
    badgeBg: string;
    badgeText: string;
    badgeBorder: string;
    pinBg: string;
    pinCore: string;
    shadow: string;
  }
> = {
  navy: {
    badgeBg: '#001231',
    badgeText: '#FFF6E9',
    badgeBorder: 'rgba(255,246,233,0.24)',
    pinBg: '#08847B',
    pinCore: '#FFF6E9',
    shadow: 'rgba(0,18,49,0.34)',
  },
  amber: {
    badgeBg: '#FF6A0D',
    badgeText: '#FFFFFF',
    badgeBorder: 'rgba(255,255,255,0.28)',
    pinBg: '#FF6A0D',
    pinCore: '#FFFFFF',
    shadow: 'rgba(226,84,10,0.38)',
  },
  emerald: {
    badgeBg: '#084D50',
    badgeText: '#FFF6E9',
    badgeBorder: 'rgba(36,169,151,0.38)',
    pinBg: '#24A997',
    pinCore: '#001231',
    shadow: 'rgba(8,77,80,0.36)',
  },
};

function createPinIcon(
  label: string,
  tone: MapMarkerOverlay['tone'] = 'navy',
  interactive = true
): L.DivIcon {
  const safeLabel = escapeMapHtml(label);
  const style = MARKER_TONE_STYLES[tone];
  return L.divIcon({
    className: 'zogbem-pickup-pin-wrapper',
    html: `
      <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-100%);pointer-events:${interactive ? 'auto' : 'none'};">
        <div style="display:inline-flex;align-items:center;gap:5px;background:${style.badgeBg};color:${style.badgeText};font-size:11px;font-weight:700;letter-spacing:-0.01em;padding:4px 10px;border-radius:10px;white-space:nowrap;max-width:190px;overflow:hidden;text-overflow:ellipsis;box-shadow:0 6px 16px ${style.shadow};margin-bottom:5px;border:1.5px solid ${style.badgeBorder};">
          <span style="width:6px;height:6px;border-radius:9999px;background:${style.pinCore};flex-shrink:0;"></span>
          <span style="overflow:hidden;text-overflow:ellipsis;">${safeLabel}</span>
        </div>
        <div style="width:22px;height:22px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${style.pinBg};border:2.5px solid #FFFFFF;box-shadow:0 4px 12px ${style.shadow};display:flex;align-items:center;justify-content:center;">
          <div style="width:7px;height:7px;border-radius:9999px;background:${style.pinCore};transform:rotate(45deg);"></div>
        </div>
        <div style="width:8px;height:3px;border-radius:9999px;background:rgba(0,18,49,0.28);margin-top:2px;"></div>
      </div>
    `,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function createZoneLabelIcon(
  zoneName: string,
  accentStroke: string,
  theme: MapVisualTheme
): L.DivIcon {
  const safeName = escapeMapHtml(zoneName);
  const safeStroke = escapeMapHtml(accentStroke);
  const bg = theme === 'daylight' ? 'rgba(255,246,233,0.92)' : 'rgba(0,18,49,0.84)';
  const text = theme === 'daylight' ? '#001231' : '#FFF6E9';
  return L.divIcon({
    className: 'zogbem-zone-label-wrapper',
    html: `
      <div style="display:inline-flex;align-items:center;gap:5px;transform:translate(-50%,-50%);pointer-events:none;background:${bg};color:${text};font-size:10px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;line-height:1.2;padding:3px 8px;border-radius:9999px;border:1.5px solid ${safeStroke};box-shadow:0 2px 8px rgba(0,18,49,0.16);white-space:nowrap;max-width:200px;overflow:hidden;text-overflow:ellipsis;">
        <span style="width:6px;height:6px;border-radius:9999px;background:${safeStroke};flex-shrink:0;"></span>
        <span style="overflow:hidden;text-overflow:ellipsis;">${safeName}</span>
      </div>
    `,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function createUserLocationIcon(): L.DivIcon {
  return L.divIcon({
    className: 'gb-user-location-wrapper',
    html: `
      <div style="position:relative;width:0;height:0;pointer-events:none;" aria-hidden="true">
        <div class="gb-gps-pulse" style="position:absolute;left:0;top:0;width:24px;height:24px;border-radius:9999px;background:rgba(36,169,151,0.34);border:1.5px solid rgba(8,132,123,0.6);"></div>
        <div style="position:absolute;left:0;top:0;transform:translate(-50%,-50%);width:14px;height:14px;border-radius:9999px;background:#08847B;border:3px solid #FFFFFF;box-shadow:0 2px 8px rgba(0,18,49,0.35);"></div>
      </div>
    `,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function createLandmarkPlacardIcon(
  item: MapLandmarkPlacardItem,
  theme: MapVisualTheme
): L.DivIcon {
  const safeShort = escapeMapHtml(item.placard.shortLabel);
  const safeName = escapeMapHtml(item.landmark.name);
  const safeZone = escapeMapHtml(item.landmark.zoneName);
  const safeMonogram = escapeMapHtml(item.placard.monogram);
  const safeAccentBg = escapeMapHtml(item.placard.accentBg);
  const safeAccentText = escapeMapHtml(item.placard.accentText);
  const safeDotColor = escapeMapHtml(item.placard.dotColor);

  if (!item.showFullLabel) {
    const dotSurface = theme === 'daylight' ? '#FFFFFF' : '#001231';
    const tooltipBg = theme === 'daylight' ? '#001231' : '#FFF6E9';
    const tooltipText = theme === 'daylight' ? '#FFF6E9' : '#001231';
    const tooltipSub = theme === 'daylight' ? 'rgba(255,246,233,0.74)' : 'rgba(0,18,49,0.68)';

    return L.divIcon({
      className: 'gb-landmark-placard-wrapper',
      html: `
        <div class="gb-landmark-dot-anchor" aria-label="${safeName}">
          <div class="gb-landmark-dot-tooltip" style="background:${tooltipBg};color:${tooltipText};border:1px solid rgba(255,106,13,0.35);border-radius:10px;padding:4px 9px;box-shadow:0 8px 18px rgba(0,18,49,0.28);white-space:nowrap;max-width:210px;">
            <div style="font-size:11px;font-weight:700;line-height:1.2;overflow:hidden;text-overflow:ellipsis;">${safeName}</div>
            <div style="font-size:9.5px;font-weight:500;color:${tooltipSub};margin-top:1px;overflow:hidden;text-overflow:ellipsis;">${safeZone}</div>
          </div>
          <div class="gb-landmark-dot-core" style="width:13px;height:13px;border-radius:9999px;background:${dotSurface};border:2.5px solid ${safeDotColor};box-shadow:0 2px 6px rgba(0,18,49,0.28);display:flex;align-items:center;justify-content:center;">
            <span style="width:4px;height:4px;border-radius:9999px;background:${safeDotColor};"></span>
          </div>
        </div>
      `,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });
  }

  const surfaceBg = '#001231';
  const textColor = '#FFF6E9';
  const borderColor = '#FF6A0D';
  const stemColor = '#FF6A0D';

  return L.divIcon({
    className: 'gb-landmark-placard-wrapper',
    html: `
      <div class="gb-landmark-placard-btn" style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-100%);cursor:pointer;">
        <div style="display:inline-flex;align-items:center;gap:5px;background:${surfaceBg};color:${textColor};border:1.5px solid ${borderColor};border-radius:10px;padding:3px 7px 3px 4px;box-shadow:0 8px 18px rgba(0,18,49,0.34);white-space:nowrap;max-width:176px;">
          <span style="display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 3px;border-radius:6px;background:${safeAccentBg};color:${safeAccentText};font-size:9px;font-weight:800;letter-spacing:0.02em;flex-shrink:0;">
            ${safeMonogram}
          </span>
          <span style="font-size:11px;font-weight:700;line-height:1.15;overflow:hidden;text-overflow:ellipsis;">
            ${safeShort}
          </span>
        </div>
        <div style="width:2px;height:6px;background:${stemColor};"></div>
        <div style="width:7px;height:7px;border-radius:9999px;background:${stemColor};border:1.5px solid #FFFFFF;box-shadow:0 1px 4px rgba(0,18,49,0.3);"></div>
      </div>
    `,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function computeRoutesSignature(
  routes: MapRouteOverlay[],
  markers: MapMarkerOverlay[],
  pinPosition: [number, number] | null
): string {
  const routeParts = routes.map(
    (r) =>
      `${r.id}:${r.coordinates.length}:${r.coordinates[0]?.[0] ?? ''},${r.coordinates[0]?.[1] ?? ''}:${r.coordinates[r.coordinates.length - 1]?.[0] ?? ''},${r.coordinates[r.coordinates.length - 1]?.[1] ?? ''}`
  );
  const markerParts = markers.map(
    (m) => `${m.id}:${m.position[0].toFixed(5)},${m.position[1].toFixed(5)}`
  );
  const pinPart = pinPosition
    ? `${pinPosition[0].toFixed(5)},${pinPosition[1].toFixed(5)}`
    : '';
  return `${routeParts.join('|')}#${markerParts.join('|')}#${pinPart}`;
}

export function PilotMapCanvas({
  heightClass = 'h-72 sm:h-80',
  interactivePickup = false,
  pinPosition = null,
  onPinChange,
  pinLabel = 'Pickup point',
  pinDisplayLabel = null,
  pinTone = 'navy',
  activeZones = [],
  fitActiveZones = true,
  routeOverlays = [],
  extraMarkers = [],
  fitRoutes = true,
  focusTarget = null,
  mapTheme = 'ink',
  landmarks = [],
  recognizedLandmarkIds = [],
  selectedLandmarkIds = [],
  onLandmarkSelect,
  userLocation = null,
  hideDefaultZoomControl = false,
  mapCommand = null,
}: PilotMapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const zoneLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const placardLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const routeLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const userLocationMarkerRef = useRef<L.Marker | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const lastFittedSignatureRef = useRef<string | null>(null);
  const lastFittedRouteSignatureRef = useRef<string | null>(null);
  const lastFocusTokenRef = useRef<number | null>(null);
  const lastCommandTokenRef = useRef<number | null>(null);
  const onPinChangeRef = useRef(onPinChange);
  const onLandmarkSelectRef = useRef(onLandmarkSelect);
  onPinChangeRef.current = onPinChange;
  onLandmarkSelectRef.current = onLandmarkSelect;

  const zonesSignature = computeActiveZonesSignature(activeZones);
  const routesSignature = computeRoutesSignature(
    routeOverlays,
    extraMarkers,
    pinPosition
  );
  const hasRoutesOrExtraMarkers =
    routeOverlays.some((r) => r.coordinates.length >= 2) ||
    extraMarkers.length > 0;

  const recognizedKey = recognizedLandmarkIds.join(',');
  const selectedKey = selectedLandmarkIds.join(',');

  // Extract approximate destination/pickup coords from props so placards don't collide with pins
  const pickupCoordsForPlacards =
    extraMarkers.find((m) => m.tone === 'navy')?.position ??
    (pinTone === 'navy' ? pinPosition : null);
  const destinationCoordsForPlacards =
    extraMarkers.find((m) => m.tone === 'amber')?.position ??
    (pinTone === 'amber' ? pinPosition : null);

  const renderLandmarkPlacards = useCallback(() => {
    const map = mapRef.current;
    const placardLayer = placardLayerGroupRef.current;
    if (!map || !placardLayer) return;

    placardLayer.clearLayers();
    if (landmarks.length === 0) return;

    const mapBounds = map.getBounds();
    const containerWidth = containerRef.current?.clientWidth ?? 640;
    const isMobile = containerWidth < 640;

    const visiblePlacards = selectVisibleMapPlacards(landmarks, {
      zoom: map.getZoom(),
      bounds: {
        south: mapBounds.getSouth(),
        west: mapBounds.getWest(),
        north: mapBounds.getNorth(),
        east: mapBounds.getEast(),
      },
      pickupCoords: pickupCoordsForPlacards,
      destinationCoords: destinationCoordsForPlacards,
      recognizedLandmarkIds,
      selectedLandmarkIds,
      isMobile,
    });

    for (const item of visiblePlacards) {
      const marker = L.marker(item.position, {
        interactive: Boolean(onLandmarkSelectRef.current),
        keyboard: Boolean(onLandmarkSelectRef.current),
        zIndexOffset:
          item.tier === 'recognized' ? 220 : item.tier === 'placard' ? 60 : 10,
        icon: createLandmarkPlacardIcon(item, mapTheme),
      });

      if (onLandmarkSelectRef.current) {
        marker.on('click', (event) => {
          L.DomEvent.stopPropagation(event);
          onLandmarkSelectRef.current?.(item.landmark);
        });
      }

      marker.addTo(placardLayer);
    }
  }, [
    landmarks,
    pickupCoordsForPlacards?.[0],
    pickupCoordsForPlacards?.[1],
    destinationCoordsForPlacards?.[0],
    destinationCoordsForPlacards?.[1],
    recognizedKey,
    selectedKey,
    mapTheme,
  ]);

  const renderPlacardsRef = useRef(renderLandmarkPlacards);
  renderPlacardsRef.current = renderLandmarkPlacards;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) {
      return;
    }

    const initialCenter =
      pinPosition ??
      extraMarkers[0]?.position ??
      BRAND_CONFIG.pilotArea.defaultMapViewport.center;
    const initialZoom =
      pinPosition || extraMarkers[0]?.position
        ? Math.max(BRAND_CONFIG.pilotArea.defaultMapViewport.zoom, 16)
        : BRAND_CONFIG.pilotArea.defaultMapViewport.zoom;

    const map = L.map(containerRef.current, {
      center: initialCenter,
      zoom: initialZoom,
      zoomControl: !hideDefaultZoomControl,
      scrollWheelZoom: false,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
    }).addTo(map);

    const zoneLayerGroup = L.layerGroup().addTo(map);
    const placardLayerGroup = L.layerGroup().addTo(map);
    const routeLayerGroup = L.layerGroup().addTo(map);

    mapRef.current = map;
    zoneLayerGroupRef.current = zoneLayerGroup;
    placardLayerGroupRef.current = placardLayerGroup;
    routeLayerGroupRef.current = routeLayerGroup;
    lastFittedSignatureRef.current = null;
    lastFittedRouteSignatureRef.current = null;

    const handleViewportUpdate = () => {
      renderPlacardsRef.current();
    };
    map.on('zoomend', handleViewportUpdate);
    map.on('moveend', handleViewportUpdate);

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            map.invalidateSize({ animate: false });
            renderPlacardsRef.current();
          })
        : null;
    resizeObserver?.observe(containerRef.current);

    return () => {
      map.off('zoomend', handleViewportUpdate);
      map.off('moveend', handleViewportUpdate);
      resizeObserver?.disconnect();
      map.remove();
      mapRef.current = null;
      zoneLayerGroupRef.current = null;
      placardLayerGroupRef.current = null;
      routeLayerGroupRef.current = null;
      userLocationMarkerRef.current = null;
      markerRef.current = null;
      lastFittedSignatureRef.current = null;
      lastFittedRouteSignatureRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const zoneLayerGroup = zoneLayerGroupRef.current;
    if (!map || !zoneLayerGroup) return;

    zoneLayerGroup.clearLayers();

    activeZones.forEach((zone, index) => {
      const polygons = extractServiceZoneLeafletPolygons(zone.boundaryGeoJson);
      if (polygons.length === 0) return;

      const style = getServiceZoneVisualStyle(index);
      let firstPolygonBounds: L.LatLngBounds | null = null;

      for (const rings of polygons) {
        const polygonLayer = L.polygon(rings, {
          color: style.stroke,
          fillColor: style.fill,
          fillOpacity: mapTheme === 'daylight' ? 0.12 : 0.16,
          weight: 2.25,
          opacity: 0.85,
          dashArray: mapTheme === 'daylight' ? '6 5' : undefined,
          interactive: false,
          bubblingMouseEvents: true,
        });
        polygonLayer.addTo(zoneLayerGroup);
        if (!firstPolygonBounds) {
          firstPolygonBounds = polygonLayer.getBounds();
        }
      }

      const labelLatLng: [number, number] | null = zone.centroid
        ? [zone.centroid.latitude, zone.centroid.longitude]
        : firstPolygonBounds
          ? [firstPolygonBounds.getCenter().lat, firstPolygonBounds.getCenter().lng]
          : null;

      if (labelLatLng) {
        L.marker(labelLatLng, {
          interactive: false,
          keyboard: false,
          zIndexOffset: -200,
          icon: createZoneLabelIcon(zone.name, style.stroke, mapTheme),
        }).addTo(zoneLayerGroup);
      }
    });

    if (fitActiveZones && !pinPosition && !hasRoutesOrExtraMarkers) {
      if (activeZones.length > 0 && lastFittedSignatureRef.current !== zonesSignature) {
        const bounds = computeActiveZonesBounds(activeZones);
        if (bounds) {
          map.fitBounds(bounds, {
            padding: [28, 28],
            maxZoom: 15,
            animate: false,
          });
          lastFittedSignatureRef.current = zonesSignature;
        }
      } else if (activeZones.length === 0 && lastFittedSignatureRef.current !== '') {
        map.setView(
          BRAND_CONFIG.pilotArea.defaultMapViewport.center,
          BRAND_CONFIG.pilotArea.defaultMapViewport.zoom,
          { animate: false }
        );
        lastFittedSignatureRef.current = '';
      }
    }
  }, [
    activeZones,
    zonesSignature,
    fitActiveZones,
    pinPosition,
    hasRoutesOrExtraMarkers,
    mapTheme,
  ]);

  // Refresh landmark placards whenever landmarks, selection, recognition, or map theme changes
  useEffect(() => {
    renderLandmarkPlacards();
  }, [renderLandmarkPlacards]);

  // Render distinct GPS geolocation dot when available
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!userLocation) {
      if (userLocationMarkerRef.current) {
        userLocationMarkerRef.current.remove();
        userLocationMarkerRef.current = null;
      }
      return;
    }

    if (!userLocationMarkerRef.current) {
      userLocationMarkerRef.current = L.marker(userLocation, {
        interactive: false,
        keyboard: false,
        zIndexOffset: 280,
        icon: createUserLocationIcon(),
      }).addTo(map);
    } else {
      userLocationMarkerRef.current.setLatLng(userLocation);
    }
  }, [userLocation?.[0], userLocation?.[1]]);

  // Render road route polylines and secondary markers (pickup / destination / rider dispatch)
  useEffect(() => {
    const map = mapRef.current;
    const routeLayerGroup = routeLayerGroupRef.current;
    if (!map || !routeLayerGroup) return;

    routeLayerGroup.clearLayers();

    const fitPoints: Array<[number, number]> = [];

    for (const overlay of routeOverlays) {
      if (!overlay.coordinates || overlay.coordinates.length < 2) continue;
      L.polyline(overlay.coordinates, {
        color: '#FFFFFF',
        weight: (overlay.weight ?? 5) + 3,
        opacity: 0.85,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(routeLayerGroup);

      L.polyline(overlay.coordinates, {
        color: overlay.color,
        weight: overlay.weight ?? 5,
        opacity: overlay.opacity ?? 0.94,
        dashArray: overlay.dashArray,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(routeLayerGroup);

      for (const pt of overlay.coordinates) {
        fitPoints.push(pt);
      }
    }

    for (const extra of extraMarkers) {
      L.marker(extra.position, {
        interactive: false,
        keyboard: false,
        zIndexOffset: extra.tone === 'emerald' ? 350 : 300,
        icon: createPinIcon(extra.label, extra.tone, false),
      }).addTo(routeLayerGroup);
      fitPoints.push(extra.position);
    }

    if (pinPosition) {
      fitPoints.push(pinPosition);
    }

    if (
      fitRoutes &&
      fitPoints.length >= 2 &&
      hasRoutesOrExtraMarkers &&
      lastFittedRouteSignatureRef.current !== routesSignature
    ) {
      const bounds = L.latLngBounds(fitPoints);
      if (bounds.isValid()) {
        map.fitBounds(bounds, {
          padding: [42, 42],
          maxZoom: 17,
          animate: false,
        });
        lastFittedRouteSignatureRef.current = routesSignature;
      }
    }
  }, [
    routeOverlays,
    extraMarkers,
    pinPosition,
    fitRoutes,
    hasRoutesOrExtraMarkers,
    routesSignature,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const handleMapClick = (event: L.LeafletMouseEvent) => {
      if (!interactivePickup) return;
      const next: [number, number] = [
        Number(event.latlng.lat.toFixed(5)),
        Number(event.latlng.lng.toFixed(5)),
      ];
      onPinChangeRef.current?.(next);
    };

    map.on('click', handleMapClick);
    return () => {
      map.off('click', handleMapClick);
    };
  }, [interactivePickup]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!pinPosition) {
      if (markerRef.current) {
        markerRef.current.remove();
        markerRef.current = null;
      }
      return;
    }

    const effectivePinLabel = pinDisplayLabel?.trim() || pinLabel;
    const icon = createPinIcon(effectivePinLabel, pinTone, true);

    if (!markerRef.current) {
      const marker = L.marker(pinPosition, {
        draggable: interactivePickup,
        zIndexOffset: 400,
        icon,
      }).addTo(map);

      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        onPinChangeRef.current?.([
          Number(pos.lat.toFixed(5)),
          Number(pos.lng.toFixed(5)),
        ]);
      });

      markerRef.current = marker;
    } else {
      markerRef.current.setLatLng(pinPosition);
      markerRef.current.setIcon(icon);
      if (markerRef.current.dragging) {
        if (interactivePickup) {
          markerRef.current.dragging.enable();
        } else {
          markerRef.current.dragging.disable();
        }
      }
    }

    if (!hasRoutesOrExtraMarkers) {
      const targetZoom = Math.max(map.getZoom(), 16);
      map.setView(pinPosition, targetZoom, { animate: true });
    }
  }, [pinPosition, interactivePickup, pinLabel, pinDisplayLabel, pinTone, hasRoutesOrExtraMarkers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusTarget) return;
    if (lastFocusTokenRef.current === focusTarget.token) return;
    lastFocusTokenRef.current = focusTarget.token;
    const targetZoom = Math.max(map.getZoom(), focusTarget.zoom ?? 16);
    map.setView(focusTarget.coords, targetZoom, { animate: true });
  }, [focusTarget]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapCommand) return;
    if (lastCommandTokenRef.current === mapCommand.token) return;
    lastCommandTokenRef.current = mapCommand.token;

    if (mapCommand.type === 'zoomIn') {
      map.zoomIn();
    } else if (mapCommand.type === 'zoomOut') {
      map.zoomOut();
    } else if (mapCommand.type === 'fitZones') {
      const bounds = computeActiveZonesBounds(activeZones);
      if (bounds) {
        map.fitBounds(bounds, {
          padding: [30, 30],
          maxZoom: 15,
          animate: true,
        });
      } else {
        map.setView(
          BRAND_CONFIG.pilotArea.defaultMapViewport.center,
          BRAND_CONFIG.pilotArea.defaultMapViewport.zoom,
          { animate: true }
        );
      }
    }
  }, [mapCommand, activeZones]);

  const themeClass = mapTheme === 'daylight' ? 'gb-map-daylight' : 'gb-map-ink';

  return (
    <div
      ref={containerRef}
      aria-label={`${BRAND_CONFIG.pilotArea.city} service coverage Leaflet map`}
      className={`w-full overflow-hidden rounded-3xl border border-hairline ${themeClass} ${heightClass}`}
    />
  );
}
