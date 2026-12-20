import crypto from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import type {
  BatchClaimItemResult,
  BatchClaimResponse,
  Bundle,
  Claim,
  GpsPing,
  RerouteOption,
  RerouteOptionsResponse,
  RoutingGraphInfo,
  TripStop,
  Urgency,
  UserProfile,
  VolunteerTrip,
} from '@blanket-run/shared';
import { etaMinutes, totalItems } from '@blanket-run/shared';
import { getConfig } from '../config.js';
import { clearActiveLocation, getLatestByRun, putPing } from '../db/gpsStore.js';
import { query, withTransaction } from '../db/pgClient.js';
import { AppError, ConflictError } from '../errors.js';
import { mapBundleRow, mapClaimRow } from './mappers.js';
import { buildRoutingNetwork } from './routingService.js';
import { publishAlert } from './snsService.js';

const MAX_ACTIVE_CLAIMS_PER_VOLUNTEER = 4;
const MAX_PIN_ATTEMPTS = 5;

function generate4DigitPin(): string {
  return String(crypto.randomInt(1000, 10000));
}

const CLAIM_SELECT = `
  SELECT c.*,
         b.qr_code AS bundle_qr_code,
         b.short_code AS bundle_short_code,
         cp.id AS collection_point_id,
         cp.name AS collection_point_name,
         cp.lat AS collection_point_lat,
         cp.lng AS collection_point_lng,
         u.name AS volunteer_name,
         s.id AS target_shelter_id,
         s.name AS target_shelter_name,
         s.door_qr_code AS target_shelter_door_qr_code,
         s.lat AS target_shelter_lat,
         s.lng AS target_shelter_lng,
         sr.urgency AS target_urgency
  FROM claims c
  JOIN bundles b ON b.id = c.bundle_id
  JOIN collection_points cp ON cp.id = b.collection_point_id
  JOIN users u ON u.id = c.volunteer_id
  JOIN shelter_requests sr ON sr.id = c.target_request_id
  JOIN shelters s ON s.id = sr.shelter_id
`;

const URGENCY_WEIGHT: Record<Urgency, number> = {
  CRITICAL: 30,
  HIGH: 18,
  NORMAL: 8,
};

export async function listClaims(): Promise<Claim[]> {
  const res = await query(
    `
    ${CLAIM_SELECT}
    ORDER BY
      CASE c.status
        WHEN 'REROUTE_NEEDED' THEN 1
        WHEN 'IN_TRANSIT' THEN 2
        WHEN 'RESERVED' THEN 3
        ELSE 4
      END,
      c.updated_at DESC
    `
  );
  return res.rows.map(mapClaimRow);
}

export async function getClaimById(claimId: string): Promise<Claim | null> {
  const res = await query(`${CLAIM_SELECT} WHERE c.id = $1`, [claimId]);
  return res.rows[0] ? mapClaimRow(res.rows[0]) : null;
}

export interface CreateClaimInput {
  bundleId: string;
  targetRequestId: string;
  expectedVersion?: number;
  leaseMinutes?: number;
  idempotencyKey?: string;
  actor: UserProfile;
}

export async function createClaim(
  input: CreateClaimInput
): Promise<{ claim: Claim; deduplicated: boolean }> {
  // 1. Idempotency check for flaky mobile retries
  if (input.idempotencyKey) {
    const existing = await query(`${CLAIM_SELECT} WHERE c.idempotency_key = $1`, [
      input.idempotencyKey,
    ]);
    if (existing.rows.length > 0) {
      return { claim: mapClaimRow(existing.rows[0]), deduplicated: true };
    }
  }

  const leaseMins = input.leaseMinutes ?? getConfig().defaultLeaseMinutes;

  const outcome = await withTransaction(
    async (tx): Promise<
      | { kind: 'OK'; claim: Claim }
      | { kind: 'CONFLICT'; currentBundle: Bundle; alternatives: Bundle[]; message: string }
    > => {
      // Double-check idempotency inside transaction
      if (input.idempotencyKey) {
        const dup = await tx.query(`${CLAIM_SELECT} WHERE c.idempotency_key = $1`, [
          input.idempotencyKey,
        ]);
        if (dup.rows.length > 0) {
          return { kind: 'OK', claim: mapClaimRow(dup.rows[0]) };
        }
      }

      // Row-level pessimistic lock (SELECT ... FOR UPDATE) prevents double-claim races
      const bRes = await tx.query(
        `
        SELECT b.*, cp.name AS collection_point_name, cp.zone AS collection_point_zone,
               cp.lat AS collection_point_lat, cp.lng AS collection_point_lng
        FROM bundles b
        JOIN collection_points cp ON cp.id = b.collection_point_id
        WHERE b.id = $1
        FOR UPDATE OF b
        `,
        [input.bundleId]
      );
      if (bRes.rows.length === 0) {
        throw new AppError(404, `Bundle ${input.bundleId} not found.`);
      }
      const bundle = mapBundleRow(bRes.rows[0]);

      const reqRes = await tx.query(
        `
        SELECT sr.*, s.name AS shelter_name
        FROM shelter_requests sr
        JOIN shelters s ON s.id = sr.shelter_id
        WHERE sr.id = $1
        FOR UPDATE OF sr
        `,
        [input.targetRequestId]
      );
      if (reqRes.rows.length === 0) {
        throw new AppError(404, `Shelter request ${input.targetRequestId} not found.`);
      }
      const targetReq = reqRes.rows[0];
      if (targetReq.status === 'CANCELLED' || targetReq.status === 'FULFILLED') {
        throw new AppError(
          409,
          `Shelter request at ${targetReq.shelter_name} is already ${targetReq.status}.`
        );
      }

      const versionMismatch =
        input.expectedVersion !== undefined && bundle.version !== input.expectedVersion;

      if (bundle.status !== 'AVAILABLE' || versionMismatch) {
        const message =
          bundle.status !== 'AVAILABLE'
            ? `Bundle ${bundle.shortCode} was just claimed (${bundle.status}). Pick an available alternative below.`
            : `Bundle ${bundle.shortCode} was updated by someone else (v${bundle.version} vs expected v${input.expectedVersion}).`;

        const altRes = await tx.query(
          `
          SELECT b.*, cp.name AS collection_point_name, cp.zone AS collection_point_zone,
                 cp.lat AS collection_point_lat, cp.lng AS collection_point_lng
          FROM bundles b
          JOIN collection_points cp ON cp.id = b.collection_point_id
          WHERE b.status = 'AVAILABLE' AND b.id <> $1
          ORDER BY (b.collection_point_id = $2) DESC, b.updated_at DESC
          LIMIT 3
          `,
          [bundle.id, bundle.collectionPointId]
        );

        // Log the prevented race condition in PostgreSQL audit log
        await tx.query(
          `
          INSERT INTO custody_events
            (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata)
          VALUES
            ($1, $2, NULL, $3, 'CLAIM_CONFLICT', $4, $5, $6, $7, $8::jsonb)
          `,
          [
            `evt-${uuidv4().slice(0, 8)}`,
            bundle.id,
            input.targetRequestId,
            input.actor.id,
            `Conflict blocked: ${input.actor.name} tried to claim ${bundle.shortCode} (already ${bundle.status}, v${bundle.version}).`,
            bundle.collectionPointLat ?? null,
            bundle.collectionPointLng ?? null,
            JSON.stringify({ expectedVersion: input.expectedVersion, actualStatus: bundle.status }),
          ]
        );

        return {
          kind: 'CONFLICT',
          currentBundle: bundle,
          alternatives: altRes.rows.map(mapBundleRow),
          message,
        };
      }

      const claimId = `clm-${uuidv4().slice(0, 8)}`;
      const leaseExpiresAt = new Date(Date.now() + leaseMins * 60_000).toISOString();

      // Anti-hoarding cap per volunteer (borrowed from competitor best practice)
      if (input.actor.role !== 'COORDINATOR') {
        const activeCountRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM claims WHERE volunteer_id = $1 AND status IN ('RESERVED', 'IN_TRANSIT', 'REROUTE_NEEDED')`,
          [input.actor.id]
        );
        if (Number(activeCountRes.rows[0]?.cnt ?? 0) >= MAX_ACTIVE_CLAIMS_PER_VOLUNTEER) {
          throw new AppError(
            409,
            `Active claim limit reached (${MAX_ACTIVE_CLAIMS_PER_VOLUNTEER} bundles max). Complete or release a run first.`,
            { code: 'CLAIM_LIMIT_REACHED' }
          );
        }
      }

      const pickupPin = generate4DigitPin();
      const deliveryPin = generate4DigitPin();

      await tx.query(
        `
        UPDATE bundles
        SET status = 'RESERVED',
            version = version + 1,
            updated_at = NOW()
        WHERE id = $1
        `,
        [bundle.id]
      );

      await tx.query(
        `
        INSERT INTO claims
          (id, bundle_id, volunteer_id, target_request_id, status, carry_blankets, carry_adult_jackets, carry_kids_jackets, lease_expires_at, pickup_pin, delivery_pin, pin_attempts, idempotency_key)
        VALUES
          ($1, $2, $3, $4, 'RESERVED', $5, $6, $7, $8, $9, $10, 0, $11)
        `,
        [
          claimId,
          bundle.id,
          input.actor.id,
          input.targetRequestId,
          bundle.items.blankets,
          bundle.items.adultJackets,
          bundle.items.kidsJackets,
          leaseExpiresAt,
          pickupPin,
          deliveryPin,
          input.idempotencyKey ?? null,
        ]
      );

      await tx.query(
        `
        INSERT INTO custody_events
          (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata)
        VALUES
          ($1, $2, $3, $4, 'CLAIMED', $5, $6, $7, $8, $9::jsonb)
        `,
        [
          `evt-${uuidv4().slice(0, 8)}`,
          bundle.id,
          claimId,
          input.targetRequestId,
          input.actor.id,
          `${input.actor.name} atomically claimed ${bundle.shortCode} for ${targetReq.shelter_name} (${leaseMins} min pickup lease).`,
          bundle.collectionPointLat ?? null,
          bundle.collectionPointLng ?? null,
          JSON.stringify({ leaseExpiresAt, version: bundle.version + 1 }),
        ]
      );

      const createdRes = await tx.query(`${CLAIM_SELECT} WHERE c.id = $1`, [claimId]);
      return { kind: 'OK', claim: mapClaimRow(createdRes.rows[0]) };
    }
  );

  if (outcome.kind === 'CONFLICT') {
    throw new ConflictError({
      code: 'CLAIM_CONFLICT',
      message: outcome.message,
      currentBundle: outcome.currentBundle,
      alternatives: outcome.alternatives,
    });
  }

  return { claim: outcome.claim, deduplicated: false };
}

export async function sweepExpiredLeases(forceAllReserved = false): Promise<{
  expiredCount: number;
  claimIds: string[];
}> {
  return withTransaction(async (tx) => {
    const cond = forceAllReserved ? '' : 'AND c.lease_expires_at <= NOW()';
    const res = await tx.query(
      `
      SELECT c.*, b.short_code AS bundle_short_code
      FROM claims c
      JOIN bundles b ON b.id = c.bundle_id
      WHERE c.status = 'RESERVED' ${cond}
      FOR UPDATE OF c
      `
    );

    const claimIds: string[] = [];
    for (const row of res.rows) {
      const claimId = String(row.id);
      const bundleId = String(row.bundle_id);
      const shortCode = String(row.bundle_short_code);

      await tx.query(
        `UPDATE claims SET status = 'EXPIRED', lease_expires_at = NULL, updated_at = NOW() WHERE id = $1`,
        [claimId]
      );
      await tx.query(
        `UPDATE bundles SET status = 'AVAILABLE', version = version + 1, updated_at = NOW() WHERE id = $1 AND status = 'RESERVED'`,
        [bundleId]
      );
      await tx.query(
        `
        INSERT INTO custody_events
          (id, bundle_id, claim_id, request_id, event_type, actor_id, message, metadata)
        VALUES
          ($1, $2, $3, $4, 'LEASE_EXPIRED', NULL, $5, $6::jsonb)
        `,
        [
          `evt-${uuidv4().slice(0, 8)}`,
          bundleId,
          claimId,
          String(row.target_request_id),
          `Pickup lease expired for ${shortCode}; stock auto-released back to AVAILABLE.`,
          JSON.stringify({ forced: forceAllReserved }),
        ]
      );
      claimIds.push(claimId);
    }

    return { expiredCount: claimIds.length, claimIds };
  });
}

export interface PickupClaimInput {
  claimId: string;
  qrCode: string;
  actualBlankets?: number;
  actualAdultJackets?: number;
  actualKidsJackets?: number;
  lat?: number;
  lng?: number;
  actor: UserProfile;
}

export async function pickupClaim(input: PickupClaimInput): Promise<Claim> {
  const claim = await withTransaction(async (tx) => {
    const res = await tx.query(`${CLAIM_SELECT} WHERE c.id = $1 FOR UPDATE OF c`, [input.claimId]);
    if (res.rows.length === 0) {
      throw new AppError(404, 'Claim not found.');
    }
    const existing = mapClaimRow(res.rows[0]);
    if (existing.status !== 'RESERVED' && existing.status !== 'REROUTE_NEEDED') {
      throw new AppError(409, `Cannot pick up claim in status ${existing.status}.`);
    }
    if (existing.leaseExpiresAt && new Date(existing.leaseExpiresAt).getTime() < Date.now()) {
      throw new AppError(409, 'Pickup lease expired. Please re-claim this bundle.');
    }

    const rawInput = input.qrCode.trim();
    const scan = rawInput.toUpperCase();
    const attempts = existing.pinAttempts ?? 0;
    if (attempts >= MAX_PIN_ATTEMPTS) {
      throw new AppError(429, 'Handoff PIN locked after 5 failed attempts. Ask hub or coordinator to verify.', {
        code: 'PIN_LOCKED',
      });
    }

    const validCodes = [
      existing.bundleQrCode?.toUpperCase(),
      existing.bundleShortCode?.toUpperCase(),
      existing.bundleId.toUpperCase(),
    ].filter(Boolean);
    const pinMatch = Boolean(existing.pickupPin && rawInput === existing.pickupPin);
    if (!validCodes.includes(scan) && !pinMatch) {
      if (/^\d{4}$/.test(rawInput)) {
        const nextAttempts = attempts + 1;
        await tx.query('UPDATE claims SET pin_attempts = $1, updated_at = NOW() WHERE id = $2', [
          nextAttempts,
          existing.id,
        ]);
        // Persist failed attempt count before throwing by returning a sentinel from tx
        return { __pinFailed: true as const, nextAttempts, isDelivery: false as const };
      }
      throw new AppError(
        400,
        `Wrong QR or PIN (${rawInput}). Scan ${existing.bundleShortCode} or enter the 4-digit Pickup PIN.`
      );
    }

    const actualB = input.actualBlankets ?? existing.carry.blankets;
    const actualAJ = input.actualAdultJackets ?? existing.carry.adultJackets;
    const actualKJ = input.actualKidsJackets ?? existing.carry.kidsJackets;
    if (totalItems({ blankets: actualB, adultJackets: actualAJ, kidsJackets: actualKJ }) <= 0) {
      throw new AppError(400, 'Picked-up item count must be at least 1.');
    }

    const hasVariance =
      actualB !== existing.carry.blankets ||
      actualAJ !== existing.carry.adultJackets ||
      actualKJ !== existing.carry.kidsJackets;

    const lat = input.lat ?? existing.collectionPointLat ?? 28.6315;
    const lng = input.lng ?? existing.collectionPointLng ?? 77.2167;

    await tx.query(
      `
      UPDATE bundles
      SET status = 'IN_TRANSIT',
          blankets = $1,
          adult_jackets = $2,
          kids_jackets = $3,
          version = version + 1,
          updated_at = NOW()
      WHERE id = $4
      `,
      [actualB, actualAJ, actualKJ, existing.bundleId]
    );

    const nextStatus = existing.status === 'REROUTE_NEEDED' ? 'REROUTE_NEEDED' : 'IN_TRANSIT';
    await tx.query(
      `
      UPDATE claims
      SET status = $1,
          carry_blankets = $2,
          carry_adult_jackets = $3,
          carry_kids_jackets = $4,
          lease_expires_at = NULL,
          picked_up_at = NOW(),
          last_lat = $5,
          last_lng = $6,
          updated_at = NOW()
      WHERE id = $7
      `,
      [nextStatus, actualB, actualAJ, actualKJ, lat, lng, existing.id]
    );

    if (hasVariance) {
      await tx.query(
        `
        INSERT INTO custody_events
          (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata)
        VALUES
          ($1, $2, $3, $4, 'VARIANCE_REPORTED', $5, $6, $7, $8, $9::jsonb)
        `,
        [
          `evt-${uuidv4().slice(0, 8)}`,
          existing.bundleId,
          existing.id,
          existing.targetRequestId,
          input.actor.id,
          `Pickup count adjusted for ${existing.bundleShortCode}: expected ${existing.carry.blankets}/${existing.carry.adultJackets}/${existing.carry.kidsJackets}, actual ${actualB}/${actualAJ}/${actualKJ} (B/AJ/KJ).`,
          lat,
          lng,
          JSON.stringify({ expected: existing.carry, actual: { actualB, actualAJ, actualKJ } }),
        ]
      );
    }

    await tx.query(
      `
      INSERT INTO custody_events
        (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata)
      VALUES
        ($1, $2, $3, $4, 'PICKUP_SCANNED', $5, $6, $7, $8, $9::jsonb)
      `,
      [
        `evt-${uuidv4().slice(0, 8)}`,
        existing.bundleId,
        existing.id,
        existing.targetRequestId,
        input.actor.id,
        `Pickup QR verified for ${existing.bundleShortCode} at ${existing.collectionPointName}. En route to ${existing.targetShelterName} — live GPS active.`,
        lat,
        lng,
        JSON.stringify({ qrCode: input.qrCode }),
      ]
    );

    const updatedRes = await tx.query(`${CLAIM_SELECT} WHERE c.id = $1`, [existing.id]);
    return mapClaimRow(updatedRes.rows[0]);
  });

  if ('__pinFailed' in claim && claim.nextAttempts !== undefined) {
    if (claim.nextAttempts >= MAX_PIN_ATTEMPTS) {
      throw new AppError(429, 'Handoff PIN locked after 5 failed attempts.', {
        code: 'PIN_LOCKED',
      });
    }
    throw new AppError(
      400,
      `Incorrect 4-digit Pickup PIN (${claim.nextAttempts}/${MAX_PIN_ATTEMPTS} attempts used).`,
      { code: 'INVALID_PIN', attempts: claim.nextAttempts }
    );
  }

  const pickedClaim = claim as Claim;
  // Record initial GPS ping in DynamoDB when trip starts
  await putPing({
    claimId: pickedClaim.id,
    volunteerId: pickedClaim.volunteerId,
    lat: pickedClaim.lastLat ?? pickedClaim.collectionPointLat ?? 28.6315,
    lng: pickedClaim.lastLng ?? pickedClaim.collectionPointLng ?? 77.2167,
    source: input.lat !== undefined ? 'PHONE_GPS' : 'DEMO_SIM',
    timestamp: new Date().toISOString(),
  });

  return pickedClaim;
}

export async function recordGpsPing(input: {
  claimId: string;
  lat: number;
  lng: number;
  accuracyM?: number;
  speedKmh?: number;
  source: 'PHONE_GPS' | 'DEMO_SIM';
  actor: UserProfile;
}): Promise<GpsPing> {
  const claim = await getClaimById(input.claimId);
  if (!claim) {
    throw new AppError(404, 'Claim not found.');
  }
  if (claim.status !== 'IN_TRANSIT' && claim.status !== 'REROUTE_NEEDED') {
    throw new AppError(409, 'GPS tracking is only active during IN_TRANSIT or REROUTE_NEEDED runs.');
  }

  const ping: GpsPing = {
    claimId: input.claimId,
    volunteerId: claim.volunteerId,
    lat: input.lat,
    lng: input.lng,
    accuracyM: input.accuracyM,
    speedKmh: input.speedKmh,
    source: input.source,
    timestamp: new Date().toISOString(),
  };

  await Promise.all([
    putPing(ping),
    query('UPDATE claims SET last_lat = $1, last_lng = $2, updated_at = NOW() WHERE id = $3', [
      input.lat,
      input.lng,
      input.claimId,
    ]),
  ]);

  return ping;
}

export async function createBatchClaims(input: {
  items: Array<{ bundleId: string; targetRequestId: string; expectedVersion?: number }>;
  leaseMinutes?: number;
  actor: UserProfile;
}): Promise<BatchClaimResponse> {
  if (input.items.length === 0) {
    throw new AppError(400, 'Provide at least one bundle to add to your trip.');
  }
  const results: BatchClaimItemResult[] = [];
  let claimedCount = 0;
  let conflictCount = 0;

  for (const item of input.items) {
    try {
      const res = await createClaim({
        bundleId: item.bundleId,
        targetRequestId: item.targetRequestId,
        expectedVersion: item.expectedVersion,
        leaseMinutes: input.leaseMinutes,
        actor: input.actor,
      });
      claimedCount++;
      results.push({
        bundleId: item.bundleId,
        bundleShortCode: res.claim.bundleShortCode,
        status: 'CLAIMED',
        statusCode: res.deduplicated ? 200 : 201,
        claim: res.claim,
        message: `Added ${res.claim.bundleShortCode} -> ${res.claim.targetShelterName}`,
      });
    } catch (err) {
      if (err instanceof ConflictError) {
        conflictCount++;
        const payload = err.payload ?? {};
        const currentBundle = payload.currentBundle as Bundle | undefined;
        results.push({
          bundleId: item.bundleId,
          bundleShortCode: currentBundle?.shortCode,
          status: 'CONFLICT',
          statusCode: 409,
          message: err.message,
          alternatives: (payload.alternatives as Bundle[] | undefined) ?? [],
        });
      } else {
        conflictCount++;
        results.push({
          bundleId: item.bundleId,
          status: 'ERROR',
          statusCode: err instanceof AppError ? err.statusCode : 500,
          message: err instanceof Error ? err.message : 'Failed to claim bundle',
        });
      }
    }
  }

  return { claimedCount, conflictCount, results };
}

export async function recordVehicleGpsPing(input: {
  lat: number;
  lng: number;
  accuracyM?: number;
  speedKmh?: number;
  source: 'PHONE_GPS' | 'DEMO_SIM';
  actor: UserProfile;
}): Promise<{ updatedClaimIds: string[]; ping: GpsPing }> {
  const res = await query(
    `${CLAIM_SELECT} WHERE c.volunteer_id = $1 AND c.status IN ('IN_TRANSIT', 'REROUTE_NEEDED')`,
    [input.actor.id]
  );
  const active = res.rows.map(mapClaimRow);
  if (active.length === 0) {
    throw new AppError(409, `${input.actor.name} has no active IN_TRANSIT bundles to track.`);
  }

  const timestamp = new Date().toISOString();
  const updatedClaimIds = active.map((c) => c.id);

  await Promise.all([
    ...active.map((c) =>
      putPing({
        claimId: c.id,
        volunteerId: c.volunteerId,
        lat: input.lat,
        lng: input.lng,
        accuracyM: input.accuracyM,
        speedKmh: input.speedKmh,
        source: input.source,
        timestamp,
      })
    ),
    query(
      `UPDATE claims SET last_lat = $1, last_lng = $2, updated_at = NOW() WHERE volunteer_id = $3 AND status IN ('IN_TRANSIT', 'REROUTE_NEEDED')`,
      [input.lat, input.lng, input.actor.id]
    ),
  ]);

  return {
    updatedClaimIds,
    ping: {
      claimId: active[0].id,
      volunteerId: input.actor.id,
      lat: input.lat,
      lng: input.lng,
      accuracyM: input.accuracyM,
      speedKmh: input.speedKmh,
      source: input.source,
      timestamp,
    },
  };
}

export async function deliverAllAtStop(input: {
  shelterQrCode: string;
  lat?: number;
  lng?: number;
  actor: UserProfile;
}): Promise<{ deliveredCount: number; claims: Claim[] }> {
  const normalized = input.shelterQrCode.trim().toUpperCase();
  const res = await query(
    `
    ${CLAIM_SELECT}
    WHERE c.volunteer_id = $1
      AND c.status IN ('IN_TRANSIT', 'REROUTE_NEEDED')
      AND (UPPER(s.door_qr_code) = $2 OR UPPER(s.id) = $2)
    ORDER BY c.created_at ASC
    `,
    [input.actor.id, normalized]
  );
  const matching = res.rows.map(mapClaimRow);
  if (matching.length === 0) {
    throw new AppError(
      404,
      `No active IN_TRANSIT bundles for ${input.actor.name} match shelter QR "${input.shelterQrCode}".`
    );
  }

  const delivered: Claim[] = [];
  for (const c of matching) {
    const out = await deliverClaim({
      claimId: c.id,
      qrCode: input.shelterQrCode,
      lat: input.lat,
      lng: input.lng,
      actor: input.actor,
    });
    delivered.push(out);
  }
  return { deliveredCount: delivered.length, claims: delivered };
}

export async function getRerouteOptions(claimId: string): Promise<RerouteOptionsResponse> {
  const claim = await getClaimById(claimId);
  if (!claim) throw new AppError(404, 'Claim not found.');

  const isPrePickup = !claim.pickedUpAt;
  const latest = isPrePickup ? null : await getLatestByRun(claimId);
  const volunteerLat = isPrePickup
    ? claim.collectionPointLat ?? 28.6315
    : latest?.lat ?? claim.lastLat ?? claim.collectionPointLat ?? 28.6315;
  const volunteerLng = isPrePickup
    ? claim.collectionPointLng ?? 77.2167
    : latest?.lng ?? claim.lastLng ?? claim.collectionPointLng ?? 77.2167;
  const gpsSource = isPrePickup ? 'HUB_LOCATION' : (latest?.source ?? 'HUB_FALLBACK');

  const [network, reqRes, volClaimsRes] = await Promise.all([
    buildRoutingNetwork(),
    query(`
      SELECT sr.*, s.name AS shelter_name, s.zone AS shelter_zone,
             s.door_qr_code AS shelter_door_qr_code, s.lat AS shelter_lat, s.lng AS shelter_lng
      FROM shelter_requests sr
      JOIN shelters s ON s.id = sr.shelter_id
      WHERE sr.status IN ('OPEN', 'PARTIAL')
    `),
    query(
      `${CLAIM_SELECT} WHERE c.volunteer_id = $1 AND c.status IN ('RESERVED', 'IN_TRANSIT', 'REROUTE_NEEDED')`,
      [claim.volunteerId]
    ),
  ]);

  const currentStopIds = volClaimsRes.rows
    .map((r) => String(r.target_shelter_id))
    .filter(Boolean);
  const replacedStopId = claim.targetShelterId ?? '';

  let originalRemaining = { blankets: 0, adultJackets: 0, kidsJackets: 0 };
  const options: RerouteOption[] = [];

  for (const r of reqRes.rows) {
    const remaining = {
      blankets: Math.max(0, Number(r.needed_blankets) - Number(r.delivered_blankets)),
      adultJackets: Math.max(0, Number(r.needed_adult_jackets) - Number(r.delivered_adult_jackets)),
      kidsJackets: Math.max(0, Number(r.needed_kids_jackets) - Number(r.delivered_kids_jackets)),
    };
    if (String(r.id) === claim.targetRequestId) {
      originalRemaining = remaining;
      continue;
    }

    const matchedItems = {
      blankets: Math.min(claim.carry.blankets, remaining.blankets),
      adultJackets: Math.min(claim.carry.adultJackets, remaining.adultJackets),
      kidsJackets: Math.min(claim.carry.kidsJackets, remaining.kidsJackets),
    };
    const matchedTotal = totalItems(matchedItems);
    if (matchedTotal <= 0) continue;

    const shelterId = String(r.shelter_id);
    const lat = Number(r.shelter_lat);
    const lng = Number(r.shelter_lng);
    const analysis = network.computeDetourKm(
      volunteerLat,
      volunteerLng,
      currentStopIds,
      replacedStopId,
      shelterId
    );
    const urgency = r.urgency as Urgency;
    const neededTotal =
      Number(r.needed_blankets) + Number(r.needed_adult_jackets) + Number(r.needed_kids_jackets);
    const deliveredTotal =
      Number(r.delivered_blankets) +
      Number(r.delivered_adult_jackets) +
      Number(r.delivered_kids_jackets);
    const fulfillmentRatio = neededTotal > 0 ? Math.min(1, deliveredTotal / neededTotal) : 1;
    const fairShareBonus = Math.round((1 - fulfillmentRatio) * 20);
    const matchScore = Math.round(
      (analysis.alreadyOnRoute ? 25 : 0) +
        URGENCY_WEIGHT[urgency] +
        fairShareBonus +
        matchedTotal * 2 -
        analysis.detourKm * 4 -
        analysis.roadDistanceKm * 1.2
    );

    options.push({
      requestId: String(r.id),
      shelterId,
      shelterName: String(r.shelter_name),
      shelterZone: String(r.shelter_zone),
      doorQrCode: String(r.shelter_door_qr_code),
      urgency,
      remaining,
      matchScore,
      distanceKm: analysis.roadDistanceKm,
      detourKm: analysis.detourKm,
      alreadyOnRoute: analysis.alreadyOnRoute,
      corridorHops: analysis.corridorHops,
      etaMinutes: etaMinutes(analysis.roadDistanceKm),
      matchedItems,
      fairShareBoost: fulfillmentRatio < 0.25,
      fulfillmentPct: Math.round(fulfillmentRatio * 100),
      lat,
      lng,
    });
  }

  options.sort(
    (a, b) => b.matchScore - a.matchScore || a.detourKm - b.detourKm || a.distanceKm - b.distanceKm
  );

  const canSplitOriginal =
    totalItems(originalRemaining) > 0 &&
    totalItems(originalRemaining) < totalItems(claim.carry);

  return {
    claim,
    volunteerLat,
    volunteerLng,
    gpsSource,
    isPrePickup,
    algorithm: 'FLOYD_WARSHALL',
    canSplitOriginal,
    originalRemaining,
    options,
  };
}

export async function autoRerouteClaim(
  claimId: string,
  actor: UserProfile
): Promise<{ claim: Claim; selectedOption: RerouteOption }> {
  const opts = await getRerouteOptions(claimId);
  const best = opts.options[0];
  if (!best) {
    throw new AppError(409, 'No open nearby shelter requests match the items in this bundle.');
  }
  const claim = await rerouteClaim({
    claimId,
    action: 'REDIRECT',
    newTargetRequestId: best.requestId,
    actor,
  });
  return { claim, selectedOption: best };
}

export async function buildVolunteerTrips(
  claims: Claim[],
  activeLocations: GpsPing[]
): Promise<{ trips: VolunteerTrip[]; routingInfo: RoutingGraphInfo }> {
  const network = await buildRoutingNetwork();
  const activeClaims = claims.filter((c) =>
    ['RESERVED', 'IN_TRANSIT', 'REROUTE_NEEDED'].includes(c.status)
  );

  const locByClaim = new Map(activeLocations.map((l) => [l.claimId, l]));
  const byVolunteer = new Map<string, Claim[]>();
  for (const c of activeClaims) {
    const list = byVolunteer.get(c.volunteerId) ?? [];
    list.push(c);
    byVolunteer.set(c.volunteerId, list);
  }

  const trips: VolunteerTrip[] = [];
  for (const [volunteerId, vClaims] of byVolunteer.entries()) {
    // Choose current location: latest live GPS ping from any IN_TRANSIT claim, else first claim's hub
    let latestPing: GpsPing | null = null;
    for (const c of vClaims) {
      const p = locByClaim.get(c.id);
      if (p && (!latestPing || p.timestamp > latestPing.timestamp)) {
        latestPing = p;
      }
    }
    const anchor = vClaims.find((c) => c.pickedUpAt) ?? vClaims[0];
    const currentLat =
      latestPing?.lat ?? anchor.lastLat ?? anchor.collectionPointLat ?? 28.6315;
    const currentLng =
      latestPing?.lng ?? anchor.lastLng ?? anchor.collectionPointLng ?? 77.2167;
    const gpsSource: VolunteerTrip['gpsSource'] = latestPing?.source ?? 'HUB_LOCATION';

    // Group claims by destination shelter
    const stopClaimsMap = new Map<string, Claim[]>();
    for (const c of vClaims) {
      if (!c.targetShelterId) continue;
      const list = stopClaimsMap.get(c.targetShelterId) ?? [];
      list.push(c);
      stopClaimsMap.set(c.targetShelterId, list);
    }

    const optimized = network.optimizeStops(
      currentLat,
      currentLng,
      Array.from(stopClaimsMap.keys())
    );

    const stops: TripStop[] = optimized.legs.map((leg, idx) => {
      const stopClaims = stopClaimsMap.get(leg.toStopId) ?? [];
      const first = stopClaims[0];
      const node = network.nodes.find((n) => n.id === leg.toStopId);
      const totalCarry = stopClaims.reduce(
        (acc, c) => ({
          blankets: acc.blankets + c.carry.blankets,
          adultJackets: acc.adultJackets + c.carry.adultJackets,
          kidsJackets: acc.kidsJackets + c.carry.kidsJackets,
        }),
        { blankets: 0, adultJackets: 0, kidsJackets: 0 }
      );
      return {
        stopNumber: idx + 1,
        shelterId: leg.toStopId,
        shelterName: first?.targetShelterName ?? node?.name ?? leg.toStopId,
        shelterZone: '',
        doorQrCode: first?.targetShelterDoorQrCode ?? '',
        lat: first?.targetShelterLat ?? node?.lat ?? currentLat,
        lng: first?.targetShelterLng ?? node?.lng ?? currentLng,
        legDistanceKm: leg.distanceKm,
        legEtaMinutes: leg.etaMinutes,
        corridorHops: leg.corridorHops,
        pathCoords: leg.pathCoords,
        claims: stopClaims,
        totalCarry,
        hasRerouteAlert: stopClaims.some((c) => c.status === 'REROUTE_NEEDED'),
      };
    });

    const totalCarry = vClaims.reduce(
      (acc, c) => ({
        blankets: acc.blankets + c.carry.blankets,
        adultJackets: acc.adultJackets + c.carry.adultJackets,
        kidsJackets: acc.kidsJackets + c.carry.kidsJackets,
      }),
      { blankets: 0, adultJackets: 0, kidsJackets: 0 }
    );

    trips.push({
      volunteerId,
      volunteerName: vClaims[0].volunteerName ?? volunteerId,
      currentLat,
      currentLng,
      gpsSource,
      totalCarry,
      bundleCount: vClaims.length,
      totalDistanceKm: optimized.totalDistanceKm,
      totalEtaMinutes: optimized.totalEtaMinutes,
      routePolyline: optimized.routePolyline,
      stops,
      hasRerouteAlert: vClaims.some((c) => c.status === 'REROUTE_NEEDED'),
    });
  }

  return { trips, routingInfo: network.info };
}

export async function rerouteClaim(input: {
  claimId: string;
  action: 'REDIRECT' | 'RETURN';
  newTargetRequestId?: string;
  actor: UserProfile;
}): Promise<Claim> {
  const updated = await withTransaction(async (tx) => {
    const res = await tx.query(`${CLAIM_SELECT} WHERE c.id = $1 FOR UPDATE OF c`, [input.claimId]);
    if (res.rows.length === 0) throw new AppError(404, 'Claim not found.');
    const existing = mapClaimRow(res.rows[0]);

    if (
      existing.status !== 'REROUTE_NEEDED' &&
      existing.status !== 'IN_TRANSIT' &&
      existing.status !== 'RESERVED'
    ) {
      throw new AppError(409, `Cannot reroute claim in status ${existing.status}.`);
    }

    if (input.action === 'RETURN') {
      await tx.query(
        `UPDATE claims SET status = 'RETURNED', reroute_reason = NULL, lease_expires_at = NULL, updated_at = NOW() WHERE id = $1`,
        [existing.id]
      );
      await tx.query(
        `UPDATE bundles SET status = 'AVAILABLE', version = version + 1, updated_at = NOW() WHERE id = $1`,
        [existing.bundleId]
      );
      await tx.query(
        `
        INSERT INTO custody_events
          (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata)
        VALUES
          ($1, $2, $3, $4, 'RETURNED', $5, $6, $7, $8, '{}'::jsonb)
        `,
        [
          `evt-${uuidv4().slice(0, 8)}`,
          existing.bundleId,
          existing.id,
          existing.targetRequestId,
          input.actor.id,
          `${input.actor.name} returned ${existing.bundleShortCode} back to ${existing.collectionPointName}. Stock is AVAILABLE again.`,
          existing.lastLat,
          existing.lastLng,
        ]
      );
    } else {
      if (!input.newTargetRequestId) {
        throw new AppError(400, 'newTargetRequestId is required to redirect a run.');
      }
      const newReqRes = await tx.query(
        `SELECT sr.*, s.name AS shelter_name FROM shelter_requests sr JOIN shelters s ON s.id = sr.shelter_id WHERE sr.id = $1`,
        [input.newTargetRequestId]
      );
      if (newReqRes.rows.length === 0) throw new AppError(404, 'New target shelter request not found.');
      const newShelterName = String(newReqRes.rows[0].shelter_name);
      const nextStatus = existing.pickedUpAt ? 'IN_TRANSIT' : 'RESERVED';

      await tx.query(
        `
        UPDATE claims
        SET target_request_id = $1,
            status = $2,
            reroute_reason = NULL,
            updated_at = NOW()
        WHERE id = $3
        `,
        [input.newTargetRequestId, nextStatus, existing.id]
      );
      await tx.query(
        `
        INSERT INTO custody_events
          (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata)
        VALUES
          ($1, $2, $3, $4, 'REROUTED', $5, $6, $7, $8, $9::jsonb)
        `,
        [
          `evt-${uuidv4().slice(0, 8)}`,
          existing.bundleId,
          existing.id,
          input.newTargetRequestId,
          input.actor.id,
          `Redirected ${existing.bundleShortCode} mid-route: ${existing.targetShelterName} -> ${newShelterName}.`,
          existing.lastLat,
          existing.lastLng,
          JSON.stringify({ from: existing.targetShelterName, to: newShelterName }),
        ]
      );
    }

    const finalRes = await tx.query(`${CLAIM_SELECT} WHERE c.id = $1`, [existing.id]);
    return mapClaimRow(finalRes.rows[0]);
  });

  if (input.action === 'RETURN') {
    await clearActiveLocation(updated.id);
  }
  return updated;
}

export interface DeliverClaimInput {
  claimId: string;
  qrCode: string;
  deliveredBlankets?: number;
  deliveredAdultJackets?: number;
  deliveredKidsJackets?: number;
  nextTargetRequestId?: string;
  lat?: number;
  lng?: number;
  actor: UserProfile;
}

export async function deliverClaim(input: DeliverClaimInput): Promise<Claim> {
  const result = await withTransaction(async (tx) => {
    const res = await tx.query(`${CLAIM_SELECT} WHERE c.id = $1 FOR UPDATE OF c`, [input.claimId]);
    if (res.rows.length === 0) throw new AppError(404, 'Claim not found.');
    const existing = mapClaimRow(res.rows[0]);

    if (existing.status !== 'IN_TRANSIT' && existing.status !== 'REROUTE_NEEDED') {
      throw new AppError(409, `Cannot deliver claim in status ${existing.status}.`);
    }

    const rawInput = input.qrCode.trim();
    const scan = rawInput.toUpperCase();
    const attempts = existing.pinAttempts ?? 0;
    if (attempts >= MAX_PIN_ATTEMPTS) {
      throw new AppError(429, 'Handoff PIN locked after 5 failed attempts. Ask shelter or coordinator to verify.', {
        code: 'PIN_LOCKED',
      });
    }

    const validCodes = [
      existing.bundleQrCode?.toUpperCase(),
      existing.bundleShortCode?.toUpperCase(),
      existing.bundleId.toUpperCase(),
      existing.targetShelterDoorQrCode?.toUpperCase(),
      existing.targetShelterId?.toUpperCase(),
    ].filter(Boolean);
    const pinMatch = Boolean(existing.deliveryPin && rawInput === existing.deliveryPin);

    if (!validCodes.includes(scan) && !pinMatch) {
      if (/^\d{4}$/.test(rawInput)) {
        const nextAttempts = attempts + 1;
        await tx.query('UPDATE claims SET pin_attempts = $1, updated_at = NOW() WHERE id = $2', [
          nextAttempts,
          existing.id,
        ]);
        return { __pinFailed: true as const, nextAttempts };
      }
      throw new AppError(
        400,
        `Invalid handoff QR or PIN (${rawInput}). Scan ${existing.bundleShortCode}, Door QR ${existing.targetShelterDoorQrCode}, or enter the 4-digit Delivery PIN.`
      );
    }

    const delB = Math.min(existing.carry.blankets, Math.max(0, input.deliveredBlankets ?? existing.carry.blankets));
    const delAJ = Math.min(existing.carry.adultJackets, Math.max(0, input.deliveredAdultJackets ?? existing.carry.adultJackets));
    const delKJ = Math.min(existing.carry.kidsJackets, Math.max(0, input.deliveredKidsJackets ?? existing.carry.kidsJackets));

    if (totalItems({ blankets: delB, adultJackets: delAJ, kidsJackets: delKJ }) <= 0) {
      throw new AppError(400, 'Delivered quantity must be at least 1 item.');
    }

    const remB = existing.carry.blankets - delB;
    const remAJ = existing.carry.adultJackets - delAJ;
    const remKJ = existing.carry.kidsJackets - delKJ;
    const isSplit = remB + remAJ + remKJ > 0;

    // Update target shelter request delivered counts
    const srRes = await tx.query('SELECT * FROM shelter_requests WHERE id = $1 FOR UPDATE', [
      existing.targetRequestId,
    ]);
    const sr = srRes.rows[0];
    const newDelB = Number(sr.delivered_blankets) + delB;
    const newDelAJ = Number(sr.delivered_adult_jackets) + delAJ;
    const newDelKJ = Number(sr.delivered_kids_jackets) + delKJ;
    const stillNeeded =
      Math.max(0, Number(sr.needed_blankets) - newDelB) +
      Math.max(0, Number(sr.needed_adult_jackets) - newDelAJ) +
      Math.max(0, Number(sr.needed_kids_jackets) - newDelKJ);

    const nextReqStatus = stillNeeded === 0 ? 'FULFILLED' : 'PARTIAL';
    await tx.query(
      `
      UPDATE shelter_requests
      SET delivered_blankets = $1,
          delivered_adult_jackets = $2,
          delivered_kids_jackets = $3,
          status = $4,
          version = version + 1,
          updated_at = NOW()
      WHERE id = $5
      `,
      [newDelB, newDelAJ, newDelKJ, nextReqStatus, existing.targetRequestId]
    );

    const lat = input.lat ?? existing.targetShelterLat ?? existing.lastLat;
    const lng = input.lng ?? existing.targetShelterLng ?? existing.lastLng;

    if (isSplit) {
      if (!input.nextTargetRequestId) {
        throw new AppError(
          400,
          'Split delivery has remaining items; choose a nextTargetRequestId for the rest of the bundle.'
        );
      }
      const nextReqRes = await tx.query(
        `SELECT sr.*, s.name AS shelter_name FROM shelter_requests sr JOIN shelters s ON s.id = sr.shelter_id WHERE sr.id = $1`,
        [input.nextTargetRequestId]
      );
      if (nextReqRes.rows.length === 0) throw new AppError(404, 'Next shelter request not found.');
      const nextShelterName = String(nextReqRes.rows[0].shelter_name);

      await tx.query(
        `
        UPDATE bundles
        SET blankets = $1, adult_jackets = $2, kids_jackets = $3, version = version + 1, updated_at = NOW()
        WHERE id = $4
        `,
        [remB, remAJ, remKJ, existing.bundleId]
      );
      await tx.query(
        `
        UPDATE claims
        SET target_request_id = $1,
            status = 'IN_TRANSIT',
            carry_blankets = $2,
            carry_adult_jackets = $3,
            carry_kids_jackets = $4,
            reroute_reason = NULL,
            last_lat = $5,
            last_lng = $6,
            updated_at = NOW()
        WHERE id = $7
        `,
        [input.nextTargetRequestId, remB, remAJ, remKJ, lat, lng, existing.id]
      );
      await tx.query(
        `
        INSERT INTO custody_events
          (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata)
        VALUES
          ($1, $2, $3, $4, 'SPLIT_DELIVERED', $5, $6, $7, $8, $9::jsonb)
        `,
        [
          `evt-${uuidv4().slice(0, 8)}`,
          existing.bundleId,
          existing.id,
          existing.targetRequestId,
          input.actor.id,
          `Split drop of ${existing.bundleShortCode}: delivered ${delB}B/${delAJ}AJ/${delKJ}KJ to ${existing.targetShelterName}. Continuing with ${remB}B/${remAJ}AJ/${remKJ}KJ to ${nextShelterName}.`,
          lat,
          lng,
          JSON.stringify({ qrCode: input.qrCode, nextShelterName }),
        ]
      );
    } else {
      await tx.query(
        `UPDATE bundles SET status = 'DELIVERED', version = version + 1, updated_at = NOW() WHERE id = $1`,
        [existing.bundleId]
      );
      await tx.query(
        `
        UPDATE claims
        SET status = 'DELIVERED',
            reroute_reason = NULL,
            delivered_at = NOW(),
            last_lat = $1,
            last_lng = $2,
            updated_at = NOW()
        WHERE id = $3
        `,
        [lat, lng, existing.id]
      );
      await tx.query(
        `
        INSERT INTO custody_events
          (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata)
        VALUES
          ($1, $2, $3, $4, 'DELIVERY_SCANNED', $5, $6, $7, $8, $9::jsonb)
        `,
        [
          `evt-${uuidv4().slice(0, 8)}`,
          existing.bundleId,
          existing.id,
          existing.targetRequestId,
          input.actor.id,
          `Handoff QR verified (${input.qrCode}): ${existing.bundleShortCode} delivered to ${existing.targetShelterName}. GPS tracking stopped.`,
          lat,
          lng,
          JSON.stringify({ qrCode: input.qrCode, delivered: { delB, delAJ, delKJ } }),
        ]
      );
    }

    const updatedRes = await tx.query(`${CLAIM_SELECT} WHERE c.id = $1`, [existing.id]);
    return { claim: mapClaimRow(updatedRes.rows[0]), completed: !isSplit };
  });

  if ('__pinFailed' in result && result.nextAttempts !== undefined) {
    if (result.nextAttempts >= MAX_PIN_ATTEMPTS) {
      throw new AppError(429, 'Handoff PIN locked after 5 failed attempts.', {
        code: 'PIN_LOCKED',
      });
    }
    throw new AppError(
      400,
      `Incorrect 4-digit Delivery PIN (${result.nextAttempts}/${MAX_PIN_ATTEMPTS} attempts used).`,
      { code: 'INVALID_PIN', attempts: result.nextAttempts }
    );
  }

  const deliveredResult = result as { claim: Claim; completed: boolean };
  if (deliveredResult.completed) {
    await clearActiveLocation(deliveredResult.claim.id);
  }
  return deliveredResult.claim;
}

export async function cancelClaim(claimId: string, actor: UserProfile): Promise<Claim> {
  const updated = await withTransaction(async (tx) => {
    const res = await tx.query(`${CLAIM_SELECT} WHERE c.id = $1 FOR UPDATE OF c`, [claimId]);
    if (res.rows.length === 0) throw new AppError(404, 'Claim not found.');
    const existing = mapClaimRow(res.rows[0]);
    if (existing.status !== 'RESERVED') {
      throw new AppError(
        409,
        `Only RESERVED claims can be cancelled directly (current: ${existing.status}). Use Return/Reroute instead.`
      );
    }
    await tx.query(
      `UPDATE claims SET status = 'CANCELLED', lease_expires_at = NULL, updated_at = NOW() WHERE id = $1`,
      [claimId]
    );
    await tx.query(
      `UPDATE bundles SET status = 'AVAILABLE', version = version + 1, updated_at = NOW() WHERE id = $1`,
      [existing.bundleId]
    );
    await tx.query(
      `
      INSERT INTO custody_events
        (id, bundle_id, claim_id, request_id, event_type, actor_id, message, metadata)
      VALUES
        ($1, $2, $3, $4, 'CANCELLED', $5, $6, '{}'::jsonb)
      `,
      [
        `evt-${uuidv4().slice(0, 8)}`,
        existing.bundleId,
        existing.id,
        existing.targetRequestId,
        actor.id,
        `${actor.name} cancelled reservation on ${existing.bundleShortCode}. Stock released back to AVAILABLE.`,
      ]
    );
    const finalRes = await tx.query(`${CLAIM_SELECT} WHERE c.id = $1`, [claimId]);
    return mapClaimRow(finalRes.rows[0]);
  });
  return updated;
}

export async function reportOverdueClaim(
  claimId: string,
  actor: UserProfile,
  note?: string
): Promise<Claim> {
  const updated = await withTransaction(async (tx) => {
    const res = await tx.query(`${CLAIM_SELECT} WHERE c.id = $1 FOR UPDATE OF c`, [claimId]);
    if (res.rows.length === 0) throw new AppError(404, 'Claim not found.');
    const existing = mapClaimRow(res.rows[0]);
    if (existing.status !== 'IN_TRANSIT' && existing.status !== 'REROUTE_NEEDED') {
      throw new AppError(
        409,
        `Only IN_TRANSIT or REROUTE_NEEDED claims can be reported overdue (current: ${existing.status}).`
      );
    }

    await tx.query(
      `UPDATE claims SET status = 'RETURNED', reroute_reason = NULL, lease_expires_at = NULL, updated_at = NOW() WHERE id = $1`,
      [existing.id]
    );
    await tx.query(
      `UPDATE bundles SET status = 'AVAILABLE', version = version + 1, updated_at = NOW() WHERE id = $1`,
      [existing.bundleId]
    );

    const detail = note?.trim() ? ` Note: ${note.trim()}` : '';
    await tx.query(
      `
      INSERT INTO custody_events
        (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata)
      VALUES
        ($1, $2, $3, $4, 'OVERDUE_REPORTED', $5, $6, $7, $8, $9::jsonb)
      `,
      [
        `evt-${uuidv4().slice(0, 8)}`,
        existing.bundleId,
        existing.id,
        existing.targetRequestId,
        actor.id,
        `${actor.name} reported ${existing.bundleShortCode} overdue for ${existing.targetShelterName}; unmet need reopened and bundle released to AVAILABLE.${detail}`,
        existing.lastLat,
        existing.lastLng,
        JSON.stringify({ note: note?.trim() || null, previousVolunteerId: existing.volunteerId }),
      ]
    );

    const finalRes = await tx.query(`${CLAIM_SELECT} WHERE c.id = $1`, [existing.id]);
    return mapClaimRow(finalRes.rows[0]);
  });

  await clearActiveLocation(updated.id);
  publishAlert(
    `Overdue Delivery: ${updated.bundleShortCode}`,
    `${actor.name} reported ${updated.bundleShortCode} overdue for ${updated.targetShelterName}. Unmet need reopened.`,
    { claimId: updated.id, note: note?.trim() || null }
  ).catch(() => undefined);
  return updated;
}
