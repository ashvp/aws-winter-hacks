import type {
  AuthSession,
  AutopilotTickResult,
  BatchClaimResponse,
  Bundle,
  Claim,
  ConflictPayload,
  DashboardSnapshot,
  DispatchPlanResponse,
  GpsPing,
  ImpactStats,
  IntegrityReport,
  NavigationRoute,
  NavigationTravelMode,
  ProofUploadResponse,
  QrScanResult,
  RaceSimulationResult,
  RequestStatus,
  RerouteOption,
  RerouteOptionsResponse,
  ShelterRequest,
  TotpSetupPayload,
  Urgency,
  UserProfile,
  UserRole,
} from '@blanket-run/shared';

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') || '';
const TOKEN_KEY = 'br_auth_token';

export function getStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Ignore storage errors
  }
}

export class ApiError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public payload?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export class ConflictApiError extends ApiError {
  constructor(public conflict: ConflictPayload) {
    super(409, conflict.message, conflict as unknown as Record<string, unknown>);
    this.name = 'ConflictApiError';
  }
}

async function request<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    userId?: string;
    idempotencyKey?: string;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const token = getStoredToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  } else if (options.userId && import.meta.env.DEV) {
    headers['x-user-id'] = options.userId;
  }
  if (options.idempotencyKey) headers['x-idempotency-key'] = options.idempotencyKey;

  const res = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    if (res.status === 409 && data.code === 'CLAIM_CONFLICT') {
      throw new ConflictApiError(data as unknown as ConflictPayload);
    }
    throw new ApiError(res.status, String(data.error || `Request failed (${res.status})`), data);
  }
  return data as T;
}

export const api = {
  // Auth & RFC 6238 TOTP MFA
  login: (username: string, password: string, totpCode?: string) =>
    request<AuthSession>('/api/auth/login', {
      method: 'POST',
      body: { username, password, totpCode },
    }),

  register: (payload: {
    name: string;
    username: string;
    password: string;
    role: Exclude<UserRole, 'COORDINATOR'>;
    phone?: string;
    zone?: string;
  }) =>
    request<{ session: AuthSession; totp: TotpSetupPayload }>('/api/auth/register', {
      method: 'POST',
      body: payload,
    }),

  me: () => request<{ user: UserProfile }>('/api/auth/me'),

  getTotpSetup: () => request<TotpSetupPayload>('/api/auth/totp/setup'),

  verifyTotpEnrollment: (code: string) =>
    request<AuthSession>('/api/auth/totp/verify', { method: 'POST', body: { code } }),

  replayQueuedAction: (path: string, method: 'POST' | 'PATCH', body: unknown, idempotencyKey: string) =>
    request<unknown>(path, { method, body, idempotencyKey }),

  bootstrap: (userId?: string) => request<DashboardSnapshot>('/api/bootstrap', { userId }),

  getDispatchPlan: () => request<DispatchPlanResponse>('/api/dispatch/plan'),

  getProofUploadUrl: (claimId: string, kind: 'PICKUP' | 'DELIVERY', contentType = 'image/jpeg') =>
    request<ProofUploadResponse>('/api/proof/upload-url', {
      method: 'POST',
      body: { claimId, kind, contentType },
    }),

  recordClaimProof: (claimId: string, kind: 'PICKUP' | 'DELIVERY', storageKey: string, contentType = 'image/jpeg') =>
    request<{ id: string; claimId: string; storageKey: string; proofUrl: string }>(
      `/api/claims/${claimId}/proof`,
      { method: 'POST', body: { kind, storageKey, contentType } }
    ),

  createBundle: (
    userId: string,
    payload: {
      collectionPointId: string;
      blankets: number;
      adultJackets: number;
      kidsJackets: number;
      conditionNote?: string;
    }
  ) =>
    request<Bundle>('/api/bundles', {
      method: 'POST',
      userId,
      idempotencyKey: crypto.randomUUID(),
      body: payload,
    }),

  recountBundle: (
    userId: string,
    bundleId: string,
    payload: {
      blankets: number;
      adultJackets: number;
      kidsJackets: number;
      conditionNote?: string;
    }
  ) =>
    request<Bundle>(`/api/bundles/${bundleId}/recount`, {
      method: 'PATCH',
      userId,
      idempotencyKey: crypto.randomUUID(),
      body: payload,
    }),

  scanQr: (userId: string, code: string) =>
    request<QrScanResult>('/api/qr/scan', { method: 'POST', userId, body: { code } }),

  createShelterRequest: (
    userId: string,
    payload: {
      shelterId: string;
      urgency: Urgency;
      blankets: number;
      adultJackets: number;
      kidsJackets: number;
      note?: string;
    }
  ) =>
    request<ShelterRequest>('/api/shelter-requests', {
      method: 'POST',
      userId,
      idempotencyKey: crypto.randomUUID(),
      body: payload,
    }),

  updateShelterRequest: (
    userId: string,
    requestId: string,
    payload: {
      urgency?: Urgency;
      status?: RequestStatus;
      neededBlankets?: number;
      neededAdultJackets?: number;
      neededKidsJackets?: number;
      note?: string;
    }
  ) =>
    request<{ request: ShelterRequest; flaggedClaimIds: string[] }>(
      `/api/shelter-requests/${requestId}`,
      {
        method: 'PATCH',
        userId,
        idempotencyKey: crypto.randomUUID(),
        body: payload,
      }
    ),

  createClaim: (
    userId: string,
    payload: { bundleId: string; targetRequestId: string; expectedVersion?: number; leaseMinutes?: number },
    idempotencyKey?: string
  ) =>
    request<{ claim: Claim; deduplicated: boolean }>('/api/claims', {
      method: 'POST',
      userId,
      idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      body: payload,
    }),

  createBatchClaims: (
    userId: string,
    items: Array<{ bundleId: string; targetRequestId: string; expectedVersion?: number }>,
    leaseMinutes?: number
  ) =>
    request<BatchClaimResponse>('/api/claims/batch', {
      method: 'POST',
      userId,
      body: { items, leaseMinutes },
    }),

  deliverStop: (
    userId: string,
    payload: { shelterQrCode: string; lat?: number; lng?: number }
  ) =>
    request<{ deliveredCount: number; claims: Claim[] }>('/api/claims/deliver-stop', {
      method: 'POST',
      userId,
      idempotencyKey: crypto.randomUUID(),
      body: payload,
    }),

  autoRerouteClaim: (userId: string, claimId: string) =>
    request<{ claim: Claim; selectedOption: RerouteOption }>(`/api/claims/${claimId}/auto-reroute`, {
      method: 'POST',
      userId,
      idempotencyKey: crypto.randomUUID(),
    }),

  sendVehicleGpsPing: (
    userId: string,
    payload: {
      lat: number;
      lng: number;
      accuracyM?: number;
      speedKmh?: number;
      source: 'PHONE_GPS' | 'DEMO_SIM';
    }
  ) =>
    request<{ updatedClaimIds: string[]; ping: GpsPing }>('/api/gps/vehicle-ping', {
      method: 'POST',
      userId,
      body: payload,
    }),

  pickupClaim: (
    userId: string,
    claimId: string,
    payload: {
      qrCode: string;
      actualBlankets?: number;
      actualAdultJackets?: number;
      actualKidsJackets?: number;
      lat?: number;
      lng?: number;
    },
    idempotencyKey?: string
  ) =>
    request<Claim>(`/api/claims/${claimId}/pickup`, {
      method: 'POST',
      userId,
      idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      body: payload,
    }),

  deliverClaim: (
    userId: string,
    claimId: string,
    payload: {
      qrCode: string;
      deliveredBlankets?: number;
      deliveredAdultJackets?: number;
      deliveredKidsJackets?: number;
      nextTargetRequestId?: string;
      lat?: number;
      lng?: number;
    },
    idempotencyKey?: string
  ) =>
    request<Claim>(`/api/claims/${claimId}/deliver`, {
      method: 'POST',
      userId,
      idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      body: payload,
    }),

  cancelClaim: (userId: string, claimId: string) =>
    request<Claim>(`/api/claims/${claimId}/cancel`, { method: 'POST', userId }),

  reportOverdueClaim: (userId: string, claimId: string, note?: string) =>
    request<Claim>(`/api/claims/${claimId}/report-overdue`, {
      method: 'POST',
      userId,
      idempotencyKey: crypto.randomUUID(),
      body: note ? { note } : {},
    }),

  getRerouteOptions: (claimId: string) =>
    request<RerouteOptionsResponse>(`/api/claims/${claimId}/reroute-options`),

  rerouteClaim: (
    userId: string,
    claimId: string,
    payload: { action: 'REDIRECT' | 'RETURN'; newTargetRequestId?: string }
  ) =>
    request<Claim>(`/api/claims/${claimId}/reroute`, {
      method: 'POST',
      userId,
      idempotencyKey: crypto.randomUUID(),
      body: payload,
    }),

  sendGpsPing: (
    userId: string,
    payload: {
      claimId: string;
      lat: number;
      lng: number;
      accuracyM?: number;
      speedKmh?: number;
      source: 'PHONE_GPS' | 'DEMO_SIM';
    }
  ) => request<GpsPing>('/api/gps/ping', { method: 'POST', userId, body: payload }),

  getTrail: (claimId: string) =>
    request<{ trail: GpsPing[] }>(`/api/gps/runs/${claimId}/trail`),

  getImpact: () => request<ImpactStats>('/api/impact'),

  getIntegrity: () => request<IntegrityReport>('/api/integrity'),

  getTripNavigation: (volunteerId: string, mode: NavigationTravelMode = 'Car') =>
    request<NavigationRoute>(`/api/navigation/trip/${encodeURIComponent(volunteerId)}?mode=${mode}`),

  calculateRoute: (payload: {
    originLat: number;
    originLng: number;
    stops: Array<{
      id: string;
      name: string;
      kind: 'HUB_PICKUP' | 'SHELTER_DROP';
      lat: number;
      lng: number;
    }>;
    travelMode?: NavigationTravelMode;
  }) => request<NavigationRoute>('/api/navigation/route', { method: 'POST', body: payload }),

  demoSimulateRace: (payload?: {
    bundleId?: string;
    targetRequestId?: string;
    concurrency?: number;
  }) =>
    request<RaceSimulationResult>('/api/demo/simulate-race', {
      method: 'POST',
      body: payload ?? {},
    }),

  demoStepGps: (claimId?: string) =>
    request<{ ping: GpsPing; distanceKm: number; etaMinutes: number; targetShelterName?: string }>(
      '/api/demo/step-gps',
      { method: 'POST', body: claimId ? { claimId } : {} }
    ),

  demoMidRouteCut: (claimId?: string) =>
    request<{ request: ShelterRequest; flaggedClaimIds: string[] }>('/api/demo/mid-route-cut', {
      method: 'POST',
      body: claimId ? { claimId } : {},
    }),

  demoExpireLeases: () =>
    request<{ expiredCount: number; claimIds: string[] }>('/api/demo/expire-leases', {
      method: 'POST',
    }),

  demoAutopilotTick: (stepIndex: number) =>
    request<AutopilotTickResult>('/api/demo/autopilot-tick', {
      method: 'POST',
      body: { stepIndex },
    }),

  demoReset: () => request<{ ok: boolean; message: string }>('/api/demo/reset', { method: 'POST' }),
};
