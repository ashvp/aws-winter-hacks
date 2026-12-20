import { afterAll, beforeEach, describe, expect, it } from 'vitest';

// Use isolated in-memory real PGlite + in-memory DynamoDB mock for deterministic tests
process.env.USE_MEMORY_STORES = '1';

import { getLatestByRun, getTrailByRun } from '../db/gpsStore.js';
import { resetAndSeed } from '../db/migrate.js';
import { closeDb } from '../db/pgClient.js';
import { handleRequest } from '../routes/router.js';
import {
  autoRerouteClaim,
  createBatchClaims,
  createClaim,
  deliverAllAtStop,
  deliverClaim,
  getRerouteOptions,
  pickupClaim,
  recordGpsPing,
  recordVehicleGpsPing,
  rerouteClaim,
  sweepExpiredLeases,
} from '../services/claimService.js';
import { runAutopilotTick, simulateRaceCondition } from '../services/demoService.js';
import { runIntegrityCheck } from '../services/impactService.js';
import { getUserById, listBundles, lookupQrCode } from '../services/inventoryService.js';
import { buildRoutingNetwork } from '../services/routingService.js';
import { updateShelterRequest } from '../services/shelterService.js';
import { getOvernightLow } from '../services/weatherService.js';
import { SEEDED_ACCOUNTS, generateTotpCode } from '../services/authService.js';

beforeEach(async () => {
  await resetAndSeed();
});

afterAll(async () => {
  await closeDb();
});

describe('Blanket Run hybrid backend', () => {
  it('prevents double-claim race conditions (1 winner, 1 HTTP 409 Conflict with alternatives)', async () => {
    const res = await simulateRaceCondition({ bundleId: 'bndl-101', targetRequestId: 'req-skk' });
    const winners = res.attempts.filter((a) => a.outcome === 'WON');
    const conflicts = res.attempts.filter((a) => a.outcome === 'CONFLICT' && a.statusCode === 409);

    expect(winners).toHaveLength(1);
    expect(conflicts).toHaveLength(1);
    expect((conflicts[0].alternatives ?? []).length).toBeGreaterThan(0);

    const bundles = await listBundles();
    const b101 = bundles.find((b) => b.id === 'bndl-101');
    expect(b101?.status).toBe('RESERVED');
    expect(b101?.version).toBe(2);
  });

  it('deduplicates idempotent claim retries safely', async () => {
    const aarav = await getUserById('vol-aarav');
    const key = 'idem-retry-123';
    const first = await createClaim({
      bundleId: 'bndl-102',
      targetRequestId: 'req-aiims',
      idempotencyKey: key,
      actor: aarav,
    });
    const second = await createClaim({
      bundleId: 'bndl-102',
      targetRequestId: 'req-aiims',
      idempotencyKey: key,
      actor: aarav,
    });
    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(second.claim.id).toBe(first.claim.id);
  });

  it('verifies QR pickup scan and reconciles item count variance', async () => {
    const priya = await getUserById('vol-priya');
    const { claim } = await createClaim({
      bundleId: 'bndl-103',
      targetRequestId: 'req-aiims',
      actor: priya,
    });

    const pickedUp = await pickupClaim({
      claimId: claim.id,
      qrCode: 'B103',
      actualBlankets: 10, // Down from 12 at pickup
      actualAdultJackets: 3,
      actualKidsJackets: 4,
      lat: 28.551,
      lng: 77.202,
      actor: priya,
    });

    expect(pickedUp.status).toBe('IN_TRANSIT');
    expect(pickedUp.carry.blankets).toBe(10);

    const qr = await lookupQrCode('BR:BNDL-103');
    expect(qr.kind).toBe('BUNDLE');
    expect(qr.events?.some((e) => e.eventType === 'VARIANCE_REPORTED')).toBe(true);
  });

  it('flags mid-route shelter cuts, ranks nearby shelters by live GPS, and supports redirect & split delivery', async () => {
    const kabir = await getUserById('shl-kabir');
    const aarav = await getUserById('vol-aarav');

    // Update live GPS near East Delhi before the shelter cuts its need
    await recordGpsPing({
      claimId: 'clm-demo-1',
      lat: 28.645,
      lng: 77.248,
      source: 'PHONE_GPS',
      actor: aarav,
    });

    // Cut Yamuna Pushta's remaining need below Aarav's 10B / 4AJ / 4KJ load
    const cut = await updateShelterRequest({
      requestId: 'req-yamuna',
      neededBlankets: 8, // 4 delivered -> 4 remaining < 10 carried
      neededAdultJackets: 4, // 2 delivered -> 2 remaining < 4 carried
      neededKidsJackets: 0,
      actor: kabir,
    });

    expect(cut.flaggedClaimIds).toContain('clm-demo-1');

    const opts = await getRerouteOptions('clm-demo-1');
    expect(opts.canSplitOriginal).toBe(true);
    expect(opts.originalRemaining.blankets).toBe(4);
    expect(opts.options.length).toBeGreaterThan(0);

    // Perform split delivery via Shelter Door QR: drop 4B/2AJ at Yamuna, carry rest to next shelter
    const nextReqId = opts.options[0].requestId;
    const afterSplit = await deliverClaim({
      claimId: 'clm-demo-1',
      qrCode: 'BR:SHL-YAMUNA',
      deliveredBlankets: 4,
      deliveredAdultJackets: 2,
      deliveredKidsJackets: 0,
      nextTargetRequestId: nextReqId,
      actor: aarav,
    });

    expect(afterSplit.status).toBe('IN_TRANSIT');
    expect(afterSplit.targetRequestId).toBe(nextReqId);
    expect(afterSplit.carry).toEqual({ blankets: 6, adultJackets: 2, kidsJackets: 4 });

    // Deliver remainder to redirected shelter via Bundle QR -> stops GPS active tracking
    const finished = await deliverClaim({
      claimId: 'clm-demo-1',
      qrCode: 'BR:BNDL-106',
      actor: aarav,
    });
    expect(finished.status).toBe('DELIVERED');
    expect(await getLatestByRun('clm-demo-1')).toBeNull();
    expect((await getTrailByRun('clm-demo-1')).length).toBeGreaterThanOrEqual(4);
  });

  it('supports redirecting a flagged run directly to another shelter', async () => {
    const aarav = await getUserById('vol-aarav');
    const redirected = await rerouteClaim({
      claimId: 'clm-demo-1',
      action: 'REDIRECT',
      newTargetRequestId: 'req-skk',
      actor: aarav,
    });
    expect(redirected.targetRequestId).toBe('req-skk');
    expect(redirected.status).toBe('IN_TRANSIT');
  });

  it('auto-releases expired claim leases back to AVAILABLE', async () => {
    const priya = await getUserById('vol-priya');
    await createClaim({
      bundleId: 'bndl-104',
      targetRequestId: 'req-kgate',
      leaseMinutes: 1,
      actor: priya,
    });

    const swept = await sweepExpiredLeases(true);
    expect(swept.expiredCount).toBe(1);

    const b104 = (await listBundles()).find((b) => b.id === 'bndl-104');
    expect(b104?.status).toBe('AVAILABLE');
  });

  it('serves /api/health and /api/bootstrap cleanly through the unified router', async () => {
    const health = await handleRequest({
      method: 'GET',
      path: '/api/health',
      query: {},
      headers: {},
      body: undefined,
    });
    expect(health.statusCode).toBe(200);
    const boot = await handleRequest({
      method: 'GET',
      path: '/api/bootstrap',
      query: {},
      headers: { 'x-user-id': 'vol-aarav' },
      body: undefined,
    });
    expect(boot.statusCode).toBe(200);
    const parsed = JSON.parse(boot.body);
    expect(parsed.bundles.length).toBe(6);
    expect(parsed.shelters.length).toBe(4);
    expect(parsed.routingInfo.algorithm).toBe('FLOYD_WARSHALL');
    expect(Array.isArray(parsed.trips)).toBe(true);
    expect(parsed.trips.length).toBeGreaterThanOrEqual(1);
  });

  it('computes Floyd-Warshall APSP road distances, corridor hops, and multi-stop ordering', async () => {
    const net = await buildRoutingNetwork();
    expect(net.info.algorithm).toBe('FLOYD_WARSHALL');
    expect(net.info.nodeCount).toBeGreaterThanOrEqual(12);
    expect(net.info.edgeCount).toBeGreaterThanOrEqual(18);

    const path = net.shortestPath('cp-cp', 'shl-skk');
    expect(path.distanceKm).toBeGreaterThan(0);
    expect(path.distanceKm).toBeLessThan(20);
    expect(path.nodeIds[0]).toBe('cp-cp');
    expect(path.nodeIds[path.nodeIds.length - 1]).toBe('shl-skk');
    expect(path.coords.length).toBeGreaterThanOrEqual(2);

    const opt = net.optimizeStops(28.6315, 77.2167, ['shl-aiims', 'shl-kgate', 'shl-yamuna']);
    expect(opt.orderedStopIds).toHaveLength(3);
    expect(opt.totalDistanceKm).toBeGreaterThan(0);
    expect(opt.routePolyline.length).toBeGreaterThanOrEqual(3);
  });

  it('handles batch multi-bundle claims across different shelters including partial 409 conflicts', async () => {
    const priya = await getUserById('vol-priya');
    const aarav = await getUserById('vol-aarav');

    // Aarav snatches bndl-102 first to force a partial conflict on Priya's batch
    await createClaim({ bundleId: 'bndl-102', targetRequestId: 'req-skk', actor: aarav });

    const batch = await createBatchClaims({
      items: [
        { bundleId: 'bndl-101', targetRequestId: 'req-skk' },
        { bundleId: 'bndl-102', targetRequestId: 'req-aiims' }, // conflicts
        { bundleId: 'bndl-103', targetRequestId: 'req-aiims' },
      ],
      actor: priya,
    });

    expect(batch.claimedCount).toBe(2);
    expect(batch.conflictCount).toBe(1);
    expect(batch.results.find((r) => r.bundleId === 'bndl-102')?.statusCode).toBe(409);
  });

  it('updates every IN_TRANSIT claim in a vehicle from a single shared GPS ping', async () => {
    const aarav = await getUserById('vol-aarav');
    const { claim: second } = await createClaim({
      bundleId: 'bndl-101',
      targetRequestId: 'req-skk',
      actor: aarav,
    });
    await pickupClaim({ claimId: second.id, qrCode: 'B101', actor: aarav });

    const gps = await recordVehicleGpsPing({
      lat: 28.642,
      lng: 77.24,
      speedKmh: 28,
      source: 'PHONE_GPS',
      actor: aarav,
    });

    expect(gps.updatedClaimIds).toContain('clm-demo-1');
    expect(gps.updatedClaimIds).toContain(second.id);

    const latest1 = await getLatestByRun('clm-demo-1');
    const latest2 = await getLatestByRun(second.id);
    expect(latest1?.lat).toBe(28.642);
    expect(latest2?.lat).toBe(28.642);
  });

  it('detects 0 km detour (alreadyOnRoute) for pre-pickup RESERVED bundles and supports 1-tap auto-reroute', async () => {
    const priya = await getUserById('vol-priya');
    const kabir = await getUserById('shl-kabir');

    // Priya reserves B101 -> SKK and B102 -> AIIMS
    const { claim: c1 } = await createClaim({
      bundleId: 'bndl-101',
      targetRequestId: 'req-skk',
      actor: priya,
    });
    await createClaim({
      bundleId: 'bndl-102',
      targetRequestId: 'req-aiims',
      actor: priya,
    });

    // SKK cancels before Priya even picks up B101
    const cut = await updateShelterRequest({
      requestId: 'req-skk',
      status: 'CANCELLED',
      actor: kabir,
    });
    expect(cut.flaggedClaimIds).toContain(c1.id);

    const opts = await getRerouteOptions(c1.id);
    expect(opts.isPrePickup).toBe(true);
    expect(opts.gpsSource).toBe('HUB_LOCATION');
    expect(opts.algorithm).toBe('FLOYD_WARSHALL');

    const aiimsOpt = opts.options.find((o) => o.shelterId === 'shl-aiims');
    expect(aiimsOpt?.alreadyOnRoute).toBe(true);
    expect(aiimsOpt?.detourKm).toBe(0);

    // 1-tap auto-reroute should reassign B101 cleanly to best Floyd-Warshall match
    const auto = await autoRerouteClaim(c1.id, priya);
    expect(auto.claim.status).toBe('RESERVED');
    expect(auto.claim.targetRequestId).toBe(auto.selectedOption.requestId);
  });

  it('delivers all IN_TRANSIT bundles destined for the same shelter in one Door QR stop drop', async () => {
    const aarav = await getUserById('vol-aarav');
    const { claim: second } = await createClaim({
      bundleId: 'bndl-101',
      targetRequestId: 'req-yamuna',
      actor: aarav,
    });
    await pickupClaim({ claimId: second.id, qrCode: 'B101', actor: aarav });

    const drop = await deliverAllAtStop({
      shelterQrCode: 'BR:SHL-YAMUNA',
      actor: aarav,
    });

    expect(drop.deliveredCount).toBe(2);
    expect(drop.claims.every((c) => c.status === 'DELIVERED')).toBe(true);
    expect(await getLatestByRun('clm-demo-1')).toBeNull();
    expect(await getLatestByRun(second.id)).toBeNull();
  });

  it('serves Amazon Location config in bootstrap and turn-by-turn navigation routes', async () => {
    const boot = await handleRequest({
      method: 'GET',
      path: '/api/bootstrap',
      query: {},
      headers: {},
      body: undefined,
    });
    const parsed = JSON.parse(boot.body);
    expect(parsed.locationConfig).toBeDefined();
    expect(['AMAZON_LOCATION_MAPS', 'MAPLIBRE_LOCAL_FALLBACK']).toContain(
      parsed.locationConfig.provider
    );
    expect(parsed.systemInfo.locationMode).toBeDefined();

    const navTrip = await handleRequest({
      method: 'GET',
      path: '/api/navigation/trip/vol-aarav',
      query: { mode: 'Car' },
      headers: {},
      body: undefined,
    });
    expect(navTrip.statusCode).toBe(200);
    const route = JSON.parse(navTrip.body);
    expect(route.geometry.length).toBeGreaterThanOrEqual(2);
    expect(route.legs.length).toBeGreaterThanOrEqual(1);
    expect(route.legs[0].steps.length).toBeGreaterThanOrEqual(2);
    expect(route.totalDistanceKm).toBeGreaterThan(0);

    const custom = await handleRequest({
      method: 'POST',
      path: '/api/navigation/route',
      query: {},
      headers: {},
      body: {
        originLat: 28.6315,
        originLng: 77.2167,
        stops: [
          { id: 'shl-yamuna', name: 'Yamuna Pushta Night Shelter', kind: 'SHELTER_DROP', lat: 28.6512, lng: 77.258 },
          { id: 'shl-skk', name: 'Sarai Kale Khan Rain Basera', kind: 'SHELTER_DROP', lat: 28.5889, lng: 77.2562 },
        ],
        travelMode: 'Scooter',
      },
    });
    expect(custom.statusCode).toBe(200);
    const customRoute = JSON.parse(custom.body);
    expect(customRoute.legs).toHaveLength(2);
    expect(customRoute.travelMode).toBe('Scooter');
  });

  it('survives a 20-way simultaneous claim race with strictly 1 winner and 0 oversold', async () => {
    const res = await simulateRaceCondition({
      bundleId: 'bndl-101',
      targetRequestId: 'req-skk',
      concurrency: 20,
    });
    expect(res.concurrency).toBe(20);
    expect(res.wonCount).toBe(1);
    expect(res.conflictCount).toBe(19);
    expect(res.oversold).toBe(false);
    expect(res.attempts.filter((a) => a.statusCode === 409)).toHaveLength(19);
  });

  it('serves /api/impact and /api/integrity with valid invariants and security headers', async () => {
    const integrityRes = await handleRequest({
      method: 'GET',
      path: '/api/integrity',
      query: {},
      headers: {},
      body: undefined,
    });
    expect(integrityRes.statusCode).toBe(200);
    expect(integrityRes.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(integrityRes.headers['X-Request-Id']).toBeTruthy();
    const report = JSON.parse(integrityRes.body);
    expect(report.ok).toBe(true);
    expect(report.checks.length).toBeGreaterThanOrEqual(4);

    const impactRes = await handleRequest({
      method: 'GET',
      path: '/api/impact',
      query: {},
      headers: {},
      body: undefined,
    });
    expect(impactRes.statusCode).toBe(200);
    const impact = JSON.parse(impactRes.body);
    expect(impact.integrityOk).toBe(true);
    expect(impact.totalDelivered).toBe(impact.blanketsDelivered + impact.jacketsDelivered);
    expect(impact.totalDelivered).toBeGreaterThanOrEqual(8);
  });

  it('parses Open-Meteo overnight low temperature and flags cold boost <= 10C', async () => {
    const now = Date.now();
    const offsetSec = 19800; // IST (+5:30)
    const local = new Date(now + offsetSec * 1000);
    const targetNight = new Date(local);
    targetNight.setUTCHours(local.getUTCHours() < 6 ? local.getUTCHours() + 1 : 22, 0, 0, 0);
    const isoHour = targetNight.toISOString().slice(0, 16);

    const mockFetch = async () =>
      new Response(
        JSON.stringify({
          utc_offset_seconds: offsetSec,
          hourly: {
            time: [isoHour],
            temperature_2m: [6.4],
          },
        }),
        { status: 200 }
      );

    const alert = await getOvernightLow(28.65, 77.25, mockFetch as unknown as typeof fetch);
    expect(alert.overnightLowC).toBe(6.4);
    expect(alert.isColdWave).toBe(true);
    expect(alert.coldBoost).toBe(true);
    expect(alert.summary).toBe('6°C tonight');
  });

  it('runs 4 autonomous Live City Autopilot ticks while keeping database invariants intact', async () => {
    let totalActions = 0;
    for (let i = 1; i <= 4; i++) {
      const tick = await runAutopilotTick(i);
      expect(tick.tick).toBe(i);
      totalActions += tick.actions.length;
    }
    expect(totalActions).toBeGreaterThanOrEqual(4);
    const integrity = await runIntegrityCheck();
    expect(integrity.ok).toBe(true);
  });

  it('includes FairShare fulfillment percentage and boost flags in reroute options', async () => {
    const opts = await getRerouteOptions('clm-demo-1');
    expect(opts.options.length).toBeGreaterThanOrEqual(1);
    for (const opt of opts.options) {
      expect(typeof opt.fulfillmentPct).toBe('number');
      expect(opt.fulfillmentPct).toBeGreaterThanOrEqual(0);
      expect(opt.fulfillmentPct).toBeLessThanOrEqual(100);
      expect(typeof opt.fairShareBoost).toBe('boolean');
      expect(opt.fairShareBoost).toBe(opt.fulfillmentPct! < 25);
    }
  });

  it('reports an IN_TRANSIT claim overdue, releases stock cleanly, and keeps integrity ok', async () => {
    const res = await handleRequest({
      method: 'POST',
      path: '/api/claims/clm-demo-1/report-overdue',
      query: {},
      headers: { 'x-user-id': 'shl-kabir' },
      body: { note: 'No arrival after 90 min' },
    });
    expect(res.statusCode).toBe(200);
    const updated = JSON.parse(res.body);
    expect(updated.status).toBe('RETURNED');
    expect(await getLatestByRun('clm-demo-1')).toBeNull();

    const integrityRes = await handleRequest({
      method: 'GET',
      path: '/api/integrity',
      query: {},
      headers: {},
      body: undefined,
    });
    expect(integrityRes.statusCode).toBe(200);
    const integrity = JSON.parse(integrityRes.body);
    expect(integrity.ok).toBe(true);
    expect(integrity.checks.some((c: { name: string; ok: boolean }) => c.name === 'five_bucket_conservation' && c.ok)).toBe(true);

    const eventsRes = await handleRequest({
      method: 'GET',
      path: '/api/events',
      query: { limit: '10' },
      headers: {},
      body: undefined,
    });
    const events = JSON.parse(eventsRes.body).events as Array<{ eventType: string; message: string }>;
    expect(events.some((e) => e.eventType === 'OVERDUE_REPORTED')).toBe(true);
  });

  it('enforces password + RFC 6238 TOTP login, registration MFA enrollment, strict 401, RBAC 403, and privacy filtering', async () => {
    const coordSpec = SEEDED_ACCOUNTS.find((a) => a.username === 'coordinator')!;
    const volSpec = SEEDED_ACCOUNTS.find((a) => a.username === 'aarav')!;
    const shlSpec = SEEDED_ACCOUNTS.find((a) => a.username === 'shelter')!;

    // Wrong / missing TOTP fails
    const noTotp = await handleRequest({
      method: 'POST',
      path: '/api/auth/login',
      query: {},
      headers: {},
      body: { username: coordSpec.username, password: coordSpec.password },
    });
    expect(noTotp.statusCode).toBe(401);

    const badTotp = await handleRequest({
      method: 'POST',
      path: '/api/auth/login',
      query: {},
      headers: {},
      body: { username: coordSpec.username, password: coordSpec.password, totpCode: '000000' },
    });
    expect(badTotp.statusCode).toBe(401);

    // Valid TOTP succeeds and issues Bearer JWT
    const coordLogin = await handleRequest({
      method: 'POST',
      path: '/api/auth/login',
      query: {},
      headers: {},
      body: {
        username: coordSpec.username,
        password: coordSpec.password,
        totpCode: generateTotpCode(coordSpec.totpSecret),
      },
    });
    expect(coordLogin.statusCode).toBe(200);
    const coordToken = JSON.parse(coordLogin.body).token as string;

    const volLogin = await handleRequest({
      method: 'POST',
      path: '/api/auth/login',
      query: {},
      headers: {},
      body: {
        username: volSpec.username,
        password: volSpec.password,
        totpCode: generateTotpCode(volSpec.totpSecret),
      },
    });
    expect(volLogin.statusCode).toBe(200);
    const volToken = JSON.parse(volLogin.body).token as string;

    const shlLogin = await handleRequest({
      method: 'POST',
      path: '/api/auth/login',
      query: {},
      headers: {},
      body: {
        username: shlSpec.username,
        password: shlSpec.password,
        totpCode: generateTotpCode(shlSpec.totpSecret),
      },
    });
    expect(shlLogin.statusCode).toBe(200);
    const shlToken = JSON.parse(shlLogin.body).token as string;

    // RBAC: volunteer CANNOT pack hub bundle (403); shelter CANNOT claim (403)
    const volPack = await handleRequest({
      method: 'POST',
      path: '/api/bundles',
      query: {},
      headers: { Authorization: `Bearer ${volToken}` },
      body: { collectionPointId: 'cp-cp', blankets: 2, adultJackets: 0, kidsJackets: 0 },
    });
    expect(volPack.statusCode).toBe(403);

    const shlClaim = await handleRequest({
      method: 'POST',
      path: '/api/claims',
      query: {},
      headers: { Authorization: `Bearer ${shlToken}` },
      body: { bundleId: 'bndl-101', targetRequestId: 'req-yamuna' },
    });
    expect(shlClaim.statusCode).toBe(403);

    // Privacy filtering: volunteer never sees deliveryPin; shelter sees deliveryPin; anonymous sees 0 GPS pings
    const anonBoot = JSON.parse(
      (await handleRequest({ method: 'GET', path: '/api/bootstrap', query: {}, headers: {}, body: undefined })).body
    );
    expect(anonBoot.activeLocations).toHaveLength(0);
    expect(anonBoot.claims.find((c: { id: string }) => c.id === 'clm-demo-1').deliveryPin).toBeNull();

    const volBoot = JSON.parse(
      (
        await handleRequest({
          method: 'GET',
          path: '/api/bootstrap',
          query: {},
          headers: { Authorization: `Bearer ${volToken}` },
          body: undefined,
        })
      ).body
    );
    expect(volBoot.claims.find((c: { id: string }) => c.id === 'clm-demo-1').deliveryPin).toBeNull();

    const shlBoot = JSON.parse(
      (
        await handleRequest({
          method: 'GET',
          path: '/api/bootstrap',
          query: {},
          headers: { Authorization: `Bearer ${shlToken}` },
          body: undefined,
        })
      ).body
    );
    expect(shlBoot.claims.find((c: { id: string }) => c.id === 'clm-demo-1').deliveryPin).toBe('7394');

    // Strict mode blocks x-user-id spoofing with 401
    process.env.AUTH_STRICT = 'true';
    try {
      const spoofed = await handleRequest({
        method: 'POST',
        path: '/api/bundles',
        query: {},
        headers: { 'x-user-id': 'hub-meera' },
        body: { collectionPointId: 'cp-cp', blankets: 2, adultJackets: 0, kidsJackets: 0 },
      });
      expect(spoofed.statusCode).toBe(401);
    } finally {
      delete process.env.AUTH_STRICT;
    }

    // Registration + TOTP enrollment flow
    const reg = await handleRequest({
      method: 'POST',
      path: '/api/auth/register',
      query: {},
      headers: {},
      body: { name: 'Riya Das', username: 'riya_test', password: 'StrongPassword#9', role: 'VOLUNTEER' },
    });
    expect(reg.statusCode).toBe(201);
    const regData = JSON.parse(reg.body);
    const regVerify = await handleRequest({
      method: 'POST',
      path: '/api/auth/totp/verify',
      query: {},
      headers: { Authorization: `Bearer ${regData.session.token}` },
      body: { code: generateTotpCode(regData.totp.secret) },
    });
    expect(regVerify.statusCode).toBe(200);
    expect(JSON.parse(regVerify.body).mfaVerified).toBe(true);

    // Coordinator can pack bundle with Bearer JWT
    const coordPack = await handleRequest({
      method: 'POST',
      path: '/api/bundles',
      query: {},
      headers: { Authorization: `Bearer ${coordToken}`, 'x-idempotency-key': 'pack-idem-1' },
      body: { collectionPointId: 'cp-cp', blankets: 3, adultJackets: 1, kidsJackets: 0 },
    });
    expect(coordPack.statusCode).toBe(201);

    // SHA-256 idempotency replay returns same response; mutated payload returns 409
    const coordPackReplay = await handleRequest({
      method: 'POST',
      path: '/api/bundles',
      query: {},
      headers: { Authorization: `Bearer ${coordToken}`, 'x-idempotency-key': 'pack-idem-1' },
      body: { collectionPointId: 'cp-cp', blankets: 3, adultJackets: 1, kidsJackets: 0 },
    });
    expect(coordPackReplay.statusCode).toBe(201);
    expect(JSON.parse(coordPackReplay.body).id).toBe(JSON.parse(coordPack.body).id);

    const coordPackConflict = await handleRequest({
      method: 'POST',
      path: '/api/bundles',
      query: {},
      headers: { Authorization: `Bearer ${coordToken}`, 'x-idempotency-key': 'pack-idem-1' },
      body: { collectionPointId: 'cp-cp', blankets: 99, adultJackets: 1, kidsJackets: 0 },
    });
    expect(coordPackConflict.statusCode).toBe(409);
  });

  it('supports 4-digit PIN handoff with 5-strike lockout, hoarding cap, dispatch planner, and photo proof', async () => {
    const aarav = await getUserById('vol-aarav');
    const priya = await getUserById('vol-priya');

    // Hoarding cap: Aarav already has 1 active (clm-demo-1); can claim 3 more, 5th fails 409
    await createClaim({ bundleId: 'bndl-101', targetRequestId: 'req-skk', actor: aarav });
    await createClaim({ bundleId: 'bndl-102', targetRequestId: 'req-skk', actor: aarav });
    await createClaim({ bundleId: 'bndl-103', targetRequestId: 'req-aiims', actor: aarav });
    await expect(
      createClaim({ bundleId: 'bndl-104', targetRequestId: 'req-kgate', actor: aarav })
    ).rejects.toThrow(/limit reached/i);

    // Dispatch planner recommends remaining available bundles with FairShare reasons
    const planRes = await handleRequest({
      method: 'GET',
      path: '/api/dispatch/plan',
      query: {},
      headers: {},
      body: undefined,
    });
    expect(planRes.statusCode).toBe(200);
    const plan = JSON.parse(planRes.body);
    expect(plan.recommendations.length).toBeGreaterThanOrEqual(1);
    expect(plan.recommendations[0].reason).toContain('covered');

    // Photo proof upload URL & recording (local-inline mode in tests)
    const uploadRes = await handleRequest({
      method: 'POST',
      path: '/api/proof/upload-url',
      query: {},
      headers: { 'x-user-id': 'vol-aarav' },
      body: { claimId: 'clm-demo-1', kind: 'DELIVERY', contentType: 'image/jpeg' },
    });
    expect(uploadRes.statusCode).toBe(200);
    const { storageKey } = JSON.parse(uploadRes.body);
    const saveProof = await handleRequest({
      method: 'POST',
      path: '/api/claims/clm-demo-1/proof',
      query: {},
      headers: { 'x-user-id': 'vol-aarav' },
      body: { kind: 'DELIVERY', storageKey, contentType: 'image/jpeg' },
    });
    expect(saveProof.statusCode).toBe(201);

    // 5-strike lockout on wrong 4-digit Delivery PIN on clm-demo-1 (PIN is 7394)
    for (let i = 1; i <= 4; i++) {
      const bad = await handleRequest({
        method: 'POST',
        path: '/api/claims/clm-demo-1/deliver',
        query: {},
        headers: { 'x-user-id': 'vol-aarav' },
        body: { qrCode: '1111' },
      });
      expect(bad.statusCode).toBe(400);
    }
    const fifth = await handleRequest({
      method: 'POST',
      path: '/api/claims/clm-demo-1/deliver',
      query: {},
      headers: { 'x-user-id': 'vol-aarav' },
      body: { qrCode: '1111' },
    });
    expect(fifth.statusCode).toBe(429);

    // Valid 4-digit Delivery PIN completes delivery on a fresh claim for Priya
    const { claim: priyaClaim } = await createClaim({
      bundleId: 'bndl-105',
      targetRequestId: 'req-kgate',
      actor: priya,
    });
    await pickupClaim({ claimId: priyaClaim.id, qrCode: priyaClaim.pickupPin!, actor: priya });
    const delivered = await deliverClaim({
      claimId: priyaClaim.id,
      qrCode: priyaClaim.deliveryPin!,
      actor: priya,
    });
    expect(delivered.status).toBe('DELIVERED');
  });
});
