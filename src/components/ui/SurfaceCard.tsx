import type { ReactNode } from 'react';

interface SurfaceCardProps {
  kicker?: string;
  title?: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  padded?: boolean;
  id?: string;
}

export function SurfaceCard({
  kicker,
  title,
  description,
  action,
  children,
  className = '',
  padded = true,
  id,
}: SurfaceCardProps) {
  return (
    <section
      id={id}
      className={`rounded-3xl border border-hairline bg-surface shadow-[0_12px_30px_rgba(0,18,49,0.07)] ${
        padded ? 'p-4 sm:p-6' : ''
      } ${className}`}
    >
      {(kicker || title || description || action) && (
        <div
          className={`flex flex-wrap items-start justify-between gap-4 border-b border-hairline ${
            padded ? 'mb-5 pb-4' : 'px-4 py-4 sm:px-6'
          }`}
        >
          <div className="min-w-0">
            {kicker && (
              <p className="mb-1 text-[11px] font-extrabold tracking-wider text-brand-teal uppercase">
                {kicker}
              </p>
            )}
            {title && (
              <h2 className="font-display text-base font-extrabold tracking-tight text-ink sm:text-lg">
                {title}
              </h2>
            )}
            {description && (
              <p className="mt-1 text-sm leading-relaxed text-ink-muted">
                {description}
              </p>
            )}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
