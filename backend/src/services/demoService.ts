import type { RaceSimulationResult } from '@blanket-run/shared';
import { etaMinutes, haversineKm } from '@blanket-run/shared';
import { getLatestByRun } from '../db/gpsStore.js';
import { AppError, ConflictError } from '../errors.js';
import {
  buildVolunteerTrips,
  createClaim,
  getClaimById,
  listClaims,
  recordVehicleGpsPing,
} from './claimService.js';
import { getUserById, listBundles } from './inventoryService.js';
import { listSheltersAndRequests, updateShelterRequest } from './shelterService.js';

export async function simulateRaceCondition(params?: {
  bundleId?: string;
  targetRequestId?: string;
  concurrency?: number;
}): Promise<RaceSimulationResult> {
  const start = Date.now();
  const concurrency = Math.min(25, Math.max(2, Math.floor(params?.concurrency ?? 2)));
  const [bundles, shelters, aarav, priya] = await Promise.all([
    listBundles('AVAILABLE'),
    listSheltersAndRequests(),
    getUserById('vol-aarav'),
    getUserById('vol-priya'),
  ]);

  const targetBundle = params?.bundleId
    ? bundles.find((b) => b.id === params.bundleId)
    : bundles[0];
  if (!targetBundle) {
    throw new AppError(409, 'No AVAILABLE bundle to race on. Reset demo or pack a new bundle.');
  }

  const openRequests = shelters.flatMap((s) =>
    s.requests.filter((r) => r.status === 'OPEN' || r.status === 'PARTIAL')
  );
  const targetReq = params?.targetRequestId
    ? openRequests.find((r) => r.id === params.targetRequestId)
    : openRequests[0];
  if (!targetReq) {
    throw new AppError(409, 'No open shelter request found for race simulation.');
  }

  // Fire N simultaneous claims with the EXACT same bundle version!
  const baseActors = [aarav, priya];
  const contestants = Array.from({ length: concurrency }, (_, i) => {
    const base = baseActors[i % baseActors.length];
    return {
      actor: base,
      displayId: concurrency === 2 ? base.id : `${base.id}-${i + 1}`,
      displayName: concurrency === 2 ? base.name : `Volunteer #${i + 1} (${base.name.split(' ')[0]})`,
    };
  });

  const results = await Promise.allSettled(
    contestants.map(({ actor }) =>
      createClaim({
        bundleId: targetBundle.id,
        targetRequestId: targetReq.id,
        expectedVersion: targetBundle.version,
        actor,
      })
    )
  );

  const attempts = results.map((res, idx) => {
    const c = contestants[idx];
    if (res.status === 'fulfilled') {
      return {
        volunteerId: c.displayId,
        volunteerName: c.displayName,
        outcome: 'WON' as const,
        statusCode: 201,
        message: `Locked bundle ${targetBundle.shortCode} (v${targetBundle.version} -> v${targetBundle.version + 1}) atomically.`,
        claimId: res.value.claim.id,
      };
    }
    const err = res.reason;
    if (err instanceof ConflictError) {
      const alts = ((err.payload?.alternatives ?? []) as Array<{
        id: string;
        shortCode: string;
        collectionPointName?: string;
      }>).map((a) => ({
        id: a.id,
        shortCode: a.shortCode,
        collectionPointName: a.collectionPointName,
      }));
      return {
        volunteerId: c.displayId,
        volunteerName: c.displayName,
        outcome: 'CONFLICT' as const,
        statusCode: 409,
        message: err.message,
        alternatives: alts,
      };
    }
    return {
      volunteerId: c.displayId,
      volunteerName: c.displayName,
      outcome: 'CONFLICT' as const,
      statusCode: 500,
      message: err instanceof Error ? err.message : 'Unexpected error',
    };
  });

  const wonCount = attempts.filter((a) => a.outcome === 'WON').length;
  const conflictCount = attempts.length - wonCount;

  return {
    bundleId: targetBundle.id,
    bundleShortCode: targetBundle.shortCode,
    targetRequestId: targetReq.id,
    targetShelterName: targetReq.shelterName ?? 'Shelter',
    concurrency,
    wonCount,
    conflictCount,
    oversold: wonCount > 1,
    attempts,
    elapsedMs: Date.now() - start,
  };
}

export async function stepSimulatedGps(claimId?: string) {
  const all = await listClaims();
  let targetClaim = claimId ? await getClaimById(claimId) : null;
  if (!targetClaim) {
    targetClaim = all.find((c) => c.status === 'IN_TRANSIT' || c.status === 'REROUTE_NEEDED') ?? null;
  }
  if (!targetClaim) {
    throw new AppError(409, 'No IN_TRANSIT run available to simulate GPS movement.');
  }

  // Use Floyd-Warshall trip ordering so multi-stop vehicles move toward Stop 1
  const { trips } = await buildVolunteerTrips(all, []);
  const trip = trips.find((t) => t.volunteerId === targetClaim!.volunteerId);
  const firstInTransitStop = trip?.stops.find((s) =>
    s.claims.some((c) => c.status === 'IN_TRANSIT' || c.status === 'REROUTE_NEEDED')
  );

  const latest = await getLatestByRun(targetClaim.id);
  const curLat = latest?.lat ?? targetClaim.lastLat ?? targetClaim.collectionPointLat ?? 28.6315;
  const curLng = latest?.lng ?? targetClaim.lastLng ?? targetClaim.collectionPointLng ?? 77.2167;
  const destLat = firstInTransitStop?.lat ?? targetClaim.targetShelterLat ?? 28.6512;
  const destLng = firstInTransitStop?.lng ?? targetClaim.targetShelterLng ?? 77.258;
  const destName = firstInTransitStop?.shelterName ?? targetClaim.targetShelterName;

  // Move 30% closer toward next stop on the Floyd-Warshall route
  const nextLat = Math.round((curLat + (destLat - curLat) * 0.3) * 100000) / 100000;
  const nextLng = Math.round((curLng + (destLng - curLng) * 0.3) * 100000) / 100000;
  const distanceKm = haversineKm(nextLat, nextLng, destLat, destLng);
  const actor = await getUserById(targetClaim.volunteerId);

  // One vehicle GPS ping updates ALL in-transit bundles carried by this volunteer
  const { ping, updatedClaimIds } = await recordVehicleGpsPing({
    lat: nextLat,
    lng: nextLng,
    accuracyM: 9,
    speedKmh: distanceKm < 0.2 ? 0 : 23,
    source: 'DEMO_SIM',
    actor,
  });

  return {
    ping,
    updatedClaimIds,
    distanceKm,
    etaMinutes: etaMinutes(distanceKm),
    targetShelterName: destName,
  };
}

export async function triggerMidRouteCut(claimId?: string) {
  const all = await listClaims();
  const target =
    (claimId ? all.find((c) => c.id === claimId) : null) ??
    all.find((c) => c.status === 'IN_TRANSIT') ??
    all.find((c) => c.status === 'RESERVED');

  if (!target) {
    throw new AppError(409, 'No active IN_TRANSIT run to trigger a mid-route shelter cut.');
  }

  const shelters = await listSheltersAndRequests();
  const req = shelters.flatMap((s) => s.requests).find((r) => r.id === target.targetRequestId);
  if (!req) {
    throw new AppError(404, 'Target shelter request not found.');
  }

  // Cut remaining need to less than half of what the volunteer is carrying, enabling BOTH redirect & split delivery demos!
  const actor = await getUserById('shl-kabir');
  const cutBlankets = req.delivered.blankets + Math.max(2, Math.floor(target.carry.blankets / 2));
  const cutAdult = req.delivered.adultJackets + Math.max(1, Math.floor(target.carry.adultJackets / 2));
  const cutKids = req.delivered.kidsJackets;

  return updateShelterRequest({
    requestId: req.id,
    neededBlankets: cutBlankets,
    neededAdultJackets: cutAdult,
    neededKidsJackets: cutKids,
    note: 'Mid-route update: another NGO van just dropped blankets at Gate 1 — we now need fewer items!',
    actor,
  });
}
