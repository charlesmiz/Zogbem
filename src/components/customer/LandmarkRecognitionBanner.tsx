'use client';

import { Check, MapPin, Navigation, Sparkles } from 'lucide-react';
import type {
  LandmarkRecognitionMatch,
  LandmarkRecognitionResult,
} from '@/lib/marketplace/landmark-recognition';

interface LandmarkRecognitionBannerProps {
  role: 'pickup' | 'destination';
  recognition: LandmarkRecognitionResult;
  activeMatch: LandmarkRecognitionMatch | null;
  dismissedByCustomer: boolean;
  onSelectCandidate: (landmarkId: string) => void;
  onKeepOrdinaryLocation: () => void;
  onRestoreRecognition: () => void;
}

export function LandmarkRecognitionBanner({
  role,
  recognition,
  activeMatch,
  dismissedByCustomer,
  onSelectCandidate,
  onKeepOrdinaryLocation,
  onRestoreRecognition,
}: LandmarkRecognitionBannerProps) {
  if (recognition.status === 'none' || recognition.candidates.length === 0) {
    return null;
  }

  if (dismissedByCustomer || !activeMatch) {
    const primary = recognition.primary;
    if (!primary) return null;
    return (
      <div className="gb-fade-in flex items-center justify-between gap-3 rounded-2xl border border-hairline bg-canvas/60 px-3.5 py-2.5 text-xs">
        <span className="truncate text-ink-muted">
          Using ordinary map pin · Nearby context: <strong className="font-semibold text-ink">{primary.displayLabel}</strong>
        </span>
        <button
          type="button"
          onClick={onRestoreRecognition}
          className="min-h-[34px] shrink-0 rounded-xl px-2.5 font-semibold text-brand-teal-deep transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
        >
          Show
        </button>
      </div>
    );
  }

  const isAt = activeMatch.matchKind === 'at';
  const roleIcon =
    role === 'pickup' ? (
      <Navigation className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    ) : (
      <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    );

  return (
    <div
      role="status"
      aria-live="polite"
      className={`gb-fade-in rounded-2xl border p-3.5 transition-colors ${
        isAt
          ? 'border-status-success-border bg-status-success-soft/75'
          : 'border-brand-navy-border bg-brand-cream'
      }`}
    >
      <div className="flex items-start gap-3">
        <div
          aria-hidden="true"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-xs font-extrabold tracking-wide shadow-sm"
          style={{
            backgroundColor: activeMatch.placard.accentBg,
            color: activeMatch.placard.accentText,
          }}
        >
          {activeMatch.placard.monogram}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-bold tracking-wider uppercase ${
                isAt ? 'text-status-success' : 'text-brand-teal-deep'
              }`}
            >
              {roleIcon}
              <span>
                {isAt
                  ? activeMatch.matchedBy === 'boundary'
                    ? 'Inside landmark area'
                    : 'Recognised area'
                  : 'Nearby landmark'}
              </span>
            </span>
            <span className="text-[11px] font-medium text-ink-muted tabular-nums">
              · {activeMatch.distanceLabel}
            </span>
          </div>

          <p className="mt-0.5 text-sm font-bold text-brand-navy">
            {activeMatch.displayLabel}
          </p>

          <p className="mt-0.5 text-xs text-ink-muted">
            {activeMatch.landmark.zoneName}
            {activeMatch.landmark.addressNote
              ? ` · ${activeMatch.landmark.addressNote}`
              : ''}
          </p>
        </div>

        <button
          type="button"
          onClick={onKeepOrdinaryLocation}
          className="min-h-[34px] shrink-0 rounded-xl border border-hairline bg-surface/90 px-2.5 text-[11px] font-semibold text-ink-muted transition-colors hover:border-brand-navy/30 hover:text-brand-navy focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
        >
          Pin only
        </button>
      </div>

      {recognition.candidates.length > 1 && (
        <div className="mt-3 border-t border-brand-navy/10 pt-2.5">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-muted">
            <Sparkles className="h-3 w-3 text-brand-amber" aria-hidden="true" />
            <span>Multiple landmarks nearby — choose the best reference:</span>
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {recognition.candidates.map((candidate) => {
              const isChosen = candidate.landmark.id === activeMatch.landmark.id;
              return (
                <button
                  key={candidate.landmark.id}
                  type="button"
                  aria-pressed={isChosen}
                  onClick={() => onSelectCandidate(candidate.landmark.id)}
                  className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber ${
                    isChosen
                      ? 'border-brand-navy bg-brand-navy text-brand-cream shadow-sm'
                      : 'border-hairline bg-surface text-ink hover:border-brand-navy/35 hover:bg-brand-cream'
                  }`}
                >
                  {isChosen && <Check className="h-3 w-3 shrink-0 text-brand-amber" aria-hidden="true" />}
                  <span className="truncate max-w-[180px]">{candidate.displayLabel}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <p className="mt-2 text-[11px] leading-relaxed text-ink-muted">
        Your exact map pin coordinates stay unchanged. Landmark recognition helps riders orient pickup and dropoff and does not alter fare calculations.
      </p>
    </div>
  );
}
