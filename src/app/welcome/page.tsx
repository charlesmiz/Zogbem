import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Welcome — GBEMIDEBE',
  description: 'Ilorin okada ride requests with mutual fare agreement and offline cash settlement.',
};

/**
 * Static intro/onboarding screen. No auth or logic: it only links into the
 * existing customer flow (/) and rider portal (/rider).
 */
export default function WelcomePage() {
  return (
    <main className="zog-pattern min-h-dvh bg-brand-navy text-white">
      <div className="zog-kente" aria-hidden="true" />
      <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-5 py-8 sm:px-8">
        <header className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-2 sm:gap-2.5">
            <img
              src="/images/logo-cream.png"
              alt=""
              width={44}
              height={44}
              decoding="async"
              className="h-10 w-10 rounded-2xl sm:h-11 sm:w-11"
            />
            <span className="font-display text-base font-black tracking-wide whitespace-nowrap sm:text-lg">
              GBEMIDEBE
            </span>
          </span>
          <span className="zog-glass rounded-full px-3.5 py-1.5 text-xs font-bold text-brand-navy">
            Ilorin · Okada only
          </span>
        </header>

        <section className="grid flex-1 items-center gap-10 py-10 lg:grid-cols-2">
          <div>
            <p className="text-[11px] font-bold tracking-[0.18em] text-brand-amber uppercase">
              Mutual fare agreement
            </p>
            <h1 className="mt-3 text-4xl leading-[1.05] font-black tracking-tight text-balance sm:text-5xl">
              Agree the fare. <span className="zog-ring zog-ring-light">Then ride.</span>
            </h1>
            <p className="mt-4 max-w-md text-base text-white/80">
              Propose your fare, nearby approved riders accept or make one counteroffer, and your
              exact pickup point and phone number stay hidden until you both agree. You pay the
              rider in cash.
            </p>
            <div className="mt-7 flex flex-col gap-3 sm:flex-row">
              <Link
                href="/ride"
                className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-brand-orange px-7 text-base font-bold text-white shadow-[0_16px_36px_rgba(255,106,13,0.40)] transition-colors hover:bg-brand-orange-deep focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
              >
                Request a ride
              </Link>
              <Link
                href="/rider"
                className="inline-flex min-h-[52px] items-center justify-center rounded-full border-2 border-white/35 px-7 text-base font-bold text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
              >
                Ride as a rider
              </Link>
            </div>
            <p className="zog-glass mt-6 inline-block rounded-full px-4 py-2 text-xs font-bold text-brand-navy">
              One counteroffer. Max. · Offline cash settlement
            </p>
          </div>

          <div className="relative mx-auto w-full max-w-md" aria-hidden="true">
            <img
              src="/images/landmarks/okada.webp"
              alt=""
              className="zog-hero-shadow w-4/5 -rotate-3 rounded-[2rem] border-4 border-brand-cream object-cover"
            />
            <img
              src="/images/landmarks/emir-palace.webp"
              alt=""
              className="zog-hero-shadow absolute right-0 -bottom-10 w-3/5 rotate-3 rounded-[2rem] border-4 border-brand-cream object-cover"
            />
          </div>
        </section>

        <footer className="pt-14 pb-2 text-center text-xs text-white/60">
          UNILORIN · Emir&apos;s Palace · Tipper Garage — Ilorin, Kwara State
        </footer>
      </div>
      <div className="zog-kente" aria-hidden="true" />
    </main>
  );
}
