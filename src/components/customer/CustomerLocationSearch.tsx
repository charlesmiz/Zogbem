'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Loader2,
  MapPin,
  Search,
  X,
} from 'lucide-react';
import type { CustomerDestinationOption } from '@/components/customer/types';
import { getLandmarkPlacardMeta } from '@/lib/marketplace/landmark-recognition';
import {
  GEOAPIFY_ATTRIBUTION_URL,
  PLACE_SEARCH_MIN_CHARS,
  searchLocalVerifiedLandmarks,
  shouldQueryExternalPlaces,
  type CustomerPlaceSuggestion,
} from '@/lib/marketplace/place-search';

export interface CustomerLocationSearchProps {
  id: string;
  label: string;
  placeholder: string;
  helperText?: string;
  verifiedDestinations: CustomerDestinationOption[];
  selectedPlaceName?: string;
  onSelectPlace: (place: CustomerPlaceSuggestion) => void;
  onClearSelection?: () => void;
  accentTone?: 'navy' | 'amber';
}

const DEBOUNCE_MS = 300;

export function CustomerLocationSearch({
  id,
  label,
  placeholder,
  helperText,
  verifiedDestinations,
  selectedPlaceName = '',
  onSelectPlace,
  onClearSelection,
  accentTone = 'navy',
}: CustomerLocationSearchProps) {
  const listboxId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const requestSeqRef = useRef(0);

  const [query, setQuery] = useState(selectedPlaceName);
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [externalResults, setExternalResults] = useState<CustomerPlaceSuggestion[]>([]);
  const [externalLoading, setExternalLoading] = useState(false);
  const [externalUnavailable, setExternalUnavailable] = useState(false);
  const [hasSearchedExternal, setHasSearchedExternal] = useState(false);

  // Keep the displayed input aligned with confirmed selection changes
  // (e.g. when a map tap/drag or GPS locate clears a stale place name).
  useEffect(() => {
    setQuery(selectedPlaceName);
  }, [selectedPlaceName]);

  // Close suggestions dropdown on outside pointer down
  useEffect(() => {
    function handleOutsidePointerDown(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
        setActiveIndex(-1);
      }
    }
    document.addEventListener('mousedown', handleOutsidePointerDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsidePointerDown);
    };
  }, []);

  const trimmedQuery = query.trim();

  const localResults = useMemo(
    () => searchLocalVerifiedLandmarks(trimmedQuery, verifiedDestinations),
    [trimmedQuery, verifiedDestinations]
  );

  const needsExternalSearch = useMemo(
    () => isOpen && shouldQueryExternalPlaces(trimmedQuery, localResults),
    [isOpen, trimmedQuery, localResults]
  );

  useEffect(() => {
    if (!needsExternalSearch) {
      requestSeqRef.current += 1;
      setExternalLoading(false);
      if (trimmedQuery.length < PLACE_SEARCH_MIN_CHARS) {
        setExternalResults([]);
        setHasSearchedExternal(false);
        setExternalUnavailable(false);
      }
      return;
    }

    const requestId = ++requestSeqRef.current;
    const controller = new AbortController();
    setExternalLoading(true);
    setExternalUnavailable(false);

    const timerId = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/customer/places/search?q=${encodeURIComponent(trimmedQuery)}`,
          {
            method: 'GET',
            headers: {
              Accept: 'application/json',
            },
            cache: 'no-store',
            signal: controller.signal,
          }
        );

        const data = await res.json().catch(() => null);
        if (requestId !== requestSeqRef.current || controller.signal.aborted) {
          return;
        }

        if (!res.ok || !data || !Array.isArray(data.results)) {
          setExternalResults([]);
          setExternalUnavailable(true);
          setHasSearchedExternal(true);
          return;
        }

        setExternalResults(data.results as CustomerPlaceSuggestion[]);
        setExternalUnavailable(
          data.externalConfigured === false || data.degraded === true
        );
        setHasSearchedExternal(true);
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError') ||
          requestId !== requestSeqRef.current
        ) {
          return;
        }
        setExternalResults([]);
        setExternalUnavailable(true);
        setHasSearchedExternal(true);
      } finally {
        if (requestId === requestSeqRef.current && !controller.signal.aborted) {
          setExternalLoading(false);
        }
      }
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timerId);
      controller.abort();
    };
  }, [needsExternalSearch, trimmedQuery]);

  // Deduplicate external results that already match a local verified landmark
  const dedupedExternalResults = useMemo(() => {
    if (externalResults.length === 0) return [];
    const localNames = new Set(
      localResults.map((item) => item.name.trim().toLowerCase())
    );
    return externalResults.filter(
      (item) => !localNames.has(item.name.trim().toLowerCase())
    );
  }, [externalResults, localResults]);

  const combinedSuggestions = useMemo(
    () => [...localResults, ...dedupedExternalResults],
    [localResults, dedupedExternalResults]
  );

  function handleSelect(place: CustomerPlaceSuggestion) {
    requestSeqRef.current += 1;
    setQuery(place.name);
    setIsOpen(false);
    setActiveIndex(-1);
    setExternalLoading(false);
    onSelectPlace(place);
  }

  function handleClear() {
    requestSeqRef.current += 1;
    setQuery('');
    setExternalResults([]);
    setExternalLoading(false);
    setHasSearchedExternal(false);
    setExternalUnavailable(false);
    setIsOpen(false);
    setActiveIndex(-1);
    onClearSelection?.();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      setIsOpen(false);
      setActiveIndex(-1);
      return;
    }

    if (!isOpen || combinedSuggestions.length === 0) {
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) =>
        prev < combinedSuggestions.length - 1 ? prev + 1 : 0
      );
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) =>
        prev > 0 ? prev - 1 : combinedSuggestions.length - 1
      );
    } else if (event.key === 'Enter' && activeIndex >= 0) {
      event.preventDefault();
      const chosen = combinedSuggestions[activeIndex];
      if (chosen) {
        handleSelect(chosen);
      }
    }
  }

  const showDropdown =
    isOpen &&
    trimmedQuery.length > 0 &&
    (localResults.length > 0 ||
      dedupedExternalResults.length > 0 ||
      externalLoading ||
      trimmedQuery.length >= PLACE_SEARCH_MIN_CHARS);

  const focusBorderClass =
    accentTone === 'amber'
      ? 'focus:border-brand-amber'
      : 'focus:border-brand-navy';

  return (
    <div ref={containerRef} className="relative space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="block text-sm font-medium text-ink">
          {label}
        </label>
        <a
          href={GEOAPIFY_ATTRIBUTION_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[11px] font-medium text-ink-muted underline decoration-hairline underline-offset-2 transition-colors hover:text-brand-navy"
        >
          Powered by Geoapify
        </a>
      </div>

      <div className="relative flex items-center">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-3.5 text-ink-muted"
        >
          {externalLoading ? (
            <Loader2 className="h-4 w-4 animate-spin text-brand-navy" />
          ) : (
            <Search className="h-4 w-4" />
          )}
        </span>

        <input
          id={id}
          type="text"
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={showDropdown}
          aria-controls={listboxId}
          aria-activedescendant={
            activeIndex >= 0 && combinedSuggestions[activeIndex]
              ? `${listboxId}-option-${activeIndex}`
              : undefined
          }
          value={query}
          onFocus={() => {
            if (trimmedQuery.length > 0) {
              setIsOpen(true);
            }
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            setIsOpen(true);
            setActiveIndex(-1);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          maxLength={120}
          className={`min-h-[44px] w-full rounded-3xl border border-hairline bg-surface py-2.5 pl-10 pr-11 text-sm text-ink shadow-[0_10px_28px_rgba(0,18,49,0.07)] placeholder:text-ink-subtle transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-amber ${focusBorderClass}`}
        />

        {query && (
          <button
            type="button"
            onClick={handleClear}
            aria-label={`Clear ${label.toLowerCase()}`}
            className="absolute right-1.5 inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-2xl text-ink-muted transition-colors hover:bg-canvas hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      {helperText && (
        <p className="text-xs leading-relaxed text-ink-muted">{helperText}</p>
      )}

      {showDropdown && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={`${label} suggestions`}
          className="absolute right-0 left-0 z-50 mt-1 max-h-80 overflow-y-auto rounded-3xl border border-hairline bg-surface p-1.5 shadow-[0_18px_40px_rgba(0,18,49,0.16)]"
        >
          {localResults.length > 0 && (
            <div className="mb-1">
              <p className="px-3 py-1 text-[10px] font-bold tracking-wider text-brand-teal-deep uppercase">
                Verified GBEMIDEBE Landmarks
              </p>
              <div className="space-y-0.5">
                {localResults.map((place, idx) => {
                  const isActive = activeIndex === idx;
                  const matchedLandmark = place.landmarkId
                    ? verifiedDestinations.find((d) => d.id === place.landmarkId)
                    : null;
                  const placard = getLandmarkPlacardMeta({
                    name: place.name,
                    slug: matchedLandmark?.slug,
                    landmarkType: matchedLandmark?.landmarkType,
                    placardShortLabel: matchedLandmark?.placardShortLabel,
                    imageUrl: matchedLandmark?.imageUrl,
                  });
                  return (
                    <button
                      key={place.id}
                      id={`${listboxId}-option-${idx}`}
                      role="option"
                      aria-selected={isActive}
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => handleSelect(place)}
                      className={`flex min-h-[50px] w-full items-center justify-between gap-2.5 rounded-2xl px-3 py-2 text-left transition-colors ${
                        isActive
                          ? 'bg-brand-navy-soft text-brand-navy'
                          : 'hover:bg-canvas/80'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[10px] font-extrabold shadow-xs"
                          style={{
                            backgroundColor: placard.accentBg,
                            color: placard.accentText,
                          }}
                        >
                          {placard.monogram}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-ink">
                            {place.name}
                          </p>
                          <p className="mt-0.5 truncate text-xs text-ink-muted">
                            {place.subtitle}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 text-[10px] font-bold tracking-wide text-status-success uppercase">
                        Verified
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {dedupedExternalResults.length > 0 && (
            <div>
              <p className="px-3 py-1 text-[10px] font-bold tracking-wider text-ink-muted uppercase">
                Map Search Results
              </p>
              <div className="space-y-0.5">
                {dedupedExternalResults.map((place, extIdx) => {
                  const optionIndex = localResults.length + extIdx;
                  const isActive = activeIndex === optionIndex;
                  return (
                    <button
                      key={place.id}
                      id={`${listboxId}-option-${optionIndex}`}
                      role="option"
                      aria-selected={isActive}
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => handleSelect(place)}
                      className={`flex min-h-[48px] w-full items-start justify-between gap-2.5 rounded-2xl px-3 py-2 text-left transition-colors ${
                        isActive
                          ? 'bg-brand-navy-soft text-brand-navy'
                          : 'hover:bg-canvas/80'
                      }`}
                    >
                      <div className="flex min-w-0 items-start gap-2.5">
                        <MapPin
                          className="mt-0.5 h-4 w-4 shrink-0 text-brand-amber"
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-ink">
                            {place.name}
                          </p>
                          <p className="mt-0.5 truncate text-xs text-ink-muted">
                            {place.subtitle}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 rounded-full border border-hairline bg-canvas px-2 py-0.5 text-[10px] font-semibold text-ink-muted">
                        Map search
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {externalLoading && (
            <div className="flex items-center gap-2 px-3 py-2.5 text-xs text-ink-muted">
              <Loader2
                className="h-3.5 w-3.5 animate-spin text-brand-navy"
                aria-hidden="true"
              />
              <span>Searching Ilorin addresses and places...</span>
            </div>
          )}

          {!externalLoading &&
            localResults.length === 0 &&
            dedupedExternalResults.length === 0 &&
            trimmedQuery.length < PLACE_SEARCH_MIN_CHARS && (
              <p className="px-3 py-2.5 text-xs text-ink-muted">
                Type at least {PLACE_SEARCH_MIN_CHARS} characters to search Ilorin places, or tap anywhere on the map.
              </p>
            )}

          {!externalLoading &&
            localResults.length === 0 &&
            dedupedExternalResults.length === 0 &&
            trimmedQuery.length >= PLACE_SEARCH_MIN_CHARS &&
            hasSearchedExternal && (
              <p className="px-3 py-2.5 text-xs text-ink-muted">
                {externalUnavailable
                  ? 'Address search is currently unavailable. Select a verified landmark or tap anywhere on the map.'
                  : 'No matching places found. Try a street or area name, or tap anywhere on the map.'}
              </p>
            )}

          <div className="mt-1 flex items-center justify-between border-t border-hairline px-3 pt-1.5 pb-1 text-[10px] text-ink-subtle">
            <span>Select a suggestion or tap the map</span>
            <a
              href={GEOAPIFY_ATTRIBUTION_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-ink-muted hover:text-brand-navy hover:underline"
            >
              Powered by Geoapify
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
