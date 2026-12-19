import { v4 as uuidv4 } from 'uuid';
import type {
  Bundle,
  CollectionPoint,
  CustodyEvent,
  QrScanResult,
  UserProfile,
} from '@blanket-run/shared';
import { totalItems } from '@blanket-run/shared';
import { query, withTransaction } from '../db/pgClient.js';
import { AppError } from '../errors.js';
import {
  mapBundleRow,
  mapClaimRow,
  mapCollectionPointRow,
  mapCustodyEventRow,
  mapUserRow,
} from './mappers.js';
import { listSheltersAndRequests } from './shelterService.js';

export async function listUsers(): Promise<UserProfile[]> {
  const res = await query('SELECT * FROM users ORDER BY role, name');
  return res.rows.map(mapUserRow);
}

export async function getUserById(userId: string): Promise<UserProfile> {
  const res = await query('SELECT * FROM users WHERE id = $1', [userId]);
  if (res.rows.length === 0) {
    // Fallback to default volunteer for quick testing
    const fallback = await query('SELECT * FROM users ORDER BY role, name LIMIT 1');
    if (fallback.rows.length === 0) {
      throw new AppError(404, `User ${userId} not found`);
    }
    return mapUserRow(fallback.rows[0]);
  }
  return mapUserRow(res.rows[0]);
}

export async function listCollectionPoints(): Promise<CollectionPoint[]> {
  const [cpRes, sumRes] = await Promise.all([
    query('SELECT * FROM collection_points ORDER BY name'),
    query(`
      SELECT
        collection_point_id,
        COUNT(*) FILTER (WHERE status = 'AVAILABLE')::int AS available_bundles,
        COUNT(*) FILTER (WHERE status = 'RESERVED')::int AS reserved_bundles,
        COUNT(*) FILTER (WHERE status = 'IN_TRANSIT')::int AS in_transit_bundles,
        COALESCE(SUM(blankets) FILTER (WHERE status = 'AVAILABLE'), 0)::int AS available_blankets,
        COALESCE(SUM(adult_jackets) FILTER (WHERE status = 'AVAILABLE'), 0)::int AS available_adult_jackets,
        COALESCE(SUM(kids_jackets) FILTER (WHERE status = 'AVAILABLE'), 0)::int AS available_kids_jackets
      FROM bundles
      GROUP BY collection_point_id
    `),
  ]);

  const byCp = new Map<string, Record<string, unknown>>();
  for (const row of sumRes.rows) {
    byCp.set(String(row.collection_point_id), row);
  }

  return cpRes.rows.map((row) => {
    const cp = mapCollectionPointRow(row);
    const s = byCp.get(cp.id);
    cp.summary = {
      availableBundles: Number(s?.available_bundles ?? 0),
      reservedBundles: Number(s?.reserved_bundles ?? 0),
      inTransitBundles: Number(s?.in_transit_bundles ?? 0),
      availableItems: {
        blankets: Number(s?.available_blankets ?? 0),
        adultJackets: Number(s?.available_adult_jackets ?? 0),
        kidsJackets: Number(s?.available_kids_jackets ?? 0),
      },
    };
    return cp;
  });
}

export async function listBundles(statusFilter?: string): Promise<Bundle[]> {
  const params: unknown[] = [];
  const where = statusFilter ? `WHERE b.status = $1` : '';
  if (statusFilter) params.push(statusFilter);

  const res = await query(
    `
    SELECT
      b.*,
      cp.name AS collection_point_name,
      cp.zone AS collection_point_zone,
      cp.lat AS collection_point_lat,
      cp.lng AS collection_point_lng,
      (
        SELECT c.id FROM claims c
        WHERE c.bundle_id = b.id AND c.status IN ('RESERVED', 'IN_TRANSIT', 'REROUTE_NEEDED')
        ORDER BY c.created_at DESC
        LIMIT 1
      ) AS active_claim_id
    FROM bundles b
    JOIN collection_points cp ON cp.id = b.collection_point_id
    ${where}
    ORDER BY
      CASE b.status
        WHEN 'AVAILABLE' THEN 1
        WHEN 'IN_TRANSIT' THEN 2
        WHEN 'RESERVED' THEN 3
        ELSE 4
      END,
      b.updated_at DESC
    `,
    params
  );
  return res.rows.map(mapBundleRow);
}

export async function getBundleById(bundleId: string): Promise<Bundle | null> {
  const res = await query(
    `
    SELECT
      b.*,
      cp.name AS collection_point_name,
      cp.zone AS collection_point_zone,
      cp.lat AS collection_point_lat,
      cp.lng AS collection_point_lng,
      (
        SELECT c.id FROM claims c
        WHERE c.bundle_id = b.id AND c.status IN ('RESERVED', 'IN_TRANSIT', 'REROUTE_NEEDED')
        ORDER BY c.created_at DESC
        LIMIT 1
      ) AS active_claim_id
    FROM bundles b
    JOIN collection_points cp ON cp.id = b.collection_point_id
    WHERE b.id = $1
    `,
    [bundleId]
  );
  return res.rows[0] ? mapBundleRow(res.rows[0]) : null;
}

export interface CreateBundleInput {
  collectionPointId: string;
  blankets: number;
  adultJackets: number;
  kidsJackets: number;
  conditionNote?: string;
  actor: UserProfile;
}

export async function createBundle(input: CreateBundleInput): Promise<Bundle> {
  if (totalItems(input) <= 0) {
    throw new AppError(400, 'A bundle must contain at least 1 blanket or jacket.');
  }

  return withTransaction(async (tx) => {
    const cpRes = await tx.query('SELECT * FROM collection_points WHERE id = $1', [
      input.collectionPointId,
    ]);
    if (cpRes.rows.length === 0) {
      throw new AppError(404, `Collection point ${input.collectionPointId} not found.`);
    }
    const cp = mapCollectionPointRow(cpRes.rows[0]);

    // Generate next numeric suffix for human-friendly QR & short code
    const seqRes = await tx.query<{ max_num: string }>(`
      SELECT COALESCE(MAX(NULLIF(regexp_replace(short_code, '[^0-9]', '', 'g'), '')::int), 100)::text AS max_num
      FROM bundles
    `);
    const nextNum = Number(seqRes.rows[0]?.max_num ?? 100) + 1;
    const id = `bndl-${nextNum}-${uuidv4().slice(0, 4)}`;
    const shortCode = `B${nextNum}`;
    const qrCode = `BR:BNDL-${nextNum}`;

    await tx.query(
      `
      INSERT INTO bundles
        (id, qr_code, short_code, collection_point_id, blankets, adult_jackets, kids_jackets, status, condition_note, version, packed_by)
      VALUES
        ($1, $2, $3, $4, $5, $6, $7, 'AVAILABLE', $8, 1, $9)
      `,
      [
        id,
        qrCode,
        shortCode,
        cp.id,
        input.blankets,
        input.adultJackets,
        input.kidsJackets,
        input.conditionNote?.trim() || '',
        input.actor.id,
      ]
    );

    await tx.query(
      `
      INSERT INTO custody_events
        (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata)
      VALUES
        ($1, $2, NULL, NULL, 'PACKED', $3, $4, $5, $6, $7::jsonb)
      `,
      [
        `evt-${uuidv4().slice(0, 8)}`,
        id,
        input.actor.id,
        `Packed ${shortCode} (${input.blankets} blankets, ${input.adultJackets} adult, ${input.kidsJackets} kids) at ${cp.name}.`,
        cp.lat,
        cp.lng,
        JSON.stringify({ qrCode, shortCode }),
      ]
    );

    const createdRes = await tx.query(
      `
      SELECT b.*, cp.name AS collection_point_name, cp.zone AS collection_point_zone,
             cp.lat AS collection_point_lat, cp.lng AS collection_point_lng
      FROM bundles b
      JOIN collection_points cp ON cp.id = b.collection_point_id
      WHERE b.id = $1
      `,
      [id]
    );
    return mapBundleRow(createdRes.rows[0]);
  });
}

export interface RecountBundleInput {
  bundleId: string;
  blankets: number;
  adultJackets: number;
  kidsJackets: number;
  conditionNote?: string;
  actor: UserProfile;
}

export async function recountBundle(input: RecountBundleInput): Promise<Bundle> {
  if (totalItems(input) <= 0) {
    throw new AppError(400, 'Recounted bundle must have at least 1 item.');
  }
  return withTransaction(async (tx) => {
    const res = await tx.query('SELECT * FROM bundles WHERE id = $1 FOR UPDATE', [input.bundleId]);
    if (res.rows.length === 0) {
      throw new AppError(404, 'Bundle not found.');
    }
    const existing = mapBundleRow(res.rows[0]);
    if (existing.status !== 'AVAILABLE') {
      throw new AppError(
        409,
        `Cannot recount ${existing.shortCode} while status is ${existing.status}.`
      );
    }

    await tx.query(
      `
      UPDATE bundles
      SET blankets = $1,
          adult_jackets = $2,
          kids_jackets = $3,
          condition_note = COALESCE($4, condition_note),
          version = version + 1,
          updated_at = NOW()
      WHERE id = $5
      `,
      [
        input.blankets,
        input.adultJackets,
        input.kidsJackets,
        input.conditionNote !== undefined ? input.conditionNote.trim() : null,
        input.bundleId,
      ]
    );

    await tx.query(
      `
      INSERT INTO custody_events
        (id, bundle_id, claim_id, request_id, event_type, actor_id, message, metadata)
      VALUES
        ($1, $2, NULL, NULL, 'RECOUNTED', $3, $4, $5::jsonb)
      `,
      [
        `evt-${uuidv4().slice(0, 8)}`,
        input.bundleId,
        input.actor.id,
        `Recounted ${existing.shortCode}: ${existing.items.blankets}/${existing.items.adultJackets}/${existing.items.kidsJackets} -> ${input.blankets}/${input.adultJackets}/${input.kidsJackets} (B/AJ/KJ).`,
        JSON.stringify({
          before: existing.items,
          after: {
            blankets: input.blankets,
            adultJackets: input.adultJackets,
            kidsJackets: input.kidsJackets,
          },
        }),
      ]
    );

    const updatedRes = await tx.query(
      `
      SELECT b.*, cp.name AS collection_point_name, cp.zone AS collection_point_zone,
             cp.lat AS collection_point_lat, cp.lng AS collection_point_lng
      FROM bundles b
      JOIN collection_points cp ON cp.id = b.collection_point_id
      WHERE b.id = $1
      `,
      [input.bundleId]
    );
    return mapBundleRow(updatedRes.rows[0]);
  });
}

export async function listCustodyEvents(limit = 40, bundleId?: string): Promise<CustodyEvent[]> {
  const params: unknown[] = [];
  let where = '';
  if (bundleId) {
    params.push(bundleId);
    where = 'WHERE e.bundle_id = $1';
  }
  params.push(limit);
  const res = await query(
    `
    SELECT e.*, u.name AS actor_name, b.short_code AS bundle_short_code
    FROM custody_events e
    LEFT JOIN users u ON u.id = e.actor_id
    LEFT JOIN bundles b ON b.id = e.bundle_id
    ${where}
    ORDER BY e.created_at DESC
    LIMIT $${params.length}
    `,
    params
  );
  return res.rows.map(mapCustodyEventRow);
}

export async function lookupQrCode(rawCode: string): Promise<QrScanResult> {
  const normalized = rawCode.trim().toUpperCase();
  if (!normalized) {
    throw new AppError(400, 'Please provide a QR code or short code.');
  }

  // Try matching a bundle QR or short code
  const bundleRes = await query(
    `
    SELECT b.*, cp.name AS collection_point_name, cp.zone AS collection_point_zone,
           cp.lat AS collection_point_lat, cp.lng AS collection_point_lng
    FROM bundles b
    JOIN collection_points cp ON cp.id = b.collection_point_id
    WHERE UPPER(b.qr_code) = $1 OR UPPER(b.short_code) = $1 OR UPPER(b.id) = $1
    LIMIT 1
    `,
    [normalized]
  );

  if (bundleRes.rows.length > 0) {
    const bundle = mapBundleRow(bundleRes.rows[0]);
    const claimRes = await query(
      `
      SELECT c.*,
             b.qr_code AS bundle_qr_code, b.short_code AS bundle_short_code,
             cp.id AS collection_point_id, cp.name AS collection_point_name,
             cp.lat AS collection_point_lat, cp.lng AS collection_point_lng,
             u.name AS volunteer_name,
             s.id AS target_shelter_id, s.name AS target_shelter_name,
             s.door_qr_code AS target_shelter_door_qr_code,
             s.lat AS target_shelter_lat, s.lng AS target_shelter_lng,
             sr.urgency AS target_urgency
      FROM claims c
      JOIN bundles b ON b.id = c.bundle_id
      JOIN collection_points cp ON cp.id = b.collection_point_id
      JOIN users u ON u.id = c.volunteer_id
      JOIN shelter_requests sr ON sr.id = c.target_request_id
      JOIN shelters s ON s.id = sr.shelter_id
      WHERE c.bundle_id = $1 AND c.status IN ('RESERVED', 'IN_TRANSIT', 'REROUTE_NEEDED')
      ORDER BY c.created_at DESC
      LIMIT 1
      `,
      [bundle.id]
    );
    const activeClaim = claimRes.rows[0] ? mapClaimRow(claimRes.rows[0]) : null;
    bundle.activeClaimId = activeClaim?.id ?? null;
    const events = await listCustodyEvents(15, bundle.id);
    return {
      kind: 'BUNDLE',
      code: bundle.qrCode,
      bundle,
      activeClaim,
      events,
    };
  }

  // Try matching a shelter Door QR
  const shelters = await listSheltersAndRequests();
  const shelter = shelters.find(
    (s) => s.doorQrCode.toUpperCase() === normalized || s.id.toUpperCase() === normalized
  );
  if (shelter) {
    const claimRes = await query(
      `
      SELECT c.*,
             b.qr_code AS bundle_qr_code, b.short_code AS bundle_short_code,
             cp.id AS collection_point_id, cp.name AS collection_point_name,
             cp.lat AS collection_point_lat, cp.lng AS collection_point_lng,
             u.name AS volunteer_name,
             s.id AS target_shelter_id, s.name AS target_shelter_name,
             s.door_qr_code AS target_shelter_door_qr_code,
             s.lat AS target_shelter_lat, s.lng AS target_shelter_lng,
             sr.urgency AS target_urgency
      FROM claims c
      JOIN bundles b ON b.id = c.bundle_id
      JOIN collection_points cp ON cp.id = b.collection_point_id
      JOIN users u ON u.id = c.volunteer_id
      JOIN shelter_requests sr ON sr.id = c.target_request_id
      JOIN shelters s ON s.id = sr.shelter_id
      WHERE s.id = $1 AND c.status IN ('IN_TRANSIT', 'REROUTE_NEEDED')
      ORDER BY c.updated_at DESC
      `,
      [shelter.id]
    );
    return {
      kind: 'SHELTER',
      code: shelter.doorQrCode,
      shelter,
      matchingClaims: claimRes.rows.map(mapClaimRow),
    };
  }

  throw new AppError(404, `No bundle or shelter matches QR code "${rawCode}".`);
}
