'use client';

import { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  Compass,
  MapPin,
  Navigation,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  CustomerActiveServiceZone,
  CustomerDestinationOption,
} from '@/components/customer/types';
import {
  filterAndRankScalableLandmarks,
  type LandmarkCategoryKey,
} from '@/lib/marketplace/landmark-recognition';

interface LandmarkDiscoveryGalleryProps {
  landmarks: CustomerDestinationOption[];
  activeZones?: CustomerActiveServiceZone[];
  referenceCoords?: [number, number] | null;
  selectedLandmarkId?: string | null;
  onSelectLandmark: (landmark: CustomerDestinationOption) => void;
  title?: string;
  subtitle?: string;
  /** Compact variant for C01 home sheet vs richer browsing gallery for C02/C03 */
  variant?: 'compact' | 'full';
  initialVisibleCount?: number;
  searchInputId?: string;
}

type FilterMode = 'popular' | 'nearby' | 'all' | LandmarkCategoryKey;

export function LandmarkDiscoveryGallery({
  landmarks,
  activeZones = [],
  referenceCoords = null,
  selectedLandmarkId = null,
  onSelectLandmark,
  title = 'Explore landmarks',
  subtitle,
  variant = 'full',
  initialVisibleCount = variant === 'compact' ? 4 : 6,
  searchInputId,
}: LandmarkDiscoveryGalleryProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedZoneId, setSelectedZoneId] = useState<string | 'all'>('all');
  const [filterMode, setFilterMode] = useState<FilterMode>(
    referenceCoords ? 'nearby' : 'popular'
  );
  const [visibleLimit, setVisibleLimit] = useState(initialVisibleCount);

  const queryResult = useMemo(
    () =>
      filterAndRankScalableLandmarks(landmarks, {
        referenceCoords,
        zoneId: selectedZoneId,
        filterMode,
        query: searchQuery,
        limit: visibleLimit,
      }),
    [landmarks, referenceCoords, selectedZoneId, filterMode, searchQuery, visibleLimit]
  );

  const zonesWithLandmarks = useMemo(
    () => activeZones.filter((zone) => (queryResult.zoneCounts[zone.id] ?? 0) > 0),
    [activeZones, queryResult.zoneCounts]
  );

  if (landmarks.length === 0) {
    return null;
  }

  const effectiveFilterMode: FilterMode =
    filterMode === 'nearby' && !referenceCoords ? 'popular' : filterMode;

  return (
    <section className="space-y-3" aria-label={title}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-[11px] font-bold tracking-wider text-brand-teal-deep uppercase">
            {title}
          </p>
          {subtitle && (
            <p className="mt-0.5 text-xs text-ink-muted">{subtitle}</p>
          )}
        </div>
        <span className="text-xs font-semibold text-ink-muted tabular-nums">
          {queryResult.totalMatching} {queryResult.totalMatching === 1 ? 'place' : 'places'}
        </span>
      </div>

      {variant === 'full' && (
        <div className="space-y-2.5">
          {/* Instant scalable filter input */}
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-3.5 h-4 w-4 text-ink-muted"
              aria-hidden="true"
            />
            <input
              id={searchInputId}
              type="search"
              value={searchQuery}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                setVisibleLimit(initialVisibleCount);
              }}
              placeholder="Filter landmarks by name, zone, or street..."
              className="min-h-[44px] w-full rounded-2xl border border-hairline bg-surface py-2 pr-10 pl-10 text-sm text-ink placeholder:text-ink-muted/70 transition-colors focus:border-brand-navy focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-amber"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear landmark filter"
                className="absolute right-1.5 inline-flex h-8 w-8 items-center justify-center rounded-xl text-ink-muted hover:bg-canvas hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>

          {/* Zone filter strip when multiple zones have verified landmarks */}
          {zonesWithLandmarks.length > 1 && (
            <div
              className="gb-thin-scroll flex items-center gap-1.5 overflow-x-auto pb-1"
              role="group"
              aria-label="Filter landmarks by service zone"
            >
              <button
                type="button"
                aria-pressed={selectedZoneId === 'all'}
                onClick={() => {
                  setSelectedZoneId('all');
                  setVisibleLimit(initialVisibleCount);
                }}
                className={`min-h-[34px] shrink-0 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                  selectedZoneId === 'all'
                    ? 'border-brand-navy bg-brand-navy text-brand-cream'
                    : 'border-hairline bg-surface text-ink-muted hover:border-brand-navy/30 hover:text-brand-navy'
                }`}
              >
                All zones ({landmarks.length})
              </button>
              {zonesWithLandmarks.map((zone) => {
                const active = selectedZoneId === zone.id;
                const count = queryResult.zoneCounts[zone.id] ?? 0;
                return (
                  <button
                    key={zone.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setSelectedZoneId(zone.id);
                      setVisibleLimit(initialVisibleCount);
                    }}
                    className={`min-h-[34px] shrink-0 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                      active
                        ? 'border-brand-navy bg-brand-navy text-brand-cream'
                        : 'border-hairline bg-surface text-ink-muted hover:border-brand-navy/30 hover:text-brand-navy'
                    }`}
                  >
                    {zone.name} ({count})
                  </button>
                );
              })}
            </div>
          )}

          {/* Discovery tabs: Popular / Nearby / Categories */}
          <div
            className="gb-thin-scroll flex items-center gap-1.5 overflow-x-auto pb-0.5"
            role="group"
            aria-label="Filter landmarks by type"
          >
            <button
              type="button"
              aria-pressed={effectiveFilterMode === 'popular'}
              onClick={() => {
                setFilterMode('popular');
                setVisibleLimit(initialVisibleCount);
              }}
              className={`inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-xl border px-2.5 text-xs font-semibold transition-colors ${
                effectiveFilterMode === 'popular'
                  ? 'border-brand-orange bg-brand-orange/12 text-brand-orange-deep'
                  : 'border-hairline bg-canvas/70 text-ink-muted hover:text-brand-navy'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Popular</span>
            </button>

            {referenceCoords && (
              <button
                type="button"
                aria-pressed={effectiveFilterMode === 'nearby'}
                onClick={() => {
                  setFilterMode('nearby');
                  setVisibleLimit(initialVisibleCount);
                }}
                className={`inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-xl border px-2.5 text-xs font-semibold transition-colors ${
                  effectiveFilterMode === 'nearby'
                    ? 'border-brand-teal bg-status-success-soft text-status-success'
                    : 'border-hairline bg-canvas/70 text-ink-muted hover:text-brand-navy'
                }`}
              >
                <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Nearby</span>
              </button>
            )}

            {queryResult.availableCategories.slice(0, 5).map((cat) => {
              const active = effectiveFilterMode === cat.key;
              return (
                <button
                  key={cat.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setFilterMode(cat.key);
                    setVisibleLimit(initialVisibleCount);
                  }}
                  className={`min-h-[34px] shrink-0 rounded-xl border px-2.5 text-xs font-semibold transition-colors ${
                    active
                      ? 'border-brand-navy bg-brand-navy-soft text-brand-navy'
                      : 'border-hairline bg-canvas/70 text-ink-muted hover:text-brand-navy'
                  }`}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {queryResult.items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-hairline bg-canvas/50 px-4 py-5 text-center">
          <Compass className="mx-auto h-5 w-5 text-ink-muted" aria-hidden="true" />
          <p className="mt-1.5 text-xs font-semibold text-ink">
            No landmarks match that filter
          </p>
          <p className="mt-0.5 text-xs text-ink-muted">
            Clear your filter or tap anywhere on the map to set an exact pin.
          </p>
        </div>
      ) : (
        <div
          className={`grid gap-2.5 ${
            variant === 'compact'
              ? 'grid-cols-2'
              : 'grid-cols-1 sm:grid-cols-2'
          }`}
        >
          {queryResult.items.map(({ landmark, placard, distanceLabel }) => {
            const isSelected = selectedLandmarkId === landmark.id;
            return (
              <button
                key={landmark.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => onSelectLandmark(landmark)}
                className={`group relative flex min-h-[76px] items-stretch gap-3 overflow-hidden rounded-2xl border p-2.5 text-left transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber ${
                  isSelected
                    ? 'border-brand-navy bg-brand-navy text-brand-cream shadow-[0_10px_24px_rgba(0,18,49,0.22)]'
                    : 'border-hairline bg-surface text-ink shadow-[0_4px_14px_rgba(0,18,49,0.05)] hover:-translate-y-0.5 hover:border-brand-navy/35 hover:shadow-[0_10px_22px_rgba(0,18,49,0.10)]'
                }`}
              >
                {/* Architectural placard identity: verified photo or high-contrast monogram stamp */}
                {placard.imageUrl ? (
                  <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-black/10 bg-brand-sand">
                    <img
                      src={placard.imageUrl}
                      alt=""
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                    <span
                      aria-hidden="true"
                      className="absolute right-1 bottom-1 rounded-md px-1 py-0.5 text-[9px] font-extrabold leading-none shadow-sm"
                      style={{
                        backgroundColor: placard.accentBg,
                        color: placard.accentText,
                      }}
                    >
                      {placard.monogram}
                    </span>
                  </div>
                ) : (
                  <div
                    aria-hidden="true"
                    className="flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-xl border shadow-xs"
                    style={{
                      backgroundColor: isSelected ? '#FF6A0D' : placard.accentBg,
                      color: isSelected ? '#FFFFFF' : placard.accentText,
                      borderColor: isSelected ? '#FF6A0D' : placard.accentBorder,
                    }}
                  >
                    <span className="font-display text-sm font-black tracking-tight">
                      {placard.monogram}
                    </span>
                    <span className="mt-0.5 text-[9px] font-semibold tracking-wider uppercase opacity-80">
                      {placard.categoryLabel}
                    </span>
                  </div>
                )}

                <div className="flex min-w-0 flex-1 flex-col justify-between py-0.5">
                  <div className="flex items-start justify-between gap-1.5">
                    <p
                      className={`line-clamp-1 text-sm font-bold leading-snug ${
                        isSelected ? 'text-brand-cream' : 'text-brand-navy'
                      }`}
                    >
                      {landmark.name}
                    </p>
                    {isSelected && (
                      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-orange text-white">
                        <Check className="h-3 w-3" aria-hidden="true" />
                      </span>
                    )}
                  </div>

                  <p
                    className={`line-clamp-1 text-xs ${
                      isSelected ? 'text-brand-cream/80' : 'text-ink-muted'
                    }`}
                  >
                    {landmark.zoneName}
                    {landmark.addressNote && variant === 'full'
                      ? ` · ${landmark.addressNote}`
                      : ''}
                  </p>

                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] font-medium">
                    <span
                      className={`inline-flex items-center gap-1 ${
                        isSelected ? 'text-brand-amber-accent' : 'text-brand-teal-deep'
                      }`}
                    >
                      <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>{placard.categoryLabel}</span>
                    </span>
                    {distanceLabel && (
                      <span
                        className={`tabular-nums ${
                          isSelected ? 'text-brand-cream/85' : 'text-ink-muted'
                        }`}
                      >
                        {distanceLabel}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {queryResult.hasMore && (
        <button
          type="button"
          onClick={() => setVisibleLimit((prev) => prev + 6)}
          className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-2xl border border-hairline bg-surface px-4 text-xs font-bold text-brand-navy transition-colors hover:border-brand-navy/35 hover:bg-brand-cream focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
        >
          <span>
            Show more landmarks ({queryResult.totalMatching - queryResult.items.length} more)
          </span>
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </section>
  );
}
