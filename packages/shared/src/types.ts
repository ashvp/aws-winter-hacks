export type UserRole = 'VOLUNTEER' | 'HUB' | 'SHELTER' | 'COORDINATOR';

export type Urgency = 'CRITICAL' | 'HIGH' | 'NORMAL';

export type BundleStatus = 'AVAILABLE' | 'RESERVED' | 'IN_TRANSIT' | 'DELIVERED';

export type ClaimStatus =
  | 'RESERVED'
  | 'IN_TRANSIT'
  | 'REROUTE_NEEDED'
  | 'DELIVERED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'RETURNED';

export type RequestStatus = 'OPEN' | 'PARTIAL' | 'FULFILLED' | 'CANCELLED';

export type CustodyEventType =
  | 'PACKED'
  | 'RECOUNTED'
  | 'CLAIMED'
  | 'CLAIM_CONFLICT'
  | 'LEASE_EXPIRED'
  | 'PICKUP_SCANNED'
  | 'VARIANCE_REPORTED'
  | 'SHELTER_NEED_CHANGED'
  | 'REROUTE_FLAGGED'
  | 'REROUTED'
  | 'SPLIT_DELIVERED'
  | 'DELIVERY_SCANNED'
  | 'OVERDUE_REPORTED'
  | 'CANCELLED'
  | 'RETURNED';

export interface ItemCounts {
  blankets: number;
  adultJackets: number;
  kidsJackets: number;
}

export interface UserProfile {
  id: string;
  name: string;
  username?: string;
  role: UserRole;
  phone: string;
  zone: string;
  collectionPointId?: string | null;
  shelterId?: string | null;
  totpEnabled?: boolean;
}

export interface AuthSession {
  token: string;
  user: UserProfile;
  mfaVerified: boolean;
  expiresAt: string;
}

export interface TotpSetupPayload {
  secret: string;
  otpAuthUri: string;
  username: string;
}

export interface ProofUploadResponse {
  uploadUrl: string | null;
  storageKey: string;
  mode: 's3' | 'local-inline';
}

export interface DispatchRecommendation {
  bundleId: string;
  bundleShortCode: string;
  collectionPointName: string;
  requestId: string;
  shelterId: string;
  shelterName: string;
  urgency: Urgency;
  distanceKm: number;
  etaMinutes: number;
  matchedItems: ItemCounts;
  fairSharePct: number;
  coldBoost: boolean;
  priorityScore: number;
  reason: string;
}

export interface DispatchPlanResponse {
  algorithm: 'FAIRSHARE_FLOYD_WARSHALL';
  generatedAt: string;
  recommendations: DispatchRecommendation[];
}

export interface CollectionPointSummary {
  availableBundles: number;
  reservedBundles: number;
  inTransitBundles: number;
  availableItems: ItemCounts;
}

export interface CollectionPoint {
  id: string;
  name: string;
  address: string;
  zone: string;
  lat: number;
  lng: number;
  contactName: string;
  contactPhone: string;
  hours: string;
  summary?: CollectionPointSummary;
}

export interface Shelter {
  id: string;
  name: string;
  address: string;
  zone: string;
  lat: number;
  lng: number;
  doorQrCode: string;
  contactName: string;
  contactPhone: string;
  capacity: number;
}

export interface ShelterRequest {
  id: string;
  shelterId: string;
  shelterName?: string;
  shelterZone?: string;
  shelterDoorQrCode?: string;
  shelterLat?: number;
  shelterLng?: number;
  urgency: Urgency;
  status: RequestStatus;
  needed: ItemCounts;
  delivered: ItemCounts;
  reserved: ItemCounts;
  inTransit: ItemCounts;
  remaining: ItemCounts;
  note: string;
  version: number;
  updatedAt: string;
  createdAt: string;
}

export interface WeatherAlert {
  overnightLowC: number | null;
  isColdWave: boolean;
  coldBoost: boolean;
  summary: string | null;
}

export interface ImpactStats {
  blanketsDelivered: number;
  jacketsDelivered: number;
  totalDelivered: number;
  itemsInTransit: number;
  itemsAvailable: number;
  completedDeliveries: number;
  activeRuns: number;
  reroutesCompleted: number;
  conflictsPrevented: number;
  leasesAutoReleased: number;
  integrityOk: boolean;
  checkedAt: string;
}

export interface IntegrityReport {
  ok: boolean;
  checkedAt: string;
  checks: Array<{
    name: string;
    ok: boolean;
    detail: string;
  }>;
}

export interface ShelterWithRequests extends Shelter {
  requests: ShelterRequest[];
  weather?: WeatherAlert;
}

export interface Bundle {
  id: string;
  qrCode: string;
  shortCode: string;
  collectionPointId: string;
  collectionPointName?: string;
  collectionPointZone?: string;
  collectionPointLat?: number;
  collectionPointLng?: number;
  items: ItemCounts;
  status: BundleStatus;
  conditionNote: string;
  version: number;
  packedBy: string;
  packedAt: string;
  updatedAt: string;
  activeClaimId?: string | null;
}

export interface Claim {
  id: string;
  bundleId: string;
  bundleQrCode?: string;
  bundleShortCode?: string;
  collectionPointId?: string;
  collectionPointName?: string;
  collectionPointLat?: number;
  collectionPointLng?: number;
  volunteerId: string;
  volunteerName?: string;
  targetRequestId: string;
  targetShelterId?: string;
  targetShelterName?: string;
  targetShelterDoorQrCode?: string;
  targetShelterLat?: number;
  targetShelterLng?: number;
  targetUrgency?: Urgency;
  status: ClaimStatus;
  carry: ItemCounts;
  leaseExpiresAt: string | null;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  rerouteReason: string | null;
  lastLat: number | null;
  lastLng: number | null;
  pickupPin?: string | null;
  deliveryPin?: string | null;
  pinAttempts?: number;
  proofUrl?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CustodyEvent {
  id: string;
  bundleId: string | null;
  bundleShortCode?: string | null;
  claimId: string | null;
  requestId: string | null;
  eventType: CustodyEventType;
  actorId: string | null;
  actorName?: string | null;
  message: string;
  lat: number | null;
  lng: number | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface GpsPing {
  claimId: string;
  volunteerId: string;
  lat: number;
  lng: number;
  accuracyM?: number;
  speedKmh?: number;
  source: 'PHONE_GPS' | 'DEMO_SIM';
  timestamp: string;
}

export interface RerouteOption {
  requestId: string;
  shelterId: string;
  shelterName: string;
  shelterZone: string;
  doorQrCode: string;
  urgency: Urgency;
  remaining: ItemCounts;
  matchScore: number;
  distanceKm: number;
  detourKm: number;
  alreadyOnRoute: boolean;
  corridorHops: string[];
  etaMinutes: number;
  matchedItems: ItemCounts;
  fairShareBoost?: boolean;
  fulfillmentPct?: number;
  lat: number;
  lng: number;
}

export interface RerouteOptionsResponse {
  claim: Claim;
  volunteerLat: number;
  volunteerLng: number;
  gpsSource: 'PHONE_GPS' | 'DEMO_SIM' | 'HUB_FALLBACK' | 'HUB_LOCATION';
  isPrePickup: boolean;
  algorithm: 'FLOYD_WARSHALL';
  canSplitOriginal: boolean;
  originalRemaining: ItemCounts;
  options: RerouteOption[];
}

export interface TripStop {
  stopNumber: number;
  shelterId: string;
  shelterName: string;
  shelterZone: string;
  doorQrCode: string;
  lat: number;
  lng: number;
  legDistanceKm: number;
  legEtaMinutes: number;
  corridorHops: string[];
  pathCoords: [number, number][];
  claims: Claim[];
  totalCarry: ItemCounts;
  hasRerouteAlert: boolean;
}

export interface VolunteerTrip {
  volunteerId: string;
  volunteerName: string;
  currentLat: number;
  currentLng: number;
  gpsSource: 'PHONE_GPS' | 'DEMO_SIM' | 'HUB_LOCATION';
  totalCarry: ItemCounts;
  bundleCount: number;
  totalDistanceKm: number;
  totalEtaMinutes: number;
  routePolyline: [number, number][];
  stops: TripStop[];
  hasRerouteAlert: boolean;
}

export interface BatchClaimItemResult {
  bundleId: string;
  bundleShortCode?: string;
  status: 'CLAIMED' | 'CONFLICT' | 'ERROR';
  statusCode: number;
  claim?: Claim;
  message: string;
  alternatives?: Bundle[];
}

export interface BatchClaimResponse {
  claimedCount: number;
  conflictCount: number;
  results: BatchClaimItemResult[];
}

export interface RoutingGraphInfo {
  algorithm: 'FLOYD_WARSHALL';
  nodeCount: number;
  edgeCount: number;
  computeMs: number;
}

export type NavigationManeuver =
  | 'DEPART'
  | 'TURN_LEFT'
  | 'TURN_RIGHT'
  | 'STRAIGHT'
  | 'ROUNDABOUT'
  | 'ARRIVE';

export type NavigationTravelMode = 'Car' | 'Scooter' | 'Walking';

export interface NavigationStep {
  instruction: string;
  roadName?: string;
  distanceM: number;
  durationSec: number;
  maneuver: NavigationManeuver;
  lat: number;
  lng: number;
}

export interface NavigationLeg {
  stopNumber: number;
  targetId: string;
  targetName: string;
  kind: 'HUB_PICKUP' | 'SHELTER_DROP';
  distanceKm: number;
  durationMinutes: number;
  steps: NavigationStep[];
}

export interface NavigationRoute {
  provider: 'AMAZON_LOCATION_ROUTES' | 'FLOYD_WARSHALL_FALLBACK';
  travelMode: NavigationTravelMode;
  originLat: number;
  originLng: number;
  totalDistanceKm: number;
  totalDurationMinutes: number;
  geometry: [number, number][];
  legs: NavigationLeg[];
  computedAt: string;
}

export interface LocationMapConfig {
  provider: 'AMAZON_LOCATION_MAPS' | 'MAPLIBRE_LOCAL_FALLBACK';
  region: string;
  mapStyle: string;
  styleUrl: string | null;
}

export interface ConflictPayload {
  code: 'CLAIM_CONFLICT';
  message: string;
  currentBundle: Bundle;
  alternatives: Bundle[];
}

export interface SystemInfo {
  dbMode: 'rds-postgres' | 'embedded-pglite';
  gpsStoreMode: 'dynamodb' | 'local-dynamodb-mock';
  locationMode: 'amazon-location' | 'local-fallback';
  authStrict?: boolean;
  proofMode?: 's3' | 'local-inline';
  alertsMode?: 'sns' | 'local-log';
  awsStack: string;
  serverTime: string;
}

export interface DashboardSnapshot {
  users: UserProfile[];
  collectionPoints: CollectionPoint[];
  shelters: ShelterWithRequests[];
  bundles: Bundle[];
  claims: Claim[];
  trips: VolunteerTrip[];
  routingInfo: RoutingGraphInfo;
  locationConfig: LocationMapConfig;
  impact: ImpactStats;
  activeLocations: GpsPing[];
  recentEvents: CustodyEvent[];
  systemInfo: SystemInfo;
}

export interface QrScanResult {
  kind: 'BUNDLE' | 'SHELTER';
  code: string;
  bundle?: Bundle;
  activeClaim?: Claim | null;
  shelter?: ShelterWithRequests;
  matchingClaims?: Claim[];
  events?: CustodyEvent[];
}

export interface RaceSimulationResult {
  bundleId: string;
  bundleShortCode: string;
  targetRequestId: string;
  targetShelterName: string;
  concurrency: number;
  wonCount: number;
  conflictCount: number;
  oversold: boolean;
  attempts: Array<{
    volunteerId: string;
    volunteerName: string;
    outcome: 'WON' | 'CONFLICT';
    statusCode: number;
    message: string;
    claimId?: string;
    alternatives?: Array<{ id: string; shortCode: string; collectionPointName?: string }>;
  }>;
  elapsedMs: number;
}

export interface AutopilotTickResult {
  tick: number;
  actions: string[];
  activeVehicles: number;
  timestamp: string;
}
