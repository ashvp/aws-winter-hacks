import { v4 as uuidv4 } from 'uuid';
import type {
  RequestStatus,
  ShelterRequest,
  ShelterWithRequests,
  Urgency,
  UserProfile,
} from '@blanket-run/shared';
import { totalItems } from '@blanket-run/shared';
import { query, withTransaction } from '../db/pgClient.js';
import { AppError } from '../errors.js';
import { mapShelterRequestRow, mapShelterRow } from './mappers.js';
import { publishAlert } from './snsService.js';

export async function listSheltersAndRequests(): Promise<ShelterWithRequests[]> {
  const [shelterRes, reqRes] = await Promise.all([
    query('SELECT * FROM shelters ORDER BY name'),
    query(`
      SELECT
        sr.*,
        s.name AS shelter_name,
        s.zone AS shelter_zone,
        s.door_qr_code AS shelter_door_qr_code,
        s.lat AS shelter_lat,
        s.lng AS shelter_lng,
        COALESCE(SUM(c.carry_blankets) FILTER (WHERE c.status = 'RESERVED'), 0)::int AS reserved_blankets,
        COALESCE(SUM(c.carry_adult_jackets) FILTER (WHERE c.status = 'RESERVED'), 0)::int AS reserved_adult_jackets,
        COALESCE(SUM(c.carry_kids_jackets) FILTER (WHERE c.status = 'RESERVED'), 0)::int AS reserved_kids_jackets,
        COALESCE(SUM(c.carry_blankets) FILTER (WHERE c.status IN ('IN_TRANSIT', 'REROUTE_NEEDED')), 0)::int AS in_transit_blankets,
        COALESCE(SUM(c.carry_adult_jackets) FILTER (WHERE c.status IN ('IN_TRANSIT', 'REROUTE_NEEDED')), 0)::int AS in_transit_adult_jackets,
        COALESCE(SUM(c.carry_kids_jackets) FILTER (WHERE c.status IN ('IN_TRANSIT', 'REROUTE_NEEDED')), 0)::int AS in_transit_kids_jackets
      FROM shelter_requests sr
      JOIN shelters s ON s.id = sr.shelter_id
      LEFT JOIN claims c ON c.target_request_id = sr.id
      GROUP BY sr.id, s.id
      ORDER BY
        CASE sr.status WHEN 'OPEN' THEN 1 WHEN 'PARTIAL' THEN 2 WHEN 'FULFILLED' THEN 3 ELSE 4 END,
        CASE sr.urgency WHEN 'CRITICAL' THEN 1 WHEN 'HIGH' THEN 2 ELSE 3 END,
        sr.updated_at DESC
    `),
  ]);

  const byShelter = new Map<string, ShelterRequest[]>();
  for (const row of reqRes.rows) {
    const req = mapShelterRequestRow(row);
    const list = byShelter.get(req.shelterId) ?? [];
    list.push(req);
    byShelter.set(req.shelterId, list);
  }

  return shelterRes.rows.map((row) => {
    const s = mapShelterRow(row);
    return { ...s, requests: byShelter.get(s.id) ?? [] };
  });
}

export interface CreateShelterRequestInput {
  shelterId: string;
  urgency: Urgency;
  blankets: number;
  adultJackets: number;
  kidsJackets: number;
  note?: string;
  actor: UserProfile;
}

export async function createShelterRequest(
  input: CreateShelterRequestInput
): Promise<ShelterRequest> {
  if (totalItems(input) <= 0) {
    throw new AppError(400, 'Request must ask for at least 1 blanket or jacket.');
  }
  return withTransaction(async (tx) => {
    const shlRes = await tx.query('SELECT * FROM shelters WHERE id = $1', [input.shelterId]);
    if (shlRes.rows.length === 0) {
      throw new AppError(404, `Shelter ${input.shelterId} not found.`);
    }
    const shelter = mapShelterRow(shlRes.rows[0]);
    const id = `req-${uuidv4().slice(0, 8)}`;

    await tx.query(
      `
      INSERT INTO shelter_requests
        (id, shelter_id, urgency, status, needed_blankets, needed_adult_jackets, needed_kids_jackets, note, version)
      VALUES
        ($1, $2, $3, 'OPEN', $4, $5, $6, $7, 1)
      `,
      [
        id,
        shelter.id,
        input.urgency,
        input.blankets,
        input.adultJackets,
        input.kidsJackets,
        input.note?.trim() || '',
      ]
    );

    await tx.query(
      `
      INSERT INTO custody_events
        (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata)
      VALUES
        ($1, NULL, NULL, $2, 'SHELTER_NEED_CHANGED', $3, $4, $5, $6, $7::jsonb)
      `,
      [
        `evt-${uuidv4().slice(0, 8)}`,
        id,
        input.actor.id,
        `${shelter.name} posted a ${input.urgency} request (${input.blankets} blankets, ${input.adultJackets} adult, ${input.kidsJackets} kids).`,
        shelter.lat,
        shelter.lng,
        JSON.stringify({ urgency: input.urgency }),
      ]
    );

    const createdRes = await tx.query(
      `
      SELECT sr.*, s.name AS shelter_name, s.zone AS shelter_zone,
             s.door_qr_code AS shelter_door_qr_code, s.lat AS shelter_lat, s.lng AS shelter_lng
      FROM shelter_requests sr
      JOIN shelters s ON s.id = sr.shelter_id
      WHERE sr.id = $1
      `,
      [id]
    );
    const result = mapShelterRequestRow(createdRes.rows[0]);
    if (result.urgency === 'CRITICAL') {
      publishAlert(
        `URGENT Need: ${result.shelterName}`,
        `${result.shelterName} needs ${result.needed.blankets} blankets, ${result.needed.adultJackets} adult & ${result.needed.kidsJackets} kids jackets.`,
        { requestId: result.id }
      ).catch(() => undefined);
    }
    return result;
  });
}

export interface UpdateShelterRequestInput {
  requestId: string;
  urgency?: Urgency;
  status?: RequestStatus;
  neededBlankets?: number;
  neededAdultJackets?: number;
  neededKidsJackets?: number;
  note?: string;
  actor: UserProfile;
}

export interface UpdateShelterRequestResult {
  request: ShelterRequest;
  flaggedClaimIds: string[];
}

export async function updateShelterRequest(
  input: UpdateShelterRequestInput
): Promise<UpdateShelterRequestResult> {
  return withTransaction(async (tx) => {
    const reqRes = await tx.query(
      `
      SELECT sr.*, s.name AS shelter_name, s.zone AS shelter_zone,
             s.door_qr_code AS shelter_door_qr_code, s.lat AS shelter_lat, s.lng AS shelter_lng
      FROM shelter_requests sr
      JOIN shelters s ON s.id = sr.shelter_id
      WHERE sr.id = $1
      FOR UPDATE OF sr
      `,
      [input.requestId]
    );
    if (reqRes.rows.length === 0) {
      throw new AppError(404, 'Shelter request not found.');
    }

    const current = reqRes.rows[0];
    const shelterName = String(current.shelter_name);
    const shelterLat = Number(current.shelter_lat);
    const shelterLng = Number(current.shelter_lng);

    const nextNeededBlankets =
      input.neededBlankets !== undefined ? Math.max(0, input.neededBlankets) : Number(current.needed_blankets);
    const nextNeededAdult =
      input.neededAdultJackets !== undefined
        ? Math.max(0, input.neededAdultJackets)
        : Number(current.needed_adult_jackets);
    const nextNeededKids =
      input.neededKidsJackets !== undefined
        ? Math.max(0, input.neededKidsJackets)
        : Number(current.needed_kids_jackets);

    const deliveredBlankets = Number(current.delivered_blankets);
    const deliveredAdult = Number(current.delivered_adult_jackets);
    const deliveredKids = Number(current.delivered_kids_jackets);

    const remBlankets = Math.max(0, nextNeededBlankets - deliveredBlankets);
    const remAdult = Math.max(0, nextNeededAdult - deliveredAdult);
    const remKids = Math.max(0, nextNeededKids - deliveredKids);
    const totalRemaining = remBlankets + remAdult + remKids;

    const nextUrgency = input.urgency ?? (current.urgency as Urgency);
    let nextStatus = input.status ?? (current.status as RequestStatus);
    if (nextStatus !== 'CANCELLED') {
      if (totalRemaining === 0) {
        nextStatus = 'FULFILLED';
      } else if (deliveredBlankets + deliveredAdult + deliveredKids > 0) {
        nextStatus = 'PARTIAL';
      } else {
        nextStatus = 'OPEN';
      }
    }

    const nextNote = input.note !== undefined ? input.note.trim() : String(current.note ?? '');

    await tx.query(
      `
      UPDATE shelter_requests
      SET urgency = $1,
          status = $2,
          needed_blankets = $3,
          needed_adult_jackets = $4,
          needed_kids_jackets = $5,
          note = $6,
          version = version + 1,
          updated_at = NOW()
      WHERE id = $7
      `,
      [
        nextUrgency,
        nextStatus,
        nextNeededBlankets,
        nextNeededAdult,
        nextNeededKids,
        nextNote,
        input.requestId,
      ]
    );

    await tx.query(
      `
      INSERT INTO custody_events
        (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata)
      VALUES
        ($1, NULL, NULL, $2, 'SHELTER_NEED_CHANGED', $3, $4, $5, $6, $7::jsonb)
      `,
      [
        `evt-${uuidv4().slice(0, 8)}`,
        input.requestId,
        input.actor.id,
        `${shelterName} updated request (${nextStatus} / ${nextUrgency}): remaining need is ${remBlankets} blankets, ${remAdult} adult, ${remKids} kids.`,
        shelterLat,
        shelterLng,
        JSON.stringify({
          status: nextStatus,
          urgency: nextUrgency,
          remaining: { blankets: remBlankets, adultJackets: remAdult, kidsJackets: remKids },
        }),
      ]
    );

    // Detect mid-route surplus on active IN_TRANSIT or RESERVED claims targeting this request
    const activeClaimsRes = await tx.query(
      `
      SELECT c.*, b.short_code AS bundle_short_code
      FROM claims c
      JOIN bundles b ON b.id = c.bundle_id
      WHERE c.target_request_id = $1 AND c.status IN ('IN_TRANSIT', 'RESERVED', 'REROUTE_NEEDED')
      ORDER BY
        CASE c.status WHEN 'IN_TRANSIT' THEN 1 WHEN 'REROUTE_NEEDED' THEN 2 ELSE 3 END,
        c.created_at ASC
      FOR UPDATE OF c
      `,
      [input.requestId]
    );

    const flaggedClaimIds: string[] = [];
    let cumB = 0;
    let cumAJ = 0;
    let cumKJ = 0;

    for (const c of activeClaimsRes.rows) {
      const carryB = Number(c.carry_blankets);
      const carryAJ = Number(c.carry_adult_jackets);
      const carryKJ = Number(c.carry_kids_jackets);
      cumB += carryB;
      cumAJ += carryAJ;
      cumKJ += carryKJ;

      const exceedsNeed =
        nextStatus === 'CANCELLED' ||
        nextStatus === 'FULFILLED' ||
        cumB > remBlankets ||
        cumAJ > remAdult ||
        cumKJ > remKids;

      if (exceedsNeed && c.status !== 'REROUTE_NEEDED') {
        const isPrePickup = !c.picked_up_at;
        const reason = isPrePickup
          ? nextStatus === 'CANCELLED'
            ? `${shelterName} cancelled before pickup — ${c.bundle_short_code} is still at the hub and can be reassigned nearby via Floyd-Warshall.`
            : nextStatus === 'FULFILLED'
              ? `${shelterName}'s request was fulfilled before pickup — reassign ${c.bundle_short_code} from the hub to a nearby shelter.`
              : `${shelterName} reduced need to ${remBlankets}B / ${remAdult}AJ / ${remKids}KJ before pickup — reassign or split ${c.bundle_short_code} at the hub.`
          : nextStatus === 'CANCELLED'
            ? `${shelterName} cancelled this request mid-route. Please redirect or return bundle ${c.bundle_short_code}.`
            : nextStatus === 'FULFILLED'
              ? `${shelterName}'s request is now fulfilled by another delivery. Redirect ${c.bundle_short_code} to a nearby shelter.`
              : `${shelterName} reduced need to ${remBlankets}B / ${remAdult}AJ / ${remKids}KJ — your load (${carryB}B / ${carryAJ}AJ / ${carryKJ}KJ) exceeds remaining demand. Reroute or split delivery.`;

        await tx.query(
          `
          UPDATE claims
          SET status = 'REROUTE_NEEDED',
              reroute_reason = $1,
              updated_at = NOW()
          WHERE id = $2
          `,
          [reason, String(c.id)]
        );

        await tx.query(
          `
          INSERT INTO custody_events
            (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata)
          VALUES
            ($1, $2, $3, $4, 'REROUTE_FLAGGED', $5, $6, $7, $8, $9::jsonb)
          `,
          [
            `evt-${uuidv4().slice(0, 8)}`,
            String(c.bundle_id),
            String(c.id),
            input.requestId,
            input.actor.id,
            `${isPrePickup ? 'Pre-pickup' : 'Mid-route'} alert for ${c.bundle_short_code}: ${reason}`,
            c.last_lat ?? shelterLat,
            c.last_lng ?? shelterLng,
            JSON.stringify({ isPrePickup, remaining: { remBlankets, remAdult, remKids } }),
          ]
        );
        flaggedClaimIds.push(String(c.id));
      } else if (!exceedsNeed && c.status === 'REROUTE_NEEDED') {
        // Need went back up; clear alert cleanly
        await tx.query(
          `
          UPDATE claims
          SET status = CASE WHEN picked_up_at IS NOT NULL THEN 'IN_TRANSIT' ELSE 'RESERVED' END,
              reroute_reason = NULL,
              updated_at = NOW()
          WHERE id = $1
          `,
          [String(c.id)]
        );
      }
    }

    const updatedRes = await tx.query(
      `
      SELECT
        sr.*,
        s.name AS shelter_name, s.zone AS shelter_zone,
        s.door_qr_code AS shelter_door_qr_code, s.lat AS shelter_lat, s.lng AS shelter_lng,
        COALESCE(SUM(c.carry_blankets) FILTER (WHERE c.status = 'RESERVED'), 0)::int AS reserved_blankets,
        COALESCE(SUM(c.carry_adult_jackets) FILTER (WHERE c.status = 'RESERVED'), 0)::int AS reserved_adult_jackets,
        COALESCE(SUM(c.carry_kids_jackets) FILTER (WHERE c.status = 'RESERVED'), 0)::int AS reserved_kids_jackets,
        COALESCE(SUM(c.carry_blankets) FILTER (WHERE c.status IN ('IN_TRANSIT', 'REROUTE_NEEDED')), 0)::int AS in_transit_blankets,
        COALESCE(SUM(c.carry_adult_jackets) FILTER (WHERE c.status IN ('IN_TRANSIT', 'REROUTE_NEEDED')), 0)::int AS in_transit_adult_jackets,
        COALESCE(SUM(c.carry_kids_jackets) FILTER (WHERE c.status IN ('IN_TRANSIT', 'REROUTE_NEEDED')), 0)::int AS in_transit_kids_jackets
      FROM shelter_requests sr
      JOIN shelters s ON s.id = sr.shelter_id
      LEFT JOIN claims c ON c.target_request_id = sr.id
      WHERE sr.id = $1
      GROUP BY sr.id, s.id
      `,
      [input.requestId]
    );

    const mapped = mapShelterRequestRow(updatedRes.rows[0]);
    if (flaggedClaimIds.length > 0) {
      publishAlert(
        `Reroute Needed: ${mapped.shelterName}`,
        `${flaggedClaimIds.length} active run(s) flagged REROUTE_NEEDED after ${mapped.shelterName} updated demand.`,
        { requestId: mapped.id, flaggedClaimIds }
      ).catch(() => undefined);
    }
    return {
      request: mapped,
      flaggedClaimIds,
    };
  });
}
