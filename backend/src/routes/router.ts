import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import type { DashboardSnapshot } from '@blanket-run/shared';
import { getAllActiveLocations, getGpsStoreMode, getTrailByRun } from '../db/gpsStore.js';
import { resetAndSeed, seedDatabase } from '../db/migrate.js';
import { getDbMode } from '../db/pgClient.js';
import { AppError } from '../errors.js';
import {
  filterClaimsForActor,
  filterLocationsForActor,
  getTotpSetupForUser,
  loginUser,
  registerUser,
  requireAuth,
  requireRole,
  resolveActorFromHeaders,
  verifyTotpEnrollment,
} from '../services/authService.js';
import { computeDispatchPlan } from '../services/dispatchService.js';
import { withIdempotency } from '../services/idempotencyService.js';
import { getImpactStats, runIntegrityCheck } from '../services/impactService.js';
import { createProofUploadUrl, getProofMode, recordClaimProof } from '../services/proofService.js';
import { getAlertsMode } from '../services/snsService.js';
import { enrichSheltersWithWeather } from '../services/weatherService.js';
import {
  autoRerouteClaim,
  buildVolunteerTrips,
  cancelClaim,
  createBatchClaims,
  createClaim,
  deliverAllAtStop,
  deliverClaim,
  getRerouteOptions,
  listClaims,
  pickupClaim,
  recordGpsPing,
  recordVehicleGpsPing,
  reportOverdueClaim,
  rerouteClaim,
  sweepExpiredLeases,
} from '../services/claimService.js';
import {
  runAutopilotTick,
  simulateRaceCondition,
  stepSimulatedGps,
  triggerMidRouteCut,
} from '../services/demoService.js';
import {
  calculateNavigationRoute,
  getLocationMapConfig,
  getLocationMode,
  getVolunteerNavigationRoute,
} from '../services/awsLocationService.js';
import {
  createBundle,
  listBundles,
  listCollectionPoints,
  listCustodyEvents,
  listUsers,
  lookupQrCode,
  recountBundle,
} from '../services/inventoryService.js';
import {
  createShelterRequest,
  listSheltersAndRequests,
  updateShelterRequest,
} from '../services/shelterService.js';

export interface HttpRequest {
  method: string;
  path: string;
  query: Record<string, string | undefined>;
  headers: Record<string, string | undefined>;
  body: unknown;
}

export interface HttpResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

const CORS_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization,x-user-id,x-idempotency-key',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

function json(statusCode: number, data: unknown, requestId?: string): HttpResponse {
  return {
    statusCode,
    headers: requestId ? { ...CORS_HEADERS, 'X-Request-Id': requestId } : CORS_HEADERS,
    body: JSON.stringify(data),
  };
}

function getHeader(headers: Record<string, string | undefined>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function parseOrThrow<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw new AppError(
      400,
      parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')
    );
  }
  return parsed.data;
}

const createBundleSchema = z.object({
  collectionPointId: z.string().min(1),
  blankets: z.number().int().min(0).max(500),
  adultJackets: z.number().int().min(0).max(500),
  kidsJackets: z.number().int().min(0).max(500),
  conditionNote: z.string().max(300).optional(),
});

const recountBundleSchema = z.object({
  blankets: z.number().int().min(0).max(500),
  adultJackets: z.number().int().min(0).max(500),
  kidsJackets: z.number().int().min(0).max(500),
  conditionNote: z.string().max(300).optional(),
});

const createRequestSchema = z.object({
  shelterId: z.string().min(1),
  urgency: z.enum(['CRITICAL', 'HIGH', 'NORMAL']),
  blankets: z.number().int().min(0).max(500),
  adultJackets: z.number().int().min(0).max(500),
  kidsJackets: z.number().int().min(0).max(500),
  note: z.string().max(400).optional(),
});

const updateRequestSchema = z.object({
  urgency: z.enum(['CRITICAL', 'HIGH', 'NORMAL']).optional(),
  status: z.enum(['OPEN', 'PARTIAL', 'FULFILLED', 'CANCELLED']).optional(),
  neededBlankets: z.number().int().min(0).max(500).optional(),
  neededAdultJackets: z.number().int().min(0).max(500).optional(),
  neededKidsJackets: z.number().int().min(0).max(500).optional(),
  note: z.string().max(400).optional(),
});

const createClaimSchema = z.object({
  bundleId: z.string().min(1),
  targetRequestId: z.string().min(1),
  expectedVersion: z.number().int().positive().optional(),
  leaseMinutes: z.number().int().min(1).max(240).optional(),
});

const pickupSchema = z.object({
  qrCode: z.string().min(1),
  actualBlankets: z.number().int().min(0).max(500).optional(),
  actualAdultJackets: z.number().int().min(0).max(500).optional(),
  actualKidsJackets: z.number().int().min(0).max(500).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

const deliverSchema = z.object({
  qrCode: z.string().min(1),
  deliveredBlankets: z.number().int().min(0).max(500).optional(),
  deliveredAdultJackets: z.number().int().min(0).max(500).optional(),
  deliveredKidsJackets: z.number().int().min(0).max(500).optional(),
  nextTargetRequestId: z.string().min(1).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

const rerouteSchema = z.object({
  action: z.enum(['REDIRECT', 'RETURN']),
  newTargetRequestId: z.string().min(1).optional(),
});

const overdueSchema = z.object({
  note: z.string().max(300).optional(),
});

const gpsPingSchema = z.object({
  claimId: z.string().min(1),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyM: z.number().min(0).optional(),
  speedKmh: z.number().min(0).optional(),
  source: z.enum(['PHONE_GPS', 'DEMO_SIM']).default('PHONE_GPS'),
});

const batchClaimSchema = z.object({
  items: z
    .array(
      z.object({
        bundleId: z.string().min(1),
        targetRequestId: z.string().min(1),
        expectedVersion: z.number().int().positive().optional(),
      })
    )
    .min(1)
    .max(20),
  leaseMinutes: z.number().int().min(1).max(240).optional(),
});

const deliverStopSchema = z.object({
  shelterQrCode: z.string().min(1),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

const vehicleGpsPingSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyM: z.number().min(0).optional(),
  speedKmh: z.number().min(0).optional(),
  source: z.enum(['PHONE_GPS', 'DEMO_SIM']).default('PHONE_GPS'),
});

const navRouteSchema = z.object({
  originLat: z.number().min(-90).max(90),
  originLng: z.number().min(-180).max(180),
  stops: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        kind: z.enum(['HUB_PICKUP', 'SHELTER_DROP']),
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
      })
    )
    .min(1)
    .max(20),
  travelMode: z.enum(['Car', 'Scooter', 'Walking']).optional(),
});

const qrScanSchema = z.object({
  code: z.string().min(1),
});

const loginSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(128),
  totpCode: z.string().max(16).optional(),
});

const registerSchema = z.object({
  name: z.string().min(2).max(80),
  username: z.string().min(3).max(32),
  password: z.string().min(8).max(128),
  role: z.enum(['VOLUNTEER', 'HUB', 'SHELTER']).default('VOLUNTEER'),
  phone: z.string().max(30).optional(),
  zone: z.string().max(60).optional(),
});

const totpVerifySchema = z.object({
  code: z.string().min(6).max(12),
});

const proofUploadUrlSchema = z.object({
  claimId: z.string().min(1),
  kind: z.enum(['PICKUP', 'DELIVERY']),
  contentType: z.string().max(64).optional(),
});

const recordProofSchema = z.object({
  kind: z.enum(['PICKUP', 'DELIVERY']),
  storageKey: z.string().min(1).max(250),
  contentType: z.string().max(64).optional(),
});

let booted = false;
async function ensureBooted(): Promise<void> {
  if (!booted) {
    await seedDatabase(false);
    booted = true;
  }
}

export async function handleRequest(req: HttpRequest): Promise<HttpResponse> {
  if (req.method === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  }

  const requestId = getHeader(req.headers, 'x-request-id') || uuidv4().slice(0, 12);

  try {
    await ensureBooted();
    const path = req.path.replace(/\/+$/, '') || '/';
    const method = req.method.toUpperCase();
    const idempotencyKey = getHeader(req.headers, 'x-idempotency-key') || undefined;
    const { user: optionalActor } = await resolveActorFromHeaders(req.headers);

    // Health
    if (method === 'GET' && path === '/api/health') {
      return json(
        200,
        {
          ok: true,
          dbMode: await getDbMode(),
          gpsStoreMode: getGpsStoreMode(),
          authStrict: process.env.AUTH_STRICT === 'true',
          proofMode: getProofMode(),
          alertsMode: getAlertsMode(),
          serverTime: new Date().toISOString(),
        },
        requestId
      );
    }

    // Auth & RFC 6238 TOTP MFA routes
    if (method === 'POST' && path === '/api/auth/login') {
      const data = parseOrThrow(loginSchema, req.body);
      const session = await loginUser(data.username, data.password, data.totpCode);
      return json(200, session, requestId);
    }

    if (method === 'POST' && path === '/api/auth/register') {
      const data = parseOrThrow(registerSchema, req.body);
      const result = await registerUser({ ...data, role: data.role ?? 'VOLUNTEER' });
      return json(201, result, requestId);
    }

    if (method === 'GET' && path === '/api/auth/me') {
      const actor = await requireAuth(req.headers);
      return json(200, { user: actor }, requestId);
    }

    if (method === 'GET' && path === '/api/auth/totp/setup') {
      const actor = await requireAuth(req.headers);
      const setup = await getTotpSetupForUser(actor.id);
      return json(200, setup, requestId);
    }

    if (method === 'POST' && path === '/api/auth/totp/verify') {
      const actor = await requireAuth(req.headers);
      const data = parseOrThrow(totpVerifySchema, req.body);
      const session = await verifyTotpEnrollment(actor.id, data.code);
      return json(200, session, requestId);
    }

    // FairShare + Floyd-Warshall Dispatch Planner
    if (method === 'GET' && path === '/api/dispatch/plan') {
      const plan = await computeDispatchPlan();
      return json(200, plan, requestId);
    }

    // Public Impact Stats & Live DB Integrity Check
    if (method === 'GET' && path === '/api/impact') {
      const impact = await getImpactStats();
      return json(200, impact, requestId);
    }

    if (method === 'GET' && path === '/api/integrity') {
      const report = await runIntegrityCheck();
      return json(report.ok ? 200 : 500, report, requestId);
    }

    // Full dashboard bootstrap snapshot
    if (method === 'GET' && path === '/api/bootstrap') {
      const [
        users,
        collectionPoints,
        rawShelters,
        bundles,
        claims,
        activeLocations,
        recentEvents,
        dbMode,
        impact,
      ] = await Promise.all([
        listUsers(),
        listCollectionPoints(),
        listSheltersAndRequests(),
        listBundles(),
        listClaims(),
        getAllActiveLocations(),
        listCustodyEvents(50),
        getDbMode(),
        getImpactStats(),
      ]);

      const [shelters, { trips, routingInfo }] = await Promise.all([
        enrichSheltersWithWeather(rawShelters),
        buildVolunteerTrips(claims, activeLocations),
      ]);

      const safeUsers = optionalActor
        ? users
        : users.map((u) => ({ ...u, phone: '' }));
      const safeClaims = filterClaimsForActor(claims, optionalActor);
      const safeLocations = filterLocationsForActor(activeLocations, claims, optionalActor);

      const snapshot: DashboardSnapshot = {
        users: safeUsers,
        collectionPoints,
        shelters,
        bundles,
        claims: safeClaims,
        trips,
        routingInfo,
        locationConfig: getLocationMapConfig(),
        impact,
        activeLocations: safeLocations,
        recentEvents,
        systemInfo: {
          dbMode,
          gpsStoreMode: getGpsStoreMode(),
          locationMode: getLocationMode(),
          authStrict: process.env.AUTH_STRICT === 'true',
          proofMode: getProofMode(),
          alertsMode: getAlertsMode(),
          awsStack: 'Amplify + Lambda + RDS PostgreSQL + DynamoDB + S3 + SNS + Amazon Location',
          serverTime: new Date().toISOString(),
        },
      };
      return json(200, snapshot, requestId);
    }

    // Bundles (HUB or COORDINATOR only)
    if (method === 'POST' && path === '/api/bundles') {
      const data = parseOrThrow(createBundleSchema, req.body);
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['HUB', 'COORDINATOR']);
      const res = await withIdempotency(idempotencyKey, actor.id, method, path, data, 201, () =>
        createBundle({ ...data, actor })
      );
      return json(res.statusCode, res.data, requestId);
    }

    const recountMatch = path.match(/^\/api\/bundles\/([^/]+)\/recount$/);
    if (method === 'PATCH' && recountMatch) {
      const data = parseOrThrow(recountBundleSchema, req.body);
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['HUB', 'COORDINATOR']);
      const res = await withIdempotency(idempotencyKey, actor.id, method, path, data, 200, () =>
        recountBundle({
          bundleId: decodeURIComponent(recountMatch[1]),
          ...data,
          actor,
        })
      );
      return json(res.statusCode, res.data, requestId);
    }

    // QR Scan lookup (strips PINs based on actor role)
    if (method === 'POST' && path === '/api/qr/scan') {
      const data = parseOrThrow(qrScanSchema, req.body);
      const result = await lookupQrCode(data.code);
      if (result.activeClaim) {
        result.activeClaim = filterClaimsForActor([result.activeClaim], optionalActor)[0];
      }
      if (result.matchingClaims) {
        result.matchingClaims = filterClaimsForActor(result.matchingClaims, optionalActor);
      }
      return json(200, result, requestId);
    }

    // Shelter Requests (SHELTER or COORDINATOR only)
    if (method === 'POST' && path === '/api/shelter-requests') {
      const data = parseOrThrow(createRequestSchema, req.body);
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['SHELTER', 'COORDINATOR']);
      const res = await withIdempotency(idempotencyKey, actor.id, method, path, data, 201, () =>
        createShelterRequest({ ...data, actor })
      );
      return json(res.statusCode, res.data, requestId);
    }

    const reqUpdateMatch = path.match(/^\/api\/shelter-requests\/([^/]+)$/);
    if (method === 'PATCH' && reqUpdateMatch) {
      const data = parseOrThrow(updateRequestSchema, req.body);
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['SHELTER', 'COORDINATOR']);
      const res = await withIdempotency(idempotencyKey, actor.id, method, path, data, 200, () =>
        updateShelterRequest({
          requestId: decodeURIComponent(reqUpdateMatch[1]),
          ...data,
          actor,
        })
      );
      return json(res.statusCode, res.data, requestId);
    }

    // Photo Proof upload URL & recording (S3 presigned or local-inline)
    if (method === 'POST' && path === '/api/proof/upload-url') {
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['VOLUNTEER', 'HUB', 'SHELTER', 'COORDINATOR']);
      const data = parseOrThrow(proofUploadUrlSchema, req.body);
      const res = await createProofUploadUrl(data);
      return json(200, res, requestId);
    }

    const proofMatch = path.match(/^\/api\/claims\/([^/]+)\/proof$/);
    if (method === 'POST' && proofMatch) {
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['VOLUNTEER', 'HUB', 'SHELTER', 'COORDINATOR']);
      const data = parseOrThrow(recordProofSchema, req.body);
      const res = await recordClaimProof({
        claimId: decodeURIComponent(proofMatch[1]),
        ...data,
        actor,
      });
      return json(201, res, requestId);
    }

    // Claims (VOLUNTEER or COORDINATOR only for pickup/claim/deliver/reroute)
    if (method === 'POST' && path === '/api/claims/batch') {
      const data = parseOrThrow(batchClaimSchema, req.body);
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['VOLUNTEER', 'COORDINATOR']);
      const result = await createBatchClaims({ ...data, actor });
      return json(result.conflictCount > 0 && result.claimedCount === 0 ? 409 : 200, result, requestId);
    }

    if (method === 'POST' && path === '/api/claims/deliver-stop') {
      const data = parseOrThrow(deliverStopSchema, req.body);
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['VOLUNTEER', 'COORDINATOR']);
      const res = await withIdempotency(idempotencyKey, actor.id, method, path, data, 200, () =>
        deliverAllAtStop({ ...data, actor })
      );
      return json(res.statusCode, res.data, requestId);
    }

    if (method === 'POST' && path === '/api/claims') {
      const data = parseOrThrow(createClaimSchema, req.body);
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['VOLUNTEER', 'COORDINATOR']);
      const result = await createClaim({
        ...data,
        idempotencyKey,
        actor,
      });
      result.claim = filterClaimsForActor([result.claim], actor)[0];
      return json(result.deduplicated ? 200 : 201, result, requestId);
    }

    const pickupMatch = path.match(/^\/api\/claims\/([^/]+)\/pickup$/);
    if (method === 'POST' && pickupMatch) {
      const data = parseOrThrow(pickupSchema, req.body);
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['VOLUNTEER', 'COORDINATOR']);
      const res = await withIdempotency(idempotencyKey, actor.id, method, path, data, 200, () =>
        pickupClaim({
          claimId: decodeURIComponent(pickupMatch[1]),
          ...data,
          actor,
        })
      );
      return json(res.statusCode, filterClaimsForActor([res.data], actor)[0], requestId);
    }

    const deliverMatch = path.match(/^\/api\/claims\/([^/]+)\/deliver$/);
    if (method === 'POST' && deliverMatch) {
      const data = parseOrThrow(deliverSchema, req.body);
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['VOLUNTEER', 'COORDINATOR']);
      const res = await withIdempotency(idempotencyKey, actor.id, method, path, data, 200, () =>
        deliverClaim({
          claimId: decodeURIComponent(deliverMatch[1]),
          ...data,
          actor,
        })
      );
      return json(res.statusCode, filterClaimsForActor([res.data], actor)[0], requestId);
    }

    const cancelMatch = path.match(/^\/api\/claims\/([^/]+)\/cancel$/);
    if (method === 'POST' && cancelMatch) {
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['VOLUNTEER', 'COORDINATOR']);
      const claim = await cancelClaim(decodeURIComponent(cancelMatch[1]), actor);
      return json(200, claim, requestId);
    }

    const overdueMatch = path.match(/^\/api\/claims\/([^/]+)\/report-overdue$/);
    if (method === 'POST' && overdueMatch) {
      const data = parseOrThrow(overdueSchema, req.body);
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['HUB', 'SHELTER', 'COORDINATOR']);
      const res = await withIdempotency(idempotencyKey, actor.id, method, path, data, 200, () =>
        reportOverdueClaim(decodeURIComponent(overdueMatch[1]), actor, data.note)
      );
      return json(res.statusCode, res.data, requestId);
    }

    const rerouteOptsMatch = path.match(/^\/api\/claims\/([^/]+)\/reroute-options$/);
    if (method === 'GET' && rerouteOptsMatch) {
      const opts = await getRerouteOptions(decodeURIComponent(rerouteOptsMatch[1]));
      opts.claim = filterClaimsForActor([opts.claim], optionalActor)[0];
      return json(200, opts, requestId);
    }

    const rerouteMatch = path.match(/^\/api\/claims\/([^/]+)\/reroute$/);
    if (method === 'POST' && rerouteMatch) {
      const data = parseOrThrow(rerouteSchema, req.body);
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['VOLUNTEER', 'COORDINATOR']);
      const res = await withIdempotency(idempotencyKey, actor.id, method, path, data, 200, () =>
        rerouteClaim({
          claimId: decodeURIComponent(rerouteMatch[1]),
          ...data,
          actor,
        })
      );
      return json(res.statusCode, res.data, requestId);
    }

    const autoRerouteMatch = path.match(/^\/api\/claims\/([^/]+)\/auto-reroute$/);
    if (method === 'POST' && autoRerouteMatch) {
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['VOLUNTEER', 'COORDINATOR']);
      const res = await withIdempotency(idempotencyKey, actor.id, method, path, {}, 200, () =>
        autoRerouteClaim(decodeURIComponent(autoRerouteMatch[1]), actor)
      );
      return json(res.statusCode, res.data, requestId);
    }

    // GPS Telemetry (DynamoDB — VOLUNTEER/COORDINATOR write; privacy-filtered read)
    if (method === 'POST' && path === '/api/gps/vehicle-ping') {
      const data = parseOrThrow(vehicleGpsPingSchema, req.body);
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['VOLUNTEER', 'COORDINATOR']);
      const result = await recordVehicleGpsPing({
        lat: data.lat,
        lng: data.lng,
        accuracyM: data.accuracyM,
        speedKmh: data.speedKmh,
        source: data.source ?? 'PHONE_GPS',
        actor,
      });
      return json(201, result, requestId);
    }

    if (method === 'POST' && path === '/api/gps/ping') {
      const data = parseOrThrow(gpsPingSchema, req.body);
      const actor = await requireAuth(req.headers);
      requireRole(actor, ['VOLUNTEER', 'COORDINATOR']);
      const ping = await recordGpsPing({
        claimId: data.claimId,
        lat: data.lat,
        lng: data.lng,
        accuracyM: data.accuracyM,
        speedKmh: data.speedKmh,
        source: data.source ?? 'PHONE_GPS',
        actor,
      });
      return json(201, ping, requestId);
    }

    if (method === 'GET' && path === '/api/gps/active') {
      const [active, allClaims] = await Promise.all([getAllActiveLocations(), listClaims()]);
      return json(200, { locations: filterLocationsForActor(active, allClaims, optionalActor) }, requestId);
    }

    const trailMatch = path.match(/^\/api\/gps\/runs\/([^/]+)\/trail$/);
    if (method === 'GET' && trailMatch) {
      const trail = await getTrailByRun(decodeURIComponent(trailMatch[1]));
      return json(200, { trail });
    }

    // Amazon Location Service Turn-by-Turn Navigation
    const navTripMatch = path.match(/^\/api\/navigation\/trip\/([^/]+)$/);
    if (method === 'GET' && navTripMatch) {
      const modeParam = req.query.mode;
      const travelMode =
        modeParam === 'Scooter' || modeParam === 'Walking' || modeParam === 'Car'
          ? modeParam
          : 'Car';
      const route = await getVolunteerNavigationRoute(
        decodeURIComponent(navTripMatch[1]),
        travelMode
      );
      return json(200, route);
    }

    if (method === 'POST' && path === '/api/navigation/route') {
      const data = parseOrThrow(navRouteSchema, req.body);
      const route = await calculateNavigationRoute(data);
      return json(200, route);
    }

    // Custody Events
    if (method === 'GET' && path === '/api/events') {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
      const events = await listCustodyEvents(limit, req.query.bundleId);
      return json(200, { events });
    }

    // Demo Lab helpers
    if (method === 'POST' && path === '/api/demo/simulate-race') {
      const raw = (req.body ?? {}) as {
        bundleId?: string;
        targetRequestId?: string;
        concurrency?: number;
      };
      const result = await simulateRaceCondition(raw);
      return json(200, result, requestId);
    }

    if (method === 'POST' && path === '/api/demo/step-gps') {
      const raw = (req.body ?? {}) as { claimId?: string };
      const result = await stepSimulatedGps(raw.claimId);
      return json(200, result);
    }

    if (method === 'POST' && path === '/api/demo/mid-route-cut') {
      const raw = (req.body ?? {}) as { claimId?: string };
      const result = await triggerMidRouteCut(raw.claimId);
      return json(200, result);
    }

    if (method === 'POST' && path === '/api/demo/expire-leases') {
      const result = await sweepExpiredLeases(true);
      return json(200, result);
    }

    if (method === 'POST' && path === '/api/demo/autopilot-tick') {
      const raw = (req.body ?? {}) as { stepIndex?: number };
      const result = await runAutopilotTick(Number(raw.stepIndex ?? 1));
      return json(200, result, requestId);
    }

    if (method === 'POST' && path === '/api/demo/reset') {
      await resetAndSeed();
      return json(200, { ok: true, message: 'Demo scenario reset.' });
    }

    return json(404, { error: `Route not found: ${method} ${path}` });
  } catch (err) {
    if (err instanceof AppError) {
      return json(
        err.statusCode,
        {
          error: err.message,
          ...(err.payload ?? {}),
        },
        requestId
      );
    }
    console.error(
      JSON.stringify({
        level: 'error',
        requestId,
        method: req.method,
        path: req.path,
        error: err instanceof Error ? err.message : String(err),
      })
    );
    return json(
      500,
      {
        error: 'Internal server error',
        requestId,
        detail: err instanceof Error ? err.message : String(err),
      },
      requestId
    );
  }
}
