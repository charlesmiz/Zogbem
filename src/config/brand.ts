export const BRAND_CONFIG = {
  name: 'GBEMIDEBE',
  shortTagline: 'Ilorin Okada Marketplace',
  description:
    'Ilorin hyperlocal okada ride-request marketplace with verified landmarks and mutual fare agreement.',
  pilotArea: {
    code: process.env.NEXT_PUBLIC_PILOT_AREA_CODE || 'ilorin-pilot-1',
    city: 'Ilorin',
    state: 'Kwara State',
    serviceMode: 'Okada only',
    currency: 'NGN',
    currencySymbol: '₦',
    // General city-level map viewport center for Ilorin (not a verified landmark coordinate)
    defaultMapViewport: {
      center: [8.4966, 4.5421] as [number, number],
      zoom: 13,
    },
  },
  tokens: {
    primaryNavy: '#001231',
    accentAmber: '#FF6A0D',
    success: '#08847B',
    warning: '#9A5B00',
    danger: '#C93C3C',
    background: '#FFF6E9',
    surface: '#FFFFFF',
    text: '#001231',
    // Redesign palette (illustration-sampled)
    orange: '#FF6A0D',
    orangeDeep: '#E2540A',
    teal: '#08847B',
    tealBright: '#24A997',
    tealDeep: '#084D50',
    ink: '#001231',
    cream: '#FFF6E9',
    sand: '#F3E3C8',
    tan: '#B28A4A',
  },
} as const;
