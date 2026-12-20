import type { AutopilotTickResult, RaceSimulationResult } from '@blanket-run/shared';
import { etaMinutes, haversineKm } from '@blanket-run/shared';
import { getLatestByRun } from '../db/gpsStore.js';
import { AppError, ConflictError } from '../errors.js';
import { calculateNavigationRoute } from './awsLocationService.js';
import {
  autoRerouteClaim,
  buildVolunteerTrips,
  createClaim,
  deliverClaim,
  getClaimById,
  listClaims,
  pickupClaim,
  recordVehicleGpsPing,
} from './claimService.js';
import { createBundle, getUserById, listBundles } from './inventoryService.js';
import {
  createShelterRequest,
  listSheltersAndRequests,
  updateShelterRequest,
} from './shelterService.js';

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

// In-memory road polyline cache so Amazon Location Geo Routes is queried once per active leg.
const roadPolylineCache = new Map<string, [number, number][]>();

export async function runAutopilotTick(stepIndex = 1): Promise<AutopilotTickResult> {
  const tick = Math.max(1, Math.floor(stepIndex));
  const actions: string[] = [];

  const [claims, bundles, shelters, aarav, priya, hubMeera, shlKabir] = await Promise.all([
    listClaims(),
    listBundles(),
    listSheltersAndRequests(),
    getUserById('vol-aarav'),
    getUserById('vol-priya'),
    getUserById('hub-meera'),
    getUserById('shl-kabir'),
  ]);

  const actorsById = new Map([
    [aarav.id, aarav],
    [priya.id, priya],
  ]);

  const activeClaims = claims.filter((c) =>
    ['RESERVED', 'IN_TRANSIT', 'REROUTE_NEEDED'].includes(c.status)
  );
  const inTransitClaims = activeClaims.filter(
    (c) => c.status === 'IN_TRANSIT' || (c.status === 'REROUTE_NEEDED' && Boolean(c.pickedUpAt))
  );

  // 1. Move active volunteers along real road polylines (Amazon Location Geo Routes or Floyd-Warshall fallback)
  const byVolunteer = new Map<string, typeof inTransitClaims>();
  for (const c of inTransitClaims) {
    const list = byVolunteer.get(c.volunteerId) ?? [];
    list.push(c);
    byVolunteer.set(c.volunteerId, list);
  }

  for (const [volunteerId, vClaims] of byVolunteer.entries()) {
    const actor = actorsById.get(volunteerId) ?? (await getUserById(volunteerId));

    // Resolve any REROUTE_NEEDED claim automatically on even ticks
    const flagged = vClaims.find((c) => c.status === 'REROUTE_NEEDED');
    if (flagged && tick % 2 === 0) {
      try {
        const res = await autoRerouteClaim(flagged.id, actor);
        roadPolylineCache.delete(`${flagged.id}:${flagged.targetShelterId ?? ''}`);
        actions.push(`${actor.name.split(' ')[0]} auto-rerouted ${flagged.bundleShortCode} → ${res.selectedOption.shelterName}`);
      } catch {
        // Leave flagged if no open matching shelter exists right now
      }
      continue;
    }

    const lead = vClaims[0];
    if (
      !lead.targetShelterId ||
      lead.targetShelterLat == null ||
      lead.targetShelterLng == null
    ) {
      continue;
    }

    const latest = await getLatestByRun(lead.id);
    const curLat = latest?.lat ?? lead.lastLat ?? lead.collectionPointLat ?? 28.6315;
    const curLng = latest?.lng ?? lead.lastLng ?? lead.collectionPointLng ?? 77.2167;
    const destLat = lead.targetShelterLat;
    const destLng = lead.targetShelterLng;

    const cacheKey = `${lead.id}:${lead.targetShelterId}`;
    let poly = roadPolylineCache.get(cacheKey);
    if (!poly || poly.length < 2) {
      const route = await calculateNavigationRoute({
        originLat: curLat,
        originLng: curLng,
        stops: [
          {
            id: lead.targetShelterId,
            name: lead.targetShelterName ?? lead.targetShelterId,
            kind: 'SHELTER_DROP',
            lat: destLat,
            lng: destLng,
          },
        ],
        travelMode: 'Car',
      });
      poly =
        route.geometry.length >= 2
          ? route.geometry
          : [
              [curLat, curLng],
              [destLat, destLng],
            ];
      roadPolylineCache.set(cacheKey, poly);
      if (roadPolylineCache.size > 40) {
        const oldest = roadPolylineCache.keys().next().value;
        if (oldest) roadPolylineCache.delete(oldest);
      }
    }

    // Find closest polyline vertex to current position, then advance ~24% of the leg
    let closestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const d = haversineKm(curLat, curLng, poly[i][0], poly[i][1]);
      if (d < bestD) {
        bestD = d;
        closestIdx = i;
      }
    }
    const stride = Math.max(1, Math.ceil(poly.length * 0.24));
    const nextIdx = Math.min(poly.length - 1, closestIdx + stride);
    const [nextLat, nextLng] = poly[nextIdx];
    const remainingKm = haversineKm(nextLat, nextLng, destLat, destLng);

    if (nextIdx >= poly.length - 1 || remainingKm <= 0.2) {
      try {
        await deliverClaim({
          claimId: lead.id,
          qrCode: lead.targetShelterDoorQrCode || lead.bundleQrCode || lead.bundleShortCode || '',
          lat: destLat,
          lng: destLng,
          actor,
        });
        roadPolylineCache.delete(cacheKey);
        actions.push(`${actor.name.split(' ')[0]} delivered ${lead.bundleShortCode} to ${lead.targetShelterName}`);
      } catch {
        // Ignore if status changed concurrently
      }
    } else {
      await recordVehicleGpsPing({
        lat: nextLat,
        lng: nextLng,
        accuracyM: 8,
        speedKmh: 24,
        source: 'DEMO_SIM',
        actor,
      });
      actions.push(`${actor.name.split(' ')[0]} moving (${remainingKm.toFixed(1)} km to ${lead.targetShelterName})`);
    }
  }

  // 2. Auto-pickup up to 1 RESERVED claim so it launches onto the live map
  const reservedClaim = activeClaims.find((c) => c.status === 'RESERVED');
  if (reservedClaim) {
    const actor = actorsById.get(reservedClaim.volunteerId) ?? aarav;
    try {
      await pickupClaim({
        claimId: reservedClaim.id,
        qrCode: reservedClaim.bundleQrCode || reservedClaim.bundleShortCode || '',
        actor,
      });
      actions.push(`${actor.name.split(' ')[0]} scanned & picked up ${reservedClaim.bundleShortCode}`);
    } catch {
      // Ignore if lease expired or changed
    }
  }

  // 3. Keep hubs stocked when available bundles dip below 3
  const availableBundles = bundles.filter((b) => b.status === 'AVAILABLE');
  if (availableBundles.length < 3) {
    const hubIds = ['cp-cp', 'cp-hk', 'cp-roh'];
    const hubId = hubIds[tick % hubIds.length];
    try {
      const created = await createBundle({
        collectionPointId: hubId,
        blankets: 6 + (tick % 5) * 2,
        adultJackets: 2 + (tick % 3),
        kidsJackets: 1 + (tick % 3),
        conditionNote: 'Autopilot intake batch — freshly sorted & QR-tagged',
        actor: hubMeera,
      });
      availableBundles.push(created);
      actions.push(`Hub packed ${created.shortCode} at ${created.collectionPointName}`);
    } catch {
      // Non-fatal
    }
  }

  // 4. Every 3rd tick, simulate a winter cold-wave demand surge at a rotating shelter
  const openRequests = shelters.flatMap((s) =>
    s.requests.filter((r) => r.status === 'OPEN' || r.status === 'PARTIAL')
  );
  if (tick % 3 === 0) {
    const targetShelter = shelters[tick % shelters.length];
    const existingReq = targetShelter.requests.find(
      (r) => r.status === 'OPEN' || r.status === 'PARTIAL'
    );
    try {
      if (existingReq) {
        await updateShelterRequest({
          requestId: existingReq.id,
          neededBlankets: existingReq.needed.blankets + 6,
          neededAdultJackets: existingReq.needed.adultJackets + 2,
          urgency: 'CRITICAL',
          note: 'Autopilot cold-wave surge: extra blankets needed tonight.',
          actor: shlKabir,
        });
        actions.push(`${targetShelter.name} surged demand (+6B, +2AJ)`);
      } else {
        const createdReq = await createShelterRequest({
          shelterId: targetShelter.id,
          urgency: 'HIGH',
          blankets: 10,
          adultJackets: 4,
          kidsJackets: 2,
          note: 'Autopilot night intake request.',
          actor: shlKabir,
        });
        openRequests.push(createdReq);
        actions.push(`${targetShelter.name} posted new winter request`);
      }
    } catch {
      // Non-fatal
    }
  }

  // 5. Keep up to 2 volunteers actively running deliveries
  const busyVolunteers = new Set(activeClaims.map((c) => c.volunteerId));
  if (busyVolunteers.size < 2 && availableBundles.length > 0 && openRequests.length > 0) {
    const idleActor = !busyVolunteers.has(aarav.id) ? aarav : priya;
    const bundle = availableBundles[0];
    const req = openRequests[tick % openRequests.length];
    try {
      await createClaim({
        bundleId: bundle.id,
        targetRequestId: req.id,
        expectedVersion: bundle.version,
        actor: idleActor,
      });
      actions.push(`${idleActor.name.split(' ')[0]} claimed ${bundle.shortCode} → ${req.shelterName}`);
    } catch {
      // Ignore conflict cleanly
    }
  }

  // 6. Every 6th tick, trigger a mid-route shelter cut so live rerouting happens autonomously
  if (tick % 6 === 0 && inTransitClaims.length > 0) {
    try {
      const cut = await triggerMidRouteCut(inTransitClaims[0].id);
      if (cut.flaggedClaimIds.length > 0) {
        actions.push(`Mid-route cut flagged ${cut.flaggedClaimIds.length} run(s) for reroute`);
      }
    } catch {
      // Non-fatal
    }
  }

  return {
    tick,
    actions: actions.slice(0, 4),
    activeVehicles: byVolunteer.size,
    timestamp: new Date().toISOString(),
  };
}
