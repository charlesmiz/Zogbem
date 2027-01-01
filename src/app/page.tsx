import type { Metadata } from 'next';
import AboutPage, { metadata as aboutMetadata } from '@/app/about/page';

export const metadata: Metadata = aboutMetadata;

export default function HomeLandingPage() {
  return <AboutPage />;
}
