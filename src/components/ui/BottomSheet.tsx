import type { ReactNode } from 'react';

interface BottomSheetProps {
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}

/**
 * Mobile-first bottom sheet surface (rounded-t-3xl with grab handle on 390px)
 * that adapts cleanly into a structured rounded-2xl panel on tablet/desktop.
 */
export function BottomSheet({ children, footer, className = '' }: BottomSheetProps) {
  return (
    <div
      className={`flex flex-col rounded-t-[2rem] border border-hairline bg-surface shadow-[0_-18px_44px_rgba(0,18,49,0.22)] md:rounded-3xl md:shadow-[0_18px_40px_rgba(0,18,49,0.12)] ${className}`}
    >
      <div className="zog-kente rounded-t-[2rem] md:rounded-t-3xl" aria-hidden="true" />
      <div className="flex justify-center pt-3 pb-1 md:hidden" aria-hidden="true">
        <span className="h-1.5 w-12 rounded-full bg-brand-sand" />
      </div>
      <div className="flex-1 p-4 sm:p-5">{children}</div>
      {footer && (
        <div className="border-t border-hairline bg-surface/95 p-4 sm:p-5 md:rounded-b-2xl">
          {footer}
        </div>
      )}
    </div>
  );
}
