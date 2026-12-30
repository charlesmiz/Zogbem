import Link from 'next/link';
import { BRAND_CONFIG } from '@/config/brand';

interface ZogbemLogoMarkProps {
  inverted?: boolean;
  className?: string;
}

export function ZogbemLogoMark({
  inverted = false,
  className = 'h-7 w-7 shrink-0',
}: ZogbemLogoMarkProps) {
  // Ribbon Z mark (picked 2026-12-30). Binary asset: public/images/logo.png
  // (inverted surfaces use the cream variant). See PORT-NOTES.md.
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={inverted ? '/images/logo-cream.png' : '/images/logo.png'}
      alt=""
      aria-hidden="true"
      className={`rounded-[22%] object-cover ${className}`}
    />
  );
}

interface BrandWordmarkProps {
  href?: string;
  inverted?: boolean;
}

export function BrandWordmark({ href = '/', inverted = false }: BrandWordmarkProps) {
  return (
    <Link
      href={href}
      className={`inline-flex items-center gap-2.5 font-display text-lg font-black tracking-wide whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber ${
        inverted ? 'text-white' : 'text-brand-navy'
      }`}
    >
      <ZogbemLogoMark inverted={inverted} className="h-9 w-9 shrink-0" />
      <span>{BRAND_CONFIG.name}</span>
    </Link>
  );
}
