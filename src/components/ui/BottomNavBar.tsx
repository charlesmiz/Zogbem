'use client';

import type { ComponentType } from 'react';

export interface BottomNavItem<T extends string> {
  id: T;
  label: string;
  Icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  badge?: string;
}

interface BottomNavBarProps<T extends string> {
  items: BottomNavItem<T>[];
  activeId: T;
  onSelect: (id: T) => void;
  ariaLabel: string;
}

/**
 * Floating pill bottom nav (dark ink pill, orange expanded active item with label; 60px + safe-area).
 * Every item guarantees >= 44x44px touch target and single-line labels.
 */
export function BottomNavBar<T extends string>({
  items,
  activeId,
  onSelect,
  ariaLabel,
}: BottomNavBarProps<T>) {
  const gridColsClass =
    items.length === 3 ? 'grid-cols-3' : items.length === 5 ? 'grid-cols-5' : 'grid-cols-4';

  return (
    <nav
      aria-label={ariaLabel}
      className="fixed right-4 bottom-4 left-4 z-40 rounded-full bg-brand-navy shadow-[0_16px_36px_rgba(0,18,49,0.35)] pb-safe md:hidden"
    >
      <div className={`grid h-[60px] items-center gap-1 p-1.5 ${gridColsClass}`}>
        {items.map(({ id, label, Icon }) => {
          const active = activeId === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              aria-current={active ? 'page' : undefined}
              className={`relative flex min-h-[48px] items-center justify-center gap-1.5 rounded-full px-2 text-[12px] font-bold whitespace-nowrap transition-all focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-amber ${
                active ? 'bg-brand-amber text-white' : 'text-white/60 hover:text-white'
              }`}
            >
              <Icon className="h-5 w-5 shrink-0" aria-hidden={true} />
              {active && <span className="truncate">{label}</span>}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
