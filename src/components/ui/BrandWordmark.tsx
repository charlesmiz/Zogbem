import Link from 'next/link';
import { BRAND_CONFIG } from '@/config/brand';

interface GbemidebeLogoMarkProps {
  inverted?: boolean;
  className?: string;
}

export function GbemidebeLogoMark({
  inverted = false,
  className = 'h-7 w-7 shrink-0',
}: GbemidebeLogoMarkProps) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={inverted ? '/images/logo-cream.png' : '/images/logo.png'}
      alt=""
      aria-hidden="true"
      width={36}
      height={36}
      decoding="async"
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
      className={`inline-flex items-center gap-2 font-display text-base font-black tracking-wide whitespace-nowrap shrink-0 sm:gap-2.5 sm:text-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber ${
        inverted ? 'text-white' : 'text-brand-navy'
      }`}
    >
      <GbemidebeLogoMark inverted={inverted} className="h-8 w-8 shrink-0 sm:h-9 sm:w-9" />
      <span>{BRAND_CONFIG.name}</span>
    </Link>
  );
}
