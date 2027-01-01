'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { Compass, Crosshair, Minus, Moon, Plus, Sun } from 'lucide-react';
import type {
  MapControlCommand,
  MapVisualTheme,
  PilotMapCanvasProps,
} from '@/components/map/PilotMapCanvas';

const PilotMapCanvas = dynamic(
  () => import('@/components/map/PilotMapCanvas').then((mod) => mod.PilotMapCanvas),
  { ssr: false }
);

interface PilotMapShellProps extends PilotMapCanvasProps {
  caption?: string;
  showLocateControl?: boolean;
  onLocateError?: (message: string) => void;
  /** Optional callback receiving the raw GPS coordinate separately from pin placement */
  onUserLocationDetected?: (coords: [number, number]) => void;
  /** Enables Kimi-inspired floating Daylight/Ink theme switch, custom +/- zoom stack, and fit-zones button */
  enableEnhancedControls?: boolean;
  /** Optional subtle floating contextual hint placed cleanly at bottom-left of map (never blocking top search) */
  pinModeHint?: string;
  /** Default initial theme when uncontrolled */
  defaultMapTheme?: MapVisualTheme;
  /** Controlled theme callback so theme stays identical across Home, Pickup, Destination, and Summary */
  onMapThemeChange?: (nextTheme: MapVisualTheme) => void;
  /** Fill parent flex/grid container height cleanly (used in persistent split-screen workspace) */
  fillContainer?: boolean;
}

export function PilotMapShell({
  heightClass = 'h-72 sm:h-80',
  caption,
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
  landmarks = [],
  recognizedLandmarkIds = [],
  selectedLandmarkIds = [],
  onLandmarkSelect,
  userLocation = null,
  showLocateControl = false,
  onLocateError,
  onUserLocationDetected,
  enableEnhancedControls = false,
  pinModeHint,
  mapTheme,
  defaultMapTheme,
  onMapThemeChange,
  fillContainer = false,
}: PilotMapShellProps) {
  const [mounted, setMounted] = useState(false);
  const [locating, setLocating] = useState(false);
  const [internalUserLocation, setInternalUserLocation] = useState<[number, number] | null>(
    null
  );
  const [internalTheme, setInternalTheme] = useState<MapVisualTheme>(
    defaultMapTheme ?? (enableEnhancedControls ? 'daylight' : 'ink')
  );
  const [mapCommand, setMapCommand] = useState<MapControlCommand | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const theme = mapTheme ?? internalTheme;
  const effectiveUserLocation = userLocation ?? internalUserLocation;

  function handleToggleTheme() {
    const next: MapVisualTheme = theme === 'daylight' ? 'ink' : 'daylight';
    if (onMapThemeChange) {
      onMapThemeChange(next);
    } else {
      setInternalTheme(next);
    }
  }

  function handleLocateMe() {
    if (typeof window === 'undefined' || !('geolocation' in navigator)) {
      onLocateError?.(
        'Browser GPS is unavailable on this device. Drag the pin or enter a manual pickup note.'
      );
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocating(false);
        const coords: [number, number] = [
          Number(position.coords.latitude.toFixed(5)),
          Number(position.coords.longitude.toFixed(5)),
        ];
        setInternalUserLocation(coords);
        onUserLocationDetected?.(coords);
        onPinChange?.(coords);
      },
      () => {
        setLocating(false);
        onLocateError?.(
          'Location permission was not granted. Tap the map to place a pickup pin or enter a pickup description.'
        );
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  return (
    <div className={fillContainer ? 'flex h-full w-full flex-col' : 'space-y-2'}>
      {/* `isolate` traps Leaflet's internal z-index:400 panes inside this container so search dropdowns above the map are never blocked */}
      <div className={`relative isolate ${fillContainer ? 'min-h-0 flex-1' : ''}`}>
        {mounted ? (
          <PilotMapCanvas
            heightClass={fillContainer ? 'h-full rounded-none border-0' : heightClass}
            interactivePickup={interactivePickup}
            pinPosition={pinPosition}
            onPinChange={onPinChange}
            pinLabel={pinLabel}
            pinDisplayLabel={pinDisplayLabel}
            pinTone={pinTone}
            activeZones={activeZones}
            fitActiveZones={fitActiveZones}
            routeOverlays={routeOverlays}
            extraMarkers={extraMarkers}
            fitRoutes={fitRoutes}
            focusTarget={focusTarget}
            mapTheme={theme}
            landmarks={landmarks}
            recognizedLandmarkIds={recognizedLandmarkIds}
            selectedLandmarkIds={selectedLandmarkIds}
            onLandmarkSelect={onLandmarkSelect}
            userLocation={effectiveUserLocation}
            hideDefaultZoomControl={enableEnhancedControls}
            mapCommand={mapCommand}
          />
        ) : (
          <div
            className={`flex w-full items-center justify-center bg-canvas text-sm text-ink-muted ${
              fillContainer
                ? 'h-full'
                : `rounded-3xl border border-hairline ${heightClass}`
            }`}
          >
            Loading Ilorin map viewport...
          </div>
        )}

        {mounted && pinModeHint && (
          <div className="pointer-events-none absolute bottom-3 left-3 z-[400] max-w-[calc(100%-8.5rem)]">
            <div className="inline-flex items-center gap-2 rounded-2xl border border-brand-navy/15 bg-brand-cream/95 px-3 py-1.5 text-[11px] font-semibold text-brand-navy shadow-md backdrop-blur-sm">
              <span
                aria-hidden="true"
                className={`h-2 w-2 shrink-0 rounded-full ${
                  pinTone === 'amber' ? 'bg-brand-orange' : 'bg-brand-teal'
                }`}
              />
              <span className="truncate">{pinModeHint}</span>
            </div>
          </div>
        )}

        {mounted && enableEnhancedControls && (
          <div className="absolute top-3 right-3 z-[400] flex flex-col items-end gap-2">
            <button
              type="button"
              onClick={handleToggleTheme}
              aria-label={
                theme === 'daylight'
                  ? 'Switch map to dark ink mode'
                  : 'Switch map to crisp daylight mode'
              }
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-2xl border border-hairline bg-surface/95 px-3 text-xs font-semibold text-brand-navy shadow-md backdrop-blur-sm transition-colors hover:bg-brand-cream focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
            >
              {theme === 'daylight' ? (
                <>
                  <Moon className="h-3.5 w-3.5 text-brand-teal-deep" aria-hidden="true" />
                  <span className="hidden sm:inline">Ink</span>
                </>
              ) : (
                <>
                  <Sun className="h-3.5 w-3.5 text-brand-amber" aria-hidden="true" />
                  <span className="hidden sm:inline">Daylight</span>
                </>
              )}
            </button>

            <div className="flex flex-col overflow-hidden rounded-2xl border border-hairline bg-surface/95 shadow-md backdrop-blur-sm">
              <button
                type="button"
                onClick={() =>
                  setMapCommand({ type: 'zoomIn', token: Date.now() })
                }
                aria-label="Zoom in map"
                className="inline-flex h-10 w-10 items-center justify-center border-b border-hairline text-brand-navy transition-colors hover:bg-brand-cream focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-amber"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() =>
                  setMapCommand({ type: 'zoomOut', token: Date.now() })
                }
                aria-label="Zoom out map"
                className="inline-flex h-10 w-10 items-center justify-center border-b border-hairline text-brand-navy transition-colors hover:bg-brand-cream focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-amber"
              >
                <Minus className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() =>
                  setMapCommand({ type: 'fitZones', token: Date.now() })
                }
                aria-label="Fit active service zones in view"
                className="inline-flex h-10 w-10 items-center justify-center text-brand-teal-deep transition-colors hover:bg-brand-cream focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-amber"
              >
                <Compass className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {mounted && showLocateControl && interactivePickup && (
          <button
            type="button"
            onClick={handleLocateMe}
            disabled={locating}
            aria-label="Use current GPS location"
            className="absolute right-3 bottom-3 z-[400] inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-hairline bg-surface/95 px-3.5 text-xs font-semibold text-brand-navy shadow-md backdrop-blur-sm transition-colors hover:bg-canvas focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber disabled:opacity-60"
          >
            <Crosshair
              className={`h-4 w-4 text-brand-amber ${locating ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{locating ? 'Locating...' : 'Use GPS'}</span>
          </button>
        )}
      </div>

      {caption && <p className="px-1 text-xs leading-relaxed opacity-80">{caption}</p>}
    </div>
  );
}
