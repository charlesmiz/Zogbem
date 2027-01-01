'use client';

import { ArrowLeft } from 'lucide-react';
import type { CustomerDiscoveryStep } from '@/components/customer/types';

interface BookingStepHeaderProps {
  step: number;
  totalSteps: number;
  title: string;
  currentStep: CustomerDiscoveryStep;
  onBack: () => void;
  onJumpToStep?: (target: CustomerDiscoveryStep) => void;
  backLabel?: string;
  rightSlot?: React.ReactNode;
}

const STEP_ITEMS: ReadonlyArray<{
  id: CustomerDiscoveryStep;
  num: string;
  label: string;
}> = [
  { id: 'C02', num: '01', label: 'Pickup' },
  { id: 'C03', num: '02', label: 'Drop-off' },
  { id: 'C04', num: '03', label: 'Guide' },
  { id: 'C05', num: '04', label: 'Fare' },
  { id: 'C06', num: '05', label: 'Match' },
];

export function BookingStepHeader({
  step,
  totalSteps,
  title,
  currentStep,
  onBack,
  onJumpToStep,
  backLabel = 'Go back',
  rightSlot,
}: BookingStepHeaderProps) {
  const activeIdx = STEP_ITEMS.findIndex((item) => item.id === currentStep);
  const formattedStep = `Step ${String(step).padStart(2, '0')} of ${String(totalSteps).padStart(2, '0')}`;

  return (
    <div className="space-y-3.5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            aria-label={backLabel}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface text-brand-navy shadow-xs transition-colors hover:bg-brand-sand/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </button>

          <div className="min-w-0">
            <p className="text-[10px] font-bold tracking-[0.12em] text-brand-orange-deep uppercase tabular-nums">
              {formattedStep}
            </p>
            <h1 className="truncate font-display text-xl font-extrabold tracking-tight text-brand-navy">
              {title}
            </h1>
          </div>
        </div>

        {rightSlot && <div className="shrink-0">{rightSlot}</div>}
      </div>

      <nav
        aria-label="Booking progress"
        className="rounded-2xl bg-brand-sand/45 p-2"
      >
        <ol className="grid grid-cols-5 gap-1">
          {STEP_ITEMS.map((item, idx) => {
            const isCompleted = activeIdx > idx;
            const isCurrent = activeIdx === idx;
            const canJumpBack = Boolean(onJumpToStep && isCompleted);

            return (
              <li key={item.id}>
                <button
                  type="button"
                  disabled={!canJumpBack}
                  onClick={() => canJumpBack && onJumpToStep?.(item.id)}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`flex w-full flex-col items-center gap-1 rounded-xl px-1 py-1.5 text-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-amber ${
                    canJumpBack
                      ? 'cursor-pointer hover:bg-surface/80'
                      : 'cursor-default'
                  }`}
                >
                  <span
                    className={`flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-extrabold tabular-nums transition-colors ${
                      isCompleted
                        ? 'bg-brand-teal text-white'
                        : isCurrent
                          ? 'bg-brand-navy text-brand-cream shadow-xs'
                          : 'bg-brand-sand text-ink-muted'
                    }`}
                  >
                    {item.num}
                  </span>
                  <span
                    className={`text-[10px] leading-none font-semibold ${
                      isCurrent ? 'text-brand-navy' : 'text-ink-muted'
                    }`}
                  >
                    {item.label}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>
    </div>
  );
}
