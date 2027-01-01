import type { OfferStatus, RideRequestStatus } from '@/types/database';
import type { RoadRouteSegment } from '@/lib/marketplace/routing-types';
export type { CustomerActiveServiceZone } from '@/lib/marketplace/customer-coverage';

export type CustomerTab = 'home' | 'rides' | 'help' | 'profile';

export type CustomerDiscoveryStep = 'C01' | 'C02' | 'C03' | 'C04' | 'C05' | 'C06';

export type CustomerActiveStage =
  | 'C06'
  | 'C07'
  | 'C08'
  | 'C09'
  | 'C10'
  | 'C11'
  | 'C12'
  | 'C13'
  | 'C14';

export interface CustomerDestinationOption {
  id: string;
  name: string;
  slug?: string;
  zoneId: string;
  zoneName: string;
  pilotAreaCode?: string;
  landmarkType?: string;
  addressNote: string | null;
  latitude?: number;
  longitude?: number;
  /** Optional GeoJSON Polygon/MultiPolygon for area-based "At [Landmark]" recognition */
  boundaryGeoJson?: Record<string, unknown> | null;
  /** Optional inner radius (meters) used for "At [Landmark]" when no boundary polygon is defined */
  recognitionRadiusMeters?: number | null;
  /** Optional outer radius (meters) used for "Near [Landmark]" contextual recognition */
  nearbyRadiusMeters?: number | null;
  /** Optional lower-is-higher popularity ordering for scalable 20+/zone discovery */
  popularityRank?: number | null;
  /** Optional compact label (<= 24 chars) for map placards */
  placardShortLabel?: string | null;
  /** Optional relative illustration/image path for landmark cards */
  imageUrl?: string | null;
}

export interface CustomerFareGuidanceBand {
  minFareNgn: number;
  recommendedFareNgn: number;
  maxFareNgn: number;
  source: 'route' | 'zone';
  directionLabel: string;
}

export interface CustomerRideDraft {
  pickupCoords: [number, number] | null;
  pickupLandmarkId?: string | null;
  pickupPlaceName?: string;
  /**
   * Optional customer choice among plausible recognized pickup landmarks.
   * `undefined` = automatic primary match, `null` = keep ordinary map location only.
   * Display/context only: never alters `pickupCoords` or fare calculations.
   */
  pickupRecognizedLandmarkId?: string | null;
  pickupNote: string;
  pickupConfirmed: boolean;
  destination: CustomerDestinationOption | null;
  destinationCoords?: [number, number] | null;
  destinationZoneId?: string | null;
  destinationLabel?: string;
  /**
   * Optional customer choice among plausible recognized destination landmarks.
   * `undefined` = automatic primary match, `null` = keep ordinary map location only.
   * Display/context only: never alters `destinationCoords` or fare calculations.
   */
  destinationRecognizedLandmarkId?: string | null;
  destinationNote?: string;
  routePreview?: RoadRouteSegment | null;
  guidance: CustomerFareGuidanceBand | null;
  proposedFareNgn: string;
}

export interface CustomerMatchedRiderSummary {
  firstName: string;
  vehicleType?: 'okada';
  plateNumber: string | null;
  bikeModel: string | null;
  bikeColor: string | null;
  contactPhone?: string | null;
  phone?: string | null;
}

export interface CustomerPendingCounteroffer {
  offerId: string;
  riderFirstName: string;
  bikeSummary?: string | null;
  proposedFareNgn: number;
  note: string | null;
  expiresAt: string;
  createdAt?: string;
}

export interface CustomerActiveRideView {
  id: string;
  status: RideRequestStatus;
  pickupArrived?: boolean;
  pickupLabel?: string;
  pickupAreaLabel?: string;
  pickupZoneName?: string;
  pickupNote?: string | null;
  exactPickupNote?: string | null;
  pickupLatitude?: number | null;
  pickupLongitude?: number | null;
  dropoffLatitude?: number | null;
  dropoffLongitude?: number | null;
  destinationLabel: string;
  destinationZoneName?: string;
  proposedFareNgn?: number;
  customerProposedFareNgn?: number;
  guidanceMinFareNgn?: number | null;
  guidanceRecommendedFareNgn?: number | null;
  guidanceMaxFareNgn?: number | null;
  riderCounterofferFareNgn?: number | null;
  counterofferStatus?: OfferStatus | null;
  pendingCounteroffer?: CustomerPendingCounteroffer | null;
  pendingCounteroffers?: CustomerPendingCounteroffer[];
  agreedFareNgn: number | null;
  searchRadiusMeters?: number;
  matchingStage?: number;
  notifiedRiderCount?: number;
  expiresAt: string;
  createdAt: string;
  riderEnRouteAt?: string | null;
  arrivedAt?: string | null;
  tripStartedAt?: string | null;
  completedAt?: string | null;
  cancelledByRole: 'customer' | 'rider' | 'admin' | null;
  cancellationReason: string | null;
  matchedRider: CustomerMatchedRiderSummary | null;
  feedbackSubmitted?: boolean;
  hasSubmittedFeedback?: boolean;
}

export interface CustomerRideHistoryItem {
  id: string;
  referenceCode?: string;
  pickupLabel: string;
  pickupAreaLabel?: string;
  destinationLabel: string;
  agreedFareNgn: number | null;
  proposedFareNgn: number;
  status: RideRequestStatus;
  createdAt: string;
  completedAt: string | null;
  occurredAt?: string;
  riderFirstName?: string | null;
  cancellationSummary?: string | null;
  hasFeedback: boolean;
}

export interface CustomerHistoryItem {
  id: string;
  referenceCode: string;
  status: 'completed' | 'cancelled' | 'expired';
  pickupAreaLabel: string;
  destinationLabel: string;
  agreedFareNgn: number | null;
  proposedFareNgn: number;
  occurredAt: string;
  riderFirstName: string | null;
  cancellationSummary: string | null;
}

export function formatNaira(amount: number): string {
  return `₦${amount.toLocaleString('en-NG')}`;
}
