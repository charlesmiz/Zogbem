import type { ReactNode } from 'react';

interface KpiMetricCardProps {
  label: string;
  value: string | number;
  detail?: string;
  icon?: ReactNode;
  tone?: 'navy' | 'success' | 'warning' | 'danger';
  className?: string;
}

const VALUE_TONE_CLASS = {
  navy: 'text-white',
  success: 'text-white',
  warning: 'text-white',
  danger: 'text-white',
};

// Colour-blocked KPI cards (orange / teal / ink / tan rotation by tone).
const CARD_TONE_CLASS = {
  navy: 'bg-brand-orange text-white',
  success: 'bg-brand-teal text-white',
  warning: 'bg-brand-tan text-white',
  danger: 'bg-brand-navy text-white',
};

export function KpiMetricCard({
  label,
  value,
  detail,
  icon,
  tone = 'navy',
  className = '',
}: KpiMetricCardProps) {
  return (
    <div
      className={`zog-pattern rounded-3xl p-4 shadow-[0_14px_30px_rgba(0,18,49,0.14)] sm:p-5 ${CARD_TONE_CLASS[tone]} ${className}`}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] font-extrabold tracking-wider text-white/85 uppercase">{label}</p>
        {icon && <div className="shrink-0 text-white/85">{icon}</div>}
      </div>
      <p
        className={`font-display mt-2 text-3xl font-black tracking-tight tabular-nums sm:text-4xl ${VALUE_TONE_CLASS[tone]}`}
      >
        {value}
      </p>
      {detail && (
        <p className="mt-1 text-xs leading-snug font-semibold text-white/85">{detail}</p>
      )}
    </div>
  );
}
