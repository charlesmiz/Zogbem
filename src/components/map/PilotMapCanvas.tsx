'use client';

import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { BRAND_CONFIG } from '@/config/brand';
import {
  computeActiveZonesBounds,
  computeActiveZonesSignature,
  escapeMapHtml,
  extractServiceZoneLeafletPolygons,
  getServiceZoneVisualStyle,
  type CustomerActiveServiceZone,
} from '@/lib/marketplace/customer-coverage';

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

export interface PilotMapCanvasProps {
  heightClass?: string;
  interactivePickup?: boolean;
  pinPosition?: [number, number] | null;
  onPinChange?: (coords: [number, number]) => void;
  pinLabel?: string;
  activeZones?: CustomerActiveServiceZone[];
  fitActiveZones?: boolean;
  routeOverlays?: MapRouteOverlay[];
  extraMarkers?: MapMarkerOverlay[];
  fitRoutes?: boolean;
  focusTarget?: MapFocusTarget | null;
}

const MARKER_TONE_STYLES: Record<
  MapMarkerOverlay['tone'],
  { badgeBg: string; badgeText: string; dotBg: string; dotBorder: string }
> = {
  navy: {
    badgeBg: '#001231',
    badgeText: '#FFFFFF',
    dotBg: '#24A997',
    dotBorder: '#001231',
  },
  amber: {
    badgeBg: '#FF6A0D',
    badgeText: '#FFFFFF',
    dotBg: '#FF6A0D',
    dotBorder: '#FFF6E9',
  },
  emerald: {
    badgeBg: '#08847B',
    badgeText: '#FFFFFF',
    dotBg: '#24A997',
    dotBorder: '#084D50',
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
        <div style="background:${style.badgeBg};color:${style.badgeText};font-size:11px;font-weight:600;padding:4px 10px;border-radius:999px;white-space:nowrap;box-shadow:0 4px 12px rgba(0,18,49,0.35);margin-bottom:6px;border:1px solid rgba(255,255,255,0.18);">
          ${safeLabel}
        </div>
        <div style="width:18px;height:18px;border-radius:9999px;background:${style.dotBg};border:3px solid ${style.dotBorder};box-shadow:0 2px 8px rgba(15,42,67,0.35);"></div>
        <div style="width:2px;height:9px;background:${style.dotBorder};"></div>
      </div>
    `,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function createZoneLabelIcon(zoneName: string, accentStroke: string): L.DivIcon {
  const safeName = escapeMapHtml(zoneName);
  const safeStroke = escapeMapHtml(accentStroke);
  return L.divIcon({
    className: 'zogbem-zone-label-wrapper',
    html: `
      <div style="display:inline-flex;align-items:center;gap:5px;transform:translate(-50%,-50%);pointer-events:none;background:rgba(255,255,255,0.92);color:#001231;font-size:11px;font-weight:600;line-height:1.2;padding:3px 8px;border-radius:9999px;border:1.5px solid ${safeStroke};box-shadow:0 2px 6px rgba(15,42,67,0.16);white-space:nowrap;max-width:210px;overflow:hidden;text-overflow:ellipsis;">
        <span style="width:7px;height:7px;border-radius:9999px;background:${safeStroke};flex-shrink:0;"></span>
        <span style="overflow:hidden;text-overflow:ellipsis;">${safeName}</span>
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
  activeZones = [],
  fitActiveZones = true,
  routeOverlays = [],
  extraMarkers = [],
  fitRoutes = true,
  focusTarget = null,
}: PilotMapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const zoneLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const routeLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const lastFittedSignatureRef = useRef<string | null>(null);
  const lastFittedRouteSignatureRef = useRef<string | null>(null);
  const lastFocusTokenRef = useRef<number | null>(null);
  const onPinChangeRef = useRef(onPinChange);
  onPinChangeRef.current = onPinChange;

  const zonesSignature = computeActiveZonesSignature(activeZones);
  const routesSignature = computeRoutesSignature(
    routeOverlays,
    extraMarkers,
    pinPosition
  );
  const hasRoutesOrExtraMarkers =
    routeOverlays.some((r) => r.coordinates.length >= 2) ||
    extraMarkers.length > 0;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) {
      return;
    }

    const initialCenter =
      pinPosition ??
      extraMarkers[0]?.position ??
      BRAND_CONFIG.pilotArea.defaultMapViewport.center;

    const map = L.map(containerRef.current, {
      center: initialCenter,
      zoom: BRAND_CONFIG.pilotArea.defaultMapViewport.zoom,
      zoomControl: true,
      scrollWheelZoom: false,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
    }).addTo(map);

    const zoneLayerGroup = L.layerGroup().addTo(map);
    const routeLayerGroup = L.layerGroup().addTo(map);

    mapRef.current = map;
    zoneLayerGroupRef.current = zoneLayerGroup;
    routeLayerGroupRef.current = routeLayerGroup;
    lastFittedSignatureRef.current = null;
    lastFittedRouteSignatureRef.current = null;

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            map.invalidateSize({ animate: false });
          })
        : null;
    resizeObserver?.observe(containerRef.current);

    return () => {
      resizeObserver?.disconnect();
      map.remove();
      mapRef.current = null;
      zoneLayerGroupRef.current = null;
      routeLayerGroupRef.current = null;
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
          fillOpacity: 0.16,
          weight: 2.5,
          opacity: 0.9,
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
          icon: createZoneLabelIcon(zone.name, style.stroke),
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
  }, [activeZones, zonesSignature, fitActiveZones, pinPosition, hasRoutesOrExtraMarkers]);

  // Render road route polylines and secondary markers (pickup / destination / rider dispatch)
  useEffect(() => {
    const map = mapRef.current;
    const routeLayerGroup = routeLayerGroupRef.current;
    if (!map || !routeLayerGroup) return;

    routeLayerGroup.clearLayers();

    const fitPoints: Array<[number, number]> = [];

    for (const overlay of routeOverlays) {
      if (!overlay.coordinates || overlay.coordinates.length < 2) continue;
      // Subtle white casing underneath for legibility on OSM road tiles
      L.polyline(overlay.coordinates, {
        color: '#FFFFFF',
        weight: (overlay.weight ?? 5) + 3,
        opacity: 0.75,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(routeLayerGroup);

      L.polyline(overlay.coordinates, {
        color: overlay.color,
        weight: overlay.weight ?? 5,
        opacity: overlay.opacity ?? 0.92,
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
        zIndexOffset: extra.tone === 'emerald' ? 250 : 150,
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
          padding: [36, 36],
          maxZoom: 16,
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

    const icon = createPinIcon(pinLabel, 'navy', true);

    if (!markerRef.current) {
      const marker = L.marker(pinPosition, {
        draggable: interactivePickup,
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

    // Only pan directly to the single pin when we aren't auto-fitting multi-point routes
    if (!hasRoutesOrExtraMarkers) {
      map.panTo(pinPosition, { animate: true });
    }
  }, [pinPosition, interactivePickup, pinLabel, hasRoutesOrExtraMarkers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusTarget) return;
    if (lastFocusTokenRef.current === focusTarget.token) return;
    lastFocusTokenRef.current = focusTarget.token;
    const targetZoom = Math.max(map.getZoom(), focusTarget.zoom ?? 15);
    map.setView(focusTarget.coords, targetZoom, { animate: true });
  }, [focusTarget]);

  return (
    <div
      ref={containerRef}
      aria-label={`${BRAND_CONFIG.pilotArea.city} service coverage Leaflet map`}
      className={`w-full overflow-hidden rounded-3xl border border-hairline bg-canvas ${heightClass}`}
    />
  );
}
